import express from 'express';
import pool from '../db.js';
import requireCashier from '../middleware/cashierAuth.js';
import { readSessionToken } from '../middleware/sessionTokens.js';
import { isValidBusinessDate } from '../helpers/businessDateFormat.js';
import { getEfrisComboMappings, getEfrisMenuMappings } from '../helpers/efrisMenu.js';
import { buildSafeLegacyFullPaymentSnapshot } from '../helpers/cashierFiscalItems.js';
import { invalidateCacheGroups } from '../utils/cache.js';
import {
  buildComplimentaryPaymentItems,
  buildT109Payload,
  createEfrisService,
  EfrisError,
  expandComboFiscalItem,
  resolveFiscalizationItems,
} from '../services/efrisService.js';

const router = express.Router();
const efris = createEfrisService();
const DEFAULT_EFRIS_BUSINESS_ADDRESS = 'RUBAGA KAMPALA RUBAGA DIVISION NORTH RUBAGA DIVISION KASUBI';

async function backfillLegacyFullPaymentSnapshot(order) {
  const sourceIds = Array.isArray(order.original_order_ids)
    ? [...new Set(order.original_order_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!sourceIds.length || order.efris_payment_group_id
    || String(order.payment_method || '').trim().toLowerCase() === 'split') {
    return null;
  }

  const sourceResult = await pool.query(
    `SELECT id, total, items
     FROM public.orders
     WHERE id = ANY($1::int[])
     ORDER BY id`,
    [sourceIds],
  );
  if (sourceResult.rows.length !== sourceIds.length) return null;

  const siblingPayment = await pool.query(
    `SELECT id
     FROM public.orders
     WHERE id <> $1
       AND COALESCE(original_order_ids, '[]'::jsonb) ?| $2::text[]
     LIMIT 1`,
    [order.id, sourceIds.map(String)],
  );
  if (siblingPayment.rowCount > 0) return null;

  const sourceOrders = sourceResult.rows.map((source) => ({
    ...source,
    items: parseOrderItems(source.items),
  }));
  const itemSnapshot = buildSafeLegacyFullPaymentSnapshot({
    payment: order,
    sourceOrders,
  });
  if (!itemSnapshot) return null;

  const saved = await pool.query(
    `UPDATE public.orders
     SET items = $1::jsonb,
         efris_fiscal_items = $1::jsonb,
         updated_at = NOW()
     WHERE id = $2
       AND (efris_fiscal_items IS NULL OR efris_fiscal_items = '[]'::jsonb)
     RETURNING id`,
    [JSON.stringify(itemSnapshot), order.id],
  );
  if (saved.rowCount === 0) {
    const latest = await pool.query(
      'SELECT efris_fiscal_items FROM public.orders WHERE id = $1',
      [order.id],
    );
    const existing = parseOrderItems(latest.rows[0]?.efris_fiscal_items);
    return existing.length ? existing : null;
  }
  return itemSnapshot;
}

async function getOrderTaxDetails(order) {
  const items = parseOrderItems(order.items);
  const mappedItems = await prepareOrderMenuItems(items);
  return buildT109Payload({ ...order, items: mappedItems }, {}).taxDetails;
}

async function getFiscalReceiptMetadata(order, response = {}) {
  const seller = response.sellerDetails || {};
  const storedTaxDetails = Array.isArray(order.efris_tax_details) ? order.efris_tax_details : [];
  const taxDetails = Array.isArray(response.taxDetails) && response.taxDetails.length
    ? response.taxDetails
    : storedTaxDetails.length
      ? storedTaxDetails
      : await getOrderTaxDetails(order);
  return {
    businessTin: String(
      seller.tin || order.efris_business_tin || process.env.EFRIS_TIN || '1002130363',
    ),
    businessAddress: String(
      seller.address
        || order.efris_business_address
        || process.env.EFRIS_BUSINESS_ADDRESS
        || DEFAULT_EFRIS_BUSINESS_ADDRESS,
    ).replace(/\s+/g, ' ').trim(),
    taxDetails,
  };
}

async function storeFiscalReceiptMetadata(orderId, metadata) {
  await pool.query(
    `UPDATE public.orders
     SET efris_business_tin = COALESCE(NULLIF(efris_business_tin, ''), $1),
         efris_business_address = COALESCE(NULLIF(efris_business_address, ''), $2),
         efris_tax_details = COALESCE(efris_tax_details, $3::jsonb)
     WHERE id = $4`,
    [
      metadata.businessTin,
      metadata.businessAddress,
      JSON.stringify(metadata.taxDetails),
      orderId,
    ],
  );
}

async function storeFiscalPaymentGroup(groupId, fiscal, metadata) {
  await pool.query(
    `UPDATE public.orders
     SET efris_fdn = $1,
         efris_verification_code = $2,
         efris_qr_code = $3,
         efris_business_tin = $4,
         efris_business_address = $5,
         efris_tax_details = $6::jsonb,
         efris_status = 'fiscalized',
         efris_error = NULL,
         efris_synced_at = NOW(),
         updated_at = NOW()
     WHERE efris_payment_group_id = $7`,
    [
      fiscal.fdn,
      fiscal.verificationCode,
      fiscal.qrCode,
      metadata.businessTin,
      metadata.businessAddress,
      JSON.stringify(metadata.taxDetails),
      groupId,
    ],
  );
}

async function storeFiscalCashierPayment(queueId, fiscal, metadata) {
  await pool.query(
    `UPDATE public.cashier_queue
     SET efris_fdn = $1,
         efris_verification_code = $2,
         efris_qr_code = $3,
         efris_business_tin = $4,
         efris_business_address = $5,
         efris_tax_details = $6::jsonb,
         efris_status = 'fiscalized',
         efris_error = NULL,
         efris_synced_at = NOW(),
         updated_at = NOW()
     WHERE id = $7`,
    [
      fiscal.fdn,
      fiscal.verificationCode,
      fiscal.qrCode,
      metadata.businessTin,
      metadata.businessAddress,
      JSON.stringify(metadata.taxDetails),
      queueId,
    ],
  );
}

function parseOrderItems(items) {
  if (Array.isArray(items)) return items;
  if (typeof items !== 'string') return [];
  try {
    const parsed = JSON.parse(items);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function requireMenuSyncAdmin(req, res, next) {
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in as a Content Manager or Director to sync menu items.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
  if (session.scope !== 'restaurant' || !Number.isInteger(Number(session.id))) {
    return res.status(401).json({ error: 'A valid restaurant staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, role, is_active FROM public.staff WHERE id = $1',
      [Number(session.id)],
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (!['DIRECTOR', 'CONTENT_CREATOR', 'CONTENT MANAGER', 'CONTENT-MANAGER'].includes(String(actor.role).toUpperCase())) {
      return res.status(403).json({ error: 'Only a Content Manager or Director may sync menu items.' });
    }
    return next();
  } catch (error) {
    console.error('EFRIS menu sync authorization failed:', error.message);
    return res.status(500).json({ error: 'Could not verify staff access.' });
  }
}

function mappingNeedsSync(menu, mappings) {
  return menu.efris_synced !== true
    || String(menu.efris_goods_code || '') !== mappings.efris_goods_code
    || String(menu.efris_commodity_category_code || menu.efris_goods_category_id || '') !== mappings.efris_commodity_category_code
    || String(menu.efris_measure_unit || menu.efris_unit_of_measure || '') !== mappings.efris_measure_unit
    || String(menu.efris_tax_category || menu.efris_tax_category_code || '') !== mappings.efris_tax_category
    || String(menu.efris_goods_type_code || '') !== mappings.efris_goods_type_code
    || Number(menu.efris_tax_rate) !== mappings.efris_tax_rate;
}

async function storeMenuEfrisMappings(menuId, mappings, synced = false) {
  const result = await pool.query(
    `UPDATE public.menus
     SET efris_goods_code = $1,
         efris_commodity_category_code = $2,
         efris_goods_category_id = $2,
         efris_measure_unit = $3,
         efris_unit_of_measure = $3,
         efris_tax_category = $4,
         efris_tax_category_code = $4,
         efris_tax_rate = $5,
         efris_goods_type_code = $6,
         efris_synced = $7,
         efris_synced_at = CASE WHEN $7 THEN COALESCE(efris_synced_at, NOW()) ELSE NULL END,
         updated_at = NOW()
     WHERE id = $8
     RETURNING *`,
    [
      mappings.efris_goods_code,
      mappings.efris_commodity_category_code,
      mappings.efris_measure_unit,
      mappings.efris_tax_category,
      mappings.efris_tax_rate,
      mappings.efris_goods_type_code,
      synced,
      menuId,
    ],
  );
  if (!result.rows[0]) {
    throw new EfrisError(`Menu item ${menuId} no longer exists.`, {
      statusCode: 404,
      code: 'EFRIS_MENU_ITEM_NOT_FOUND',
    });
  }
  return result.rows[0];
}

async function syncMenuRecord(menu) {
  const mappings = getEfrisMenuMappings(menu);
  const needsSync = mappingNeedsSync(menu, mappings);
  const stored = await storeMenuEfrisMappings(menu.id, mappings, !needsSync);
  if (!needsSync) return { menu: stored, synced: true, alreadySynced: true };

  await efris.syncMenuItem({ ...stored, ...mappings, efris_synced: false });
  const marked = await pool.query(
    `UPDATE public.menus
     SET efris_synced = true, efris_synced_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [menu.id],
  );
  if (!marked.rows[0]) {
    throw new EfrisError(`Could not record EFRIS sync status for menu item ${menu.id}.`, {
      code: 'EFRIS_MENU_SYNC_STATUS_FAILED',
    });
  }
  return { menu: marked.rows[0], synced: true, alreadySynced: false };
}

async function storeComboEfrisMappings(comboId, mappings, synced = false) {
  const result = await pool.query(
    `UPDATE public.combos
     SET efris_goods_code = $1,
         efris_commodity_category_code = $2,
         efris_measure_unit = $3,
         efris_tax_category = $4,
         efris_tax_rate = $5,
         efris_goods_type_code = $6,
         efris_synced = $7,
         efris_synced_at = CASE WHEN $7 THEN COALESCE(efris_synced_at, NOW()) ELSE NULL END,
         updated_at = NOW()
     WHERE id = $8
     RETURNING *`,
    [
      mappings.efris_goods_code,
      mappings.efris_commodity_category_code,
      mappings.efris_measure_unit,
      mappings.efris_tax_category,
      mappings.efris_tax_rate,
      mappings.efris_goods_type_code,
      synced,
      comboId,
    ],
  );
  if (!result.rows[0]) {
    throw new EfrisError(`Combo ${comboId} no longer exists.`, {
      statusCode: 404,
      code: 'EFRIS_COMBO_NOT_FOUND',
    });
  }
  return result.rows[0];
}

async function syncComboRecord(combo) {
  const mappings = getEfrisComboMappings(combo);
  const needsSync = mappingNeedsSync(combo, mappings);
  const stored = await storeComboEfrisMappings(combo.id, mappings, !needsSync);
  if (!needsSync) return { combo: stored, synced: true, alreadySynced: true };

  await efris.syncMenuItem({
    ...stored,
    ...mappings,
    category: 'Combos',
    station: 'Kitchen',
    efris_synced: false,
  });
  const marked = await pool.query(
    `UPDATE public.combos
     SET efris_synced = true, efris_synced_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [combo.id],
  );
  if (!marked.rows[0]) {
    throw new EfrisError(`Could not record EFRIS sync status for combo ${combo.id}.`, {
      code: 'EFRIS_COMBO_SYNC_STATUS_FAILED',
    });
  }
  return { combo: marked.rows[0], synced: true, alreadySynced: false };
}

async function expandComboOrderItems(orderItems) {
  const combos = orderItems.filter((item) => item?.type === 'combo' || item?.combo_id != null);
  if (!combos.length) return orderItems;

  const comboIds = [...new Set(combos.map((item) => Number(item.combo_id ?? item.id)))];
  if (comboIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new EfrisError('A combo in the order has an invalid catalog ID.', {
      statusCode: 409,
      code: 'EFRIS_INVALID_COMBO_COMPONENT',
    });
  }
  const componentResult = await pool.query(
    `SELECT c.id AS combo_id, ci.menu_item_id, ci.quantity AS component_quantity, m.*
     FROM public.combos c
     JOIN public.combo_items ci ON ci.combo_id = c.id
     JOIN public.menus m ON m.id = ci.menu_item_id
     WHERE c.id = ANY($1::int[])
     ORDER BY c.id, ci.id`,
    [comboIds],
  );
  const componentsByComboId = new Map();
  for (const component of componentResult.rows) {
    const components = componentsByComboId.get(Number(component.combo_id)) || [];
    components.push({
      ...component,
      quantity: component.component_quantity,
      unit_price: component.price,
    });
    componentsByComboId.set(Number(component.combo_id), components);
  }

  const expandedItems = [];
  for (const item of orderItems) {
    if (item?.type !== 'combo' && item?.combo_id == null) {
      expandedItems.push(item);
      continue;
    }
    const comboId = Number(item.combo_id ?? item.id);
    expandedItems.push(...expandComboFiscalItem(item, componentsByComboId.get(comboId) || []));
  }
  return expandedItems;
}

async function prepareOrderMenuItems(orderItems) {
  const fiscalItems = await expandComboOrderItems(orderItems);
  const itemIds = [...new Set(fiscalItems
    .map((item) => Number(item?.menu_item_id ?? item?.id))
    .filter((id) => Number.isInteger(id) && id > 0))];
  const names = [...new Set(fiscalItems
    .map((item) => String(item?.menu_name || item?.name || '').trim().toLowerCase())
    .filter(Boolean))];
  const catalogResult = itemIds.length || names.length
    ? await pool.query(
      `SELECT * FROM public.menus
       WHERE id = ANY($1::int[]) OR LOWER(TRIM(name)) = ANY($2::text[])`,
      [itemIds, names],
    )
    : { rows: [] };
  const syncedMenus = new Map();
  const mappedItems = [];

  for (const item of fiscalItems) {
    const itemId = Number(item?.menu_item_id ?? item?.id);
    const itemName = String(item?.menu_name || item?.name || '').trim().toLowerCase();
    const menu = catalogResult.rows.find((row) => (
      Number.isInteger(itemId) && Number(row.id) === itemId
    ) || (itemName && String(row.name).trim().toLowerCase() === itemName));

    if (!menu) {
      if (!item?.efris_goods_code) {
        throw new EfrisError(`Menu item "${item?.name || item?.menu_name || 'Unknown'}" is no longer in the menu catalog and has no EFRIS goods code.`, {
          statusCode: 400,
          code: 'EFRIS_MENU_MAPPING_REQUIRED',
        });
      }
      const mappings = getEfrisMenuMappings({
        ...item,
        id: itemId,
        name: item.name || item.menu_name,
        price: item.unitPrice ?? item.price ?? item.unit_price,
      });
      if (item.efris_synced !== true) {
        await efris.syncMenuItem({ ...item, ...mappings, name: item.name || item.menu_name, price: item.unitPrice ?? item.price });
      }
      mappedItems.push({ ...item, ...mappings, efris_synced: true });
      continue;
    }

    if (!syncedMenus.has(menu.id)) {
      syncedMenus.set(menu.id, await syncMenuRecord(menu));
    }
    const synced = syncedMenus.get(menu.id);
    mappedItems.push({
      ...item,
      efris_synced: true,
      ...getEfrisMenuMappings(synced.menu),
    });
  }
  return mappedItems;
}

function parseCashierQueueItem(item) {
  if (typeof item === 'string') {
    try {
      item = JSON.parse(item);
    } catch {
      throw new EfrisError('Complimentary cashier payment contains invalid item data.', {
        statusCode: 409,
        code: 'EFRIS_INVALID_ORDER',
      });
    }
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new EfrisError('Complimentary cashier payment has no fiscal item.', {
      statusCode: 409,
      code: 'EFRIS_INVALID_ORDER',
    });
  }
  return item;
}

function parsePaymentDetails(details, queue) {
  if (Array.isArray(details) && details.length > 0) return details;
  if (typeof details === 'string') {
    try {
      const parsed = JSON.parse(details);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      throw new EfrisError('Complimentary cashier payment contains invalid tender details.', {
        statusCode: 409,
        code: 'EFRIS_INVALID_PAYMENT_LINES',
      });
    }
  }
  return [{ method: queue.method, amount: Number(queue.amount) }];
}

function fiscalizedQueuePayment(queue, { alreadySynced = true } = {}) {
  return {
    fdn: queue.efris_fdn,
    verificationCode: queue.efris_verification_code,
    qrCode: queue.efris_qr_code,
    businessTin: queue.efris_business_tin,
    businessAddress: queue.efris_business_address,
    taxDetails: Array.isArray(queue.efris_tax_details) ? queue.efris_tax_details : [],
    alreadySynced,
  };
}

export async function fiscalizeComplimentaryCashierPayment(queueId) {
  if (!efris.isEnabled()) {
    throw new EfrisError('EFRIS integration is disabled.', { statusCode: 503, code: 'EFRIS_DISABLED' });
  }
  const result = await pool.query(
    `SELECT * FROM public.cashier_queue WHERE id = $1`,
    [queueId],
  );
  const queue = result.rows[0];
  if (!queue) throw new EfrisError('Cashier payment not found.', { statusCode: 404, code: 'CASHIER_PAYMENT_NOT_FOUND' });
  if (queue.efris_status === 'fiscalized' && queue.efris_fdn) {
    return fiscalizedQueuePayment(queue);
  }
  if (queue.status !== 'Confirmed' || queue.is_item !== true || Number(queue.amount) <= 0) {
    throw new EfrisError('Only confirmed complimentary item payments can be fiscalized.', {
      statusCode: 409,
      code: 'EFRIS_INVALID_CASHIER_PAYMENT',
    });
  }

  const item = parseCashierQueueItem(queue.item);
  const amount = Number(queue.amount);
  const fiscalItems = buildComplimentaryPaymentItems(item, queue.method, amount);
  const paymentLines = parsePaymentDetails(queue.payment_details, queue);
  const paymentTotal = paymentLines.reduce((total, payment) => total + Number(payment.amount || 0), 0);
  if (!Number.isFinite(paymentTotal) || Math.abs(paymentTotal - amount) > 0.01) {
    throw new EfrisError('Complimentary cashier tenders do not match the confirmed payment amount.', {
      statusCode: 409,
      code: 'EFRIS_PAYMENT_TOTAL_MISMATCH',
    });
  }

  const claim = await pool.query(
    `UPDATE public.cashier_queue
     SET efris_status = 'pending', efris_error = NULL, updated_at = NOW()
     WHERE id = $1
       AND status = 'Confirmed'
       AND efris_status IS DISTINCT FROM 'fiscalized'
       AND (
         efris_status IS DISTINCT FROM 'pending'
         OR COALESCE(updated_at, created_at, NOW()) < NOW() - INTERVAL '5 minutes'
       )
     RETURNING id`,
    [queueId],
  );
  if (claim.rowCount === 0) {
    const latest = await pool.query(
      `SELECT * FROM public.cashier_queue WHERE id = $1`,
      [queueId],
    );
    const current = latest.rows[0];
    if (current?.efris_status === 'fiscalized' && current.efris_fdn) {
      return fiscalizedQueuePayment(current);
    }
    throw new EfrisError('EFRIS fiscalization is already in progress for this cashier payment.', {
      statusCode: 409,
      code: 'EFRIS_ALREADY_IN_PROGRESS',
    });
  }

  try {
    const items = await prepareOrderMenuItems(fiscalItems);
    const fiscalOrder = {
      id: `COMP-PAY-${queue.id}`,
      staff_id: queue.confirmed_by_staff_id || queue.staff_id,
      staff_name: queue.confirmed_by || 'Kurax Cashier',
      payment_method: queue.method,
      total: amount,
      items,
      efris_payment_lines: paymentLines,
    };
    const fiscal = await efris.fiscalizeOrder(fiscalOrder);
    const metadata = await getFiscalReceiptMetadata(fiscalOrder, fiscal.response);
    await storeFiscalCashierPayment(queue.id, fiscal, metadata);
    return { ...fiscal, ...metadata, alreadySynced: false };
  } catch (error) {
    await pool.query(
      `UPDATE public.cashier_queue
       SET efris_status = 'failed', efris_error = $1, updated_at = NOW()
       WHERE id = $2`,
      [error.message || 'EFRIS fiscalization failed', queueId],
    ).catch((databaseError) => {
      console.error(`Could not record EFRIS failure for cashier payment ${queueId}:`, databaseError.message);
    });
    throw error;
  }
}

export async function fiscalizePaidOrder(orderId) {
  if (!efris.isEnabled()) {
    throw new EfrisError('EFRIS integration is disabled.', { statusCode: 503, code: 'EFRIS_DISABLED' });
  }

  const result = await pool.query(
    `SELECT * FROM public.orders WHERE id = $1`,
    [orderId],
  );
  const order = result.rows[0];
  if (!order) throw new EfrisError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  if (order.is_paid !== true && order.status !== 'Paid') {
    throw new EfrisError('Only fully paid orders can be fiscalized.', {
      statusCode: 409,
      code: 'ORDER_NOT_PAID',
    });
  }
  const paymentGroupId = order.efris_payment_group_id || null;
  const paymentGroupResult = paymentGroupId
    ? await pool.query(
      `SELECT id, payment_method, total, efris_status, efris_fdn,
              efris_verification_code, efris_qr_code, efris_business_tin,
              efris_business_address, efris_tax_details, efris_fiscal_items,
              efris_payment_lines
       FROM public.orders
       WHERE efris_payment_group_id = $1
       ORDER BY id`,
      [paymentGroupId],
    )
    : { rows: [] };
  const fiscalizedPayment = paymentGroupResult.rows.find((row) => (
    row.efris_status === 'fiscalized' && row.efris_fdn
  ));
  if (fiscalizedPayment && paymentGroupId) {
    const receiptMetadata = await getFiscalReceiptMetadata({
      ...order,
      ...fiscalizedPayment,
      items: fiscalizedPayment.efris_fiscal_items || order.items,
    });
    await storeFiscalPaymentGroup(paymentGroupId, {
      fdn: fiscalizedPayment.efris_fdn,
      verificationCode: fiscalizedPayment.efris_verification_code,
      qrCode: fiscalizedPayment.efris_qr_code,
    }, receiptMetadata);
    return {
      fdn: fiscalizedPayment.efris_fdn,
      verificationCode: fiscalizedPayment.efris_verification_code,
      qrCode: fiscalizedPayment.efris_qr_code,
      ...receiptMetadata,
      alreadySynced: true,
    };
  }
  if (order.efris_status === 'fiscalized' && order.efris_fdn) {
    const receiptMetadata = await getFiscalReceiptMetadata(order);
    await storeFiscalReceiptMetadata(orderId, receiptMetadata);
    return {
      fdn: order.efris_fdn,
      verificationCode: order.efris_verification_code,
      qrCode: order.efris_qr_code,
      ...receiptMetadata,
      alreadySynced: true,
    };
  }

  

  const claim = paymentGroupId
    ? await pool.query(
      `UPDATE public.orders
       SET efris_status = 'pending', efris_error = NULL, updated_at = NOW()
       WHERE efris_payment_group_id = $1
         AND efris_status IS DISTINCT FROM 'fiscalized'
         AND (
           efris_status IS DISTINCT FROM 'pending'
           OR updated_at < NOW() - INTERVAL '5 minutes'
         )
       RETURNING id`,
      [paymentGroupId],
    )
    : await pool.query(
      `UPDATE public.orders
       SET efris_status = 'pending', efris_error = NULL, updated_at = NOW()
       WHERE id = $1
         AND efris_status IS DISTINCT FROM 'fiscalized'
         AND (
           efris_status IS DISTINCT FROM 'pending'
           OR updated_at < NOW() - INTERVAL '5 minutes'
         )
       RETURNING id`,
      [orderId],
    );
  if (claim.rowCount === 0) {
    const latest = paymentGroupId
      ? await pool.query(
        `SELECT efris_fdn, efris_verification_code, efris_qr_code,
                efris_business_tin, efris_business_address, efris_tax_details,
                efris_fiscal_items, efris_status
         FROM public.orders WHERE efris_payment_group_id = $1 ORDER BY id`,
        [paymentGroupId],
      )
      : await pool.query(
        `SELECT efris_fdn, efris_verification_code, efris_qr_code,
                efris_business_tin, efris_business_address, efris_tax_details,
                efris_status
         FROM public.orders WHERE id = $1`,
        [orderId],
      );
    const latestFiscalized = latest.rows.find((row) => row.efris_status === 'fiscalized' && row.efris_fdn);
    if (latestFiscalized) {
      const receiptMetadata = await getFiscalReceiptMetadata({
        ...order,
        ...latestFiscalized,
        items: latestFiscalized.efris_fiscal_items || order.items,
      });
      if (paymentGroupId) {
        await storeFiscalPaymentGroup(paymentGroupId, {
          fdn: latestFiscalized.efris_fdn,
          verificationCode: latestFiscalized.efris_verification_code,
          qrCode: latestFiscalized.efris_qr_code,
        }, receiptMetadata);
      } else {
        await storeFiscalReceiptMetadata(orderId, receiptMetadata);
      }
      return {
        fdn: latestFiscalized.efris_fdn,
        verificationCode: latestFiscalized.efris_verification_code,
        qrCode: latestFiscalized.efris_qr_code,
        ...receiptMetadata,
        alreadySynced: true,
      };
    }
    throw new EfrisError('EFRIS fiscalization is already in progress for this order.', {
      statusCode: 409,
      code: 'EFRIS_ALREADY_IN_PROGRESS',
    });
  }
  try {
    let storedFiscalItems = paymentGroupResult.rows.find((row) => (
      Array.isArray(row.efris_fiscal_items) && row.efris_fiscal_items.length > 0
    ))?.efris_fiscal_items;
    const hasPaymentItemSnapshot = [
      storedFiscalItems,
      order.efris_fiscal_items,
      order.items,
    ].some((items) => Array.isArray(items) && items.length > 0);
    if (!paymentGroupId && !hasPaymentItemSnapshot) {
      storedFiscalItems = await backfillLegacyFullPaymentSnapshot(order);
    }
    const orderItems = parseOrderItems(resolveFiscalizationItems(order, storedFiscalItems));
    const items = await prepareOrderMenuItems(orderItems);
    const storedPaymentLines = paymentGroupResult.rows.find((row) => (
      Array.isArray(row.efris_payment_lines) && row.efris_payment_lines.length > 0
    ))?.efris_payment_lines;
    let efrisPaymentLines = paymentGroupId
      ? storedPaymentLines || paymentGroupResult.rows.map((row) => ({
        method: row.payment_method,
        amount: Number(row.total),
      }))
      : undefined;
    if (!paymentGroupId
      && String(order.payment_method || '').trim().toLowerCase() === 'split'
      && order.public_order_ref) {
      const publicPaymentResult = await pool.query(
        `SELECT payment_details
         FROM public.cashier_queue
         WHERE public_order_ref = $1 AND status = 'Confirmed'`,
        [order.public_order_ref],
      );
      let paymentDetails = publicPaymentResult.rows[0]?.payment_details;
      if (typeof paymentDetails === 'string') {
        try {
          paymentDetails = JSON.parse(paymentDetails);
        } catch {
          throw new EfrisError('Website order split tender details are invalid.', {
            statusCode: 409,
            code: 'EFRIS_INVALID_PAYMENT_LINES',
          });
        }
      }
      if (!Array.isArray(paymentDetails) || paymentDetails.length < 2) {
        throw new EfrisError('Website order split tender details are unavailable.', {
          statusCode: 409,
          code: 'EFRIS_INVALID_PAYMENT_LINES',
        });
      }
      efrisPaymentLines = paymentDetails.map((payment) => ({
        method: payment.method,
        amount: Number(payment.amount),
      }));
    }
    const fiscal = await efris.fiscalizeOrder({
      ...order,
      items,
      efris_payment_lines: efrisPaymentLines,
    });
    const receiptMetadata = await getFiscalReceiptMetadata(order, fiscal.response);
    if (paymentGroupId) {
      await storeFiscalPaymentGroup(paymentGroupId, fiscal, receiptMetadata);
    } else {
      await pool.query(
        `UPDATE public.orders
         SET efris_fdn = $1,
             efris_verification_code = $2,
             efris_qr_code = $3,
             efris_business_tin = $4,
             efris_business_address = $5,
             efris_tax_details = $6::jsonb,
             items = $7::jsonb,
             efris_status = 'fiscalized',
             efris_error = NULL,
             efris_synced_at = NOW(),
             updated_at = NOW()
         WHERE id = $8`,
        [
          fiscal.fdn,
          fiscal.verificationCode,
          fiscal.qrCode,
          receiptMetadata.businessTin,
          receiptMetadata.businessAddress,
          JSON.stringify(receiptMetadata.taxDetails),
          JSON.stringify(items),
          orderId,
        ],
      );
    }
    return { ...fiscal, ...receiptMetadata, alreadySynced: false };
  } catch (error) {
    const failureUpdate = paymentGroupId
      ? pool.query(
        `UPDATE public.orders
         SET efris_status = 'failed',
             efris_error = $1,
             updated_at = NOW()
         WHERE efris_payment_group_id = $2`,
        [error.message || 'EFRIS fiscalization failed', paymentGroupId],
      )
      : pool.query(
        `UPDATE public.orders
         SET efris_status = 'failed',
             efris_error = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [error.message || 'EFRIS fiscalization failed', orderId],
      );
    await failureUpdate.catch((databaseError) => {
      console.error(`Could not record EFRIS failure for order ${orderId}:`, databaseError.message);
    });
    throw error;
  }
}

router.post('/sync-menu', requireMenuSyncAdmin, async (_req, res) => {
  if (!efris.isEnabled()) {
    return res.status(503).json({
      ok: false,
      environment: 'test',
      error: 'EFRIS integration is disabled.',
      code: 'EFRIS_DISABLED',
    });
  }

  try {
    const result = await pool.query(
      `SELECT *
       FROM public.menus
       WHERE is_active IS TRUE
         AND LOWER(TRIM(COALESCE(category, ''))) <> 'shisha'
         AND LOWER(TRIM(COALESCE(station, ''))) <> 'shisha'
       ORDER BY id`,
    );
    const results = [];
    for (const menu of result.rows) {
      try {
        const sync = await syncMenuRecord(menu);
        results.push({
          menuId: menu.id,
          name: menu.name,
          goodsCode: sync.menu.efris_goods_code,
          goodsTypeCode: sync.menu.efris_goods_type_code,
          measureUnit: sync.menu.efris_measure_unit,
          synced: true,
          alreadySynced: sync.alreadySynced,
        });
      } catch (error) {
        console.error(`EFRIS menu sync failed for ${menu.name} (${menu.id}):`, error.message);
        results.push({
          menuId: menu.id,
          name: menu.name,
          goodsCode: menu.efris_goods_code || null,
          synced: false,
          error: error.message,
          code: error.code || 'EFRIS_MENU_SYNC_FAILED',
        });
      }
    }
    await invalidateCacheGroups(['menus', 'public-menus', 'menu-list']);
    const failed = results.filter((item) => !item.synced).length;
    return res.status(failed ? 207 : 200).json({
      ok: failed === 0,
      environment: 'test',
      total: results.length,
      synced: results.length - failed,
      failed,
      results,
    });
  } catch (error) {
    console.error('EFRIS menu sync failed:', error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      environment: 'test',
      error: error.message,
      code: error.code || 'EFRIS_MENU_SYNC_FAILED',
    });
  }
});

router.post('/sync-combos', requireMenuSyncAdmin, async (_req, res) => {
  if (!efris.isEnabled()) {
    return res.status(503).json({
      ok: false,
      environment: 'test',
      error: 'EFRIS integration is disabled.',
      code: 'EFRIS_DISABLED',
    });
  }

  try {
    const result = await pool.query(
      `SELECT *
       FROM public.combos
       WHERE is_available IS TRUE
       ORDER BY id`,
    );
    const results = [];
    for (const combo of result.rows) {
      try {
        const sync = await syncComboRecord(combo);
        results.push({
          comboId: combo.id,
          name: combo.name,
          goodsCode: sync.combo.efris_goods_code,
          goodsTypeCode: sync.combo.efris_goods_type_code,
          measureUnit: sync.combo.efris_measure_unit,
          synced: true,
          alreadySynced: sync.alreadySynced,
        });
      } catch (error) {
        console.error(`EFRIS combo sync failed for ${combo.name} (${combo.id}):`, error.message);
        results.push({
          comboId: combo.id,
          name: combo.name,
          goodsCode: combo.efris_goods_code || null,
          synced: false,
          error: error.message,
          code: error.code || 'EFRIS_COMBO_SYNC_FAILED',
        });
      }
    }
    const failed = results.filter((item) => !item.synced).length;
    return res.status(failed ? 207 : 200).json({
      ok: failed === 0,
      environment: 'test',
      total: results.length,
      synced: results.length - failed,
      failed,
      results,
    });
  } catch (error) {
    console.error('EFRIS combo sync failed:', error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      environment: 'test',
      error: error.message,
      code: error.code || 'EFRIS_COMBO_SYNC_FAILED',
    });
  }
});

router.post('/stock-in/:menuId', requireMenuSyncAdmin, async (req, res) => {
  const menuId = Number(req.params.menuId);
  if (!Number.isInteger(menuId) || menuId <= 0) {
    return res.status(400).json({ ok: false, error: 'A valid menu item is required.' });
  }
  if (!efris.isEnabled()) {
    return res.status(503).json({
      ok: false,
      environment: 'test',
      error: 'EFRIS integration is disabled.',
      code: 'EFRIS_DISABLED',
    });
  }

  const quantity = Number(req.body?.quantity);
  const unitPrice = Number(req.body?.unitPrice);
  const stockInDate = req.body?.stockInDate;
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
    return res.status(400).json({
      ok: false,
      error: 'Enter a positive stock quantity and actual unit cost.',
      code: 'EFRIS_INVALID_STOCK_IN',
    });
  }
  if (stockInDate && !isValidBusinessDate(stockInDate)) {
    return res.status(400).json({
      ok: false,
      error: 'Stock-in date must be a valid date in YYYY-MM-DD format.',
      code: 'EFRIS_INVALID_STOCK_IN',
    });
  }

  try {
    const result = await pool.query(
      `SELECT *
       FROM public.menus
       WHERE id = $1 AND is_active IS TRUE`,
      [menuId],
    );
    const menu = result.rows[0];
    if (!menu) {
      return res.status(404).json({ ok: false, error: 'Active menu item not found.' });
    }

    const mappings = getEfrisMenuMappings(menu);
    if (mappings.efris_goods_type_code !== '101') {
      return res.status(400).json({
        ok: false,
        error: `${menu.name} is mapped as a hospitality service and does not use EFRIS goods stock.`,
        code: 'EFRIS_STOCK_IN_NOT_REQUIRED',
      });
    }
    if (menu.efris_synced !== true || mappingNeedsSync(menu, mappings)) {
      return res.status(409).json({
        ok: false,
        error: 'Sync this menu item with EFRIS before adding stock.',
        code: 'EFRIS_MENU_SYNC_REQUIRED',
      });
    }

    const stockIn = await efris.stockInGoods({
      goodsCode: mappings.efris_goods_code,
      measureUnit: mappings.efris_measure_unit,
      goodsTypeCode: mappings.efris_goods_type_code,
      quantity,
      unitPrice,
      stockInDate,
      remarks: String(req.body?.remarks || '').trim() || `Opening stock for ${menu.name}`,
    });
    return res.json({
      ok: true,
      menuId,
      name: menu.name,
      stockedIn: stockIn.stockedIn,
      goodsCode: stockIn.goodsCode,
      quantity: stockIn.quantity,
      unitPrice: stockIn.unitPrice,
    });
  } catch (error) {
    console.error(`EFRIS stock-in failed for menu ${menuId}:`, error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      error: error.message,
      code: error.code || 'EFRIS_STOCK_IN_FAILED',
    });
  }
});

router.get('/health', async (req, res) => {
  if (!efris.isEnabled()) {
    return res.status(503).json({
      ok: false,
      enabled: false,
      environment: 'test',
      error: 'EFRIS integration is disabled.',
    });
  }
  try {
    const health = await efris.getServerTime();
    return res.json({ ok: true, enabled: true, environment: 'test', ...health });
  } catch (error) {
    console.error('EFRIS health check failed:', error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      enabled: true,
      environment: 'test',
      error: error.message,
      code: error.code,
    });
  }
});

router.post('/fiscalize-complimentary/:queueId', requireCashier, async (req, res) => {
  const queueId = Number(req.params.queueId);
  if (!Number.isInteger(queueId) || queueId <= 0) {
    return res.status(400).json({ ok: false, error: 'A valid cashier payment ID is required.' });
  }
  try {
    const fiscal = await fiscalizeComplimentaryCashierPayment(queueId);
    return res.json({
      ok: true,
      queueId,
      fdn: fiscal.fdn,
      verificationCode: fiscal.verificationCode,
      qrCode: fiscal.qrCode,
      businessTin: fiscal.businessTin,
      businessAddress: fiscal.businessAddress,
      taxDetails: fiscal.taxDetails,
      alreadySynced: fiscal.alreadySynced,
    });
  } catch (error) {
    console.error(`EFRIS complimentary payment fiscalization failed for queue ${queueId}:`, error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      queueId,
      error: error.message,
      code: error.code,
    });
  }
});

router.post('/fiscalize/:orderId', requireCashier, async (req, res) => {
  try {
    const fiscal = await fiscalizePaidOrder(req.params.orderId);
    return res.json({
      ok: true,
      orderId: Number(req.params.orderId),
      fdn: fiscal.fdn,
      verificationCode: fiscal.verificationCode,
      qrCode: fiscal.qrCode,
      businessTin: fiscal.businessTin,
      businessAddress: fiscal.businessAddress,
      taxDetails: fiscal.taxDetails,
      alreadySynced: fiscal.alreadySynced,
    });
  } catch (error) {
    console.error(`EFRIS fiscalization failed for order ${req.params.orderId}:`, error.message);
    return res.status(error.statusCode || 502).json({
      ok: false,
      orderId: Number(req.params.orderId),
      error: error.message,
      code: error.code,
    });
  }
});

export default router;
