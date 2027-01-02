import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import pool from '../db.js';
import {
  buildOpeningInventoryCorrectionJournalLines,
  buildInventoryPurchaseValueAdjustmentJournalLines,
  buildInventoryValueAdjustmentJournalLines,
  createJournalEntry,
  listAccounts,
  reverseJournalEntry,
} from '../helpers/accounting.js';
import { shishaInventoryFilterSql } from '../helpers/inventoryFilters.js';
import { excludeReversedPurchaseActivity } from '../helpers/inventoryActivity.js';
import { itemAssignedToStation } from '../helpers/inventoryStations.js';
import { readSessionToken } from '../middleware/sessionTokens.js';
import { consumeSoldOrderItems } from '../helpers/recipeConsumption.js';
import { getReversedPurchaseStockCorrectionBlocker } from '../helpers/reversedPurchaseStock.js';
import { getInventoryPurchaseEditBlocker } from '../helpers/inventoryPurchaseEdit.js';
import {
  applyOpeningInventoryLineToStock,
  assertOpeningInventoryCanPost,
  assertOpeningInventoryItemsNotPosted,
  buildOpeningInventoryJournalLines,
  normalizeOpeningInventoryInput,
} from '../helpers/openingInventory.js';
import {
  configuredPurchaseConversionFactor,
  inventoryUnitConversionFactor,
  isInventoryPurchaseUnitForStock,
  isInventoryUnitForStation,
  normalizeInventoryStation,
  normalizeInventoryUnit,
  UnitConversionError,
} from '../helpers/inventoryUnits.js';
import { authorizationContext, buildCacheKey, cacheSuccessfulResponse, getOrLoad, invalidateCacheGroups } from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';
import {
  assertPurchaseAccountingPeriodOpen,
  lockAndGetPurchaseDayClosure,
  normalizePurchaseLateEntry,
  normalizePurchaseTransactionDate,
  recordPurchaseLateEntryAudit,
} from '../helpers/purchasePosting.js';

const router = express.Router();

const ROLE_STATIONS = {
  KITCHEN_HOD: 'KITCHEN',
  BAR_HOD: 'BAR',
  BARISTA_HOD: 'BARISTA',
};
const RECIPE_VIEW_ROLES = new Set([
  ...Object.keys(ROLE_STATIONS),
  'ACCOUNTANT',
  'DIRECTOR',
  'MANAGER',
  'SUPERVISOR',
]);

async function invalidateInventoryCaches(additionalGroups = []) {
  await invalidateCacheGroups([
    'inventory-dashboard',
    'inventory-stock',
    'inventory-reports',
    'inventory-costing',
    'menu-list',
    'menus',
    'accounting-reports',
    'historical-summary',
    'monthly-profit',
    ...additionalGroups,
  ]);
}

async function enqueueInventoryInvalidation(client, source, identifier = '') {
  await enqueueCacheInvalidation({
    queryable: client,
    groups: [
      'inventory-dashboard',
      'inventory-stock',
      'inventory-reports',
      'inventory-costing',
      'menu-list',
      'menus',
      'accounting-reports',
      'historical-summary',
      'monthly-profit',
      'accountant-today',
    ],
    payload: { source, identifier: String(identifier) },
    eventKey: `inventory-${source}:${identifier || randomUUID()}`,
  });
}

