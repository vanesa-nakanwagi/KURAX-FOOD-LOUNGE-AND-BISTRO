import express from 'express';
import pool from '../db.js';
import multer from 'multer';
import { randomBytes } from 'node:crypto';
import path from 'path';
import fs from 'fs';
import { readSessionToken } from '../middleware/sessionTokens.js';
import { getEffectiveMenuPrice, parsePromotionSettings } from '../helpers/menuPromotions.js';
import { getMenuOrderStation } from '../helpers/menuOrderRouting.js';
import { getMenuInventoryMatchFields } from '../helpers/menuInventoryMatch.js';
import { normalizeInventoryUnit, normalizeInventoryStation } from '../helpers/inventoryUnits.js';
import { resolveBottleVolumeMl, resolveMenuInventoryMapping } from '../helpers/menuInventoryMapping.js';
import { removeStoredMenuImage, uploadMenuImage } from '../helpers/menuImageStorage.js';
import logActivity from '../utils/logsActivity.js';
import { authorizationContext, buildCacheKey, getOrLoad, invalidateCacheGroups } from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';

const router = express.Router();
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MIME_EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const UPLOADS_DIRECTORY = path.resolve(process.cwd(), 'uploads');

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => {
      fs.mkdir(UPLOADS_DIRECTORY, { recursive: true }, (error) => callback(error, UPLOADS_DIRECTORY));
    },
    filename: (_req, file, callback) => callback(
      null,
      `${Date.now()}-${randomBytes(12).toString('hex')}${MIME_EXTENSIONS[file.mimetype]}`
    ),
  }),
  limits: { fileSize: MAX_IMAGE_SIZE },
  fileFilter: (_req, file, callback) => callback(
    Object.hasOwn(MIME_EXTENSIONS, file.mimetype) ? null : new Error('Menu images must be JPEG, PNG, or WebP.'),
    Object.hasOwn(MIME_EXTENSIONS, file.mimetype)
  ),
});

function parseWebsiteExtraFee(value) {
  const fee = Number(value ?? 0);
  return Number.isFinite(fee) && fee >= 0 ? fee : null;
}

function parseEfrisMenuMapping(body = {}, existing = {}) {
  const readText = (canonical, legacy) => {
    const raw = Object.hasOwn(body, canonical)
      ? body[canonical]
      : Object.hasOwn(body, legacy)
        ? body[legacy]
        : existing[canonical] ?? existing[legacy];
    return String(raw ?? '').trim() || null;
  };
  const values = {
    efris_goods_code: readText('efris_goods_code', 'goods_code'),
    efris_commodity_category_code: readText('efris_commodity_category_code', 'efris_goods_category_id'),
    efris_measure_unit: readText('efris_measure_unit', 'efris_unit_of_measure'),
    efris_tax_category: readText('efris_tax_category', 'efris_tax_category_code'),
    efris_goods_category_name: String(
      Object.hasOwn(body, 'efris_goods_category_name')
        ? body.efris_goods_category_name
        : existing.efris_goods_category_name ?? '',
    ).trim() || null,
  };
  if (values.efris_goods_code && values.efris_goods_code.length > 50) {
    return { error: 'EFRIS goods code must be 50 characters or fewer.' };
  }
  if (values.efris_commodity_category_code && !/^\d{8}$/.test(values.efris_commodity_category_code)) {
    return { error: 'EFRIS commodity category code must contain 8 digits.' };
  }
  if (values.efris_measure_unit && !/^\d{3}$/.test(values.efris_measure_unit)) {
    return { error: 'EFRIS measure unit code must contain 3 digits.' };
  }
  if (values.efris_tax_category && !/^\d{2}$/.test(values.efris_tax_category)) {
    return { error: 'EFRIS tax category code must contain 2 digits.' };
  }
  values.efris_goods_category_id = values.efris_commodity_category_code;
  values.efris_unit_of_measure = values.efris_measure_unit;
  values.efris_tax_category_code = values.efris_tax_category;
  const rawTaxRate = Object.hasOwn(body, 'efris_tax_rate') ? body.efris_tax_rate : existing.efris_tax_rate;
  if (rawTaxRate == null || String(rawTaxRate).trim() === '') {
    values.efris_tax_rate = null;
  } else {
    const taxRate = Number(rawTaxRate);
    const normalizedTaxRate = taxRate > 1 ? taxRate / 100 : taxRate;
    if (!Number.isFinite(normalizedTaxRate) || normalizedTaxRate < 0 || normalizedTaxRate > 1) {
      return { error: 'EFRIS tax rate must be a percentage from 0 to 100.' };
    }
    values.efris_tax_rate = normalizedTaxRate;
  }
  return { values };
}

