import express from 'express';
import pool from '../db.js';
import multer from 'multer';
import { randomBytes } from 'node:crypto';
import path from 'path';
import fs from 'fs';
import { readSessionToken } from '../middleware/sessionTokens.js';
import { getEffectiveMenuPrice, parsePromotionSettings } from '../helpers/menuPromotions.js';
import { getMenuInventoryMatchFields } from '../helpers/menuInventoryMatch.js';
import { parseBottleVolumeMl } from '../helpers/drinkServing.js';
import { normalizeInventoryUnit } from '../helpers/inventoryUnits.js';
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
  if (!configurations.length) {
    return {
      values: {
        shot_inventory_item_id: null,
        shot_volume_ml: null,
        shot_price: null,
        wine_inventory_item_id: null,
        wine_glass_volume_ml: null,
        wine_glass_price: null,
      },
    };
  }
  if (!['bar', 'barman'].includes(String(body.station || '').trim().toLowerCase())) {
    return { error: 'Set Order Routing to Bar before configuring shots or wine glasses.' };
  }
  const ids = [...new Set(configurations.map(([, config]) => config.inventoryItemId))];
  const inventory = await pool.query(
    `SELECT id, item_name, unit, station, category, is_active
     FROM public.inventory_items
     WHERE id = ANY($1::int[])`,
    [ids]
  );
  const inventoryById = new Map(inventory.rows.map(item => [Number(item.id), item]));
  for (const [label, config] of configurations) {
    const item = inventoryById.get(config.inventoryItemId);
    const station = String(item?.station || '').trim().toLowerCase();
    const category = String(item?.category || '').trim().toLowerCase();
    if (!item || item.is_active !== true
      || !['bar', 'barman'].includes(station) && !['bar', 'barman'].includes(category)) {
      return { error: `The selected ${label} must be an active Bar inventory item.` };
    }
    const stockUnit = normalizeInventoryUnit(item.unit);
    const bottleVolumeMl = parseBottleVolumeMl(item);
    if (!['ml', 'L', 'btl'].includes(stockUnit)
      || stockUnit === 'btl' && (bottleVolumeMl <= 0 || config.volumeMl > bottleVolumeMl)) {
      return { error: `The selected ${label} inventory unit must be ML, L, or a bottle with its size in the item name.` };
    }
  }
  return {
    values: {
      shot_inventory_item_id: shot.config?.inventoryItemId ?? null,
      shot_volume_ml: shot.config?.volumeMl ?? null,
      shot_price: shot.config?.price ?? null,
      wine_inventory_item_id: wine.config?.inventoryItemId ?? null,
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
    `SELECT id, item_name, current_quantity, is_active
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
      resource: 'menus',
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
        const menus = await addInventoryMatchFields(result.rows);
        return menus.map(serializeMenu);
      },
    });
    res.json(response);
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
    const { name, description, price, category, station, published, website_published, website_extra_fee } = req.body;
    const bottleVolumeMl = req.body.bottle_volume_ml === '' || req.body.bottle_volume_ml == null
      ? null
      : Number(req.body.bottle_volume_ml);
    const inventoryItemId = req.body.inventory_item_id === '' || req.body.inventory_item_id == null
      ? null
      : Number(req.body.inventory_item_id);
    if (String(category).trim().toLowerCase() === 'drinks & cocktails'
      && (inventoryItemId !== null && (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0)
        || bottleVolumeMl !== null && (!Number.isFinite(bottleVolumeMl) || bottleVolumeMl <= 0))) {
      return res.status(400).json({ error: 'Bottle volume and inventory item must be valid when provided.' });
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
        wine_inventory_item_id, wine_glass_volume_ml, wine_glass_price
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
              $19, $20, $21, $22, $23, $24)
      RETURNING *, price + COALESCE(website_extra_fee, 0) AS website_price, (CASE WHEN $7 = true THEN 'live' ELSE 'draft' END) as status
    `;

    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      result = await client.query(query, [
      name, description, basePrice, category, station, imageUrl, isPublished,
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
      servingConfigurations.values.wine_glass_price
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
  const bottleVolumeMl = req.body.bottle_volume_ml === '' || req.body.bottle_volume_ml == null
    ? null
    : Number(req.body.bottle_volume_ml);
  const inventoryItemId = req.body.inventory_item_id === '' || req.body.inventory_item_id == null
    ? null
    : Number(req.body.inventory_item_id);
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
    const existingResult = await pool.query(
      'SELECT price, promotion_enabled, promotion_discount_type, promotion_discount_value, promotion_discount_percent, promotion_starts_at, promotion_ends_at FROM public.menus WHERE id = $1',
      [id]
    );
    const currentMenu = existingResult.rows[0];
    if (!currentMenu) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(404).json({ error: 'Item not found' });
    }
    if (String(category).trim().toLowerCase() === 'drinks & cocktails'
      && (inventoryItemId !== null && (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0)
        || bottleVolumeMl !== null && (!Number.isFinite(bottleVolumeMl) || bottleVolumeMl <= 0))) {
      await removeMenuImage(uploadedImageUrl);
      return res.status(400).json({ error: 'Bottle volume and inventory item must be valid when provided.' });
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
          wine_glass_price=$24, updated_at=NOW()
      WHERE id=$25
      RETURNING *, price + COALESCE(website_extra_fee, 0) AS website_price, (CASE WHEN published = true THEN 'live' ELSE 'draft' END) as status
    `;

    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      result = await client.query(query, [
      name, description, basePrice, category, station, isPublished, imageUrl,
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