async function authenticateAccountant(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in as an accountant to manage inventory items.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
  if (session.scope !== 'restaurant' || !session.id) {
    return res.status(401).json({ error: 'A valid staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (actor.role !== 'ACCOUNTANT') {
      return res.status(403).json({ error: 'Only an accountant can edit or delete inventory items.' });
    }
    req.inventoryActor = actor;
    return next();
  } catch (error) {
    console.error('Inventory item authentication error:', error.message);
    return res.status(500).json({ error: 'Could not verify accountant access.' });
  }
}

async function authenticatePurchaseActor(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in to record an inventory purchase.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
  if (session.scope !== 'restaurant' || !session.id) {
    return res.status(401).json({ error: 'A valid staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (!['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(actor.role)) {
      return res.status(403).json({ error: 'Only accounting staff can record inventory purchases.' });
    }
    req.inventoryActor = {
      id: Number(actor.id),
      name: String(actor.name || actor.role),
      role: actor.role,
    };
    return next();
  } catch (error) {
    console.error('Inventory purchase authentication error:', error.message);
    return res.status(500).json({ error: 'Could not verify accounting access.' });
  }
}

async function authenticateOpeningInventoryActor(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in to access opening inventory.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
  if (session.scope !== 'restaurant' || !session.id) {
    return res.status(401).json({ error: 'A valid staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (!['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(actor.role)) {
      return res.status(403).json({ error: 'Only an accountant, manager, or director can access opening inventory.' });
    }
    req.inventoryActor = actor;
    return next();
  } catch (error) {
    console.error('Opening inventory authentication error:', error.message);
    return res.status(500).json({ error: 'Could not verify opening inventory access.' });
  }
}

function normalizeStation(value) {
  const station = String(value || '').trim().toUpperCase();
  if (station === 'KITCHEN' || station === 'CHEF') return 'KITCHEN';
  if (station === 'BAR' || station === 'BARMAN') return 'BAR';
  if (station === 'BARISTA') return 'BARISTA';
  return '';
}

async function authenticateRecipeUser(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  if (!token) return res.status(401).json({ error: 'Sign in to access recipes.' });

  try {
    const session = readSessionToken(token);
    if (session.scope !== 'restaurant' || !session.id) {
      return res.status(401).json({ error: 'Invalid staff session.' });
    }
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (!RECIPE_VIEW_ROLES.has(actor.role)) {
      return res.status(403).json({ error: 'This account cannot access recipes.' });
    }
    req.inventoryActor = actor;
    return next();
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
}

function canManageStation(req, station) {
  const normalized = normalizeStation(station);
  const authorizedStation = ROLE_STATIONS[req.inventoryActor?.role];
  return Boolean(normalized && authorizedStation === normalized);
}

async function activateRecipeVersion(client, recipe, updatedBy) {
  await client.query(
    `UPDATE public.inventory_recipes
     SET status = 'INACTIVE', updated_at = NOW(), updated_by = $5
     WHERE id <> $1
       AND status = 'ACTIVE'
       AND UPPER(station) IN ($4, CASE WHEN $4 = 'BAR' THEN 'BARMAN' ELSE $4 END)
       AND (
         menu_item_id = $2
         OR (menu_item_id IS NULL AND LOWER(menu_name) = LOWER($3))
       )`,
    [recipe.id, recipe.menu_item_id, recipe.menu_name, normalizeStation(recipe.station), updatedBy]
  );
  const result = await client.query(
    `UPDATE public.inventory_recipes
     SET status = 'ACTIVE', updated_at = NOW(), updated_by = $2
     WHERE id = $1
     RETURNING *`,
    [recipe.id, updatedBy]
  );
  return result.rows[0];
}

function requestedRecipeStation(req, value, res) {
  const requested = normalizeStation(value);
  const authorizedStation = ROLE_STATIONS[req.inventoryActor?.role];
  const wantsAllStations = String(value || '').trim().toUpperCase() === 'ALL';
  if (wantsAllStations && authorizedStation) {
    res.status(403).json({ error: 'You can only access recipes for your assigned department.' });
    return null;
  }
  if (wantsAllStations) return 'ALL';
  if (authorizedStation && requested && authorizedStation !== requested) {
    res.status(403).json({ error: 'You can only access recipes for your assigned department.' });
    return null;
  }
  if (value && !requested) {
    res.status(400).json({ error: 'A valid recipe department is required.' });
    return null;
  }
  return authorizedStation || requested;
}

router.use(['/recipes', '/consumption', '/waste', '/reports'], authenticateRecipeUser);

function normalizeUnit(unit) {
  return normalizeInventoryUnit(unit) || 'kg';
}

function isValidDecimal(value, allowZero = false, maxScale = 3) {
  const text = String(value ?? '').trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return false;
  if ((text.split('.')[1] || '').length > maxScale) return false;
  const number = Number(text);
  return Number.isFinite(number) && (allowZero ? number >= 0 : number > 0);
}

function money(value) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function currentBusinessDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
}

function stockStatus(item) {
  if (Number(item.current_quantity || 0) <= 0) return 'OUT OF STOCK';
  if (Number(item.minimum_stock_level || 0) >= 0 && Number(item.current_quantity || 0) <= Number(item.minimum_stock_level || 0)) return 'LOW STOCK';
  return 'IN STOCK';
}

async function postInventoryValueAdjustment(client, { amount, reference, description, actor, businessDate = currentBusinessDate() }) {
  const value = Number(Math.abs(amount).toFixed(2));
  if (value === 0) return;

  await createJournalEntry({
    entryDate: businessDate,
    description,
    sourceTransaction: reference,
    postedBy: actor,
    reference,
    queryable: client,
    lines: buildInventoryValueAdjustmentJournalLines(amount),
  });
}

async function reclassifyLegacyInventoryPurchaseValueEdits(client, {
  itemId,
  itemName,
  paymentMethod,
  actor,
  actorStaffId,
  businessDate,
}) {
  const candidates = await client.query(
    `SELECT entry.id, entry.reference,
            COALESCE(SUM(inventory_line.debit - inventory_line.credit), 0) AS value_change
     FROM public.journal_entries entry
     JOIN public.general_ledger inventory_line
       ON inventory_line.journal_entry_id = entry.id AND inventory_line.account_code = '1201'
     JOIN public.accounting_audit_log audit
       ON audit.entity_type = 'inventory_item'
      AND audit.entity_id::text = $1::text
      AND audit.action = 'updated'
      AND audit.details->>'reference' = entry.source_transaction
     WHERE entry.source_transaction LIKE $2
       AND entry.system_type = 'MAIN'
       AND entry.status = 'Posted'
       AND entry.reversal_of IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.journal_entries reversal
         WHERE reversal.reversal_of = entry.id
       )
       AND COALESCE((audit.details->>'opening_balance_correction')::boolean, false) = false
       AND (
         COALESCE(NULLIF(audit.details->'after'->>'current_quantity', '')::numeric, 0)
           > COALESCE(NULLIF(audit.details->'before'->>'current_quantity', '')::numeric, 0)
         OR COALESCE(NULLIF(audit.details->'after'->>'unit_cost', '')::numeric, 0)
           <> COALESCE(NULLIF(audit.details->'before'->>'unit_cost', '')::numeric, 0)
       )
       AND EXISTS (
         SELECT 1 FROM public.general_ledger cogs_line
         WHERE cogs_line.journal_entry_id = entry.id AND cogs_line.account_code = '5010'
       )
     GROUP BY entry.id, entry.reference
     HAVING ABS(SUM(inventory_line.debit - inventory_line.credit)) > 0.005
     ORDER BY entry.id`,
    [itemId, `INV-EDIT-${itemId}-%`]
  );

  for (const candidate of candidates.rows) {
    const valueChange = Number(candidate.value_change);
    const reversal = await reverseJournalEntry({
      journalEntryId: candidate.id,
      reversalDate: businessDate,
      reason: `Reclassifying inventory purchase value correction for ${itemName}`,
      actor,
      actorStaffId,
      queryable: client,
    });
    const reference = `INV-EDIT-${itemId}-PAYMENT-RECLASS-${candidate.id}-${Date.now()}`;
    await createJournalEntry({
      entryDate: reversal.effectiveDate,
      description: `Reclassified inventory purchase value correction for ${itemName}`,
      sourceTransaction: reference,
      postedBy: actor,
      postedByStaffId: actorStaffId,
      reference,
      queryable: client,
      lines: buildInventoryPurchaseValueAdjustmentJournalLines(valueChange, paymentMethod),
    });
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('inventory_item', $1, 'payment_channel_reclassified', $2, $3)`,
      [itemId, actor, JSON.stringify({
        original_journal_id: candidate.id,
        original_reference: candidate.reference,
        replacement_reference: reference,
        payment_method: paymentMethod,
        value_change: valueChange,
        business_date: reversal.effectiveDate,
      })]
    );
  }

  return candidates.rowCount || 0;
}

async function findOpeningInventoryCorrectionContext(client, itemId) {
  const result = await client.query(
    `SELECT batch.id AS batch_id, batch.equity_account_code,
            equity.name AS equity_account_name
     FROM public.opening_inventory_lines line
     JOIN public.opening_inventory_batches batch
       ON batch.id = line.batch_id AND batch.status = 'Posted'
     JOIN public.chart_of_accounts equity
       ON equity.code = batch.equity_account_code
       AND equity.category = 'Equity' AND equity.is_active = true
     WHERE line.item_id = $1 AND line.posted_at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.inventory_transactions activity
         WHERE activity.item_id = line.item_id
           AND activity.transaction_type <> 'OPENING_STOCK'
           AND COALESCE(activity.notes, '') <> 'Accountant inventory edit'
       )
     ORDER BY batch.posted_at, batch.id
     LIMIT 1
     FOR SHARE OF batch, equity`,
    [itemId]
  );
  return result.rows[0] || null;
}

async function postOpeningInventoryValueCorrection(client, {
  amount,
  reference,
  description,
  actor,
  businessDate,
  itemId,
  openingContext,
}) {
  const equityAccount = {
    code: openingContext.equity_account_code,
    name: openingContext.equity_account_name,
  };
  await createJournalEntry({
    entryDate: businessDate,
    description,
    sourceTransaction: `OPENING-INVENTORY-CORRECTION:${openingContext.batch_id}:${itemId}:${reference}`,
    postedBy: actor,
    reference,
    queryable: client,
    lines: buildOpeningInventoryCorrectionJournalLines(amount, equityAccount),
  });
}

async function reclassifyLegacyOpeningInventoryEdits(client, {
  itemId,
  openingContext,
  actor,
  businessDate,
}) {
  const referencePrefix = `OPENING-INVENTORY-CORRECTION:${openingContext.batch_id}:${itemId}:RECLASS:`;
  const legacyEntries = await client.query(
    `SELECT journal.id, journal.reference,
            SUM(CASE WHEN ledger.account_code IN ('5009', '5010')
              THEN ledger.debit - ledger.credit ELSE 0 END) AS expense_change,
            SUM(CASE WHEN ledger.account_code = '1201'
              THEN ledger.debit - ledger.credit ELSE 0 END) AS inventory_change,
            MIN(CASE WHEN ledger.account_code IN ('5009', '5010')
              THEN ledger.account_code END) AS expense_account_code,
            MIN(CASE WHEN ledger.account_code IN ('5009', '5010')
              THEN ledger.account_name END) AS expense_account_name
     FROM public.journal_entries journal
     JOIN public.general_ledger ledger ON ledger.journal_entry_id = journal.id
     WHERE journal.status = 'Posted'
       AND journal.source_transaction LIKE $1
       AND EXISTS (
         SELECT 1 FROM public.general_ledger inventory_line
         WHERE inventory_line.journal_entry_id = journal.id
           AND inventory_line.account_code = '1201'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.journal_entries correction
         WHERE correction.source_transaction = $2 || journal.id::text
       )
     GROUP BY journal.id, journal.reference
     HAVING ABS(SUM(CASE WHEN ledger.account_code IN ('5009', '5010')
                THEN ledger.debit - ledger.credit ELSE 0 END)
              + SUM(CASE WHEN ledger.account_code = '1201'
                THEN ledger.debit - ledger.credit ELSE 0 END)) < 0.01
        AND ABS(SUM(CASE WHEN ledger.account_code IN ('5009', '5010')
                THEN ledger.debit - ledger.credit ELSE 0 END)) > 0.005`,
    [`INV-EDIT-${itemId}-%`, referencePrefix]
  );

  for (const entry of legacyEntries.rows) {
    const expenseChange = Number(entry.expense_change);
    const amount = Math.abs(expenseChange);
    const expenseDebit = expenseChange < 0;
    const equityAccount = {
      code: openingContext.equity_account_code,
      name: openingContext.equity_account_name,
    };
    const reference = `${referencePrefix}${entry.id}`;
    await createJournalEntry({
      entryDate: businessDate,
      description: `Reclassify opening inventory edit ${entry.reference}`,
      sourceTransaction: reference,
      postedBy: actor,
      reference,
      queryable: client,
      lines: [
        {
          accountCode: entry.expense_account_code,
          accountName: entry.expense_account_name,
          debit: expenseDebit ? amount : 0,
          credit: expenseDebit ? 0 : amount,
        },
        {
          accountCode: equityAccount.code,
          accountName: equityAccount.name,
          debit: expenseDebit ? 0 : amount,
          credit: expenseDebit ? amount : 0,
        },
      ],
    });
  }
}

function isActiveOrderItem(item = {}) {
  return item.voidProcessed !== true && String(item.status || '').toUpperCase() !== 'VOIDED';
}

function getPaymentAccount(paymentMethod) {
  const method = String(paymentMethod || 'Cash').toLowerCase();
  if (method.includes('bank')) return '1002';
  if (method.includes('card')) return '1002';
  if (method.includes('mtn')) return '1006';
  if (method.includes('airtel')) return '1007';
  if (method.includes('payable') || method.includes('supplier') || method.includes('credit')) return '2001';
  return '1001';
}

async function resolveLocationId(locationId, locationName) {
  if (locationId) return Number(locationId);
  if (!locationName) return null;
  const result = await pool.query(
    `SELECT id FROM public.inventory_locations WHERE LOWER(name) = LOWER($1) LIMIT 1`,
    [String(locationName).trim()]
  );
  return result.rows[0]?.id ?? null;
}

async function resolveSupplierId(supplierId, supplierName) {
  if (supplierId) return Number(supplierId);
  if (!supplierName) return null;
  const value = String(supplierName).trim();
  const result = await pool.query(
    `SELECT id FROM public.suppliers WHERE LOWER(name) = LOWER($1) LIMIT 1`,
    [value]
  );
  if (result.rows[0]) return result.rows[0].id;
  const created = await pool.query(
    `INSERT INTO public.suppliers (name, created_by, is_active)
     VALUES ($1, 'System', true)
     ON CONFLICT (name) DO NOTHING
     RETURNING id`,
    [value]
  );
  return created.rows[0]?.id ?? (await pool.query(`SELECT id FROM public.suppliers WHERE LOWER(name) = LOWER($1) LIMIT 1`, [value])).rows[0]?.id ?? null;
}

async function resolveItemIdByName(name, station = null) {
  if (!name) return null;
  const result = await pool.query(
    `SELECT id FROM public.inventory_items
     WHERE LOWER(item_name) = LOWER($1)
       AND is_active = true
       AND ($2::text IS NULL OR UPPER(COALESCE(station, 'KITCHEN')) IN ($2, CASE WHEN $2 = 'BAR' THEN 'BARMAN' ELSE $2 END))
     ORDER BY id
     LIMIT 1`,
    [String(name).trim(), station ? normalizeInventoryStation(station) : null]
  );
  return result.rows[0]?.id ?? null;
}

async function buildItemSummary(item) {
  return {
    ...item,
    unit: normalizeUnit(item.unit || 'kg'),
    purchase_unit: normalizeUnit(item.purchase_unit || item.unit || 'kg'),
    purchase_conversion_factor: String(item.purchase_conversion_factor || '1'),
    stock_status: stockStatus(item),
    current_quantity: Number(item.current_quantity || 0),
    minimum_stock_level: Number(item.minimum_stock_level || 0),
    unit_cost: Number(item.unit_cost || 0),
    inventory_value: Number(item.inventory_value || 0),
  };
}

router.get('/locations', async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO public.inventory_locations (name, type, is_active)
       VALUES ('MAIN STORE', 'STORE', true), ('KITCHEN', 'STATION', true),
              ('BAR', 'STATION', true), ('BARISTA', 'STATION', true)
       ON CONFLICT (name) DO UPDATE SET is_active = true, updated_at = NOW()`
    );
    const result = await pool.query(
      `SELECT * FROM public.inventory_locations WHERE is_active = true ORDER BY name ASC`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/suppliers', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM public.suppliers WHERE is_active = true ORDER BY name ASC`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/suppliers', async (req, res) => {
  const { name, contact_person, phone, email, address } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Supplier name is required.' });

  try {
    const result = await pool.query(
      `INSERT INTO public.suppliers (name, contact_person, phone, email, address, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (name) DO UPDATE SET
         contact_person = EXCLUDED.contact_person,
         phone = EXCLUDED.phone,
         email = EXCLUDED.email,
         address = EXCLUDED.address,
         updated_at = NOW()
       RETURNING *`,
      [String(name).trim(), contact_person || null, phone || null, email || null, address || null, req.user?.name || 'Accountant']
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/items', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ii.*, il.name AS location_name, s.name AS supplier_name,
              CASE
                WHEN ii.current_quantity <= 0 THEN 'OUT OF STOCK'
                WHEN ii.current_quantity <= ii.minimum_stock_level THEN 'LOW STOCK'
                ELSE 'IN STOCK'
              END AS stock_status
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
       LEFT JOIN public.suppliers s ON s.id = ii.supplier_id
       WHERE ii.is_active = true
         AND ${shishaInventoryFilterSql('ii')}
       ORDER BY ii.item_name ASC`
    );

    const rows = await Promise.all(result.rows.map(buildItemSummary));
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/stock', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ii.*, il.name AS location_name, s.name AS supplier_name,
              CASE
                WHEN ii.current_quantity <= 0 THEN 'OUT OF STOCK'
                WHEN ii.current_quantity <= ii.minimum_stock_level THEN 'LOW STOCK'
                ELSE 'IN STOCK'
              END AS stock_status
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
       LEFT JOIN public.suppliers s ON s.id = ii.supplier_id
       WHERE ii.is_active = true
         AND ${shishaInventoryFilterSql('ii')}
       ORDER BY ii.item_name ASC`
    );
    res.json(result.rows.map(buildItemSummary));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

function openingInventoryBatchId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function sendOpeningInventoryError(res, error, fallback) {
  const status = Number(error?.statusCode) || 500;
  if (status >= 500) console.error(`${fallback}:`, error?.message || error);
  return res.status(status).json({ error: status >= 500 ? fallback : error.message });
}

async function postOpeningInventoryBatch(client, id, actor) {
  const batchResult = await client.query(
    `SELECT * FROM public.opening_inventory_batches WHERE id = $1 FOR UPDATE`,
    [id]
  );
  const batch = batchResult.rows[0];
  if (!batch) throw Object.assign(new Error('Opening inventory batch not found.'), { statusCode: 404 });
  assertOpeningInventoryCanPost(batch);

  const equityResult = await client.query(
    `SELECT * FROM public.chart_of_accounts
     WHERE code = $1 AND category = 'Equity' AND is_active = true
     FOR SHARE`,
    [batch.equity_account_code]
  );
  const equityAccount = equityResult.rows[0];
  if (!equityAccount || equityAccount.is_postable === false) {
    throw Object.assign(new Error('The selected opening balance equity account is no longer active and postable.'), { statusCode: 409 });
  }

  const lineResult = await client.query(
    `SELECT line.*, item.item_name, item.station AS item_station, item.unit AS item_unit,
            item.current_quantity, item.inventory_value, item.location_id AS current_location_id
     FROM public.opening_inventory_lines line
     JOIN public.inventory_items item ON item.id = line.item_id AND item.is_active = true
     WHERE line.batch_id = $1 AND line.station IN ('KITCHEN','BAR','BARISTA')
     ORDER BY line.item_id
     FOR UPDATE OF item`,
    [id]
  );
  if (!lineResult.rows.length) {
    throw Object.assign(new Error('The opening inventory batch has no eligible inventory lines.'), { statusCode: 409 });
  }
  const linesTotalCents = lineResult.rows.reduce(
    (sum, line) => sum + Math.round(Number(line.total_value || 0) * 100),
    0
  );
  const batchTotalCents = Math.round(Number(batch.total_value) * 100);
  if (linesTotalCents !== batchTotalCents) {
    throw Object.assign(new Error('The batch total does not match its inventory lines.'), { statusCode: 409 });
  }
  if (lineResult.rows.some((line) => normalizeInventoryStation(line.item_station) !== line.station)) {
    throw Object.assign(new Error('An item department changed after recording. Reconcile the batch before posting.'), { statusCode: 409 });
  }

  const alreadyPosted = await client.query(
    `SELECT item_id FROM public.opening_inventory_lines
     WHERE item_id = ANY($1::int[]) AND posted_at IS NOT NULL
     LIMIT 1`,
    [lineResult.rows.map((line) => line.item_id)]
  );
  assertOpeningInventoryItemsNotPosted(alreadyPosted.rows);

  for (const line of lineResult.rows) {
    if (Number(line.current_location_id || 0) !== Number(line.expected_location_id || 0)) {
      throw Object.assign(new Error(`${line.item_name} storage location changed after recording. Reconcile the batch before posting.`), { statusCode: 409 });
    }
    if (line.current_location_id && Number(line.current_location_id) !== Number(line.location_id)) {
      throw Object.assign(new Error(`${line.item_name} is assigned to a different storage location.`), { statusCode: 409 });
    }

    const stock = applyOpeningInventoryLineToStock(line, line);
    const updateResult = await client.query(
      `UPDATE public.inventory_items
       SET current_quantity = $1, unit_cost = $2, inventory_value = $3,
           location_id = $4, updated_by = $5, updated_at = NOW()
       WHERE id = $6 AND current_quantity = $7 AND inventory_value = $8
       RETURNING id`,
      [
        stock.current_quantity,
        stock.unit_cost,
        stock.inventory_value,
        line.location_id,
        actor.name,
        line.item_id,
        line.expected_quantity,
        line.expected_inventory_value,
      ]
    );
    if (!updateResult.rowCount) {
      throw Object.assign(new Error(`${line.item_name} stock changed while posting. No opening balance was posted.`), { statusCode: 409 });
    }
    await client.query(
      `INSERT INTO public.inventory_transactions
         (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
          source_location_id, destination_location_id, station, business_date, created_by, notes)
       VALUES ($1, $2, 'OPENING_STOCK', $3, $4, $5, $6, NULL, $7, $8, $9, $10, $11)`,
      [
        line.item_id,
        batch.reference,
        line.quantity,
        normalizeInventoryUnit(line.item_unit || line.unit || 'kg'),
        line.unit_cost,
        line.total_value,
        line.location_id,
        line.station,
        batch.business_date,
        actor.name,
        `Opening inventory ${batch.reference}: ${batch.notes}`,
      ]
    );
  }

  const journal = await createJournalEntry({
    entryDate: batch.business_date,
    description: `Opening inventory ${batch.reference}`,
    sourceTransaction: `OPENING-INVENTORY:${batch.id}`,
    reference: batch.reference,
    postedBy: actor.name,
    postedByStaffId: actor.id,
    lines: buildOpeningInventoryJournalLines(batch.total_value, equityAccount),
    queryable: client,
  });
  await client.query(
    `UPDATE public.opening_inventory_lines SET posted_at = NOW() WHERE batch_id = $1`,
    [id]
  );
  const postedResult = await client.query(
    `UPDATE public.opening_inventory_batches
     SET status = 'Posted', posted_by_staff_id = $2, posted_by = $3,
         posted_at = NOW(), journal_entry_id = $4, updated_at = NOW()
     WHERE id = $1 AND status IN ('Posting', 'Pending Approval', 'Approved')
       AND journal_entry_id IS NULL AND posted_at IS NULL
     RETURNING *`,
    [id, actor.id, actor.name, journal.id]
  );
  if (!postedResult.rowCount) {
    throw Object.assign(new Error('The opening inventory batch changed before posting completed.'), { statusCode: 409 });
  }

  await client.query(
    `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
     VALUES ('opening_inventory_batch', $1, 'posted', $2, $3)`,
    [
      id,
      actor.name,
      JSON.stringify({
        reference: batch.reference,
        journal_reference: journal.reference,
        journal_entry_id: journal.id,
        total_value: Number(batch.total_value),
        item_count: lineResult.rows.length,
        items: lineResult.rows.map((line) => ({
          item_id: line.item_id,
          station: line.station,
          location_id: line.location_id,
          quantity: Number(line.quantity),
          unit_cost: Number(line.unit_cost),
          total_value: Number(line.total_value),
        })),
      }),
    ]
  );
  await enqueueCacheInvalidation({
    queryable: client,
    groups: ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary', 'monthly-profit'],
    payload: { source: 'opening-inventory', identifier: batch.reference },
    eventKey: `opening-inventory:${id}`,
  });

  return { batch: postedResult.rows[0], journal };
}

async function recordAndPostOpeningInventoryBatch(client, batch, actor, itemsById) {
  const reference = `OI-${randomUUID()}`;
  const batchResult = await client.query(
    `INSERT INTO public.opening_inventory_batches
       (reference, business_date, equity_account_code, status, total_value, notes,
        created_by_staff_id, created_by)
     VALUES ($1, $2, $3, 'Posting', $4, $5, $6, $7)
     RETURNING *`,
    [
      reference,
      batch.business_date,
      batch.equity_account_code,
      batch.total_value,
      batch.notes,
      actor.id,
      actor.name,
    ],
  );
  const savedBatch = batchResult.rows[0];

  for (const line of batch.items) {
    const item = itemsById.get(line.item_id);
    if (!item) {
      throw Object.assign(new Error('An opening inventory item could not be found.'), { statusCode: 409 });
    }
    await client.query(
      `INSERT INTO public.opening_inventory_lines
         (batch_id, item_id, station, location_id, expected_location_id, quantity, unit,
          unit_cost, total_value, expected_quantity, expected_inventory_value)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        savedBatch.id,
        line.item_id,
        line.station,
        line.location_id,
        item.location_id,
        line.quantity,
        normalizeInventoryUnit(item.unit || 'kg'),
        line.unit_cost,
        line.line_value,
        item.current_quantity,
        item.inventory_value,
      ],
    );
  }

  await client.query(
    `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
     VALUES ('opening_inventory_batch', $1, 'recorded', $2, $3)`,
    [
      savedBatch.id,
      actor.name,
      JSON.stringify({
        reference,
        business_date: batch.business_date,
        total_value: batch.total_value,
        equity_account_code: batch.equity_account_code,
        item_count: batch.items.length,
        items: batch.items.map((line) => ({
          item_id: line.item_id,
          station: line.station,
          location_id: line.location_id,
          quantity: line.quantity,
          unit_cost: line.unit_cost,
          line_value: line.line_value,
        })),
      }),
    ],
  );

  return postOpeningInventoryBatch(client, savedBatch.id, actor);
}

router.get('/opening-inventory/options', authenticateOpeningInventoryActor, async (req, res) => {
  try {
    const [accounts, items] = await Promise.all([
      listAccounts(),
      pool.query(
        `SELECT ii.id, ii.item_name, ii.station, ii.unit, ii.current_quantity, ii.unit_cost,
                ii.inventory_value, ii.location_id, il.name AS location_name
         FROM public.inventory_items ii
         LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
         WHERE ii.is_active = true
           AND UPPER(BTRIM(COALESCE(ii.station, ''))) IN ('KITCHEN','CHEF','BAR','BARMAN','BARISTA')
           AND NOT EXISTS (
             SELECT 1 FROM public.opening_inventory_lines opening_line
             WHERE opening_line.item_id = ii.id AND opening_line.posted_at IS NOT NULL
           )
         ORDER BY ii.station, ii.item_name`
      ),
    ]);
    res.json({
      equity_accounts: accounts.filter((account) => (
        account.category === 'Equity' && account.is_active !== false && account.is_postable !== false
      )).map(({ code, name }) => ({ code, name })),
      items: items.rows.map((item) => ({
        ...item,
        station: normalizeInventoryStation(item.station),
        current_quantity: Number(item.current_quantity || 0),
        unit_cost: Number(item.unit_cost || 0),
        inventory_value: Number(item.inventory_value || 0),
      })),
      capabilities: {
        can_post: req.inventoryActor.role === 'ACCOUNTANT',
      },
    });
  } catch (error) {
    sendOpeningInventoryError(res, error, 'Could not load opening inventory options.');
  }
});

router.get('/opening-inventory', authenticateOpeningInventoryActor, async (req, res) => {
  try {
    const batchResult = await pool.query(
      `SELECT batch.id, batch.reference, batch.business_date, batch.equity_account_code,
              equity.name AS equity_account_name, batch.status, batch.total_value, batch.notes,
              batch.created_by_staff_id, batch.created_by, batch.approved_by_staff_id,
              batch.approved_by, batch.approved_at, batch.rejected_by_staff_id,
              batch.rejected_by, batch.rejected_at, batch.rejection_reason,
              batch.posted_by_staff_id, batch.posted_by, batch.posted_at,
              batch.journal_entry_id, journal.reference AS journal_reference, batch.created_at
       FROM public.opening_inventory_batches batch
       JOIN public.chart_of_accounts equity ON equity.code = batch.equity_account_code
       LEFT JOIN public.journal_entries journal ON journal.id = batch.journal_entry_id
       ORDER BY batch.created_at DESC, batch.id DESC`
    );
    const batchIds = batchResult.rows.map((batch) => batch.id);
    const lineResult = batchIds.length
      ? await pool.query(
        `SELECT line.id, line.batch_id, line.item_id, item.item_name, line.station,
                line.location_id, location.name AS location_name, line.quantity, line.unit,
                line.unit_cost, line.total_value
         FROM public.opening_inventory_lines line
         JOIN public.inventory_items item ON item.id = line.item_id
         JOIN public.inventory_locations location ON location.id = line.location_id
         WHERE line.batch_id = ANY($1::int[])
           AND line.station IN ('KITCHEN','BAR','BARISTA')
         ORDER BY line.batch_id, line.id`,
        [batchIds]
      )
      : { rows: [] };
    const linesByBatch = new Map();
    for (const line of lineResult.rows) {
      const lines = linesByBatch.get(line.batch_id) || [];
      lines.push({
        ...line,
        quantity: Number(line.quantity),
        unit_cost: Number(line.unit_cost),
        total_value: Number(line.total_value),
      });
      linesByBatch.set(line.batch_id, lines);
    }
    res.json({
      batches: batchResult.rows.map((batch) => ({
        ...batch,
        total_value: Number(batch.total_value),
        lines: linesByBatch.get(batch.id) || [],
      })),
      capabilities: {
        can_post: req.inventoryActor.role === 'ACCOUNTANT',
      },
    });
  } catch (error) {
    sendOpeningInventoryError(res, error, 'Could not load opening inventory history.');
  }
});

router.post('/opening-inventory', authenticateAccountant, async (req, res) => {
  let batch;
  try {
    batch = normalizeOpeningInventoryInput(req.body || {});
    if (batch.business_date > currentBusinessDate()) {
      return res.status(400).json({ error: 'Opening inventory cannot be dated in the future.' });
    }
  } catch (error) {
    return sendOpeningInventoryError(res, error, 'Could not validate opening inventory.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const equityResult = await client.query(
      `SELECT * FROM public.chart_of_accounts
       WHERE code = $1 AND category = 'Equity' AND is_active = true
       FOR SHARE`,
      [batch.equity_account_code]
    );
    const equityAccount = equityResult.rows[0];
    if (!equityAccount || equityAccount.is_postable === false) {
      throw Object.assign(new Error('Choose an active, postable equity account for the opening balance.'), { statusCode: 400 });
    }

    const itemIds = batch.items.map((line) => line.item_id);
    const inventoryResult = await client.query(
      `SELECT ii.id, ii.item_name, ii.station, ii.unit, ii.current_quantity,
              ii.inventory_value, ii.location_id, location.id AS existing_location_id
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations location ON location.id = ii.location_id
       WHERE ii.id = ANY($1::int[]) AND ii.is_active = true
         AND UPPER(BTRIM(COALESCE(ii.station, ''))) IN ('KITCHEN','CHEF','BAR','BARMAN','BARISTA')
       ORDER BY ii.id
       FOR UPDATE OF ii`,
      [itemIds]
    );
    if (inventoryResult.rows.length !== batch.items.length) {
      throw Object.assign(new Error('One or more selected items are inactive or outside Kitchen, Bar, and Barista.'), { statusCode: 400 });
    }

    const locationIds = batch.items.map((line) => line.location_id);
    const locationResult = await client.query(
      `SELECT id FROM public.inventory_locations WHERE id = ANY($1::int[]) AND is_active = true`,
      [locationIds]
    );
    const validLocationIds = new Set(locationResult.rows.map((row) => Number(row.id)));
    const itemsById = new Map(inventoryResult.rows.map((item) => [Number(item.id), item]));

    for (const line of batch.items) {
      const item = itemsById.get(line.item_id);
      if (normalizeInventoryStation(item.station) !== line.station) {
        throw Object.assign(new Error(`Department does not match the selected item ${item.item_name}.`), { statusCode: 400 });
      }
      if (!validLocationIds.has(line.location_id)) {
        throw Object.assign(new Error('Choose an active inventory storage location for every item.'), { statusCode: 400 });
      }
      if (item.location_id && Number(item.location_id) !== line.location_id) {
        throw Object.assign(new Error(`${item.item_name} is assigned to a different storage location.`), { statusCode: 409 });
      }
      applyOpeningInventoryLineToStock(item, {
        ...line,
        expected_quantity: item.current_quantity,
        expected_inventory_value: item.inventory_value,
        total_value: line.line_value,
      });
    }

    const postedBatch = await recordAndPostOpeningInventoryBatch(client, batch, req.inventoryActor, itemsById);
    await client.query('COMMIT');
    try {
      await invalidateInventoryCaches();
    } catch (cacheError) {
      console.error('Opening inventory posted, but inventory cache invalidation failed:', cacheError.message);
    }
    res.status(201).json(postedBatch);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'An opening inventory balance has already been posted for at least one selected item.' });
    }
    sendOpeningInventoryError(res, error, 'Could not record and post opening inventory.');
  } finally {
    client.release();
  }
});

router.post('/opening-inventory/:id/post', authenticateAccountant, async (req, res) => {
  const id = openingInventoryBatchId(req.params.id);
  if (!id) return res.status(400).json({ error: 'A valid opening inventory batch is required.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const postedBatch = await postOpeningInventoryBatch(client, id, req.inventoryActor);
    await client.query('COMMIT');
    try {
      await invalidateInventoryCaches();
    } catch (cacheError) {
      console.error('Opening inventory posted, but inventory cache invalidation failed:', cacheError.message);
    }
    res.json(postedBatch);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'An opening inventory balance has already been posted for at least one selected item.' });
    }
    sendOpeningInventoryError(res, error, 'Could not post opening inventory.');
  } finally {
    client.release();
  }
});

router.post('/items', authenticateAccountant, async (req, res) => {
  const payload = req.body || {};
  const {
    item_name,
    sku,
    category,
    unit,
    base_unit,
    purchase_unit,
    purchase_conversion_factor,
    minimum_stock_level,
    current_quantity,
    unit_cost,
    supplier_id,
    supplier_name,
    location_id,
    location_name,
    station,
    active,
  } = payload;

  if (!item_name) return res.status(400).json({ error: 'Item name is required.' });

  try {
    const finalStation = normalizeInventoryStation(station || 'KITCHEN');
    const finalUnit = normalizeUnit(unit || 'kg');
    const finalPurchaseUnit = normalizeUnit(purchase_unit || finalUnit);
    if (!finalStation) return res.status(400).json({ error: 'Select a valid inventory station.' });
    if (!isInventoryPurchaseUnitForStock(finalUnit, finalPurchaseUnit, finalStation)) {
      return res.status(400).json({ error: 'Select stock and purchase units supported by the selected station.' });
    }
    const conversionFactor = configuredPurchaseConversionFactor(
      finalUnit,
      finalPurchaseUnit,
      purchase_conversion_factor,
      { unit: finalUnit, purchase_unit: finalPurchaseUnit }
    );
    if (!isValidDecimal(current_quantity ?? 0, true)
        || !isValidDecimal(minimum_stock_level ?? 0, true)
        || (unit_cost !== undefined && unit_cost !== null && String(unit_cost).trim() !== ''
          && !isValidDecimal(unit_cost, true, 2))) {
      return res.status(400).json({ error: 'Stock quantity, minimum stock, and unit cost must be valid non-negative amounts.' });
    }
    const openingQuantity = Number(current_quantity || 0);
    if (openingQuantity > 0 && !isValidDecimal(unit_cost, false, 2)) {
      return res.status(400).json({ error: 'Enter a positive unit cost before adding opening stock.' });
    }
    const resolvedSupplierId = await resolveSupplierId(supplier_id || null, supplier_name || null);
    const resolvedLocationId = await resolveLocationId(location_id || null, location_name || 'MAIN STORE');
    const finalBaseUnit = normalizeUnit(base_unit || finalUnit);
    const quantity = openingQuantity;
    const unitPrice = Number(unit_cost || 0);
    const inventoryValue = quantity * unitPrice;

    const result = await pool.query(
      `INSERT INTO public.inventory_items (
        item_name, sku, category, unit, base_unit, purchase_unit, purchase_conversion_factor, minimum_stock_level, current_quantity,
        unit_cost, inventory_value, supplier_id, location_id, station, is_active, created_by, updated_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16)
      RETURNING *`,
      [
        String(item_name).trim(),
        sku || null,
        category || 'General',
        finalUnit,
        finalBaseUnit,
        finalPurchaseUnit,
        conversionFactor,
        Number(minimum_stock_level || 0),
        quantity,
        unitPrice,
        inventoryValue,
        resolvedSupplierId,
        resolvedLocationId,
        finalStation,
        active === false ? false : true,
        req.inventoryActor.name,
      ]
    );

    const item = result.rows[0];
    res.status(201).json(await buildItemSummary(item));
  } catch (error) {
    res.status(error instanceof UnitConversionError ? 400 : 500).json({ error: error.message });
  }
});

router.post('/items/opening-stock', authenticateAccountant, async (req, res) => {
  const payload = req.body || {};
  const {
    item_name,
    sku,
    category,
    unit,
    base_unit,
    purchase_unit,
    purchase_conversion_factor,
    minimum_stock_level,
    location_id,
    station,
    opening_stock,
  } = payload;

  if (!String(item_name || '').trim()) {
    return res.status(400).json({ error: 'Item name is required.' });
  }

  let finalStation;
  let finalUnit;
  let finalPurchaseUnit;
  let conversionFactor;
  let resolvedLocationId;
  try {
    finalStation = normalizeInventoryStation(station || 'KITCHEN');
    finalUnit = normalizeUnit(unit || 'kg');
    finalPurchaseUnit = normalizeUnit(purchase_unit || finalUnit);
    if (!finalStation) return res.status(400).json({ error: 'Select a valid inventory station.' });
    if (!isInventoryPurchaseUnitForStock(finalUnit, finalPurchaseUnit, finalStation)) {
      return res.status(400).json({ error: 'Select stock and purchase units supported by the selected station.' });
    }
    if (!isValidDecimal(minimum_stock_level ?? 0, true)) {
      return res.status(400).json({ error: 'Minimum stock must be a valid non-negative amount.' });
    }
    conversionFactor = configuredPurchaseConversionFactor(
      finalUnit,
      finalPurchaseUnit,
      purchase_conversion_factor,
      { unit: finalUnit, purchase_unit: finalPurchaseUnit },
    );
    resolvedLocationId = Number(location_id);
    if (!Number.isInteger(resolvedLocationId) || resolvedLocationId < 1) {
      return res.status(400).json({ error: 'Choose an active inventory storage location.' });
    }
  } catch (error) {
    return res.status(error instanceof UnitConversionError ? 400 : 500).json({ error: error.message });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const equityResult = await client.query(
      `SELECT * FROM public.chart_of_accounts
       WHERE code = $1 AND category = 'Equity' AND is_active = true
       FOR SHARE`,
      [opening_stock?.equity_account_code],
    );
    const equityAccount = equityResult.rows[0];
    if (!equityAccount || equityAccount.is_postable === false) {
      throw Object.assign(new Error('Choose an active, postable equity account for the opening balance.'), { statusCode: 400 });
    }

    const locationResult = await client.query(
      `SELECT id FROM public.inventory_locations WHERE id = $1 AND is_active = true FOR SHARE`,
      [resolvedLocationId],
    );
    if (!locationResult.rowCount) {
      throw Object.assign(new Error('Choose an active inventory storage location.'), { statusCode: 400 });
    }

    const finalBaseUnit = normalizeUnit(base_unit || finalUnit);
    const itemResult = await client.query(
      `INSERT INTO public.inventory_items (
        item_name, sku, category, unit, base_unit, purchase_unit, purchase_conversion_factor,
        minimum_stock_level, current_quantity, unit_cost, inventory_value, location_id,
        station, is_active, created_by, updated_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 0, $9, $10, true, $11, $11)
      RETURNING *`,
      [
        String(item_name).trim(),
        sku || null,
        category || 'General',
        finalUnit,
        finalBaseUnit,
        finalPurchaseUnit,
        conversionFactor,
        Number(minimum_stock_level || 0),
        resolvedLocationId,
        finalStation,
        req.inventoryActor.name,
      ],
    );
    const item = itemResult.rows[0];
    const batch = normalizeOpeningInventoryInput({
      business_date: opening_stock?.business_date,
      equity_account_code: opening_stock?.equity_account_code,
      notes: opening_stock?.notes,
      items: [{
        item_id: item.id,
        quantity: opening_stock?.quantity,
        unit_cost: opening_stock?.unit_cost,
        station: finalStation,
        location_id: resolvedLocationId,
      }],
    });
    if (batch.business_date > currentBusinessDate()) {
      throw Object.assign(new Error('Opening inventory cannot be dated in the future.'), { statusCode: 400 });
    }

    const postedBatch = await recordAndPostOpeningInventoryBatch(
      client,
      batch,
      req.inventoryActor,
      new Map([[Number(item.id), item]]),
    );
    const savedItemResult = await client.query(
      'SELECT * FROM public.inventory_items WHERE id = $1',
      [item.id],
    );
    await client.query('COMMIT');
    try {
      await invalidateInventoryCaches();
    } catch (cacheError) {
      console.error('Combined inventory item and opening stock posted, but cache invalidation failed:', cacheError.message);
    }
    res.status(201).json({
      item: await buildItemSummary(savedItemResult.rows[0]),
      batch: postedBatch.batch,
      journal: postedBatch.journal,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error?.code === '23505') {
      return res.status(409).json({ error: 'This inventory item already exists or its SKU is already in use.' });
    }
    if (error instanceof UnitConversionError) {
      return res.status(400).json({ error: error.message });
    }
    sendOpeningInventoryError(res, error, 'Could not create the inventory item and post its opening stock.');
  } finally {
    client.release();
  }
});

router.patch('/items/:id', authenticateAccountant, async (req, res) => {
  const itemId = Number(req.params.id);
  if (!Number.isInteger(itemId) || itemId < 1) {
    return res.status(400).json({ error: 'A valid inventory item is required.' });
  }

  const {
    item_name,
    category,
    unit,
    purchase_unit,
    purchase_conversion_factor,
    minimum_stock_level,
    current_quantity,
    unit_cost,
    payment_method,
    location_id,
    station,
  } = req.body || {};
  const finalName = String(item_name || '').trim();
  const finalStation = normalizeInventoryStation(station);
  const finalUnit = normalizeUnit(unit);
  const finalPurchaseUnit = normalizeUnit(purchase_unit);

  if (!finalName) return res.status(400).json({ error: 'Item name is required.' });
  if (!finalStation) return res.status(400).json({ error: 'Select a valid inventory station.' });
  if (!isInventoryPurchaseUnitForStock(finalUnit, finalPurchaseUnit, finalStation)) {
    return res.status(400).json({ error: 'Select stock and purchase units supported by the selected station.' });
  }
  if (!isValidDecimal(current_quantity, true) || !isValidDecimal(minimum_stock_level, true)) {
    return res.status(400).json({ error: 'Stock quantity and minimum stock must be valid non-negative numbers.' });
  }
  if (!isValidDecimal(unit_cost, true, 2)
      || (Number(current_quantity) > 0 && !isValidDecimal(unit_cost, false, 2))) {
    return res.status(400).json({ error: 'Stocked inventory must have a positive unit cost.' });
  }

  let conversionFactor;
  try {
    conversionFactor = configuredPurchaseConversionFactor(
      finalUnit,
      finalPurchaseUnit,
      purchase_conversion_factor,
      { unit: finalUnit, purchase_unit: finalPurchaseUnit }
    );
  } catch (error) {
    return res.status(error instanceof UnitConversionError ? 400 : 500).json({ error: error.message });
  }

  const finalLocationId = location_id ? Number(location_id) : null;
  if (!Number.isInteger(finalLocationId) || finalLocationId < 1) {
    return res.status(400).json({ error: 'Select a valid inventory location.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const location = await client.query(
      'SELECT id FROM public.inventory_locations WHERE id = $1 AND is_active = true',
      [finalLocationId]
    );
    if (!location.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'The selected inventory location is unavailable.' });
    }

    const existingResult = await client.query(
      'SELECT * FROM public.inventory_items WHERE id = $1 AND is_active = true FOR UPDATE',
      [itemId]
    );
    const existing = existingResult.rows[0];
    if (!existing) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active inventory item not found.' });
    }

    const openingCorrectionContext = await findOpeningInventoryCorrectionContext(client, itemId);
    if (openingCorrectionContext) {
      await reclassifyLegacyOpeningInventoryEdits(client, {
        itemId,
        openingContext: openingCorrectionContext,
        actor: req.inventoryActor.name,
        businessDate: req.businessDate,
      });
    }

    const unitCostChanged = Number(unit_cost) !== Number(existing.unit_cost);
    const quantityIncreased = Number(current_quantity) > Number(existing.current_quantity);
    const purchaseValueAdjustment = Number((
      Number(current_quantity) * Number(unit_cost)
      - Number(existing.current_quantity) * Number(existing.unit_cost)
    ).toFixed(2));
    let purchaseCostAdjustmentLines = [];
    if (!openingCorrectionContext
      && (unitCostChanged || quantityIncreased)
      && Math.abs(purchaseValueAdjustment) > 0.005) {
      try {
        purchaseCostAdjustmentLines = buildInventoryPurchaseValueAdjustmentJournalLines(
          purchaseValueAdjustment,
          payment_method
        );
      } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: error.message });
      }
    }
    let reclassifiedLegacyEdits = 0;
    if (!openingCorrectionContext && String(payment_method || '').trim()) {
      try {
        buildInventoryPurchaseValueAdjustmentJournalLines(0, payment_method);
      } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: error.message });
      }
      reclassifiedLegacyEdits = await reclassifyLegacyInventoryPurchaseValueEdits(client, {
        itemId,
        itemName: existing.item_name,
        paymentMethod: payment_method,
        actor: req.inventoryActor.name,
        actorStaffId: req.inventoryActor.id,
        businessDate: req.businessDate,
      });
    }

    const reference = `INV-EDIT-${itemId}-${Date.now()}`;
    const result = await client.query(
      `UPDATE public.inventory_items
       SET item_name = $1, category = $2, unit = $3, base_unit = $3,
           purchase_unit = $4, purchase_conversion_factor = $5,
           minimum_stock_level = $6, current_quantity = $7, unit_cost = $8,
           inventory_value = $7::numeric * $8::numeric, location_id = $9,
           station = $10, updated_by = $11, updated_at = NOW()
       WHERE id = $12 AND is_active = true
       RETURNING *`,
      [
        finalName,
        String(category || 'General').trim() || 'General',
        finalUnit,
        finalPurchaseUnit,
        conversionFactor,
        Number(minimum_stock_level),
        Number(current_quantity),
        Number(unit_cost),
        finalLocationId,
        finalStation,
        req.inventoryActor.name,
        itemId,
      ]
    );
    const updated = result.rows[0];
    const oldValue = Number((Number(existing.current_quantity) * Number(existing.unit_cost)).toFixed(2));
    const newValue = Number((Number(updated.current_quantity) * Number(updated.unit_cost)).toFixed(2));
    const valueChange = Number((newValue - oldValue).toFixed(2));

    if (openingCorrectionContext && valueChange !== 0) {
      await postOpeningInventoryValueCorrection(client, {
        amount: valueChange,
        reference,
        description: `Opening inventory value correction for ${updated.item_name}`,
        actor: req.inventoryActor.name,
        businessDate: req.businessDate,
        itemId,
        openingContext: openingCorrectionContext,
      });
    } else if (purchaseCostAdjustmentLines.length > 0) {
      await createJournalEntry({
        entryDate: req.businessDate,
        description: `Inventory purchase cost correction for ${updated.item_name}`,
        sourceTransaction: reference,
        postedBy: req.inventoryActor.name,
        postedByStaffId: req.inventoryActor.id,
        reference,
        queryable: client,
        lines: purchaseCostAdjustmentLines,
      });
    } else {
      await postInventoryValueAdjustment(client, {
        amount: valueChange,
        reference,
        description: `Inventory value adjustment for ${updated.item_name}`,
        actor: req.inventoryActor.name,
        businessDate: req.businessDate,
      });
    }

    const quantityChange = Number((Number(updated.current_quantity) - Number(existing.current_quantity)).toFixed(3));
    if (quantityChange !== 0) {
      const adjustmentType = quantityChange > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
      await client.query(
        `INSERT INTO public.inventory_adjustments
           (item_id, location_id, adjustment_type, quantity, reason, business_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [itemId, updated.location_id, adjustmentType, Math.abs(quantityChange), 'Accountant inventory edit', req.businessDate, req.inventoryActor.name]
      );
      await client.query(
        `INSERT INTO public.inventory_transactions
           (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
            source_location_id, destination_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          itemId,
          reference,
          adjustmentType,
          Math.abs(quantityChange),
          updated.unit,
          updated.unit_cost,
          Math.abs(valueChange),
          quantityChange < 0 ? existing.location_id : null,
          quantityChange > 0 ? updated.location_id : null,
          updated.station,
          req.businessDate,
          req.inventoryActor.name,
          'Accountant inventory edit',
        ]
      );
    }

    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('inventory_item', $1, 'updated', $2, $3)`,
      [itemId, req.inventoryActor.name, JSON.stringify({
        before: {
          item_name: existing.item_name,
          category: existing.category,
          current_quantity: existing.current_quantity,
          unit_cost: existing.unit_cost,
          inventory_value: oldValue,
          location_id: existing.location_id,
          station: existing.station,
        },
        after: {
          item_name: updated.item_name,
          category: updated.category,
          current_quantity: updated.current_quantity,
          unit_cost: updated.unit_cost,
          inventory_value: newValue,
          location_id: updated.location_id,
          station: updated.station,
        },
        value_change: valueChange,
        payment_method: purchaseCostAdjustmentLines.length > 0 || reclassifiedLegacyEdits > 0
          ? payment_method
          : null,
        reclassified_legacy_purchase_edits: reclassifiedLegacyEdits,
        opening_balance_correction: Boolean(openingCorrectionContext),
        opening_equity_account_code: openingCorrectionContext?.equity_account_code || null,
        reference,
      })]
    );
    await enqueueInventoryInvalidation(client, 'item-update', result.rows[0].id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    return res.json(await buildItemSummary(result.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Inventory item update error:', error.message);
    return res.status(500).json({ error: 'Could not update inventory item.' });
  } finally {
    client.release();
  }
});

router.delete('/items/:id', authenticateAccountant, async (req, res) => {
  const itemId = Number(req.params.id);
  if (!Number.isInteger(itemId) || itemId < 1) {
    return res.status(400).json({ error: 'A valid inventory item is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const itemResult = await client.query(
      'SELECT * FROM public.inventory_items WHERE id = $1 AND is_active = true FOR UPDATE',
      [itemId]
    );
    const item = itemResult.rows[0];
    if (!item) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Active inventory item not found.' });
    }

    const quantity = Number(item.current_quantity || 0);
    const value = Number((quantity * Number(item.unit_cost || 0)).toFixed(2));
    const reference = `INV-DELETE-${itemId}-${Date.now()}`;
    await client.query(
      `UPDATE public.inventory_items
       SET is_active = false, current_quantity = 0, inventory_value = 0,
           updated_by = $1, updated_at = NOW()
       WHERE id = $2`,
      [req.inventoryActor.name, itemId]
    );

    if (quantity > 0) {
      await client.query(
        `INSERT INTO public.inventory_adjustments
           (item_id, location_id, adjustment_type, quantity, reason, business_date, created_by)
         VALUES ($1, $2, 'ADJUSTMENT_OUT', $3, $4, $5, $6)`,
        [itemId, item.location_id, quantity, 'Inventory item deleted; remaining stock written off', req.businessDate, req.inventoryActor.name]
      );
      await client.query(
        `INSERT INTO public.inventory_transactions
           (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
            source_location_id, destination_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, 'ADJUSTMENT_OUT', $3, $4, $5, $6, $7, NULL, $8, $9, $10, $11)`,
        [
          itemId,
          reference,
          quantity,
          item.unit,
          item.unit_cost,
          value,
          item.location_id,
          item.station,
          req.businessDate,
          req.inventoryActor.name,
          'Inventory item deleted; remaining stock written off',
        ]
      );
    }

    await postInventoryValueAdjustment(client, {
      amount: -value,
      reference,
      description: `Inventory write-off for deleted item ${item.item_name}`,
      actor: req.inventoryActor.name,
      businessDate: req.businessDate,
    });
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('inventory_item', $1, 'deleted', $2, $3)`,
      [itemId, req.inventoryActor.name, JSON.stringify({
        item_name: item.item_name,
        quantity,
        unit: item.unit,
        unit_cost: item.unit_cost,
        inventory_value: value,
        reference,
      })]
    );
    await enqueueInventoryInvalidation(client, 'item-delete', itemId);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    return res.json({ message: 'Inventory item deleted and accounting updated.' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Inventory item delete error:', error.message);
    return res.status(500).json({ error: 'Could not delete inventory item.' });
  } finally {
    client.release();
  }
});

router.post('/purchases', authenticatePurchaseActor, async (req, res) => {
  const payload = req.body || {};
  const items = Array.isArray(payload.items) ? payload.items : [payload];
  const paymentMethod = payload.payment_method || 'Cash';
  const supplierName = payload.supplier_name || payload.supplier || 'KURAX PRIMARY SUPPLIER';
  const actor = req.inventoryActor;
  const normalizedPaymentMethod = String(paymentMethod).toLowerCase();
  let transactionDate;
  try {
    transactionDate = normalizePurchaseTransactionDate(payload.transaction_date || payload.business_date || currentBusinessDate());
  } catch (error) {
    return res.status(error.statusCode || 400).json({ error: error.message });
  }
  const requestKey = String(payload.request_id || payload.request_key || randomUUID()).trim();
  if (!/^[\w-]{8,100}$/.test(requestKey)) {
    return res.status(400).json({ error: 'A valid purchase request ID is required.' });
  }
  const payloadHash = createHash('sha256')
    .update(JSON.stringify({
      transaction_date: transactionDate,
      supplier_name: supplierName,
      payment_method: paymentMethod,
      notes: payload.notes || '',
      items,
      late_entry_reason: payload.late_entry_reason || '',
      late_entry_approved: payload.late_entry_approved === true,
    }))
    .digest('hex');

  if ((normalizedPaymentMethod.includes('momo') || normalizedPaymentMethod.includes('mobile'))
    && !normalizedPaymentMethod.includes('mtn')
    && !normalizedPaymentMethod.includes('airtel')) {
    return res.status(400).json({ error: 'Choose MTN or Airtel for a mobile-money payment.' });
  }
  if (transactionDate > currentBusinessDate()) {
    return res.status(400).json({ error: 'A purchase cannot be dated in the future.' });
  }

  if (!items.length || items.some((item) => !item || typeof item !== 'object')) {
    return res.status(400).json({ error: 'At least one item is required.' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`inventory-purchase-request:${requestKey}`]);
    const existing = await client.query(
      `SELECT id, total_amount, business_date, transaction_date, recorded_at, late_entry,
              request_payload_hash
       FROM public.purchase_receipts
       WHERE request_key = $1
       FOR UPDATE`,
      [requestKey]
    );
    if (existing.rows.length) {
      const saved = existing.rows[0];
      if (saved.request_payload_hash !== payloadHash) {
        throw Object.assign(new Error('This purchase request ID was already used for different purchase details.'), { statusCode: 409 });
      }
      await client.query('COMMIT');
      return res.status(200).json({
        duplicate: true,
        purchase: {
          id: saved.id,
          transaction_date: String(saved.transaction_date || saved.business_date).slice(0, 10),
          recorded_at: saved.recorded_at,
          late_entry: saved.late_entry === true,
        },
        total_amount: Number(saved.total_amount),
      });
    }

    const closure = await lockAndGetPurchaseDayClosure(client, transactionDate);
    const lateEntry = normalizePurchaseLateEntry({
      transactionDate,
      today: currentBusinessDate(),
      dayClosed: closure.is_closed === true,
      reason: payload.late_entry_reason,
      actor,
      approved: payload.late_entry_approved === true,
    });
    await assertPurchaseAccountingPeriodOpen(client, transactionDate);

    const supplierId = await resolveSupplierId(null, supplierName);
    const purchase = await client.query(
      `INSERT INTO public.purchase_receipts (
         supplier_id, receipt_number, payment_method, total_amount, business_date, transaction_date,
         late_entry, late_entry_reason, late_entry_approved_by_staff_id,
         late_entry_approved_by, late_entry_approved_at, notes, created_by,
         created_by_staff_id, request_key, request_payload_hash
       ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        supplierId,
        payload.receipt_number || `PUR-${Date.now()}`,
        paymentMethod,
        0,
        transactionDate,
        lateEntry.late_entry,
        lateEntry.late_entry_reason,
        lateEntry.approved_by_staff_id,
        lateEntry.approved_by,
        lateEntry.approved_at,
        payload.notes || '',
        actor.name,
        actor.id,
        requestKey,
        payloadHash,
      ]
    );

    let totalAmount = '0';
    const purchaseLines = [];

    for (const row of items) {
      const itemName = row.item_name || row.name || row.itemId;
      const itemIdNumber = row.item_id || (itemName ? await resolveItemIdByName(itemName, row.station || 'KITCHEN') : null);
      let item = null;

      if (itemIdNumber) {
        const found = await client.query(
          `SELECT * FROM public.inventory_items WHERE id = $1 AND is_active = true FOR UPDATE`,
          [Number(itemIdNumber)]
        );
        item = found.rows[0];
      }

      if (!item && itemName) {
        const station = normalizeInventoryStation(row.station || 'KITCHEN');
        const stockUnit = normalizeUnit(row.stock_unit || row.unit || 'kg');
        const purchaseUnit = normalizeUnit(row.purchase_unit || row.unit || stockUnit);
        if (!station || !isInventoryPurchaseUnitForStock(stockUnit, purchaseUnit, station)) {
          throw new UnitConversionError('Select stock and purchase units supported by the selected station.');
        }
        const inactiveItems = await client.query(
          `SELECT id FROM public.inventory_items
           WHERE is_active = false
             AND current_quantity <= 0.0001
             AND LOWER(BTRIM(item_name)) = LOWER(BTRIM($1))
             AND UPPER(COALESCE(station, 'KITCHEN')) IN ($2, CASE WHEN $2 = 'BAR' THEN 'BARMAN' ELSE $2 END)
           FOR UPDATE`,
          [String(itemName).trim(), station]
        );
        const conversionFactor = configuredPurchaseConversionFactor(
          stockUnit,
          purchaseUnit,
          row.purchase_conversion_factor ?? row.conversion_factor,
          { unit: stockUnit, purchase_unit: purchaseUnit }
        );
        const createdItem = await client.query(
          `INSERT INTO public.inventory_items (item_name, category, unit, base_unit, purchase_unit, purchase_conversion_factor, minimum_stock_level, current_quantity, unit_cost, inventory_value, supplier_id, location_id, station, is_active, created_by, updated_by)
           VALUES ($1, $2, $3, $3, $4, $5, $6, 0, 0, 0, $7, $8, $9, true, $10, $10)
           RETURNING *`,
          [
            String(itemName).trim(),
            row.category || 'General',
            stockUnit,
            purchaseUnit,
            conversionFactor,
            Number(row.minimum_stock_level || 0),
            supplierId,
            await resolveLocationId(row.location_id || null, row.location_name || 'MAIN STORE'),
            station,
            actor.name,
          ]
        );
        item = createdItem.rows[0];
        const inactiveItemIds = inactiveItems.rows.map((inactiveItem) => inactiveItem.id);
        if (inactiveItemIds.length) {
          const relinkedRecipes = await client.query(
            `UPDATE public.recipe_ingredients ri
             SET ingredient_item_id = $1
             FROM public.inventory_recipes recipe
             WHERE ri.recipe_id = recipe.id
               AND recipe.status <> 'INACTIVE'
               AND ri.ingredient_item_id = ANY($2::int[])
             RETURNING ri.id`,
            [item.id, inactiveItemIds]
          );
          if (relinkedRecipes.rowCount) {
            await client.query(
              `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
               VALUES ('inventory_item', $1, 'recipe_ingredients_relinked', $2, $3)`,
              [
                item.id,
                actor,
                JSON.stringify({
                  previous_inventory_item_ids: inactiveItemIds,
                  relinked_recipe_ingredient_count: relinkedRecipes.rowCount,
                }),
              ]
            );
          }
        }
      }

      if (!item) {
        throw new Error(`Inventory item not found: ${itemName || 'unknown item'}`);
      }

      const quantity = String(row.quantity ?? '');
      const providedUnitCost = row.unit_cost === undefined || row.unit_cost === null || String(row.unit_cost).trim() === ''
        ? null
        : String(row.unit_cost);
      if (!isValidDecimal(quantity) || (providedUnitCost !== null && !isValidDecimal(providedUnitCost, false, 2))) {
        throw new UnitConversionError('Purchase quantity and unit cost must be positive amounts.');
      }

      const station = normalizeInventoryStation(item.station || row.station || 'KITCHEN');
      const stockUnit = normalizeUnit(item.unit || row.stock_unit || row.unit || 'kg');
      if (row.stock_unit && normalizeUnit(row.stock_unit) !== stockUnit) {
        throw new UnitConversionError(`The stock unit for ${item.item_name} cannot be changed by recording a purchase.`);
      }
      const requestedUnit = row.purchase_unit || (
        row.unit && normalizeUnit(row.unit) !== stockUnit ? row.unit : null
      );
      const purchaseUnit = normalizeUnit(requestedUnit || item.purchase_unit || row.unit || stockUnit);
      if (!station || !isInventoryUnitForStation(stockUnit, station) || !isInventoryPurchaseUnitForStock(stockUnit, purchaseUnit, station)) {
        throw new UnitConversionError('Select stock and purchase units supported by the item station.');
      }
      const requestedFactor = row.purchase_conversion_factor ?? row.conversion_factor;
      const conversionFactor = configuredPurchaseConversionFactor(
        stockUnit,
        purchaseUnit,
        requestedFactor ?? (purchaseUnit === normalizeUnit(item.purchase_unit) ? item.purchase_conversion_factor : undefined),
        item
      );
      const amountResult = await client.query(
        `SELECT
           ROUND($1::numeric * $2::numeric, 3)::numeric(12,3)::text AS normalized_quantity,
           ROUND($1::numeric * COALESCE($3::numeric, $4::numeric * $2::numeric), 2)::numeric(12,2)::text AS line_total,
           ROUND(COALESCE($3::numeric, $4::numeric * $2::numeric), 2)::numeric(12,2)::text AS purchase_unit_cost,
           CASE WHEN $2::numeric > 0
             THEN ROUND(COALESCE($3::numeric, $4::numeric * $2::numeric) / $2::numeric, 2)::numeric(12,2)::text
             ELSE '0' END AS normalized_unit_cost`,
        [quantity, String(conversionFactor), providedUnitCost, String(item.unit_cost || 0)]
      );
      const normalizedQuantity = amountResult.rows[0].normalized_quantity;
      const lineTotal = amountResult.rows[0].line_total;
      const unitCostInput = amountResult.rows[0].purchase_unit_cost;
      const normalizedUnitCost = amountResult.rows[0].normalized_unit_cost;
      if (Number(unitCostInput) <= 0) {
        throw new UnitConversionError('Enter a positive unit cost for this purchase or set a valid cost on the existing inventory item.');
      }
      if (Number(normalizedQuantity) <= 0) {
        throw new UnitConversionError('The converted stock quantity is below the supported precision.');
      }
      const nextTotal = await client.query(
        `SELECT ROUND($1::numeric + $2::numeric, 2)::numeric(12,2)::text AS amount`,
        [totalAmount, lineTotal]
      );
      totalAmount = nextTotal.rows[0].amount;
      const locationId = await resolveLocationId(row.location_id || item.location_id || null, row.location_name || 'MAIN STORE');

      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = current_quantity + $1::numeric,
             unit_cost = CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE unit_cost END,
             inventory_value = (current_quantity + $1::numeric) * CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE unit_cost END,
             purchase_unit = $3,
             purchase_conversion_factor = $4,
             updated_at = NOW(),
             supplier_id = COALESCE(supplier_id, $5),
             location_id = COALESCE(location_id, $6),
             updated_by = $7
         WHERE id = $8`,
        [normalizedQuantity, normalizedUnitCost, purchaseUnit, conversionFactor, supplierId, locationId, actor.name, item.id]
      );

      const transactionResult = await client.query(
        `INSERT INTO public.inventory_transactions (
          item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
          source_location_id, destination_location_id, station, supplier_id, business_date, created_by, notes
        ) VALUES ($1, $2, 'PURCHASE', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING *`,
        [
          item.id,
          `PUR-${purchase.rows[0].id}-${item.id}-${Date.now()}`,
          normalizedQuantity,
          stockUnit,
          normalizedUnitCost,
          lineTotal,
          null,
          locationId,
          station,
          supplierId,
          transactionDate,
          actor.name,
          `Purchase receipt ${quantity} ${purchaseUnit}; conversion ${conversionFactor} ${stockUnit} per ${purchaseUnit}`,
        ]
      );

      purchaseLines.push({
        ...transactionResult.rows[0],
        item_name: item.item_name,
        quantity: Number(quantity),
        unit: purchaseUnit,
        unit_cost: Number(unitCostInput),
        stock_unit_cost: Number(normalizedUnitCost),
        conversion_factor: String(conversionFactor),
        normalized_stock_quantity: Number(normalizedQuantity),
        normalized_stock_unit: stockUnit,
        lineTotal: Number(lineTotal),
        total_cost: Number(lineTotal),
      });

      await client.query(
        `INSERT INTO public.purchase_receipt_items
           (purchase_id, item_id, quantity, unit, unit_cost, total_cost, location_id, normalized_stock_quantity, conversion_factor, transaction_reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [purchase.rows[0].id, item.id, quantity, purchaseUnit, unitCostInput, lineTotal, locationId, normalizedQuantity, conversionFactor, transactionResult.rows[0].reference_number]
      );
    }

    await client.query(
      `UPDATE public.purchase_receipts SET total_amount = $1 WHERE id = $2`,
      [totalAmount, purchase.rows[0].id]
    );

    await createJournalEntry({
      entryDate: transactionDate,
      description: `Inventory purchase from ${supplierName}`,
      sourceTransaction: `PUR-${purchase.rows[0].id}`,
      postedBy: actor.name,
      postedByStaffId: actor.id,
      reference: `INV-PUR-${purchase.rows[0].id}`,
      lines: [
        { accountCode: '1201', accountName: 'Inventory', debit: totalAmount },
        { accountCode: getPaymentAccount(paymentMethod), accountName: 'Cash / Bank / AP', credit: totalAmount },
      ],
      queryable: client,
    });
    await recordPurchaseLateEntryAudit(client, {
      purchaseId: purchase.rows[0].id,
      purchaseType: 'INVENTORY',
      transactionDate,
      totalAmount: Number(totalAmount),
      paymentMethod,
      metadata: lateEntry,
      actor,
      closingSnapshot: closure.closing_snapshot,
      journalReference: `INV-PUR-${purchase.rows[0].id}`,
      recordedAt: purchase.rows[0].recorded_at,
    });
    await enqueueInventoryInvalidation(client, 'purchase', purchase.rows[0].id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.status(201).json({ purchase: purchase.rows[0], items: purchaseLines, total_amount: Number(totalAmount) });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(error instanceof UnitConversionError ? 400 : 500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.put('/purchases/:id', authenticateAccountant, async (req, res) => {
  const purchaseId = Number(req.params.id);
  const payload = req.body || {};
  const reason = String(payload.reason || '').trim();
  const rows = Array.isArray(payload.items) ? payload.items : [payload];
  const row = rows[0];
  const itemId = Number(row?.item_id);
  const quantity = String(row?.quantity ?? '');
  const providedUnitCost = row?.unit_cost === undefined || row?.unit_cost === null || String(row.unit_cost).trim() === ''
    ? null
    : String(row.unit_cost);
  const paymentMethod = String(payload.payment_method || 'Cash').trim();
  const normalizedPaymentMethod = paymentMethod.toLowerCase();
  const supplierName = String(payload.supplier_name || '').trim();

  if (!Number.isInteger(purchaseId) || purchaseId < 1) {
    return res.status(400).json({ error: 'A valid purchase receipt is required.' });
  }
  if (!reason || reason.length > 1000) {
    return res.status(400).json({ error: 'A reason of 1,000 characters or fewer is required to edit a purchase.' });
  }
  if (rows.length !== 1 || !row || !Number.isInteger(itemId) || itemId < 1) {
    return res.status(400).json({ error: 'Choose one purchase item line and an existing inventory item.' });
  }
  if (!supplierName) return res.status(400).json({ error: 'A supplier is required.' });
  if ((normalizedPaymentMethod.includes('momo') || normalizedPaymentMethod.includes('mobile'))
    && !normalizedPaymentMethod.includes('mtn')
    && !normalizedPaymentMethod.includes('airtel')) {
    return res.status(400).json({ error: 'Choose MTN or Airtel for a mobile-money payment.' });
  }
  if (!isValidDecimal(quantity) || providedUnitCost === null || !isValidDecimal(providedUnitCost, false, 2)) {
    return res.status(400).json({ error: 'Purchase quantity and unit cost must be positive amounts.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const receiptResult = await client.query(
      `SELECT pr.*, s.name AS supplier_name
       FROM public.purchase_receipts pr
       LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
       WHERE pr.id = $1 AND pr.purchase_type = 'INVENTORY'
       FOR UPDATE OF pr`,
      [purchaseId]
    );
    const receipt = receiptResult.rows[0];
    if (!receipt) {
      throw Object.assign(new Error('Purchase receipt not found.'), { statusCode: 404 });
    }

    const journalResult = await client.query(
      `SELECT * FROM public.journal_entries
       WHERE source_transaction = $1 AND status = 'Posted' AND reversal_of IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [`PUR-${purchaseId}`]
    );
    const originalJournal = journalResult.rows[0];
    if (!originalJournal) {
      throw Object.assign(new Error('This receipt has no active posted accounting entry and cannot be edited.'), { statusCode: 409 });
    }

    const receiptItemsResult = await client.query(
      `SELECT * FROM public.purchase_receipt_items
       WHERE purchase_id = $1
       ORDER BY id
       FOR UPDATE`,
      [purchaseId]
    );
    const hasRequestedReceiptItemId = payload.receipt_item_id !== undefined
      && payload.receipt_item_id !== null
      && String(payload.receipt_item_id).trim() !== '';
    const requestedReceiptItemId = Number(payload.receipt_item_id);
    const receiptItem = receiptItemsResult.rows.find((item) => Number(item.id) === requestedReceiptItemId)
      || (receiptItemsResult.rows.length === 1 && !hasRequestedReceiptItemId
        ? receiptItemsResult.rows[0]
        : null);
    if (!receiptItem) {
      throw Object.assign(new Error('Choose a purchase item line from this receipt to edit.'), { statusCode: 400 });
    }

    const lockedItemsResult = await client.query(
      `SELECT * FROM public.inventory_items
       WHERE id = ANY($1::int[])
       ORDER BY id
       FOR UPDATE`,
      [[...new Set([Number(receiptItem.item_id), itemId])]]
    );
    const lockedItems = new Map(lockedItemsResult.rows.map((item) => [Number(item.id), item]));
    const oldItem = lockedItems.get(Number(receiptItem.item_id));
    const item = lockedItems.get(itemId);
    if (!oldItem || !item) {
      throw Object.assign(new Error('The inventory item for this receipt no longer exists.'), { statusCode: 409 });
    }

    const oldQuantity = receiptItem.normalized_stock_quantity == null
      ? normalizeUnit(receiptItem.unit) === normalizeUnit(oldItem.unit) ? Number(receiptItem.quantity) : NaN
      : Number(receiptItem.normalized_stock_quantity);
    const stockUnit = normalizeUnit(item.unit || row.stock_unit || row.unit || 'kg');
    const station = normalizeInventoryStation(item.station || row.station || 'KITCHEN');
    if (!item.is_active || (row.stock_unit && normalizeUnit(row.stock_unit) !== stockUnit)) {
      throw Object.assign(new Error('Choose an active inventory item with its current stock unit.'), { statusCode: 409 });
    }
    const requestedUnit = row.purchase_unit || (
      row.unit && normalizeUnit(row.unit) !== stockUnit ? row.unit : null
    );
    const purchaseUnit = normalizeUnit(requestedUnit || item.purchase_unit || row.unit || stockUnit);
    if (!station || !isInventoryUnitForStation(stockUnit, station) || !isInventoryPurchaseUnitForStock(stockUnit, purchaseUnit, station)) {
      throw new UnitConversionError('Select purchase units supported by the selected inventory item.');
    }
    const requestedFactor = row.purchase_conversion_factor ?? row.conversion_factor;
    const conversionFactor = configuredPurchaseConversionFactor(
      stockUnit,
      purchaseUnit,
      requestedFactor ?? (purchaseUnit === normalizeUnit(item.purchase_unit) ? item.purchase_conversion_factor : undefined),
      item
    );
    const amountResult = await client.query(
      `SELECT
         ROUND($1::numeric * $2::numeric, 3)::numeric(12,3)::text AS normalized_quantity,
         ROUND($1::numeric * COALESCE($3::numeric, $4::numeric * $2::numeric), 2)::numeric(12,2)::text AS line_total,
         ROUND(COALESCE($3::numeric, $4::numeric * $2::numeric), 2)::numeric(12,2)::text AS purchase_unit_cost,
         CASE WHEN $2::numeric > 0
           THEN ROUND(COALESCE($3::numeric, $4::numeric * $2::numeric) / $2::numeric, 2)::numeric(12,2)::text
           ELSE '0' END AS normalized_unit_cost`,
      [quantity, String(conversionFactor), providedUnitCost, String(item.unit_cost || 0)]
    );
    const normalizedQuantity = amountResult.rows[0].normalized_quantity;
    const lineTotal = amountResult.rows[0].line_total;
    const purchaseUnitCost = amountResult.rows[0].purchase_unit_cost;
    const normalizedUnitCost = amountResult.rows[0].normalized_unit_cost;
    if (Number(purchaseUnitCost) <= 0 || Number(normalizedQuantity) <= 0) {
      throw new UnitConversionError('Purchase quantity and unit cost must produce positive stock and value amounts.');
    }
    const updatedTotalResult = await client.query(
      `SELECT ROUND($1::numeric - $2::numeric + $3::numeric, 2)::numeric(12,2)::text AS amount`,
      [String(receipt.total_amount || 0), String(receiptItem.total_cost || 0), lineTotal]
    );
    const totalAmount = updatedTotalResult.rows[0].amount;

    const locationId = Number(row.location_id || receiptItem.location_id || item.location_id);
    if (!Number.isInteger(locationId) || locationId < 1) {
      throw new UnitConversionError('Choose a valid inventory location.');
    }
    const locationResult = await client.query(
      'SELECT id FROM public.inventory_locations WHERE id = $1',
      [locationId]
    );
    if (!locationResult.rows.length) {
      throw new UnitConversionError('Choose a valid inventory location.');
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `supplier-name:${supplierName.toLowerCase()}`,
    ]);
    let supplierResult = await client.query(
      'SELECT id FROM public.suppliers WHERE LOWER(name) = LOWER($1) ORDER BY id LIMIT 1',
      [supplierName]
    );
    if (!supplierResult.rows.length) {
      supplierResult = await client.query(
        `INSERT INTO public.suppliers (name) VALUES ($1)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [supplierName]
      );
    }
    const supplierId = supplierResult.rows[0]?.id;
    if (!supplierId) throw new Error('Could not resolve the purchase supplier.');

    const blocker = getInventoryPurchaseEditBlocker({
      isActive: oldItem.is_active,
      availableQuantity: oldItem.current_quantity,
      receiptQuantity: oldQuantity,
      amountPaid: receipt.amount_paid,
      updatedTotal: totalAmount,
      supplierChanged: Number(receipt.supplier_id) !== Number(supplierId),
      originalPaymentMethod: receipt.payment_method,
      updatedPaymentMethod: paymentMethod,
    });
    if (blocker) throw Object.assign(new Error(blocker), { statusCode: 409 });

    const actor = req.inventoryActor;
    const reversal = await reverseJournalEntry({
      journalEntryId: originalJournal.id,
      reversalDate: req.businessDate || currentBusinessDate(),
      reason: `Inventory purchase edited: ${reason}`,
      actor: actor.name,
      actorStaffId: actor.id,
      queryable: client,
    });
    const editReference = `INV-PUR-${purchaseId}-EDIT-${randomUUID()}`;
    const purchaseTransactionReference = `PUR-${purchaseId}-${itemId}-${Date.now()}-${randomUUID()}`;

    if (Number(oldItem.id) === Number(item.id)) {
      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = current_quantity - $1::numeric + $2::numeric,
             unit_cost = $3::numeric,
             inventory_value = (current_quantity - $1::numeric + $2::numeric) * $3::numeric,
             purchase_unit = $4,
             purchase_conversion_factor = $5,
             supplier_id = COALESCE(supplier_id, $6),
             updated_by = $7,
             updated_at = NOW()
         WHERE id = $8`,
        [oldQuantity, normalizedQuantity, normalizedUnitCost, purchaseUnit, conversionFactor, supplierId, actor.name, item.id]
      );
    } else {
      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = CASE WHEN current_quantity - $1::numeric <= 0.0001 THEN 0 ELSE current_quantity - $1::numeric END,
             inventory_value = CASE WHEN current_quantity - $1::numeric <= 0.0001 THEN 0 ELSE (current_quantity - $1::numeric) * unit_cost END,
             is_active = CASE WHEN current_quantity - $1::numeric <= 0.0001 THEN false ELSE is_active END,
             updated_by = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [oldQuantity, actor.name, oldItem.id]
      );
      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = current_quantity + $1::numeric,
             unit_cost = $2::numeric,
             inventory_value = (current_quantity + $1::numeric) * $2::numeric,
             purchase_unit = $3,
             purchase_conversion_factor = $4,
             supplier_id = COALESCE(supplier_id, $5),
             updated_by = $6,
             updated_at = NOW()
         WHERE id = $7`,
        [normalizedQuantity, normalizedUnitCost, purchaseUnit, conversionFactor, supplierId, actor.name, item.id]
      );
    }

    const editStockReference = `REV-PUR-${purchaseId}-${Date.now()}`;
    await client.query(
      `INSERT INTO public.inventory_transactions
         (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
          source_location_id, station, supplier_id, business_date, created_by, notes)
       VALUES ($1, $2, 'RETURN_TO_SUPPLIER', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        oldItem.id,
        editStockReference,
        oldQuantity,
        normalizeUnit(oldItem.unit),
        oldItem.unit_cost,
        receiptItem.total_cost,
        receiptItem.location_id || oldItem.location_id,
        oldItem.station,
        receipt.supplier_id,
        reversal.effectiveDate,
        actor.name,
        `Stock reversal for edited purchase receipt ${receipt.receipt_number || purchaseId}: ${reason}`,
      ]
    );
    const newTransactionResult = await client.query(
      `INSERT INTO public.inventory_transactions
         (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
          destination_location_id, station, supplier_id, business_date, created_by, notes)
       VALUES ($1, $2, 'PURCHASE', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING reference_number`,
      [
        item.id,
        purchaseTransactionReference,
        normalizedQuantity,
        stockUnit,
        normalizedUnitCost,
        lineTotal,
        locationId,
        station,
        supplierId,
        reversal.effectiveDate,
        actor.name,
        `Corrected purchase receipt ${receipt.receipt_number || purchaseId}: ${reason}`,
      ]
    );

    await client.query(
      `UPDATE public.purchase_receipts
       SET supplier_id = $2, receipt_number = $3, payment_method = $4,
           total_amount = $5, notes = $6
       WHERE id = $1`,
      [purchaseId, supplierId, payload.receipt_number || `PUR-${purchaseId}`, paymentMethod, totalAmount, payload.notes || '']
    );
    await client.query(
      `UPDATE public.purchase_receipt_items
       SET item_id = $2, quantity = $3, unit = $4, unit_cost = $5,
           total_cost = $6, location_id = $7, normalized_stock_quantity = $8,
           conversion_factor = $9, transaction_reference = $10
       WHERE id = $1`,
      [
        receiptItem.id,
        item.id,
        quantity,
        purchaseUnit,
        purchaseUnitCost,
        lineTotal,
        locationId,
        normalizedQuantity,
        conversionFactor,
        newTransactionResult.rows[0].reference_number,
      ]
    );
    const replacementJournal = await createJournalEntry({
      entryDate: reversal.effectiveDate,
      description: `Edited inventory purchase from ${supplierName}`,
      sourceTransaction: `PUR-${purchaseId}`,
      postedBy: actor.name,
      postedByStaffId: actor.id,
      reference: editReference,
      queryable: client,
      lines: [
        { accountCode: '1201', accountName: 'Inventory', debit: totalAmount },
        { accountCode: getPaymentAccount(paymentMethod), accountName: 'Cash / Bank / AP', credit: totalAmount },
      ],
    });
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('purchase_receipt', $1, 'edited', $2, $3)`,
      [purchaseId, actor.name, JSON.stringify({
        reason,
        before: {
          supplier: receipt.supplier_name,
          receipt_number: receipt.receipt_number,
          payment_method: receipt.payment_method,
          total_amount: Number(receipt.total_amount),
          line_total: Number(receiptItem.total_cost || 0),
          receipt_item_id: Number(receiptItem.id),
          item_id: Number(receiptItem.item_id),
          quantity: Number(receiptItem.quantity),
          unit: receiptItem.unit,
          unit_cost: Number(receiptItem.unit_cost),
        },
        after: {
          supplier: supplierName,
          receipt_number: payload.receipt_number || `PUR-${purchaseId}`,
          payment_method: paymentMethod,
          total_amount: Number(totalAmount),
          line_total: Number(lineTotal),
          receipt_item_id: Number(receiptItem.id),
          item_id: Number(item.id),
          quantity: Number(quantity),
          unit: purchaseUnit,
          unit_cost: Number(purchaseUnitCost),
        },
        amount_paid_preserved: Number(receipt.amount_paid || 0),
        reversal_reference: reversal.reversal.reference,
        replacement_reference: replacementJournal.reference,
      })]
    );
    await enqueueInventoryInvalidation(client, 'purchase-edit', purchaseId);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    return res.json({
      success: true,
      purchase_id: purchaseId,
      receipt_item_id: Number(receiptItem.id),
      total_amount: Number(totalAmount),
      reversal_reference: reversal.reversal.reference,
      replacement_reference: replacementJournal.reference,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Inventory purchase edit error:', error.message);
    return res.status(error.statusCode || (error instanceof UnitConversionError ? 400 : 500)).json({
      error: error.message || 'Could not edit purchase receipt.',
    });
  } finally {
    client.release();
  }
});

router.post('/purchases/:id/reverse', authenticateAccountant, async (req, res) => {
  const purchaseId = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (!Number.isInteger(purchaseId) || purchaseId < 1) {
    return res.status(400).json({ error: 'A valid purchase receipt is required.' });
  }
  if (!reason) return res.status(400).json({ error: 'A reason is required to reverse a purchase.' });
  if (reason.length > 1000) return res.status(400).json({ error: 'The reversal reason must be 1000 characters or fewer.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const receiptResult = await client.query(
      `SELECT pr.*, s.name AS supplier_name
       FROM public.purchase_receipts pr
       LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
       WHERE pr.id = $1 AND pr.purchase_type = 'INVENTORY'
       FOR UPDATE OF pr`,
      [purchaseId]
    );
    const receipt = receiptResult.rows[0];
    if (!receipt) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Purchase receipt not found.' });
    }

    const originalResult = await client.query(
      `SELECT * FROM public.journal_entries
       WHERE source_transaction = $1 AND status = 'Posted' AND reversal_of IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [`PUR-${purchaseId}`]
    );
    const original = originalResult.rows[0];
    if (!original) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This receipt has no original accounting entry and cannot be reversed automatically.' });
    }
    if (original.status !== 'Posted' || original.reversal_of) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This purchase receipt has already been reversed or its accounting entry is not posted.' });
    }

    let reversalDate = req.businessDate || currentBusinessDate();
    let periodResult = await client.query(
      `SELECT start_date::text AS start_date
       FROM public.accounting_periods
       WHERE status = 'Open' AND $1::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
      [reversalDate]
    );
    if (!periodResult.rows.length) {
      periodResult = await client.query(
        `SELECT start_date::text AS start_date
         FROM public.accounting_periods
         WHERE status = 'Open' AND start_date > $1::date
         ORDER BY start_date ASC LIMIT 1 FOR SHARE`,
        [reversalDate]
      );
      if (!periodResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'No open accounting period is available for this reversal.' });
      }
      reversalDate = periodResult.rows[0].start_date;
    }

    const linesResult = await client.query(
      `SELECT account_code, account_name, debit, credit
       FROM public.general_ledger
       WHERE journal_entry_id = $1
       ORDER BY id
       FOR SHARE`,
      [original.id]
    );
    if (!linesResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'The original purchase has no ledger lines and cannot be reversed.' });
    }

    const purchaseItemsResult = await client.query(
      `SELECT pri.*, ii.item_name, ii.unit AS stock_unit, ii.unit_cost AS current_unit_cost,
              ii.current_quantity AS available_quantity, ii.location_id AS current_location_id,
              ii.station AS current_station, ii.is_active
       FROM public.purchase_receipt_items pri
       JOIN public.inventory_items ii ON ii.id = pri.item_id
       WHERE pri.purchase_id = $1
       ORDER BY pri.id
       FOR UPDATE OF ii`,
      [purchaseId]
    );
    if (!purchaseItemsResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This receipt has no inventory lines and cannot be reversed automatically.' });
    }

    for (const item of purchaseItemsResult.rows) {
      const quantity = Number(item.normalized_stock_quantity ?? item.quantity);
      if (item.is_active && Number(item.available_quantity) + 0.0001 < quantity) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `Cannot reverse this receipt: only ${item.available_quantity} ${item.stock_unit} of ${item.item_name} remain in stock. Full reversal is blocked until the receipt quantities can be reconciled with inventory.`,
        });
      }
    }

    const actor = req.inventoryActor.name;
    const reference = `REV-PUR-${purchaseId}-${Date.now()}`;
    const description = `Reversal of purchase receipt ${receipt.receipt_number || purchaseId}: ${reason}`;
    for (const item of purchaseItemsResult.rows) {
      if (!item.is_active) continue;
      const quantity = Number(item.normalized_stock_quantity ?? item.quantity);
      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = CASE
               WHEN current_quantity - $1::numeric <= 0.0001 THEN 0
               ELSE current_quantity - $1::numeric
             END,
             inventory_value = CASE
               WHEN current_quantity - $1::numeric <= 0.0001 THEN 0
               ELSE (current_quantity - $1::numeric) * unit_cost
             END,
             is_active = CASE WHEN current_quantity - $1::numeric <= 0.0001 THEN false ELSE is_active END,
             updated_by = $2, updated_at = NOW()
         WHERE id = $3`,
        [quantity, actor, item.item_id]
      );
      await client.query(
        `INSERT INTO public.inventory_transactions
           (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
            source_location_id, station, supplier_id, business_date, created_by, notes)
         VALUES ($1, $2, 'RETURN_TO_SUPPLIER', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          item.item_id,
          reference,
          quantity,
          item.stock_unit || item.unit,
          item.current_unit_cost || item.unit_cost,
          item.total_cost,
          item.current_location_id,
          item.current_station,
          receipt.supplier_id,
          reversalDate,
          actor,
          `Reversal of purchase receipt ${receipt.receipt_number || purchaseId}: ${reason}`,
        ]
      );
      if (Number(item.available_quantity) - quantity <= 0.0001) {
        await client.query(
          `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
           VALUES ('inventory_item', $1, 'deactivated_after_purchase_reversal', $2, $3)`,
          [
            item.item_id,
            actor,
            JSON.stringify({
              purchase_id: purchaseId,
              receipt_number: receipt.receipt_number,
              reversed_quantity: quantity,
              reason,
            }),
          ]
        );
      }
    }

    const reversalResult = await client.query(
      `INSERT INTO public.journal_entries (
         reference, entry_date, description, source_transaction, posted_by,
         reversal_of, reversal_reason, status, system_type
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'Posted', $8)
       RETURNING *`,
      [reference, reversalDate, description, `Reversal of ${original.reference}`, actor, original.id, reason, original.system_type || 'MAIN']
    );
    const reversal = reversalResult.rows[0];
    for (const line of linesResult.rows) {
      await client.query(
        `INSERT INTO public.general_ledger (
           journal_entry_id, account_code, account_name, debit, credit,
           entry_date, description, source_transaction, posted_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [reversal.id, line.account_code, line.account_name, line.credit, line.debit,
          reversalDate, description, `Reversal of ${original.reference}`, actor]
      );
    }
    await client.query(
      `UPDATE public.journal_entries SET status = 'Reversed' WHERE id = $1`,
      [original.id]
    );
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('purchase_receipt', $1, 'reversed', $2, $3),
              ('journal_entry', $4, 'reversed', $2, $5),
              ('journal_entry', $6, 'posted_reversal', $2, $7)`,
      [
        purchaseId,
        actor,
        JSON.stringify({ reason, reversal_reference: reference, reversal_date: reversalDate }),
        original.id,
        JSON.stringify({ reversal_id: reversal.id, reversal_reference: reference, reason, reversal_date: reversalDate }),
        reversal.id,
        JSON.stringify({ original_id: original.id, original_reference: original.reference, reason, reversal_date: reversalDate }),
      ]
    );
    await enqueueInventoryInvalidation(client, 'purchase-reversal', reversal.id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.json({ success: true, reversal_reference: reference, reversal_date: reversalDate });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Purchase receipt reversal error:', error.message);
    res.status(500).json({ error: 'Could not reverse purchase receipt.' });
  } finally {
    client.release();
  }
});

router.post('/purchases/:id/reconcile-reversed-stock', authenticateAccountant, async (req, res) => {
  const purchaseId = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (!Number.isInteger(purchaseId) || purchaseId < 1) {
    return res.status(400).json({ error: 'A valid purchase receipt is required.' });
  }
  if (!reason) return res.status(400).json({ error: 'A reason is required to reconcile reversed stock.' });
  if (reason.length > 1000) return res.status(400).json({ error: 'The reason must be 1000 characters or fewer.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const receiptResult = await client.query(
      `SELECT * FROM public.purchase_receipts WHERE id = $1 AND purchase_type = 'INVENTORY' FOR UPDATE`,
      [purchaseId]
    );
    const receipt = receiptResult.rows[0];
    if (!receipt) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Purchase receipt not found.' });
    }

    const originalResult = await client.query(
      `SELECT * FROM public.journal_entries
       WHERE source_transaction = $1 AND reversal_of IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [`PUR-${purchaseId}`]
    );
    const original = originalResult.rows[0];
    if (!original || original.status !== 'Reversed' || original.reversal_of) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Only an already-reversed purchase receipt can be reconciled.' });
    }
    const reversalResult = await client.query(
      `SELECT id, reference
       FROM public.journal_entries
       WHERE reversal_of = $1 AND status = 'Posted'
       ORDER BY id DESC
       LIMIT 1
       FOR SHARE`,
      [original.id]
    );
    if (!reversalResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'The receipt has no posted reversal entry to reconcile.' });
    }

    const itemsResult = await client.query(
      `SELECT pri.*, ii.item_name, ii.unit AS stock_unit, ii.current_quantity,
              ii.unit_cost, ii.inventory_value, ii.location_id, ii.station, ii.is_active
       FROM public.purchase_receipt_items pri
       JOIN public.inventory_items ii ON ii.id = pri.item_id
       WHERE pri.purchase_id = $1
       ORDER BY pri.id
       FOR UPDATE OF ii`,
      [purchaseId]
    );
    if (!itemsResult.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This receipt has no inventory lines to reconcile.' });
    }

    const groupedItems = new Map();
    for (const item of itemsResult.rows) {
      const itemId = Number(item.item_id);
      let group = groupedItems.get(itemId);
      if (!group) {
        group = {
          ...item,
          receiptQuantity: 0,
          transactionReferences: [],
        };
        groupedItems.set(itemId, group);
      }
      const lineQuantity = item.normalized_stock_quantity == null
        ? normalizeUnit(item.unit) === normalizeUnit(item.stock_unit) ? Number(item.quantity) : NaN
        : Number(item.normalized_stock_quantity);
      group.receiptQuantity += lineQuantity;
      group.transactionReferences.push(item.transaction_reference);
    }

    for (const [itemId, item] of groupedItems) {
      const otherReceiptsResult = await client.query(
        `SELECT 1 FROM public.purchase_receipt_items
         WHERE item_id = $1 AND purchase_id <> $2
         LIMIT 1`,
        [itemId, purchaseId]
      );
      const transactionsResult = await client.query(
        `SELECT transaction_type, reference_number
         FROM public.inventory_transactions
         WHERE item_id = $1
         ORDER BY id
         FOR SHARE`,
        [itemId]
      );
      const blocker = getReversedPurchaseStockCorrectionBlocker({
        currentQuantity: item.current_quantity,
        receiptQuantity: item.receiptQuantity,
        isActive: item.is_active,
        otherPurchaseReceiptExists: otherReceiptsResult.rows.length > 0,
        transactions: transactionsResult.rows,
        transactionReferences: item.transactionReferences,
        purchaseId,
        itemId,
      });
      if (blocker) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: `Cannot reconcile ${item.item_name}: ${blocker}` });
      }
    }

    const actor = req.inventoryActor.name;
    const businessDate = req.businessDate || currentBusinessDate();
    for (const [itemId, item] of groupedItems) {
      const value = Number(item.inventory_value || 0);
      const reference = `REC-PUR-${purchaseId}-${itemId}-${Date.now()}`;
      await client.query(
        `UPDATE public.inventory_items
         SET is_active = false, current_quantity = 0, inventory_value = 0,
             updated_by = $1, updated_at = NOW()
         WHERE id = $2`,
        [actor, itemId]
      );
      await client.query(
        `INSERT INTO public.inventory_transactions
           (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value,
            source_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          itemId,
          reference,
          item.receiptQuantity,
          item.stock_unit,
          item.unit_cost,
          value,
          item.location_id,
          item.station,
          businessDate,
          actor,
          `Stale stock cleared for reversed receipt ${receipt.receipt_number || purchaseId}: ${reason}`,
        ]
      );
      await client.query(
        `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
         VALUES ('inventory_item', $1, 'reconciled_reversed_purchase_stock', $2, $3)`,
        [
          itemId,
          actor,
          JSON.stringify({
            purchase_id: purchaseId,
            receipt_number: receipt.receipt_number,
            reversal_reference: reversalResult.rows[0].reference,
            quantity: item.receiptQuantity,
            unit: item.stock_unit,
            inventory_value_cleared: value,
            reason,
          }),
        ]
      );
    }
    await enqueueInventoryInvalidation(client, 'stale-stock-reconcile');
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    return res.json({
      success: true,
      message: 'Stale stock was cleared and the inventory item deactivated. Record the corrected purchase as a new receipt.',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Reversed purchase stock reconciliation error:', error.message);
    return res.status(500).json({ error: 'Could not reconcile stock for the reversed purchase.' });
  } finally {
    client.release();
  }
});

router.get('/purchases', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT pr.*, s.name AS supplier_name,
              (je.status = 'Reversed') AS is_reversed,
              reversal.reference AS reversal_reference,
              reversal.reversal_reason,
              COALESCE((SELECT json_agg(row_to_json(pi)) FROM (
                SELECT pri.*, ii.item_name, ii.unit AS normalized_stock_unit,
                       ii.station, ii.category, ii.minimum_stock_level
                FROM public.purchase_receipt_items pri
                JOIN public.inventory_items ii ON ii.id = pri.item_id
                WHERE pri.purchase_id = pr.id
              ) pi), '[]'::json) AS items
       FROM public.purchase_receipts pr
       LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
       LEFT JOIN LATERAL (
         SELECT entry.id, entry.status
         FROM public.journal_entries entry
         WHERE entry.source_transaction = 'PUR-' || pr.id::text
           AND entry.reversal_of IS NULL
         ORDER BY entry.id DESC
         LIMIT 1
       ) je ON true
       LEFT JOIN public.journal_entries reversal ON reversal.reversal_of = je.id
       WHERE pr.purchase_type = 'INVENTORY'
       ORDER BY pr.business_date DESC, pr.id DESC`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/transfers', async (req, res) => {
  const payload = req.body || {};
  const items = Array.isArray(payload.items) ? payload.items : [];
  const referenceNumber = payload.reference_number || `TRF-${Date.now()}`;

  if (!items.length || !payload.source_location_id || !payload.destination_location_id) {
    return res.status(400).json({ error: 'Transfer requires source and destination locations and one or more items.' });
  }
  if (Number(payload.source_location_id) === Number(payload.destination_location_id)) {
    return res.status(400).json({ error: 'Source and destination locations must be different.' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const transfer = await client.query(
      `INSERT INTO public.inventory_transfers (reference_number, source_location_id, destination_location_id, status, notes, business_date, created_by)
       VALUES ($1, $2, $3, 'COMPLETED', $4, $5, $6)
       RETURNING *`,
      [referenceNumber, Number(payload.source_location_id), Number(payload.destination_location_id), payload.notes || '', payload.business_date || currentBusinessDate(), req.user?.name || 'Accountant']
    );

    const transferId = transfer.rows[0].id;
    const transferItems = [];

    for (const row of items) {
      const itemId = Number(row.item_id);
      const quantity = String(row.quantity ?? '');
      if (!isValidDecimal(quantity)) throw new UnitConversionError('Transfer quantity must be greater than zero.');
      const item = (await client.query(
        `SELECT * FROM public.inventory_items WHERE id = $1 AND location_id = $2 FOR UPDATE`,
        [itemId, Number(payload.source_location_id)]
      )).rows[0];

      if (!item) throw new Error(`Item not found for transfer: ${itemId}`);
      const unit = normalizeUnit(item.unit || 'kg');
      const conversionFactor = inventoryUnitConversionFactor(row.unit || item.unit || 'kg', item.unit || 'kg', item);
      const converted = await client.query(
        `SELECT ROUND($1::numeric * $2::numeric, 3)::numeric(12,3)::text AS quantity,
                current_quantity < ROUND($1::numeric * $2::numeric, 3) AS insufficient
         FROM public.inventory_items WHERE id = $3`,
        [quantity, String(conversionFactor), item.id]
      );
      const stockQuantity = converted.rows[0].quantity;
      if (Number(stockQuantity) <= 0) throw new UnitConversionError('The converted transfer quantity is below the supported stock precision.');
      if (converted.rows[0].insufficient) {
        throw new Error(`Insufficient stock for ${item.item_name}: has ${item.current_quantity}, needs ${stockQuantity} ${unit}.`);
      }
      const transferValue = await client.query(
        `SELECT ROUND($1::numeric * $2::numeric, 2)::numeric(12,2)::text AS value`,
        [stockQuantity, String(item.unit_cost || 0)]
      );

      await client.query(
        `UPDATE public.inventory_items
         SET current_quantity = current_quantity - $1::numeric,
             inventory_value = (current_quantity - $1::numeric) * unit_cost,
             updated_at = NOW()
         WHERE id = $2 AND location_id = $3`,
        [stockQuantity, itemId, Number(payload.source_location_id)]
      );

      const destinationResult = await client.query(
        `SELECT * FROM public.inventory_items
         WHERE LOWER(item_name) = LOWER($1)
           AND UPPER(COALESCE(station, 'KITCHEN')) = UPPER($2)
           AND location_id = $3
         ORDER BY id
         FOR UPDATE`,
        [item.item_name, item.station || 'KITCHEN', Number(payload.destination_location_id)]
      );
      let destinationItem = destinationResult.rows.find((candidate) => normalizeUnit(candidate.unit || 'kg') === unit);

      if (destinationItem) {
        const updatedDestination = await client.query(
          `UPDATE public.inventory_items
           SET current_quantity = current_quantity + $1::numeric,
               inventory_value = (current_quantity + $1::numeric) * unit_cost,
               updated_at = NOW()
           WHERE id = $2
           RETURNING *`,
          [stockQuantity, destinationItem.id]
        );
        destinationItem = updatedDestination.rows[0];
      } else {
        const createdDestination = await client.query(
          `INSERT INTO public.inventory_items (
             item_name, sku, category, unit, base_unit, purchase_unit, purchase_conversion_factor, minimum_stock_level, current_quantity,
             unit_cost, inventory_value, supplier_id, location_id, station, is_active, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16)
           RETURNING *`,
          [item.item_name, item.sku, item.category, unit, item.base_unit, item.purchase_unit || item.unit,
            item.purchase_conversion_factor || 1, item.minimum_stock_level, stockQuantity, item.unit_cost,
            transferValue.rows[0].value, item.supplier_id,
            Number(payload.destination_location_id), item.station, item.is_active, req.user?.name || 'Accountant']
        );
        destinationItem = createdDestination.rows[0];
      }

      await client.query(
        `INSERT INTO public.inventory_transfer_items (transfer_id, item_id, quantity, unit)
         VALUES ($1, $2, $3, $4)`,
        [transferId, itemId, stockQuantity, unit]
      );

      await client.query(
        `INSERT INTO public.inventory_transactions (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value, source_location_id, destination_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, 'TRANSFER_OUT', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [item.id, `${referenceNumber}-OUT-${item.id}`, stockQuantity, unit, item.unit_cost || 0, transferValue.rows[0].value, Number(payload.source_location_id), Number(payload.destination_location_id), item.station || 'KITCHEN', payload.business_date || currentBusinessDate(), req.user?.name || 'Accountant', `Transfer out: ${item.item_name}`]
      );

      await client.query(
        `INSERT INTO public.inventory_transactions (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value, source_location_id, destination_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, 'TRANSFER_IN', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [destinationItem.id, `${referenceNumber}-IN-${item.id}`, stockQuantity, unit, item.unit_cost || 0, transferValue.rows[0].value, Number(payload.source_location_id), Number(payload.destination_location_id), item.station || 'KITCHEN', payload.business_date || currentBusinessDate(), req.user?.name || 'Accountant', `Transfer in: ${item.item_name}`]
      );

      transferItems.push({ item_name: item.item_name, quantity: stockQuantity, unit });
    }

    await enqueueInventoryInvalidation(client, 'transfer', transfer.rows[0].id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.status(201).json({ transfer: transfer.rows[0], items: transferItems });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(error instanceof UnitConversionError ? 400 : 500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.get('/transfers', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT it.*, sl.name AS source_name, dl.name AS destination_name,
              COALESCE((SELECT json_agg(row_to_json(ti)) FROM (
                SELECT iti.*, ii.item_name FROM public.inventory_transfer_items iti
                JOIN public.inventory_items ii ON ii.id = iti.item_id
                WHERE iti.transfer_id = it.id
              ) ti), '[]'::json) AS transfer_items
       FROM public.inventory_transfers it
       LEFT JOIN public.inventory_locations sl ON sl.id = it.source_location_id
       LEFT JOIN public.inventory_locations dl ON dl.id = it.destination_location_id
       ORDER BY it.created_at DESC`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/recipes', async (req, res) => {
  try {
    const station = requestedRecipeStation(req, req.query.station, res);
    if (res.headersSent) return;
    const result = await pool.query(
      `WITH ranked_recipes AS (
         SELECT r.*,
                ROW_NUMBER() OVER (
                  PARTITION BY COALESCE(r.menu_item_id::text, LOWER(TRIM(r.menu_name))),
                               CASE WHEN UPPER(r.station) = 'BARMAN' THEN 'BAR' ELSE UPPER(r.station) END
                  ORDER BY (r.status = 'ACTIVE') DESC, r.updated_at DESC NULLS LAST,
                           r.created_at DESC, r.version_number DESC, r.id DESC
                ) AS recipe_rank
         FROM public.inventory_recipes r
         WHERE ($1 = 'ALL' OR UPPER(r.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       )
       SELECT r.*, COALESCE((SELECT json_agg(row_to_json(ri)) FROM (
        SELECT ri.*, ii.item_name AS ingredient_name
        FROM public.recipe_ingredients ri
        LEFT JOIN public.inventory_items ii ON ii.id = ri.ingredient_item_id
        WHERE ri.recipe_id = r.id
      ) ri), '[]'::json) AS ingredients
       FROM ranked_recipes r
       WHERE r.recipe_rank = 1
       ORDER BY r.created_at DESC`,
      [station || 'ALL']
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/recipes/menu-items', async (req, res) => {
  const station = requestedRecipeStation(req, req.query.station, res);
  if (res.headersSent) return;
  if (!station) return res.status(400).json({ error: 'A department is required to browse menu items.' });

  try {
    const result = await pool.query(
      `SELECT m.id, m.name, m.category, m.station, m.price,
              COALESCE(recipe.status, 'NOT_CONFIGURED') AS recipe_status,
              recipe.id AS recipe_id,
              recipe.version_number AS recipe_version
       FROM public.menus m
       LEFT JOIN LATERAL (
         SELECT r.id, r.status, r.version_number
         FROM public.inventory_recipes r
         WHERE r.menu_item_id = m.id
          OR (r.menu_item_id IS NULL AND LOWER(r.menu_name) = LOWER(m.name)
            AND UPPER(r.station) IN (CASE WHEN UPPER(m.station) = 'BARMAN' THEN 'BAR' ELSE UPPER(m.station) END,
                         CASE WHEN UPPER(m.station) IN ('BAR', 'BARMAN') THEN 'BARMAN' ELSE UPPER(m.station) END))
         ORDER BY (r.status = 'ACTIVE') DESC, r.updated_at DESC NULLS LAST,
                  r.created_at DESC, r.version_number DESC
         LIMIT 1
       ) recipe ON true
       WHERE m.published = true
         AND LOWER(TRIM(COALESCE(m.category, ''))) <> 'shisha'
         AND LOWER(TRIM(COALESCE(m.station, ''))) <> 'shisha'
         AND (
           $1 = 'ALL'
           OR UPPER(m.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END)
           OR ($1 <> 'ALL' AND NULLIF(TRIM(m.station), '') IS NULL)
         )
       ORDER BY m.name ASC`,
      [station]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/recipes', async (req, res) => {
  const payload = req.body || {};
  const ingredients = Array.isArray(payload.ingredients) ? payload.ingredients : [];
  const menuItemId = Number(payload.menu_item_id);
  if (!Number.isInteger(menuItemId) || menuItemId <= 0) return res.status(400).json({ error: 'Select an existing menu item.' });
  if (!ingredients.length) return res.status(400).json({ error: 'Add at least one ingredient to the recipe.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const menuResult = await client.query(
      `SELECT id, name, station FROM public.menus
       WHERE id = $1 AND published = true
         AND LOWER(TRIM(COALESCE(category, ''))) <> 'shisha'
         AND LOWER(TRIM(COALESCE(station, ''))) <> 'shisha'
       FOR SHARE`,
      [menuItemId]
    );
    const menuItem = menuResult.rows[0];
    const station = normalizeStation(menuItem?.station);
    if (!menuItem) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Published menu item not found.' });
    }
    if (!station) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This menu item has no station assignment. Assign it to Kitchen, Bar, or Barista before configuring a recipe.' });
    }
    if (!canManageStation(req, station)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only configure recipes for your assigned department.' });
    }
    if (ingredients.some((ingredient) => {
      return !isValidDecimal(ingredient.quantity) || !Number.isInteger(Number(ingredient.ingredient_item_id));
    })) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Each ingredient needs an existing inventory item and a quantity greater than zero.' });
    }

    const ingredientIds = [...new Set(ingredients.map((ingredient) => Number(ingredient.ingredient_item_id)))];
    const stockResult = await client.query(
      `SELECT ii.id, ii.item_name, ii.unit, ii.purchase_unit, ii.purchase_conversion_factor, ii.station, il.name AS location_name
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
       WHERE ii.id = ANY($1::int[]) AND ii.is_active = true`,
      [ingredientIds]
    );
    const stockItems = new Map(stockResult.rows.map((item) => [item.id, item]));
    for (const ingredient of ingredients) {
      const stockItem = stockItems.get(Number(ingredient.ingredient_item_id));
      if (!stockItem || !itemAssignedToStation(stockItem.station, station)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Ingredient ${stockItem?.item_name || ingredient.ingredient_item_id} is not available to ${station}.` });
      }
      try {
        inventoryUnitConversionFactor(ingredient.unit || stockItem.unit, stockItem.unit, stockItem);
      } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Ingredient unit ${ingredient.unit} is incompatible with ${stockItem.unit} stock for ${stockItem.item_name}.` });
      }
    }

    await client.query('SELECT pg_advisory_xact_lock($1)', [menuItemId]);
    const existingResult = await client.query(
      `SELECT * FROM public.inventory_recipes
       WHERE (menu_item_id = $1 OR (menu_item_id IS NULL AND LOWER(menu_name) = LOWER($2)))
         AND UPPER(station) IN ($3, CASE WHEN $3 = 'BAR' THEN 'BARMAN' ELSE $3 END)
       ORDER BY (status = 'ACTIVE') DESC, updated_at DESC NULLS LAST, created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [menuItemId, menuItem.name, station]
    );
    let recipe;
    if (existingResult.rows[0]) {
      const currentRecipe = existingResult.rows[0];
      await client.query('DELETE FROM public.recipe_ingredients WHERE recipe_id = $1', [currentRecipe.id]);
      const updatedRecipe = await client.query(
        `UPDATE public.inventory_recipes
         SET menu_item_id = $2, menu_name = $3, station = $4, version_number = 1,
             status = 'DRAFT', updated_at = NOW(), updated_by = $5
         WHERE id = $1
         RETURNING *`,
        [currentRecipe.id, menuItem.id, menuItem.name, station, req.inventoryActor.name]
      );
      recipe = updatedRecipe.rows[0];
    } else {
      const recipeResult = await client.query(
        `INSERT INTO public.inventory_recipes (menu_item_id, menu_name, station, version_number, status, created_by, updated_by)
         VALUES ($1, $2, $3, 1, 'DRAFT', $4, $4)
         RETURNING *`,
        [menuItem.id, menuItem.name, station, req.inventoryActor.name]
      );
      recipe = recipeResult.rows[0];
    }

    for (const ingredient of ingredients) {
      const stockItem = stockItems.get(Number(ingredient.ingredient_item_id));
      await client.query(
        `INSERT INTO public.recipe_ingredients (recipe_id, ingredient_item_id, ingredient_name, quantity, unit)
         VALUES ($1, $2, $3, $4, $5)`,
        [recipe.id, stockItem.id, stockItem.item_name, String(ingredient.quantity), normalizeUnit(ingredient.unit || stockItem.unit)]
      );
    }

    const activeRecipe = await activateRecipeVersion(client, recipe, req.inventoryActor.name);
    await enqueueInventoryInvalidation(client, 'recipe-save', activeRecipe.id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.status(existingResult.rows[0] ? 200 : 201).json({ recipe: activeRecipe, ingredients });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.put('/recipes/:id', async (req, res) => {
  const { id } = req.params;
  const payload = req.body || {};
  const ingredients = Array.isArray(payload.ingredients) ? payload.ingredients : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(`SELECT * FROM public.inventory_recipes WHERE id = $1 FOR UPDATE`, [Number(id)]);
    const currentRecipe = current.rows[0];
    if (!currentRecipe) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Recipe not found.' });
    }
    if (!canManageStation(req, currentRecipe.station)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only edit recipes for your assigned department.' });
    }
    if (!ingredients.length || ingredients.some((ingredient) => !Number.isInteger(Number(ingredient.ingredient_item_id)) || !isValidDecimal(ingredient.quantity))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Each recipe needs inventory ingredients with quantities greater than zero.' });
    }
    const ingredientIds = [...new Set(ingredients.map((ingredient) => Number(ingredient.ingredient_item_id)))];
    const stockResult = await client.query(
      `SELECT ii.id, ii.item_name, ii.unit, ii.purchase_unit, ii.purchase_conversion_factor, ii.station, il.name AS location_name
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
       WHERE ii.id = ANY($1::int[]) AND ii.is_active = true`,
      [ingredientIds]
    );
    const stockItems = new Map(stockResult.rows.map((item) => [item.id, item]));
    for (const ingredient of ingredients) {
      const stockItem = stockItems.get(Number(ingredient.ingredient_item_id));
      if (!stockItem || !itemAssignedToStation(stockItem.station, currentRecipe.station)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Ingredient ${stockItem?.item_name || ingredient.ingredient_item_id} is not available to this department.` });
      }
      try {
        inventoryUnitConversionFactor(ingredient.unit || stockItem.unit, stockItem.unit, stockItem);
      } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Ingredient unit ${ingredient.unit} is incompatible with ${stockItem.unit} stock for ${stockItem.item_name}.` });
      }
    }

    await client.query(`DELETE FROM public.recipe_ingredients WHERE recipe_id = $1`, [Number(id)]);
    for (const ingredient of ingredients) {
      const stockItem = stockItems.get(Number(ingredient.ingredient_item_id));
      await client.query(
        `INSERT INTO public.recipe_ingredients (recipe_id, ingredient_item_id, ingredient_name, quantity, unit)
         VALUES ($1, $2, $3, $4, $5)`,
        [Number(id), stockItem.id, stockItem.item_name, String(ingredient.quantity), normalizeUnit(ingredient.unit || stockItem.unit)]
      );
    }
    await client.query(
      `UPDATE public.inventory_recipes SET version_number = 1 WHERE id = $1`,
      [Number(id)]
    );
    const recipe = await activateRecipeVersion(client, currentRecipe, req.inventoryActor.name);
    await enqueueInventoryInvalidation(client, 'recipe-update', recipe.id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.json(recipe);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.delete('/recipes/:id', async (req, res) => {
  const recipeId = Number(req.params.id);
  if (!Number.isInteger(recipeId) || recipeId <= 0) {
    return res.status(400).json({ error: 'A valid recipe ID is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'SELECT id, menu_name, station, version_number, status FROM public.inventory_recipes WHERE id = $1 FOR UPDATE',
      [recipeId]
    );
    const recipe = result.rows[0];
    if (!recipe) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Recipe not found.' });
    }
    if (!canManageStation(req, recipe.station)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only remove recipes for your assigned department.' });
    }
    if (recipe.status === 'INACTIVE') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This recipe is already inactive.' });
    }

    await client.query(
      `UPDATE public.inventory_recipes
       SET status = 'INACTIVE', updated_at = NOW(), updated_by = $2
       WHERE id = $1`,
      [recipeId, req.inventoryActor.name]
    );
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('inventory_recipe', $1, 'deactivated', $2, $3)`,
      [recipeId, req.inventoryActor.name, JSON.stringify({
        menu_name: recipe.menu_name,
        station: recipe.station,
        version_number: recipe.version_number,
        previous_status: recipe.status,
        history_preserved: true,
      })]
    );
    await enqueueInventoryInvalidation(client, 'recipe-delete', recipeId);
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.json({ id: recipeId, status: 'INACTIVE' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.get('/recipes/:id/costing', async (req, res) => {
  const { id } = req.params;
  try {
    const recipe = await pool.query(
      `SELECT r.*, COALESCE((SELECT json_agg(row_to_json(ri)) FROM (
        SELECT ri.*, ii.item_name, ii.unit, ii.unit_cost
        FROM public.recipe_ingredients ri
        LEFT JOIN public.inventory_items ii ON ii.id = ri.ingredient_item_id
        WHERE ri.recipe_id = r.id
      ) ri), '[]'::json) AS ingredients
       FROM public.inventory_recipes r
       WHERE r.id = $1`,
      [Number(id)]
    );

    if (!recipe.rows[0]) return res.status(404).json({ error: 'Recipe not found.' });
    if (ROLE_STATIONS[req.inventoryActor.role] && !canManageStation(req, recipe.rows[0].station)) {
      return res.status(403).json({ error: 'You can only view recipes for your assigned department.' });
    }

    const parsedIngredients = recipe.rows[0].ingredients || [];
    let totalCost = '0';
    let missingCostItems = 0;

    for (const ingredient of parsedIngredients) {
      const ingredientItem = ingredient.ingredient_item_id
        ? await pool.query(`SELECT * FROM public.inventory_items WHERE id = $1 LIMIT 1`, [ingredient.ingredient_item_id])
        : null;
      const item = ingredientItem?.rows[0] || null;
      if (!item) {
        missingCostItems += 1;
        continue;
      }
      let cost;
      try {
        const factor = inventoryUnitConversionFactor(ingredient.unit || item.unit, item.unit || 'kg', item);
        const costResult = await pool.query(
          `SELECT ROUND($1::numeric * $2::numeric * $3::numeric, 2)::numeric(12,2)::text AS cost`,
          [String(ingredient.quantity || 0), String(factor), String(item.unit_cost || 0)]
        );
        cost = costResult.rows[0].cost;
      } catch {
        missingCostItems += 1;
        continue;
      }
      if (Number(item.unit_cost || 0) <= 0) missingCostItems += 1;
      const runningTotal = await pool.query(
        `SELECT ROUND($1::numeric + $2::numeric, 2)::numeric(12,2)::text AS total`,
        [totalCost, cost]
      );
      totalCost = runningTotal.rows[0].total;
    }

    const sellingPrice = Number(recipe.rows[0].selling_price || 0);
    const grossProfit = sellingPrice - Number(totalCost);
    const foodCostPercentage = sellingPrice > 0 ? ((Number(totalCost) / sellingPrice) * 100) : 0;

    res.json({ recipe: recipe.rows[0], total_cost: Number(totalCost), selling_price: sellingPrice, gross_profit: grossProfit, food_cost_percentage: foodCostPercentage, cost_status: missingCostItems ? 'REVIEW_REQUIRED' : 'ESTIMATED', missing_cost_items: missingCostItems });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/consumption', async (req, res) => {
  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const result = await pool.query(
      `SELECT ic.*, ii.item_name, ir.menu_name
       FROM public.inventory_consumptions ic
       LEFT JOIN public.inventory_items ii ON ii.id = ic.item_id
       LEFT JOIN public.inventory_recipes ir ON ir.id = ic.recipe_id
       WHERE ($1::text IS NULL OR UPPER(ic.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       ORDER BY ic.created_at DESC
       LIMIT 200`,
      [station || null]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/consumption', async (req, res) => {
  const payload = req.body || {};
  const orderId = Number(payload.order_id || payload.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) return res.status(400).json({ error: 'A paid order ID is required.' });
  if (!ROLE_STATIONS[req.inventoryActor.role] && !['ACCOUNTANT', 'DIRECTOR', 'MANAGER'].includes(req.inventoryActor.role)) {
    return res.status(403).json({ error: 'This account cannot post inventory consumption.' });
  }

  try {
    const order = await pool.query(`SELECT items FROM public.orders WHERE id = $1`, [orderId]);
    if (!order.rows[0]) return res.status(404).json({ error: 'Order not found.' });
    const orderItems = Array.isArray(order.rows[0].items) ? order.rows[0].items : JSON.parse(order.rows[0].items || '[]');
    const station = ROLE_STATIONS[req.inventoryActor.role];
    if (station && orderItems.some((item) => isActiveOrderItem(item) && normalizeStation(item.station || 'KITCHEN') !== station)) {
      return res.status(403).json({ error: 'You can only process consumption for your assigned department.' });
    }
    const entries = await consumeSoldOrderItems({
      orderId,
      items: orderItems,
      businessDate: payload.business_date,
      createdBy: req.inventoryActor.name,
    });
    res.json({ success: true, record_count: entries.filter((entry) => ['CONSUMED', 'CONSUMED_COST_REVIEW'].includes(entry.status)).length, entries });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/waste', async (req, res) => {
  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const result = await pool.query(
      `SELECT iw.*, ii.item_name
       FROM public.inventory_waste iw
       LEFT JOIN public.inventory_items ii ON ii.id = iw.item_id
       WHERE ($1::text IS NULL OR UPPER(iw.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       ORDER BY iw.created_at DESC
       LIMIT 200`,
      [station || null]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/waste', async (req, res) => {
  const payload = req.body || {};
  const itemId = Number(payload.item_id || payload.itemId);
  const quantity = String(payload.quantity ?? '');
  const actor = req.inventoryActor.name;

  if (!Number.isInteger(itemId) || itemId <= 0 || !isValidDecimal(quantity)) {
    return res.status(400).json({ error: 'Item and quantity are required.' });
  }

  const client = await pool.connect();
  let item;
  let wasteEntry;
  const businessDate = payload.business_date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());

  try {
    await client.query('BEGIN');
    item = (await client.query(`SELECT * FROM public.inventory_items WHERE id = $1 FOR UPDATE`, [itemId])).rows[0];
    if (!item) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Inventory item not found.' });
    }

    const station = normalizeStation(payload.station || item.station || 'KITCHEN');
    if (ROLE_STATIONS[req.inventoryActor.role] && ROLE_STATIONS[req.inventoryActor.role] !== station) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only record waste for your assigned department.' });
    }
    if (ROLE_STATIONS[req.inventoryActor.role] && normalizeStation(item.station) && normalizeStation(item.station) !== station) {
      const location = await client.query(`SELECT name FROM public.inventory_locations WHERE id = $1`, [item.location_id]);
      if (String(location.rows[0]?.name || '').trim().toUpperCase() !== 'MAIN STORE') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'This stock item belongs to another department.' });
      }
    }
    let recordedQuantity;
    let newCurrent;
    try {
      const factor = inventoryUnitConversionFactor(payload.unit || item.unit || 'kg', item.unit || 'kg', item);
      const converted = await client.query(
        `SELECT ROUND($1::numeric * $2::numeric, 3)::numeric(12,3)::text AS quantity,
                (current_quantity - ROUND($1::numeric * $2::numeric, 3)) < 0 AS insufficient,
                GREATEST(current_quantity - ROUND($1::numeric * $2::numeric, 3), 0)::numeric(12,3)::text AS remaining
         FROM public.inventory_items WHERE id = $3`,
        [quantity, String(factor), item.id]
      );
      recordedQuantity = converted.rows[0].quantity;
      newCurrent = converted.rows[0].remaining;
      if (Number(recordedQuantity) <= 0) throw new UnitConversionError('The converted waste quantity is below the supported stock precision.');
      if (converted.rows[0].insufficient) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: `Insufficient stock for ${item.item_name}. Available: ${item.current_quantity}.` });
      }
    } catch (error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: error.message });
    }

    wasteEntry = await client.query(
      `INSERT INTO public.inventory_waste (item_id, quantity, unit, station, reason, business_date, created_by, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [item.id, recordedQuantity, normalizeUnit(item.unit || 'kg'), station, payload.reason || 'Waste', businessDate, actor, payload.notes || '']
    );

    await client.query(
      `UPDATE public.inventory_items SET current_quantity = $1::numeric, inventory_value = $1::numeric * unit_cost, updated_at = NOW() WHERE id = $2`,
      [newCurrent, item.id]
    );

    const wasteCostResult = await client.query(
      `SELECT ROUND($1::numeric * $2::numeric, 2)::numeric(12,2)::text AS value`,
      [recordedQuantity, String(item.unit_cost || 0)]
    );
    const wasteCost = wasteCostResult.rows[0].value;
    await client.query(
      `INSERT INTO public.inventory_transactions (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value, source_location_id, destination_location_id, station, business_date, created_by, notes)
       VALUES ($1, $2, 'WASTE', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [item.id, `WASTE-${wasteEntry.rows[0].id}`, recordedQuantity, normalizeUnit(item.unit || 'kg'), String(item.unit_cost || 0), wasteCost, item.location_id || null, null, station, businessDate, actor, Number(item.unit_cost || 0) > 0 ? (payload.notes || 'Waste entry') : `COST_REVIEW: missing unit cost for ${item.item_name}; ${payload.notes || 'Waste entry'}`]
    );

    if (Number(wasteCost) > 0) {
      await createJournalEntry({
        queryable: client,
        entryDate: businessDate,
        description: `Waste for ${item.item_name}`,
        sourceTransaction: `WASTE-${wasteEntry.rows[0].id}`,
        postedBy: actor,
        reference: `WASTE-${wasteEntry.rows[0].id}`,
        lines: [
          { accountCode: '5009', accountName: 'Waste / Inventory Loss', debit: Number(wasteCost) },
          { accountCode: '1201', accountName: 'Inventory', credit: Number(wasteCost) },
        ],
      });
    }
    await enqueueInventoryInvalidation(client, 'waste', wasteEntry.rows[0].id);
    await client.query('COMMIT');
    await invalidateInventoryCaches();

    res.status(201).json(wasteEntry.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.get('/stock-counts', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT sc.*, ii.item_name, il.name AS location_name
       FROM public.stock_counts sc
       LEFT JOIN public.inventory_items ii ON ii.id = sc.item_id
       LEFT JOIN public.inventory_locations il ON il.id = sc.location_id
       ORDER BY sc.created_at DESC
       LIMIT 200`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/stock-counts', async (req, res) => {
  const payload = req.body || {};
  const itemId = Number(payload.item_id || payload.itemId);
  const locationId = Number(payload.location_id || payload.locationId || 0);
  const physicalQuantity = Number(payload.physical_quantity || 0);

  if (!itemId) return res.status(400).json({ error: 'Item is required.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const item = (await client.query(`SELECT * FROM public.inventory_items WHERE id = $1 FOR UPDATE`, [itemId])).rows[0];
    if (!item) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Inventory item not found.' });
    }

    const systemQuantity = Number(item.current_quantity || 0);
    const variance = physicalQuantity - systemQuantity;
    const countRecord = await client.query(
      `INSERT INTO public.stock_counts (item_id, location_id, system_quantity, physical_quantity, variance, reason, business_date, counted_by, approved_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [item.id, locationId || item.location_id, systemQuantity, physicalQuantity, variance, payload.reason || 'Physical count', payload.business_date || currentBusinessDate(), payload.counted_by || req.user?.name || 'Accountant', payload.approved_by || null]
    );

    if (Math.abs(variance) > 0.0001) {
      const adjustmentType = variance > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
      await client.query(
        `INSERT INTO public.inventory_adjustments (item_id, location_id, adjustment_type, quantity, reason, business_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [item.id, locationId || item.location_id, adjustmentType, Math.abs(variance), payload.reason || 'Stock count variance', payload.business_date || currentBusinessDate(), req.user?.name || 'Accountant']
      );

        await client.query(
          `UPDATE public.inventory_items SET current_quantity = current_quantity + $1, inventory_value = (current_quantity + $1) * unit_cost, updated_at = NOW() WHERE id = $2`,
        [variance, item.id]
      );

      await client.query(
        `INSERT INTO public.inventory_transactions (item_id, reference_number, transaction_type, quantity, unit, unit_cost, total_value, source_location_id, destination_location_id, station, business_date, created_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [item.id, `ADJ-${countRecord.rows[0].id}`, adjustmentType, Math.abs(variance), normalizeUnit(item.unit || 'kg'), Number(item.unit_cost || 0), Math.abs(variance) * Number(item.unit_cost || 0), locationId || item.location_id, null, item.station || 'KITCHEN', payload.business_date || currentBusinessDate(), req.user?.name || 'Accountant', 'Stock count variance']
      );
    }
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary', 'monthly-profit'],
      payload: { source: 'stock-count', itemId, countId: countRecord.rows[0].id },
      eventKey: `stock-count:${countRecord.rows[0].id}`,
    });
    await client.query('COMMIT');
    await invalidateInventoryCaches();
    res.status(201).json(countRecord.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

router.get('/adjustments', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ia.*, ii.item_name, il.name AS location_name
       FROM public.inventory_adjustments ia
       LEFT JOIN public.inventory_items ii ON ii.id = ia.item_id
       LEFT JOIN public.inventory_locations il ON il.id = ia.location_id
       ORDER BY ia.created_at DESC
       LIMIT 200`
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/dashboard', async (req, res) => {
  try {
    const key = buildCacheKey({
      resource: 'inventory-dashboard',
      businessDate: req.businessDate || '',
      authorization: authorizationContext(req),
      filters: {},
    });
    const response = await getOrLoad({
      key,
      ttlSeconds: 30,
      groups: ['inventory-dashboard', 'inventory-stock', 'inventory-reports'],
      load: async () => {
        const result = await pool.query(`
          SELECT
            COALESCE(SUM(ii.current_quantity * ii.unit_cost), 0) AS total_inventory_value,
            COALESCE(SUM(CASE WHEN il.name = 'MAIN STORE' THEN ii.current_quantity * ii.unit_cost ELSE 0 END), 0) AS main_store_value,
            COALESCE(SUM(CASE WHEN il.name = 'KITCHEN' THEN ii.current_quantity * ii.unit_cost ELSE 0 END), 0) AS kitchen_value,
            COALESCE(SUM(CASE WHEN il.name = 'BAR' THEN ii.current_quantity * ii.unit_cost ELSE 0 END), 0) AS bar_value,
            COALESCE(SUM(CASE WHEN il.name = 'BARISTA' THEN ii.current_quantity * ii.unit_cost ELSE 0 END), 0) AS barista_value,
            COUNT(*) AS total_items,
            COUNT(*) FILTER (WHERE ii.current_quantity <= ii.minimum_stock_level) AS low_stock_items,
            COUNT(*) FILTER (WHERE ii.current_quantity <= 0) AS out_of_stock_items,
            COUNT(*) FILTER (WHERE ii.current_quantity < 0) AS negative_stock_items
          FROM public.inventory_items ii
          LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
          WHERE ii.is_active = true
            AND ${shishaInventoryFilterSql('ii')}
        `);

        const purchaseTotal = await pool.query(
          `SELECT COALESCE(SUM(gl.debit - gl.credit), 0) AS total_purchases
           FROM public.journal_entries entry
           LEFT JOIN public.journal_entries original ON original.id = entry.reversal_of
           JOIN public.general_ledger gl ON gl.journal_entry_id = entry.id
           WHERE entry.system_type = 'MAIN'
             AND entry.status IN ('Posted', 'Reversed')
             AND gl.account_code = '1201'
             AND (
               entry.source_transaction ~ '^PUR-[0-9]+$'
               OR original.source_transaction ~ '^PUR-[0-9]+$'
               OR entry.source_transaction LIKE 'INV-EDIT-%'
               OR original.source_transaction LIKE 'INV-EDIT-%'
             )`
        );
        const consumptionTotal = await pool.query(`SELECT COALESCE(SUM(quantity * unit_cost), 0) AS total_consumption FROM public.inventory_transactions WHERE transaction_type = 'CONSUMPTION'`);
        const wasteTotal = await pool.query(`SELECT COALESCE(SUM(quantity * unit_cost), 0) AS total_waste FROM public.inventory_transactions WHERE transaction_type = 'WASTE'`);

        return {
          ...result.rows[0],
          total_purchases: Number(purchaseTotal.rows[0]?.total_purchases || 0),
          total_consumption: Number(consumptionTotal.rows[0]?.total_consumption || 0),
          total_waste: Number(wasteTotal.rows[0]?.total_waste || 0),
        };
      },
    });
    res.json(response);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/reports/inventory-activity', cacheSuccessfulResponse({
  resource: 'inventory-report-activity',
  ttlSeconds: 120,
  groups: ['inventory-reports', 'inventory-dashboard'],
}), async (req, res) => {
  const today = req.businessDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate) {
    return res.status(400).json({ error: 'A valid startDate and endDate range is required.' });
  }

  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const [transactionsResult, stockResult] = await Promise.all([
      pool.query(
        `SELECT it.business_date::text AS business_date, it.reference_number, ii.item_name,
                it.transaction_type, it.quantity, it.unit, it.unit_cost, it.total_value,
                UPPER(COALESCE(it.station, 'KITCHEN')) AS station,
                sl.name AS source_location, dl.name AS destination_location,
                s.name AS supplier_name, it.notes,
                CASE
                  WHEN it.transaction_type = 'PURCHASE' THEN EXISTS (
                    SELECT 1
                    FROM public.purchase_receipts pr
                    JOIN LATERAL (
                      SELECT entry.status
                      FROM public.journal_entries entry
                      WHERE entry.source_transaction = 'PUR-' || pr.id::text
                        AND entry.reversal_of IS NULL
                      ORDER BY entry.id DESC
                      LIMIT 1
                    ) purchase_entry ON true
                    WHERE it.reference_number LIKE 'PUR-' || pr.id::text || '-' || it.item_id::text || '-%'
                      AND purchase_entry.status = 'Reversed'
                  )
                  WHEN it.transaction_type = 'RETURN_TO_SUPPLIER' THEN EXISTS (
                    SELECT 1
                    FROM public.purchase_receipts pr
                    JOIN LATERAL (
                      SELECT entry.status
                      FROM public.journal_entries entry
                      WHERE entry.source_transaction = 'PUR-' || pr.id::text
                        AND entry.reversal_of IS NULL
                      ORDER BY entry.id DESC
                      LIMIT 1
                    ) purchase_entry ON true
                    WHERE it.reference_number LIKE 'REV-PUR-' || pr.id::text || '-%'
                      AND purchase_entry.status = 'Reversed'
                  )
                  ELSE false
                END AS is_reversed_purchase_activity
         FROM public.inventory_transactions it
         LEFT JOIN public.inventory_items ii ON ii.id = it.item_id
         LEFT JOIN public.inventory_locations sl ON sl.id = it.source_location_id
         LEFT JOIN public.inventory_locations dl ON dl.id = it.destination_location_id
         LEFT JOIN public.suppliers s ON s.id = it.supplier_id
         WHERE it.business_date BETWEEN $1::date AND $2::date
           AND ($3::text IS NULL OR UPPER(COALESCE(it.station, 'KITCHEN')) IN ($3, CASE WHEN $3 = 'BAR' THEN 'BARMAN' ELSE $3 END))
         ORDER BY it.business_date DESC, it.id DESC`,
        [startDate, endDate, station || null]
      ),
      pool.query(
        `SELECT ii.item_name, UPPER(COALESCE(ii.station, 'KITCHEN')) AS station,
                ii.current_quantity, ii.unit, ii.unit_cost,
                ii.current_quantity * ii.unit_cost AS inventory_value,
                il.name AS location_name, s.name AS supplier_name
         FROM public.inventory_items ii
         LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
         LEFT JOIN public.suppliers s ON s.id = ii.supplier_id
         WHERE ii.is_active = true
           AND ${shishaInventoryFilterSql('ii')}
           AND ($1::text IS NULL OR UPPER(COALESCE(ii.station, 'KITCHEN')) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
         ORDER BY ii.item_name, ii.id`,
        [station || null]
      ),
    ]);

    const transactions = excludeReversedPurchaseActivity(transactionsResult.rows).map(({
      is_reversed_purchase_activity,
      ...row
    }) => ({
      ...row,
      quantity: Number(row.quantity || 0),
      unit_cost: Number(row.unit_cost || 0),
      total_value: Number(row.total_value || 0),
    }));
    const totalsByType = transactions.reduce((totals, row) => {
      const current = totals[row.transaction_type] || { count: 0, quantity: 0, value: 0 };
      current.count += 1;
      current.quantity += row.quantity;
      current.value += row.total_value;
      totals[row.transaction_type] = current;
      return totals;
    }, {});
    const stock = stockResult.rows.map((row) => ({
      ...row,
      current_quantity: Number(row.current_quantity || 0),
      unit_cost: Number(row.unit_cost || 0),
      inventory_value: Number(row.inventory_value || 0),
    }));

    res.json({
      startDate,
      endDate,
      generatedAt: new Date().toISOString(),
      totalsByType,
      netPurchases: (totalsByType.PURCHASE?.value || 0) - (totalsByType.RETURN_TO_SUPPLIER?.value || 0),
      transactionCount: transactions.length,
      inventoryValue: stock.reduce((total, row) => total + row.inventory_value, 0),
      transactions,
      currentStock: stock,
    });
  } catch (error) {
    console.error('Inventory activity report failed:', error.message);
    res.status(500).json({ error: 'Could not load the inventory activity report.' });
  }
});

router.get('/reports/cogs', cacheSuccessfulResponse({
  resource: 'inventory-report-cogs',
  ttlSeconds: 120,
  groups: ['inventory-reports', 'inventory-dashboard'],
}), async (req, res) => {
  const today = req.businessDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const startDate = req.query.startDate || `${today.slice(0, 7)}-01`;
  const endDate = req.query.endDate || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate) {
    return res.status(400).json({ error: 'A valid startDate and endDate range is required.' });
  }

  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const [consumptionResult, wasteResult, salesResult, refundsResult] = await Promise.all([
      pool.query(
        `SELECT it.business_date, UPPER(COALESCE(it.station, 'KITCHEN')) AS station,
                COALESCE(ir.menu_name, 'Unassigned menu item') AS menu_name,
                ii.item_name,
                SUM(CASE WHEN it.transaction_type = 'REVERSAL' THEN -it.quantity ELSE it.quantity END) AS quantity,
                SUM(CASE WHEN it.transaction_type = 'REVERSAL' THEN -it.total_value ELSE it.total_value END) AS cost,
                BOOL_OR(COALESCE(it.notes, '') LIKE 'COST_REVIEW:%') AS needs_cost_review
         FROM public.inventory_transactions it
         LEFT JOIN public.inventory_recipes ir ON ir.id = it.recipe_id
         LEFT JOIN public.inventory_items ii ON ii.id = it.item_id
         WHERE (it.transaction_type = 'CONSUMPTION' OR (it.transaction_type = 'REVERSAL' AND it.notes LIKE 'COGS_REVERSAL:%'))
           AND it.business_date BETWEEN $1::date AND $2::date
           AND ($3::text IS NULL OR UPPER(it.station) IN ($3, CASE WHEN $3 = 'BAR' THEN 'BARMAN' ELSE $3 END))
         GROUP BY it.business_date, UPPER(COALESCE(it.station, 'KITCHEN')), COALESCE(ir.menu_name, 'Unassigned menu item'), ii.item_name
         ORDER BY it.business_date DESC, menu_name, ii.item_name`,
        [startDate, endDate, station || null]
      ),
      pool.query(
        `SELECT it.business_date, UPPER(COALESCE(it.station, 'KITCHEN')) AS station,
                ii.item_name, SUM(it.quantity) AS quantity, SUM(it.total_value) AS cost
         FROM public.inventory_transactions it
         LEFT JOIN public.inventory_items ii ON ii.id = it.item_id
         WHERE it.transaction_type = 'WASTE'
           AND it.business_date BETWEEN $1::date AND $2::date
           AND ($3::text IS NULL OR UPPER(it.station) IN ($3, CASE WHEN $3 = 'BAR' THEN 'BARMAN' ELSE $3 END))
         GROUP BY it.business_date, UPPER(COALESCE(it.station, 'KITCHEN')), ii.item_name
         ORDER BY it.business_date DESC, ii.item_name`,
        [startDate, endDate, station || null]
      ),
      pool.query(
        `SELECT item->>'name' AS menu_name,
                CASE
                  WHEN UPPER(COALESCE(item->>'station', '')) IN ('BAR', 'BARMAN') OR LOWER(COALESCE(item->>'category', '')) ~ 'barman|bar|cocktail|drink|beer' THEN 'BAR'
                  WHEN UPPER(COALESCE(item->>'station', '')) = 'BARISTA' OR LOWER(COALESCE(item->>'category', '')) ~ 'barista|coffee|tea' THEN 'BARISTA'
                  ELSE 'KITCHEN'
                END AS station,
                    SUM(COALESCE(NULLIF(item->>'line_total', '')::numeric, NULLIF(item->>'lineTotal', '')::numeric,
                    COALESCE(NULLIF(item->>'price', '')::numeric, NULLIF(item->>'unit_price', '')::numeric)
                      * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1))) AS net_sales,
                    SUM(COALESCE(NULLIF(item->>'price', '')::numeric, NULLIF(item->>'unit_price', '')::numeric)
                      * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1)) AS gross_sales,
                    SUM(GREATEST(0, COALESCE(NULLIF(item->>'price', '')::numeric, NULLIF(item->>'unit_price', '')::numeric)
                      * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1)
                      - COALESCE(NULLIF(item->>'line_total', '')::numeric, NULLIF(item->>'lineTotal', '')::numeric,
                    COALESCE(NULLIF(item->>'price', '')::numeric, NULLIF(item->>'unit_price', '')::numeric)
                      * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1)))) AS discounts
         FROM public.orders o
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
         LEFT JOIN LATERAL (
           SELECT c.id, c.approved_at, c.created_at
           FROM public.credits c
           LEFT JOIN public.cashier_queue cq ON cq.id = c.cashier_queue_id
           WHERE c.order_id = o.id AND c.status IN ('Approved', 'PartiallySettled', 'FullySettled')
             AND (LOWER(BTRIM(COALESCE(cq.item->>'name', ''))) = LOWER(BTRIM(COALESCE(item->>'name', '')))
               OR LOWER(BTRIM(COALESCE(c.label, ''))) = LOWER(BTRIM(COALESCE(item->>'name', ''))))
           ORDER BY c.approved_at DESC NULLS LAST, c.created_at DESC LIMIT 1
         ) approved_credit ON true
         WHERE (UPPER(COALESCE(item->>'station', '')) NOT LIKE '%SHISHA%' AND UPPER(COALESCE(item->>'category', '')) NOT LIKE '%SHISHA%')
           AND ((approved_credit.id IS NOT NULL AND COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date)
             OR (approved_credit.id IS NULL AND COALESCE(item->>'_rowPaid', 'false') = 'true'
                 AND UPPER(COALESCE(item->>'payment_method', '')) NOT LIKE '%CREDIT%'
                 AND COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date))
           AND ($3::text IS NULL OR CASE
             WHEN UPPER(COALESCE(item->>'station', '')) IN ('BAR', 'BARMAN') OR LOWER(COALESCE(item->>'category', '')) ~ 'barman|bar|cocktail|drink|beer' THEN 'BAR'
             WHEN UPPER(COALESCE(item->>'station', '')) = 'BARISTA' OR LOWER(COALESCE(item->>'category', '')) ~ 'barista|coffee|tea' THEN 'BARISTA'
             ELSE 'KITCHEN' END = $3)
         GROUP BY item->>'name', station
         ORDER BY menu_name`,
        [startDate, endDate, station || null]
      ),
      pool.query(
        `SELECT item->>'name' AS menu_name,
                CASE
                  WHEN UPPER(COALESCE(item->>'station', '')) IN ('BAR', 'BARMAN') OR LOWER(COALESCE(item->>'category', '')) ~ 'barman|bar|cocktail|drink|beer' THEN 'BAR'
                  WHEN UPPER(COALESCE(item->>'station', '')) = 'BARISTA' OR LOWER(COALESCE(item->>'category', '')) ~ 'barista|coffee|tea' THEN 'BARISTA'
                  ELSE 'KITCHEN'
                END AS station,
                COALESCE(NULLIF(item->>'line_total', '')::numeric, NULLIF(item->>'lineTotal', '')::numeric,
                  COALESCE(NULLIF(item->>'price', '')::numeric, NULLIF(item->>'unit_price', '')::numeric)
                    * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1)) AS refund
         FROM public.void_requests vr
         JOIN public.orders o ON o.id = vr.order_id
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
         LEFT JOIN LATERAL (
           SELECT c.id
           FROM public.credits c
           LEFT JOIN public.cashier_queue cq ON cq.id = c.cashier_queue_id
           WHERE c.order_id = o.id AND c.status IN ('Approved', 'PartiallySettled', 'FullySettled')
             AND (LOWER(BTRIM(COALESCE(cq.item->>'name', ''))) = LOWER(BTRIM(COALESCE(item->>'name', '')))
               OR LOWER(BTRIM(COALESCE(c.label, ''))) = LOWER(BTRIM(COALESCE(item->>'name', ''))))
           ORDER BY c.approved_at DESC NULLS LAST, c.created_at DESC LIMIT 1
         ) approved_credit ON true
         WHERE vr.status = 'Approved'
           AND LOWER(BTRIM(COALESCE(item->>'name', ''))) = LOWER(BTRIM(vr.item_name))
           AND (COALESCE(item->>'voidProcessed', 'false') = 'true' OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED')
           AND (approved_credit.id IS NOT NULL OR (COALESCE(item->>'_rowPaid', 'false') = 'true' AND UPPER(COALESCE(item->>'payment_method', '')) NOT LIKE '%CREDIT%'))
           AND COALESCE(
             o.business_date,
             (COALESCE(o.timestamp, o.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
           ) BETWEEN $1::date AND $2::date
           AND ($3::text IS NULL OR CASE
             WHEN UPPER(COALESCE(item->>'station', '')) IN ('BAR', 'BARMAN') OR LOWER(COALESCE(item->>'category', '')) ~ 'barman|bar|cocktail|drink|beer' THEN 'BAR'
             WHEN UPPER(COALESCE(item->>'station', '')) = 'BARISTA' OR LOWER(COALESCE(item->>'category', '')) ~ 'barista|coffee|tea' THEN 'BARISTA'
             ELSE 'KITCHEN' END = $3)`,
        [startDate, endDate, station || null]
      ),
    ]);

    const consumption = consumptionResult.rows.map((row) => ({ ...row, quantity: Number(row.quantity || 0), cost: Number(row.cost || 0) }));
    const waste = wasteResult.rows.map((row) => ({ ...row, quantity: Number(row.quantity || 0), cost: Number(row.cost || 0) }));
    const sales = salesResult.rows.map((row) => ({ ...row, gross_sales: Number(row.gross_sales || 0), net_sales: Number(row.net_sales || 0), discounts: Number(row.discounts || 0) }));
    const refunds = refundsResult.rows.map((row) => ({ ...row, refund: Number(row.refund || 0) }));
    const groupedBy = (rows, key, valueKey) => Object.entries(rows.reduce((groups, row) => {
      const keyValue = row[key] || 'Unassigned';
      groups[keyValue] = (groups[keyValue] || 0) + Number(row[valueKey] || 0);
      return groups;
    }, {})).map(([name, value]) => ({ name, value }));
    const cogsByMenu = new Map();
    for (const row of consumption) {
      const key = `${row.station}::${row.menu_name}`;
      cogsByMenu.set(key, (cogsByMenu.get(key) || 0) + row.cost);
    }
    const salesByMenu = new Map(sales.map((row) => [`${row.station}::${row.menu_name}`, row.gross_sales]));
    const netSalesByMenu = new Map(sales.map((row) => [`${row.station}::${row.menu_name}`, row.net_sales]));
    const discountsByMenu = new Map(sales.map((row) => [`${row.station}::${row.menu_name}`, row.discounts]));
    const refundsByMenu = new Map();
    for (const row of refunds) {
      const key = `${row.station}::${row.menu_name}`;
      refundsByMenu.set(key, (refundsByMenu.get(key) || 0) + row.refund);
    }
    const menuItems = [...new Set([...salesByMenu.keys(), ...cogsByMenu.keys(), ...refundsByMenu.keys()])].map((key) => {
      const [department, menuName] = key.split('::');
      const grossSales = salesByMenu.get(key) || 0;
      const discounts = discountsByMenu.get(key) || 0;
      const refunds = refundsByMenu.get(key) || 0;
      const netSales = (netSalesByMenu.get(key) || 0) - refunds;
      const cogs = cogsByMenu.get(key) || 0;
      return { department, menu_name: menuName, gross_sales: grossSales, discounts, refunds, net_sales: netSales, cogs, gross_profit: netSales - cogs, gross_profit_margin: netSales > 0 ? ((netSales - cogs) / netSales) * 100 : 0 };
    }).sort((left, right) => left.menu_name.localeCompare(right.menu_name));
    const netSalesByDepartment = [...new Set([...sales.map((row) => row.station), ...refunds.map((row) => row.station)])].map((department) => ({
      name: department,
      value: sales.filter((row) => row.station === department).reduce((sum, row) => sum + row.net_sales, 0)
        - refunds.filter((row) => row.station === department).reduce((sum, row) => sum + row.refund, 0),
    }));

    res.json({
      startDate,
      endDate,
      grossSales: sales.reduce((sum, row) => sum + row.gross_sales, 0),
      discounts: sales.reduce((sum, row) => sum + row.discounts, 0),
      refunds: refunds.reduce((sum, row) => sum + row.refund, 0),
      netSales: sales.reduce((sum, row) => sum + row.net_sales, 0) - refunds.reduce((sum, row) => sum + row.refund, 0),
      cogs: consumption.reduce((sum, row) => sum + row.cost, 0),
      wasteCost: waste.reduce((sum, row) => sum + row.cost, 0),
      grossProfit: sales.reduce((sum, row) => sum + row.net_sales, 0) - refunds.reduce((sum, row) => sum + row.refund, 0) - consumption.reduce((sum, row) => sum + row.cost, 0),
      salesByDepartment: netSalesByDepartment,
      departments: groupedBy(consumption, 'station', 'cost'),
      daily: groupedBy(consumption, 'business_date', 'cost'),
      ingredients: groupedBy(consumption, 'item_name', 'cost'),
      wasteByDepartment: groupedBy(waste, 'station', 'cost'),
      menuItems,
      consumption,
      waste,
      costReviewCount: consumption.filter((row) => row.needs_cost_review).length,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/reports/low-stock', cacheSuccessfulResponse({
  resource: 'inventory-report-low-stock',
  ttlSeconds: 120,
  groups: ['inventory-reports', 'inventory-stock', 'inventory-dashboard'],
}), async (req, res) => {
  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const result = await pool.query(
      `SELECT ii.*, il.name AS location_name
       FROM public.inventory_items ii
       LEFT JOIN public.inventory_locations il ON il.id = ii.location_id
       WHERE ii.is_active = true
         AND ${shishaInventoryFilterSql('ii')}
         AND ii.current_quantity <= ii.minimum_stock_level
         AND ($1::text IS NULL OR UPPER(ii.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       ORDER BY ii.item_name ASC`,
      [station || null]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.use('/transactions', authenticateRecipeUser);

router.get('/reports/menu-items-without-recipes', cacheSuccessfulResponse({
  resource: 'inventory-report-menu-items-without-recipes',
  ttlSeconds: 120,
  groups: ['inventory-reports', 'inventory-costing', 'menus'],
}), async (req, res) => {
  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const result = await pool.query(
      `SELECT m.id, m.name, m.station, m.category, m.price
       FROM public.menus m
       LEFT JOIN public.inventory_recipes r ON (r.menu_item_id = m.id OR LOWER(m.name) = LOWER(r.menu_name)) AND r.status = 'ACTIVE'
       WHERE m.published = true AND r.id IS NULL
         AND ($1::text IS NULL OR UPPER(m.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       ORDER BY m.name ASC`,
      [station || null]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/transactions', async (req, res) => {
  try {
    const station = ROLE_STATIONS[req.inventoryActor.role];
    const result = await pool.query(
      `SELECT it.*, ii.item_name, sl.name AS source_location, dl.name AS destination_location
       FROM public.inventory_transactions it
       LEFT JOIN public.inventory_items ii ON ii.id = it.item_id
       LEFT JOIN public.inventory_locations sl ON sl.id = it.source_location_id
       LEFT JOIN public.inventory_locations dl ON dl.id = it.destination_location_id
      WHERE ($1::text IS NULL OR UPPER(it.station) IN ($1, CASE WHEN $1 = 'BAR' THEN 'BARMAN' ELSE $1 END))
       ORDER BY it.created_at DESC
      LIMIT 200`,
          [station || null]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