function parseServingConfiguration(body, prefix, volumeField, priceField) {
  const rawId = String(body[prefix] ?? '').trim();
  const rawVolume = String(body[volumeField] ?? '').trim();
  const rawPrice = String(body[priceField] ?? '').trim();
  if (!rawId && !rawVolume && !rawPrice) return { config: null };
  const inventoryItemId = Number(rawId);
  const volumeMl = Number(rawVolume);
  const price = Number(rawPrice);
  if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0
    || !Number.isFinite(volumeMl) || volumeMl <= 0
    || !Number.isFinite(price) || price <= 0) {
    return { error: 'Select a Bar bottle and enter a positive serving volume and selling price for each configured serving.' };
  }
  return { config: { inventoryItemId, volumeMl, price } };
}

async function parseAndValidateServingConfigurations(body = {}) {
  const shot = parseServingConfiguration(
    body,
    'shot_inventory_item_id',
    'shot_volume_ml',
    'shot_price'
  );
  const wine = parseServingConfiguration(
    body,
    'wine_inventory_item_id',
    'wine_glass_volume_ml',
    'wine_glass_price'
  );
  if (shot.error || wine.error) return { error: shot.error || wine.error };
  const configurations = [
    ['shot', shot.config],
    ['wine glass', wine.config],
  ].filter(([, config]) => config);
  const mapping = resolveMenuInventoryMapping(body);
  if (mapping.error) return mapping;
  const inventoryItemId = mapping.inventoryItemId;
  const bottleCapacityInput = String(body.bottle_volume_ml ?? '').trim();
  if (!inventoryItemId && bottleCapacityInput) {
    return { error: 'Select an inventory item before entering its bottle capacity.' };
  }
  if (!inventoryItemId && configurations.length) {
    return { error: 'Select an inventory item before configuring shots or glasses.' };
  }
  if (configurations.length && !['bar', 'barman'].includes(String(body.station || '').trim().toLowerCase())) {
    return { error: 'Set Order Routing to Bar before configuring shots or wine glasses.' };
  }
  let item = null;
  if (inventoryItemId) {
    const inventoryResult = await pool.query(
      `SELECT id, item_name, unit, station, category, is_active
       FROM public.inventory_items
       WHERE id = $1 AND is_active IS TRUE`,
      [inventoryItemId]
    );
    item = inventoryResult.rows[0] || null;
    if (!item) return { error: 'Select an active inventory item.' };
    const menuStation = normalizeInventoryStation(body.station);
    const inventoryStation = normalizeInventoryStation(item.station);
    const isDrinkMenu = String(body.category || '').trim().toLowerCase() === 'drinks & cocktails';
    if (isDrinkMenu && menuStation && inventoryStation !== menuStation) {
      return { error: `Select an inventory item assigned to ${menuStation}.` };
    }
  }
  const capacityResult = resolveBottleVolumeMl(bottleCapacityInput, item || {});
  if (capacityResult.error) return capacityResult;
  const bottleVolumeMl = capacityResult.bottleVolumeMl;
  if (inventoryItemId && configurations.length && !bottleVolumeMl) {
    return { error: 'Enter the bottle capacity in millilitres before configuring shots or glasses.' };
  }
  const stockUnit = normalizeInventoryUnit(item?.unit);
  if (inventoryItemId && String(body.category || '').trim().toLowerCase() === 'drinks & cocktails'
    && ['btl', 'ml', 'L'].includes(stockUnit) && !bottleVolumeMl) {
    return { error: 'Enter the bottle capacity in millilitres for this inventory item.' };
  }
  for (const [label, config] of configurations) {
    if (config.inventoryItemId !== inventoryItemId) {
      return { error: `The selected ${label} must use the menu item's linked inventory ID.` };
    }
    const selectedItem = item;
    const station = String(selectedItem?.station || '').trim().toLowerCase();
    const category = String(selectedItem?.category || '').trim().toLowerCase();
    if (!selectedItem || selectedItem.is_active !== true
      || !['bar', 'barman'].includes(station) && !['bar', 'barman'].includes(category)) {
      return { error: `The selected ${label} must be an active Bar inventory item.` };
    }
    if (!['ml', 'L', 'btl'].includes(stockUnit)
      || config.volumeMl > bottleVolumeMl) {
      return { error: `The selected ${label} inventory unit must be ML, L, or a bottle with a configured capacity.` };
    }
  }
  return {
    values: {
      inventory_item_id: inventoryItemId,
      bottle_volume_ml: bottleVolumeMl,
      shot_inventory_item_id: shot.config ? inventoryItemId : null,
      shot_volume_ml: shot.config?.volumeMl ?? null,
      shot_price: shot.config?.price ?? null,
      wine_inventory_item_id: wine.config ? inventoryItemId : null,
      wine_glass_volume_ml: wine.config?.volumeMl ?? null,
      wine_glass_price: wine.config?.price ?? null,
    },
  };
}

function hasPromotionFields(body = {}) {
  return [
    'promotion_enabled',
    'promotion_discount_type',
    'promotion_discount_value',
    'promotion_discount_percent',
    'promotion_starts_at',
    'promotion_ends_at',
  ].some((key) => Object.hasOwn(body, key));
}

async function authorizePromotionEditor(req, res) {
  if (!hasPromotionFields(req.body)) return true;
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  if (!token) {
    res.status(401).json({ error: 'Sign in as a Content Manager or Director to manage menu promotions.' });
    return false;
  }
  let session;
  try {
    session = readSessionToken(token);
  } catch {
    res.status(401).json({ error: 'Session expired. Sign in again.' });
    return false;
  }
  if (session.scope !== 'restaurant' || !Number.isInteger(Number(session.id))) {
    res.status(401).json({ error: 'A valid restaurant staff session is required.' });
    return false;
  }
  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [Number(session.id)]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      res.status(401).json({ error: 'Staff account is inactive or has changed.' });
      return false;
    }
    if (!['DIRECTOR', 'CONTENT_CREATOR', 'CONTENT MANAGER', 'CONTENT-MANAGER'].includes(String(actor.role).toUpperCase())) {
      res.status(403).json({ error: 'Only a Content Manager or Director may manage menu promotions.' });
      return false;
    }
    req.promotionActor = actor;
    return true;
  } catch (error) {
    console.error('Menu promotion authorization failed:', error.message);
    res.status(500).json({ error: 'Could not verify staff access.' });
    return false;
  }
}

function serializeMenu(menu) {
  const basePrice = Number(menu.price || 0);
  const promotion = getEffectiveMenuPrice(menu);
  const websiteExtraFee = Number(menu.website_extra_fee || 0);
  const websitePromotion = getEffectiveMenuPrice(menu, { basePrice: basePrice + websiteExtraFee });
  return {
    ...menu,
    efris_goods_code: menu.efris_goods_code || null,
    efris_commodity_category_code: menu.efris_commodity_category_code || menu.efris_goods_category_id || null,
    efris_measure_unit: menu.efris_measure_unit || menu.efris_unit_of_measure || null,
    efris_tax_category: menu.efris_tax_category || menu.efris_tax_category_code || null,
    list_price: basePrice,
    price: promotion?.effectivePrice ?? basePrice,
    effective_price: promotion?.effectivePrice ?? basePrice,
    promotion_active: promotion?.promotionActive ?? false,
    promotion_discount_amount: promotion?.discountAmount ?? 0,
    website_extra_fee: websiteExtraFee,
    website_published: menu.website_published ?? menu.published === true,
    website_list_price: basePrice + websiteExtraFee,
    website_price: websitePromotion?.effectivePrice ?? basePrice + websiteExtraFee,
  };
}

async function addInventoryMatchFields(menus) {
  if (!menus.length) return [];
  const inventoryResult = await pool.query(
    `SELECT id, item_name, unit, current_quantity, is_active
     FROM public.inventory_items
     WHERE is_active IS TRUE`
  );
  return menus.map((menu) => ({
    ...menu,
    ...getMenuInventoryMatchFields(menu, inventoryResult.rows),
  }));
}

async function removeMenuImage(imageUrl) {
  if (!imageUrl) return;
  try {
    if (await removeStoredMenuImage(imageUrl)) return;
  } catch (error) {
    console.error('Menu image cleanup failed:', error.message);
  }
  try {
    const parsedUrl = new URL(imageUrl, 'http://localhost');
    if (!parsedUrl.pathname.startsWith('/uploads/')) return;
    const filePath = path.join(UPLOADS_DIRECTORY, path.basename(decodeURIComponent(parsedUrl.pathname)));
    await fs.promises.unlink(filePath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  } catch (error) {
    console.error('Menu image cleanup failed:', error.message);
  }
}

// --- GET ALL MENUS ---
router.get('/', async (req, res) => {
  try {
    const key = buildCacheKey({
      resource: 'menus-live-promotion-pricing',
      businessDate: req.businessDate || '',
      authorization: authorizationContext(req),
      filters: { category: 'non-shisha', station: 'non-shisha' },
    });
    const response = await getOrLoad({
      key,
      ttlSeconds: 300,
      groups: ['menus', 'public-menus', 'menu-list'],
      load: async () => {
        const query = `
          SELECT menus.*,
          CASE WHEN menus.published = true THEN 'live' ELSE 'draft' END as status
          FROM public.menus AS menus
          WHERE LOWER(TRIM(COALESCE(menus.category, ''))) <> 'shisha'
            AND LOWER(TRIM(COALESCE(menus.station, ''))) <> 'shisha'
          ORDER BY menus.updated_at DESC NULLS LAST, menus.created_at DESC
        `;
        const result = await pool.query(query);
        return addInventoryMatchFields(result.rows);
      },
    });
    res.json(response.map(serializeMenu));
  } catch (err) {
    console.error("❌ FETCH ERROR:", err.message);
    res.status(500).json({ error: "Failed to fetch menus" });
  }
});

// --- POST NEW MENU ---
router.post('/', upload.single('image'), async (req, res) => {
  let uploadedImageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  try {
    if (!await authorizePromotionEditor(req, res)) {
      await removeMenuImage(uploadedImageUrl);
      return;
    }
    const servingConfigurations = await parseAndValidateServingConfigurations(req.body);
    if (servingConfigurations.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: servingConfigurations.error });
    }
    const efrisMapping = parseEfrisMenuMapping(req.body);
    if (efrisMapping.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: efrisMapping.error });
    }
    const { name, description, price, category, station, published, website_published, website_extra_fee } = req.body;
    const orderStation = getMenuOrderStation(category, station);
    const bottleVolumeMl = servingConfigurations.values.bottle_volume_ml;
    const inventoryItemId = servingConfigurations.values.inventory_item_id;
    const basePrice = Number(price);
    if (!Number.isFinite(basePrice) || basePrice < 0) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: 'Menu price must be a non-negative amount.' });
    }
    const websiteExtraFee = parseWebsiteExtraFee(website_extra_fee);
    if (websiteExtraFee === null) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: 'Website price addition must be a non-negative amount.' });
    }
    const promotion = parsePromotionSettings(req.body, { price: basePrice });
    if (promotion.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: promotion.error });
    }
    if (req.file) {
      uploadedImageUrl = (await uploadMenuImage(req.file)).imageUrl;
    }
    const imageUrl = uploadedImageUrl || req.body.image_url || null;
    
    // Convert 'true'/'false' string from FormData to actual boolean
    const isPublished = published === 'true' || published === true;

    // UPDATED: Return 'status' string in the response
    const query = `
      INSERT INTO public.menus (
        name, description, price, category, station, image_url, published, customer_visible,
        website_published, website_extra_fee, bottle_volume_ml, inventory_item_id, promotion_enabled, promotion_discount_type,
        promotion_discount_value, promotion_discount_percent, promotion_starts_at, promotion_ends_at,
        shot_inventory_item_id, shot_volume_ml, shot_price,
        wine_inventory_item_id, wine_glass_volume_ml, wine_glass_price,
        efris_goods_category_id, efris_goods_category_name, efris_unit_of_measure,
        efris_tax_category_code, efris_tax_rate,
        efris_goods_code, efris_commodity_category_code, efris_measure_unit, efris_tax_category
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
              $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
      RETURNING *, price + COALESCE(website_extra_fee, 0) AS website_price, (CASE WHEN $7 = true THEN 'live' ELSE 'draft' END) as status
    `;

    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      result = await client.query(query, [
      name, description, basePrice, category, orderStation, imageUrl, isPublished,
      website_published === 'true' || website_published === true,
      website_published === 'true' || website_published === true,
      websiteExtraFee,
      bottleVolumeMl,
      inventoryItemId,
      promotion.promotion_enabled,
      promotion.promotion_discount_type,
      promotion.promotion_discount_value,
      promotion.promotion_discount_percent,
      promotion.promotion_starts_at,
      promotion.promotion_ends_at,
      servingConfigurations.values.shot_inventory_item_id,
      servingConfigurations.values.shot_volume_ml,
      servingConfigurations.values.shot_price,
      servingConfigurations.values.wine_inventory_item_id,
      servingConfigurations.values.wine_glass_volume_ml,
      servingConfigurations.values.wine_glass_price,
      efrisMapping.values.efris_goods_category_id,
      efrisMapping.values.efris_goods_category_name,
      efrisMapping.values.efris_unit_of_measure,
      efrisMapping.values.efris_tax_category_code,
      efrisMapping.values.efris_tax_rate,
      efrisMapping.values.efris_goods_code,
      efrisMapping.values.efris_commodity_category_code,
      efrisMapping.values.efris_measure_unit,
      efrisMapping.values.efris_tax_category
      ]);
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['menus', 'public-menus', 'menu-list', 'inventory-dashboard'],
        payload: { source: 'menu-create', menuId: result.rows[0].id },
        eventKey: `menu-create:${result.rows[0].id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (req.promotionActor) {
      await logActivity(pool, {
        type: 'MENU_PROMOTION_CONFIGURED',
        actor: req.promotionActor.name,
        role: req.promotionActor.role,
        message: `Menu promotion configured for ${name}`,
        meta: { menu_id: result.rows[0].id, ...promotion, price: basePrice },
      });
    }
    await invalidateCacheGroups(['menus', 'public-menus', 'menu-list', 'inventory-dashboard']);
    const [menu] = await addInventoryMatchFields(result.rows);
    res.status(201).json(serializeMenu(menu));
  } catch (err) {
    await removeMenuImage(uploadedImageUrl);
    console.error("❌ SAVE ERROR:", err.message);
    res.status(500).json({ error: "Failed to save menu item" });
  }
});

// --- PUT UPDATE MENU ---
router.put('/:id', upload.single('image'), async (req, res) => {
  const { id } = req.params;
  const { name, description, price, category, station, published, website_published, website_extra_fee } = req.body;
  const orderStation = getMenuOrderStation(category, station);
  let uploadedImageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  try {
    if (!await authorizePromotionEditor(req, res)) {
      await removeMenuImage(uploadedImageUrl);
      return;
    }
    const servingConfigurations = await parseAndValidateServingConfigurations(req.body);
    if (servingConfigurations.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: servingConfigurations.error });
    }
    const bottleVolumeMl = servingConfigurations.values.bottle_volume_ml;
    const inventoryItemId = servingConfigurations.values.inventory_item_id;
    const existingResult = await pool.query(
      `SELECT price, promotion_enabled, promotion_discount_type, promotion_discount_value,
              promotion_discount_percent, promotion_starts_at, promotion_ends_at,
              efris_goods_category_id, efris_goods_category_name, efris_unit_of_measure,
              efris_tax_category_code, efris_tax_rate,
              efris_goods_code, efris_commodity_category_code, efris_measure_unit, efris_tax_category
       FROM public.menus WHERE id = $1`,
      [id]
    );
    const currentMenu = existingResult.rows[0];
    if (!currentMenu) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(404).json({ error: 'Item not found' });
    }
    const efrisMapping = parseEfrisMenuMapping(req.body, currentMenu);
    if (efrisMapping.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: efrisMapping.error });
    }
    const basePrice = Number(price);
    if (!Number.isFinite(basePrice) || basePrice < 0) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: 'Menu price must be a non-negative amount.' });
    }
    const websiteExtraFee = parseWebsiteExtraFee(website_extra_fee);
    if (websiteExtraFee === null) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: 'Website price addition must be a non-negative amount.' });
    }
    const promotion = parsePromotionSettings(req.body, { ...currentMenu, price: basePrice });
    if (promotion.error) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: promotion.error });
    }
    if (req.file) {
      uploadedImageUrl = (await uploadMenuImage(req.file)).imageUrl;
    }
    const imageUrl = uploadedImageUrl || String(req.body.image_url || '').trim() || null;

    const isPublished = published === 'true' || published === true;

    // UPDATED: Return 'status' string in the response
    const query = `
      UPDATE public.menus
      SET name=$1, description=$2, price=$3, category=$4, station=$5, published=$6,
          image_url=COALESCE($7, image_url), customer_visible=$8, website_published=$9,
          website_extra_fee=$10, promotion_enabled=$11, promotion_discount_type=$12,
          promotion_discount_value=$13, promotion_discount_percent=$14,
          promotion_starts_at=$15, promotion_ends_at=$16, bottle_volume_ml=$17,
          inventory_item_id=$18, shot_inventory_item_id=$19, shot_volume_ml=$20,
          shot_price=$21, wine_inventory_item_id=$22, wine_glass_volume_ml=$23,
          wine_glass_price=$24, efris_goods_category_id=$25,
          efris_goods_category_name=$26, efris_unit_of_measure=$27,
          efris_tax_category_code=$28, efris_tax_rate=$29,
          efris_goods_code=$30, efris_commodity_category_code=$31,
          efris_measure_unit=$32, efris_tax_category=$33,
          efris_synced = CASE WHEN
            name IS DISTINCT FROM $1 OR description IS DISTINCT FROM $2 OR price IS DISTINCT FROM $3
            OR efris_goods_code IS DISTINCT FROM $30
            OR efris_commodity_category_code IS DISTINCT FROM $31
            OR efris_measure_unit IS DISTINCT FROM $32
            OR efris_tax_category IS DISTINCT FROM $33
            OR efris_tax_rate IS DISTINCT FROM $29
          THEN false ELSE efris_synced END,
          efris_synced_at = CASE WHEN
            name IS DISTINCT FROM $1 OR description IS DISTINCT FROM $2 OR price IS DISTINCT FROM $3
            OR efris_goods_code IS DISTINCT FROM $30
            OR efris_commodity_category_code IS DISTINCT FROM $31
            OR efris_measure_unit IS DISTINCT FROM $32
            OR efris_tax_category IS DISTINCT FROM $33
            OR efris_tax_rate IS DISTINCT FROM $29
          THEN NULL ELSE efris_synced_at END,
          updated_at=NOW()
      WHERE id=$34
      RETURNING *, price + COALESCE(website_extra_fee, 0) AS website_price, (CASE WHEN published = true THEN 'live' ELSE 'draft' END) as status
    `;

    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      result = await client.query(query, [
      name, description, basePrice, category, orderStation, isPublished, imageUrl,
      website_published === 'true' || website_published === true,
      website_published === 'true' || website_published === true,
      websiteExtraFee,
      promotion.promotion_enabled,
      promotion.promotion_discount_type,
      promotion.promotion_discount_value,
      promotion.promotion_discount_percent,
      promotion.promotion_starts_at,
      promotion.promotion_ends_at,
      bottleVolumeMl,
      inventoryItemId,
      servingConfigurations.values.shot_inventory_item_id,
      servingConfigurations.values.shot_volume_ml,
      servingConfigurations.values.shot_price,
      servingConfigurations.values.wine_inventory_item_id,
      servingConfigurations.values.wine_glass_volume_ml,
      servingConfigurations.values.wine_glass_price,
      efrisMapping.values.efris_goods_category_id,
      efrisMapping.values.efris_goods_category_name,
      efrisMapping.values.efris_unit_of_measure,
      efrisMapping.values.efris_tax_category_code,
      efrisMapping.values.efris_tax_rate,
      efrisMapping.values.efris_goods_code,
      efrisMapping.values.efris_commodity_category_code,
      efrisMapping.values.efris_measure_unit,
      efrisMapping.values.efris_tax_category,
      id
      ]);
      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        await removeMenuImage(uploadedImageUrl);
        return res.status(404).json({ error: "Item not found" });
      }
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['menus', 'public-menus', 'menu-list', 'inventory-dashboard'],
        payload: { source: 'menu-update', menuId: id },
        eventKey: `menu-update:${id}:${String(result.rows[0].updated_at || '')}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (result.rows.length === 0) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(404).json({ error: "Item not found" });
    }
    if (req.promotionActor) {
      await logActivity(pool, {
        type: 'MENU_PROMOTION_CONFIGURED',
        actor: req.promotionActor.name,
        role: req.promotionActor.role,
        message: `Menu promotion updated for ${name}`,
        meta: { menu_id: result.rows[0].id, ...promotion, price: basePrice },
      });
    }
    await invalidateCacheGroups(['menus', 'public-menus', 'menu-list', 'inventory-dashboard']);
    const [menu] = await addInventoryMatchFields(result.rows);
    res.json(serializeMenu(menu));
  } catch (err) {
    await removeMenuImage(uploadedImageUrl);
    console.error("❌ UPDATE ERROR:", err.message);
    res.status(500).json({ error: "Database error during update" });
  }
});

// --- DELETE ---
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query('SELECT image_url FROM public.menus WHERE id = $1', [id]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM public.menus WHERE id = $1', [id]);
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['menus', 'public-menus', 'menu-list', 'inventory-dashboard'],
        payload: { source: 'menu-delete', menuId: id },
        eventKey: `menu-delete:${id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await invalidateCacheGroups(['menus', 'public-menus', 'menu-list', 'inventory-dashboard']);
    if (result.rows[0]?.image_url) await removeMenuImage(result.rows[0].image_url);
    res.json({ success: true });
  } catch (err) {
    console.error("❌ DELETE ERROR:", err.message);
    res.status(500).json({ error: "Failed to delete item" });
  }
});

export default router;