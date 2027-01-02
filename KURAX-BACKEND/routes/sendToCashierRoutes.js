import express from "express";
import { randomUUID } from "node:crypto";
import pool from "../db.js";
import { updateDailySummary } from '../helpers/summaryHelper.js';
import { consumeSoldOrderItems } from '../helpers/recipeConsumption.js';
import {
  createReceivableSettlementJournalEntry,
  createSalesJournalEntry,
  getRemainingCashierQueueDiscount,
  resolvePaymentDebitAccountCode,
  resolveRevenueAccountCode,
} from '../helpers/accounting.js';
import {
  getOrderItemOriginalAmount,
  getOrderItemOutstandingAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitCount,
  getOrderItemUnitPayableAmount,
  getOrderItemUnitStates,
  getOrderPayableTotal,
} from '../helpers/complimentaryItems.js';
import {
  applyApprovedCreditToItems,
  applyUnitCreditSettlement,
} from '../helpers/approvedCreditItems.js';
import notificationService from '../helpers/notificationService.js';
import logActivity from '../utils/logsActivity.js';
import requireCashier from '../middleware/cashierAuth.js';
import { readSessionToken } from '../middleware/sessionTokens.js';
import { invalidateCacheGroups } from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';
import { buildCashierReport } from '../helpers/cashierReports.js';
import {
  isMomoTransactionIdLastFour,
  normalizeCashierCreditSplit,
  normalizeCashierPaymentLines,
} from '../helpers/cashierPayments.js';
import { applyProportionalPartialPayment } from '../helpers/cashierCreditPayments.js';
import {
  buildCashierPaymentSnapshotFromOrders,
  resolveCashierQueueItem,
  settleCashierItemUnitsForFiscalization,
} from '../helpers/cashierFiscalItems.js';
import {
  applyCashierPourPrice,
  collectCashierPourTargets,
  getCashierPourPriceKey,
  isManualPourItem,
  prepareCashierPourPricing,
} from '../helpers/cashierPourPricing.js';
import { releaseTableOwnershipIfSettled } from '../helpers/tableOwnership.js';

const router = express.Router();

function isValidReportDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function currentBusinessDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
}
const PAYMENT_REQUEST_ROLES = new Set(['WAITER', 'MANAGER', 'SUPERVISOR']);

async function consumeConfiguredServingSales({ queue, sourceOrders, businessDate, createdBy }) {
  const targetOrderId = Number(queue.item?._orderId);
  const targetItemIndex = Number(queue.item?._orderItemIndex);
  const hasUnitIndex = queue.item?._unitIndex != null
    && Number.isInteger(Number(queue.item._unitIndex));
  const targetUnitIndex = hasUnitIndex ? Number(queue.item._unitIndex) : null;
  const isUnitSale = queue.is_item === true && hasUnitIndex;
  const orderItemsById = [...sourceOrders.entries()].map(([orderId, items]) => ({
    orderId: Number(orderId),
    items: items.map((item, itemIndex) => {
      const selectedItem = queue.is_item !== true
        || Number(orderId) === targetOrderId && itemIndex === targetItemIndex;
      const unitState = isUnitSale ? getOrderItemUnitStates(item)[targetUnitIndex] : null;
      const isPayable = isUnitSale
        ? Boolean(unitState && unitState.paid !== true && unitState.voidProcessed !== true
          && getOrderItemUnitPayableAmount(item, targetUnitIndex) > 0)
        : item._rowPaid !== true && item.status !== 'VOIDED' && item.voidProcessed !== true
          && item.creditRequested !== true && !String(item.payment_method || '').toUpperCase().includes('CREDIT')
          && getOrderItemPayableAmount(item) > 0;
      const shouldConsume = selectedItem && isPayable && ['shot', 'wine_glass'].includes(
        String(item.serving_type || '').trim().toLowerCase()
      );
      if (!shouldConsume) {
        return {
          ...item,
          _rowPaid: false,
          _approvedUnitSale: false,
          _approvedCreditSale: false,
          complimentary: false,
          served: false,
        };
      }
      return {
        ...item,
        _rowPaid: true,
        _approvedUnitSale: isUnitSale,
        _orderItemIndex: itemIndex,
        ...(isUnitSale ? { quantity: 1, _unitIndex: targetUnitIndex } : {}),
      };
    }),
  })).filter((entry) => entry.items.some((item) => item._rowPaid === true));
  if (!orderItemsById.length) return null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const entry of orderItemsById) {
      const results = await consumeSoldOrderItems({
        orderId: entry.orderId,
        items: entry.items,
        businessDate,
        createdBy,
        queryable: client,
      });
      const failure = results.find((result) => ![
        'CONSUMED',
        'CONSUMED_COST_REVIEW',
        'ALREADY_CONSUMED',
      ].includes(result.status));
      if (failure) {
        await client.query('ROLLBACK');
        return failure.status === 'INSUFFICIENT_STOCK'
          ? `Not enough ${failure.ingredient || 'bottle stock'} to complete this sale.`
          : failure.message || 'Could not deduct the configured serving from inventory.';
      }
    }
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function isPendingPaymentItem(item = {}) {
  return item.voidProcessed !== true
    && String(item.status || '').toUpperCase() !== 'VOIDED'
    && item._rowPaid !== true
    && !(item.creditRequested === true && item.creditRejected !== true)
    && (item.creditRejected === true
      || !String(item.payment_method || '').toUpperCase().includes('CREDIT'));
}

function canQueueZeroAmountForMeasuredPour(items = []) {
  let hasUnpricedMeasuredPour = false;
  let outstanding = 0;

  items.forEach((item) => {
    if (!isPendingPaymentItem(item)) return;
    if (Array.isArray(item.unitStates)) {
      getOrderItemUnitStates(item).forEach((state, unitIndex) => {
        if (!state || state.paid === true || state.voidProcessed === true
          || state.voidRequested === true || state.creditRequested === true) return;
        const payable = getOrderItemUnitPayableAmount(item, unitIndex);
        const due = Math.max(0, payable - Number(state.paidAmount || 0));
        outstanding += due;
        if (isManualPourItem(item) && payable <= 0) hasUnpricedMeasuredPour = true;
      });
      return;
    }

    const payable = getOrderItemPayableAmount(item);
    const due = Math.max(0, payable - getOrderItemPaidAmount(item));
    outstanding += due;
    if (isManualPourItem(item) && payable <= 0 && getOrderItemPaidAmount(item) <= 0) {
      hasUnpricedMeasuredPour = true;
    }
  });

  return hasUnpricedMeasuredPour && outstanding <= 0;
}

async function authenticatePaymentRequestStaff(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice('Bearer '.length).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in to manage payment requests.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Staff session is invalid or has expired.' });
  }

  const role = String(session.role || '').toUpperCase();
  if (session.scope !== 'restaurant' || !Number.isInteger(Number(session.id))
    || Number(session.id) < 1
    || !PAYMENT_REQUEST_ROLES.has(role)) {
    return res.status(403).json({ error: 'Only waiters, managers, and supervisors can manage these payment requests.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false
      || String(actor.role || '').toUpperCase() !== role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    req.paymentRequestActor = actor;
    return next();
  } catch (error) {
    console.error('Payment request staff authentication failed:', error);
    return res.status(500).json({ error: 'Could not verify staff access.' });
  }
}

function parseQueueItem(value) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' ? value : null;
}

function parseQueueItems(value) {
  const parsed = parseQueueItem(value);
  if (Array.isArray(parsed)) return parsed;
  return parsed && typeof parsed === 'object' ? [parsed] : [];
}

function hasQueueUnitIndex(item) {
  return item?._unitIndex !== undefined
    && item?._unitIndex !== null
    && Number.isInteger(Number(item._unitIndex));
}

function getQueueOrderIds(value) {
  let normalized = value;
  if (typeof value === 'string') {
    try {
      normalized = JSON.parse(value);
    } catch {
      normalized = value;
    }
  }
  return [...new Set(parseOrderIds(normalized).filter(id => Number.isInteger(id) && id > 0))];
}

// ─── HELPER: derive order status from its items array ────────────────────────
function deriveOrderStatus(items, fallback = 'Pending') {
  if (!Array.isArray(items) || items.length === 0) return fallback;

  let paidCount    = 0;
  let creditCount  = 0;
  let pendingCount = 0;
  let voidedCount  = 0;

  items.forEach(item => {
    const isCredit  = item.creditRequested === true ||
                      (item.payment_method || '').toUpperCase().includes('CREDIT');
    if (Array.isArray(item.unitStates)) {
      item.unitStates.forEach(state => {
        if (state?.voidProcessed === true) voidedCount++;
        else if (state?.creditRequested === true || isCredit) creditCount++;
        else if (state?.paid === true) paidCount++;
        else pendingCount++;
      });
      return;
    }
    if (item.voidProcessed === true || item.status === 'VOIDED') voidedCount++;
    else if (!isCredit && item._rowPaid === true) paidCount++;
    else if (isCredit) creditCount++;
    else pendingCount++;
  });

  const activeCount = paidCount + creditCount + pendingCount;
  if (activeCount === 0)                                          return 'Voided';
  if (paidCount === activeCount)                                  return 'Paid';
  if (paidCount > 0 && (creditCount > 0 || pendingCount > 0))   return 'Partially Paid';
  if (creditCount > 0 && paidCount === 0)                        return 'Credit';
  return 'Pending';
}

// ─── HELPER: get table_name from order_ids ───────────────────────────────────
async function getTableNameFromOrderIds(orderIds) {
  if (!orderIds || orderIds.length === 0) return null;
  try {
    const result = await pool.query(
      `SELECT table_name FROM orders WHERE id = $1 LIMIT 1`,
      [orderIds[0]]
    );
    return result.rows[0]?.table_name || null;
  } catch (err) {
    console.error("Error fetching table_name:", err.message);
    return null;
  }
}

// ─── HELPER: get waiter name from order_ids ──────────────────────────────────
async function getStaffNameFromOrderIds(orderIds, fallback = null) {
  if (!orderIds || orderIds.length === 0) return fallback;
  try {
    const result = await pool.query(
      `SELECT staff_name FROM orders WHERE id = $1 LIMIT 1`,
      [orderIds[0]]
    );
    return result.rows[0]?.staff_name || fallback || null;
  } catch (err) {
    console.error("Error fetching staff_name:", err.message);
    return fallback || null;
  }
}

// ─── HELPER: parse order_ids from various shapes ─────────────────────────────
function parseOrderIds(order_ids) {
  if (!Array.isArray(order_ids)) {
    if (typeof order_ids === 'number' || typeof order_ids === 'string') {
      return [parseInt(order_ids)];
    }
    if (typeof order_ids === 'object' && order_ids !== null) {
      return Object.values(order_ids).map(id => parseInt(id));
    }
    return [];
  }
  return order_ids.map(id => parseInt(id));
}

async function findPendingComplimentaryRequest(orderIds, { isItem = false, item } = {}) {
  const ids = [...new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0))];
  const itemOrderId = Number(item?._orderId);
  const itemIndex = Number(item?._orderItemIndex);
  if (isItem && Number.isInteger(itemOrderId) && itemOrderId > 0
    && Number.isInteger(itemIndex) && itemIndex >= 0) {
    const result = await pool.query(
      'SELECT id, items FROM public.orders WHERE id = $1',
      [itemOrderId]
    );
    const row = result.rows[0];
    if (!row) return false;
    const items = Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]');
    if (!Array.isArray(items)) throw new Error(`Order #${itemOrderId} has invalid item data.`);
    return items[itemIndex]?.complimentaryRequestPending === true;
  }
  if (!ids.length) return false;
  const result = await pool.query(
    'SELECT items FROM public.orders WHERE id = ANY($1::int[])',
    [ids]
  );
  return result.rows.some((row) => {
    const items = Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]');
    if (!Array.isArray(items)) throw new Error('An order has invalid item data.');
    return items.some((orderItem) => orderItem.complimentaryRequestPending === true);
  });
}

async function getSaleRevenueBreakdown(orderIds, {
  item,
  isItem,
  amount,
  pourOverrides,
  sourceOrders,
  includeCreditRequested = false,
  queryable = pool,
}) {
  const itemTotals = new Map();
  const addItem = (sourceItem, orderId = null, itemIndex = null, selectedUnitIndex = null) => {
    let orderItem = applyCashierPourPrice(
      sourceItem,
      pourOverrides?.get(getCashierPourPriceKey(orderId, itemIndex))
    );
    if (Array.isArray(orderItem?.unitStates)) {
      orderItem.unitStates.forEach((state, unitIndex) => {
        if (!state) return;
        orderItem = applyCashierPourPrice(
          orderItem,
          pourOverrides?.get(getCashierPourPriceKey(orderId, itemIndex, unitIndex))
        );
      });
    }
    if (!orderItem || orderItem.voidProcessed === true || orderItem.status === 'VOIDED'
      || orderItem._rowPaid === true
      || (orderItem.creditRequested === true && !includeCreditRequested)
      || String(orderItem.payment_method || '').toUpperCase().includes('CREDIT')) return;
    const station = String(orderItem.station || 'kitchen').trim().toLowerCase();
    const department = ['kitchen', 'food', 'bar', 'barman', 'barista', 'other'].includes(station)
      ? station
      : 'other';
    const accountCode = resolveRevenueAccountCode(department);
    let itemAmount;
    if (selectedUnitIndex !== null && selectedUnitIndex !== undefined) {
      const state = orderItem.unitStates?.[selectedUnitIndex];
      if (!state || state.paid === true || state.voidProcessed === true
        || state.voidRequested === true || (state.creditRequested === true && !includeCreditRequested)) return;
      itemAmount = Math.max(
        0,
        getOrderItemUnitPayableAmount(orderItem, selectedUnitIndex) - Number(state.paidAmount || 0)
      );
    } else if (Array.isArray(orderItem.unitStates)) {
      itemAmount = orderItem.unitStates.reduce((total, state, unitIndex) => {
        if (!state || state.paid === true || state.voidProcessed === true
          || state.voidRequested === true || (state.creditRequested === true && !includeCreditRequested)) return total;
        return total + Math.max(
          0,
          getOrderItemUnitPayableAmount(orderItem, unitIndex) - Number(state.paidAmount || 0)
        );
      }, 0);
    } else {
      itemAmount = Math.max(0, getOrderItemPayableAmount(orderItem) - getOrderItemPaidAmount(orderItem));
    }
    if (itemAmount > 0) itemTotals.set(accountCode, (itemTotals.get(accountCode) || 0) + itemAmount);
  };

  if (isItem && item) {
    const orderId = item._orderId == null ? null : Number(item._orderId);
    const itemIndex = item._orderItemIndex == null ? null : Number(item._orderItemIndex);
    const sourceItem = sourceOrders?.get(orderId)?.[itemIndex] || item;
    addItem(sourceItem, orderId, itemIndex, item._unitIndex);
  } else if (orderIds.length) {
    const result = await queryable.query(
      'SELECT id, items FROM public.orders WHERE id = ANY($1::int[])',
      [orderIds]
    );
    for (const row of result.rows) {
      let items = row.items;
      if (typeof items === 'string') {
        try { items = JSON.parse(items); } catch { items = []; }
      }
      if (Array.isArray(items)) {
        items.forEach((orderItem, itemIndex) => addItem(orderItem, Number(row.id), itemIndex));
      }
    }
  }

  const total = Number(amount);
  const sourceTotal = [...itemTotals.values()].reduce((sum, value) => sum + value, 0);
  if (!itemTotals.size || sourceTotal <= 0) return [{ accountCode: '4001', amount: total }];

  const entries = [...itemTotals.entries()];
  let allocated = 0;
  return entries.map(([accountCode, value], index) => {
    const allocatedAmount = index === entries.length - 1
      ? Math.round((total - allocated) * 100) / 100
      : Math.round((total * value / sourceTotal) * 100) / 100;
    allocated += allocatedAmount;
    return { accountCode, amount: allocatedAmount };
  }).filter((line) => line.amount > 0);
}

async function confirmSplitCashierPayment({
  queueId,
  payments,
  confirmedBy,
  confirmedByStaffId,
  businessDate,
  manualPourPrices,
  cashier,
}) {
  const client = await pool.connect();
  let orderIds = [];
  let createdOrderIds = [];
  const efrisPaymentGroupId = randomUUID();
  const fiscalItems = [];
  let tableName = 'WALK-IN';
  let requestedBy = 'Cashier';
  let amountDue;
  let grossAmountForSummary = 0;
  try {
    await client.query('BEGIN');
    const queueResult = await client.query(
      'SELECT * FROM public.cashier_queue WHERE id = $1 FOR UPDATE',
      [queueId]
    );
    const queue = queueResult.rows[0];
    if (!queue) throw new Error('Queue item not found.');
    if (queue.public_order_ref) throw new Error('Website orders must use the public-order payment flow.');
    if (queue.status === 'Confirmed') {
      await client.query('ROLLBACK');
      return { alreadyConfirmed: true };
    }
    if (queue.status !== 'Pending') throw new Error('This request is no longer waiting for cashier processing.');

    const queueItem = parseQueueItem(queue.item);
    queue.item = queueItem;
    orderIds = [...new Set([
      ...parseOrderIds(queue.order_ids || []),
      Number(queueItem?._orderId),
    ].filter((orderId) => Number.isInteger(orderId) && orderId > 0))];
    tableName = queue.table_name || tableName;
    requestedBy = queue.requested_by || requestedBy;
    const discountResult = await client.query(
      `SELECT COALESCE(SUM(original_bill_amount), 0) AS original_bill_amount
       FROM public.special_bill_discount_audit
       WHERE queue_id = $1`,
      [queueId]
    );
    const originalBillAmount = Number(discountResult.rows[0]?.original_bill_amount) || 0;
    const discountAmount = await getRemainingCashierQueueDiscount(client, queueId);
    const waiterName = orderIds.length
      ? await getStaffNameFromOrderIds(orderIds, requestedBy)
      : requestedBy;

    const sourceOrdersResult = orderIds.length
      ? await client.query(
        'SELECT id, items FROM public.orders WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [orderIds]
      )
      : { rows: [] };
    const sourceOrders = new Map(sourceOrdersResult.rows.map((row) => {
      let items = row.items;
      if (typeof items === 'string') items = JSON.parse(items || '[]');
      return [Number(row.id), Array.isArray(items) ? items : []];
    }));
    if (orderIds.some((orderId) => !sourceOrders.has(orderId))) {
      throw new Error('A source order is no longer available.');
    }

    const selectedQueueItem = queue.is_item === true
      ? resolveCashierQueueItem(queueItem, sourceOrders)
      : null;
    if (queue.is_item === true && !selectedQueueItem) {
      throw new Error('The selected item could not be matched to one source item.');
    }
    if (selectedQueueItem) {
      Object.assign(queueItem, {
        _orderId: selectedQueueItem.orderId,
        _orderItemIndex: selectedQueueItem.itemIndex,
      });
      queue.item = queueItem;
    }
    const pourPricing = prepareCashierPourPricing({
      queue,
      sourceOrders,
      priceEntries: manualPourPrices,
      cashier,
    });
    amountDue = pourPricing?.amount ?? Number(queue.amount);
    grossAmountForSummary = originalBillAmount > 0
      ? originalBillAmount + Number(pourPricing?.amountDelta || 0)
      : amountDue;
    if (Math.round(payments.reduce((total, payment) => total + payment.amount, 0) * 100)
      !== Math.round(amountDue * 100)) {
      throw new Error('Payment allocations must equal the cashier-priced amount due.');
    }
    for (const [paymentIndex, payment] of payments.entries()) {
      const revenueBreakdown = await getSaleRevenueBreakdown(orderIds, {
        item: queueItem,
        isItem: queue.is_item,
        amount: payment.amount,
        pourOverrides: pourPricing?.overrides,
        sourceOrders,
        queryable: client,
      });
      const orderResult = await client.query(
        `INSERT INTO public.orders
           (original_order_ids, table_name, payment_method, total, status,
            staff_name, staff_id, payment_confirmed, paid_at, transaction_id,
            is_archived, created_at, date, business_date, efris_payment_group_id)
         VALUES ($1::jsonb, $2, $3, $4, 'Paid', $5, $6, true, NOW(), $7,
                 false, NOW(), $8::date, $8::date, $9)
         RETURNING id`,
        [
          JSON.stringify(orderIds),
          tableName,
          payment.method.toLowerCase(),
          payment.amount,
          waiterName || requestedBy,
          queue.staff_id || null,
          payment.transaction_id,
          businessDate,
          efrisPaymentGroupId,
        ]
      );
      const createdOrderId = Number(orderResult.rows[0].id);
      createdOrderIds.push(createdOrderId);
      await createSalesJournalEntry({
        amount: payment.amount,
        discountAmount: paymentIndex === 0 ? discountAmount : 0,
        paymentMethod: payment.method,
        revenueBreakdown,
        description: `Cashier split sale · ${tableName}`,
        sourceTransaction: `cashier_queue:${queueId}:payment:${createdOrderId}`,
        postedBy: confirmedBy || 'Cashier',
        postedByStaffId: confirmedByStaffId,
        entryDate: businessDate,
        queryable: client,
      });
    }

    const isUnitRequest = queue.is_item === true
      && Number.isInteger(Number(queue.item?._unitIndex));
    for (const [orderId, items] of sourceOrders) {
      let updated = false;
      const unitPaidItems = [];
      const updatedItems = items.map((item, itemIndex) => {
        let effectiveItem = applyCashierPourPrice(
          item,
          pourPricing?.overrides.get(getCashierPourPriceKey(orderId, itemIndex))
        );
        if (Array.isArray(item.unitStates)) {
          item.unitStates.forEach((state, unitIndex) => {
            if (!state) return;
            effectiveItem = applyCashierPourPrice(
              effectiveItem,
              pourPricing?.overrides.get(getCashierPourPriceKey(orderId, itemIndex, unitIndex))
            );
          });
        }
        const selected = queue.is_item === true
          && selectedQueueItem?.orderId === orderId
          && selectedQueueItem?.itemIndex === itemIndex;
        const nextItem = { ...effectiveItem };

        if (isUnitRequest && selected) {
          const unitIndex = Number(queue.item._unitIndex);
          const states = getOrderItemUnitStates(effectiveItem);
          const state = states[unitIndex];
          if (!state || state.paymentRequested !== true
            || Number(state.cashierQueueId) !== Number(queueId)
            || state.paid === true || state.voidProcessed === true || state.voidRequested === true) {
            throw new Error('The selected item unit is no longer payable.');
          }
          const paidAmount = getOrderItemUnitPayableAmount(effectiveItem, unitIndex);
          if (paidAmount <= 0) throw new Error('The selected item unit has no payable balance.');
          states[unitIndex] = {
            ...state,
            paid: true,
            paidAmount,
            paymentRequested: false,
            cashierQueueId: null,
            paidAt: new Date().toISOString(),
            paymentMethod: 'Split',
            transactionId: null,
          };
          nextItem.unitStates = states;
          const activeUnits = states.filter((unit) => unit?.voidProcessed !== true);
          nextItem._rowPaid = activeUnits.length > 0 && activeUnits.every((unit) => unit?.paid === true);
          nextItem.paidAmount = getOrderItemPaidAmount(nextItem);
          const unitGrossAmount = getOrderItemOriginalAmount(effectiveItem) / states.length;
          const paidUnitItem = {
            ...effectiveItem,
            quantity: 1,
            price: unitGrossAmount,
            originalUnitPrice: unitGrossAmount,
            originalLineAmount: unitGrossAmount,
            payableAmount: paidAmount,
            paidAmount,
            line_total: paidAmount,
            _rowPaid: true,
            unitStates: undefined,
            _unitIndex: unitIndex,
            _unitCount: states.length,
            _orderItemIndex: itemIndex,
            _approvedUnitSale: true,
            paid_at: new Date().toISOString(),
            payment_confirmed: true,
            payment_method: 'Split',
            paymentRequested: false,
          };
          unitPaidItems.push(paidUnitItem);
          fiscalItems.push(paidUnitItem);
          updated = true;
          return nextItem;
        }

        if (selected && queue.is_item === true) {
          if (effectiveItem._rowPaid !== true && getOrderItemPayableAmount(effectiveItem) > 0) {
            const paidAmount = Math.max(
              0,
              getOrderItemPayableAmount(effectiveItem) - getOrderItemPaidAmount(effectiveItem)
            );
            nextItem._rowPaid = true;
            nextItem.paidAmount = getOrderItemPayableAmount(effectiveItem);
            nextItem.paid_at = new Date().toISOString();
            nextItem.payment_confirmed = true;
            nextItem.payment_method = 'Split';
            nextItem.transaction_id = null;
            updated = true;
            if (paidAmount > 0) {
              fiscalItems.push({
                ...nextItem,
                payableAmount: paidAmount,
                paidAmount,
                payment_method: 'Split',
              });
            }
          }
          if (item.paymentRequested === true) {
            nextItem.paymentRequested = false;
            updated = true;
          }
          return nextItem;
        }

        if (!queue.is_item && Array.isArray(item.unitStates)) {
          const states = getOrderItemUnitStates(effectiveItem);
          states.forEach((state, unitIndex) => {
            if (!state || state.paid === true || state.voidProcessed === true
              || state.voidRequested === true || state.creditRequested === true) return;
            const paidAmount = getOrderItemUnitPayableAmount(effectiveItem, unitIndex);
            if (paidAmount <= 0) return;
            states[unitIndex] = {
              ...state,
              paid: true,
              paidAmount,
              paidAt: new Date().toISOString(),
              paymentMethod: 'Split',
              transactionId: null,
            };
            const unitGrossAmount = getOrderItemOriginalAmount(effectiveItem) / states.length;
            const paidUnitItem = {
              ...effectiveItem,
              quantity: 1,
              price: unitGrossAmount,
              originalUnitPrice: unitGrossAmount,
              originalLineAmount: unitGrossAmount,
              payableAmount: paidAmount,
              paidAmount,
              line_total: paidAmount,
              _rowPaid: true,
              unitStates: undefined,
              _unitIndex: unitIndex,
              _unitCount: states.length,
              _orderItemIndex: itemIndex,
              _approvedUnitSale: true,
              paid_at: new Date().toISOString(),
              payment_confirmed: true,
              payment_method: 'Split',
            };
            unitPaidItems.push(paidUnitItem);
            fiscalItems.push(paidUnitItem);
            updated = true;
          });
          nextItem.unitStates = states;
          const activeUnits = states.filter((unit) => unit?.voidProcessed !== true);
          nextItem._rowPaid = activeUnits.length > 0 && activeUnits.every((unit) => unit?.paid === true);
          nextItem.paidAmount = getOrderItemPaidAmount(nextItem);
        } else if (!queue.is_item && effectiveItem._rowPaid !== true
          && getOrderItemPayableAmount(effectiveItem) > 0
          && item.creditRequested !== true
          && item.status !== 'VOIDED'
          && item.voidProcessed !== true
          && !String(item.payment_method || '').toUpperCase().includes('CREDIT')) {
          const paidAmount = Math.max(
            0,
            getOrderItemPayableAmount(effectiveItem) - getOrderItemPaidAmount(effectiveItem)
          );
          nextItem._rowPaid = true;
          nextItem.paidAmount = getOrderItemPayableAmount(effectiveItem);
          nextItem.paid_at = new Date().toISOString();
          nextItem.payment_confirmed = true;
          nextItem.payment_method = 'Split';
          nextItem.transaction_id = null;
          updated = true;
          if (paidAmount > 0) {
            fiscalItems.push({
              ...nextItem,
              payableAmount: paidAmount,
              paidAmount,
              payment_method: 'Split',
            });
          }
        }

        if (item.paymentRequested === true) {
          nextItem.paymentRequested = false;
          updated = true;
        }
        return nextItem;
      });

      if (updated) {
        await client.query(
          'UPDATE public.orders SET items = $1::jsonb, updated_at = NOW() WHERE id = $2',
          [JSON.stringify(updatedItems), orderId]
        );
      }
      await consumeSoldOrderItems({
        orderId,
        items: unitPaidItems.length ? unitPaidItems : isUnitRequest ? [] : updatedItems,
        businessDate,
        createdBy: confirmedBy || 'Cashier',
        queryable: client,
      });
    }

    const fiscalTotal = fiscalItems.reduce((sum, item) => sum + Number(item.payableAmount || 0), 0);
    if (fiscalItems.length === 0 || Math.abs(fiscalTotal - amountDue) > 0.01) {
      throw new Error(
        `Cashier split fiscal items (${fiscalTotal.toFixed(2)}) do not match the amount paid (${Number(amountDue).toFixed(2)}).`
      );
    }
    await client.query(
      `UPDATE public.orders
       SET items = $1::jsonb,
           efris_fiscal_items = $1::jsonb
       WHERE id = ANY($2::int[])`,
      [JSON.stringify(fiscalItems), createdOrderIds]
    );

    for (const orderId of orderIds) {
      const result = await client.query('SELECT items FROM public.orders WHERE id = $1', [orderId]);
      let items = result.rows[0]?.items;
      if (typeof items === 'string') items = JSON.parse(items || '[]');
      if (!Array.isArray(items)) continue;
      const activeUnpaid = items.some((item) => {
        if (item.creditRequested === true || String(item.payment_method || '').toUpperCase().includes('CREDIT')) return false;
        if (Array.isArray(item.unitStates)) {
          return item.unitStates.some((state) => state?.voidProcessed !== true
            && state?.paid !== true && state?.creditRequested !== true);
        }
        return item.status !== 'VOIDED' && item.voidProcessed !== true && item._rowPaid !== true;
      });
      await client.query(
        `UPDATE public.orders SET sent_to_cashier = true, is_archived = $1, updated_at = NOW() WHERE id = $2`,
        [!activeUnpaid, orderId]
      );
    }

    await client.query(
      `UPDATE public.cashier_queue
       SET status = 'Confirmed', method = 'Split', amount = $5, payment_details = $1::jsonb,
           confirmed_by = $2, confirmed_by_staff_id = $3, confirmed_at = NOW(), transaction_id = NULL,
           business_date = $4::date
       WHERE id = $6`,
      [JSON.stringify(payments), confirmedBy || 'Cashier', confirmedByStaffId, businessDate, amountDue, queueId]
    );
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['cashier-queue', 'orders', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
      payload: { source: 'cashier-split-confirmed', queueId, orderIds: createdOrderIds },
      eventKey: `cashier-split-confirmed:${queueId}`,
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  let grossAllocated = 0;
  for (const [index, payment] of payments.entries()) {
    const grossAmount = index === payments.length - 1
      ? Math.round((grossAmountForSummary - grossAllocated) * 100) / 100
      : Math.round((grossAmountForSummary * payment.amount / payments.reduce((total, line) => total + line.amount, 0)) * 100) / 100;
    grossAllocated += grossAmount;
    await updateDailySummary({
      amount: payment.amount,
      grossAmount,
      method: payment.method,
      date: businessDate,
    });
  }
  await invalidateCacheGroups([
    'cashier-queue',
    'orders',
    'daily-summary',
    'accountant-today',
    'monthly-profit',
    'accounting-reports',
    'historical-summary',
  ]);
  await logActivity(pool, 'SALE',
    `${tableName} — ${payments.map((payment) => `UGX ${Number(payment.amount).toLocaleString()} ${payment.method}`).join(' + ')} confirmed by ${confirmedBy || 'Cashier'}`,
    { queue_id: queueId, method: 'Split', payments, new_order_ids: createdOrderIds }
  );
  return { orderIds: createdOrderIds, tableName, requestedBy, amount: amountDue };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/cashier-ops/send-to-cashier
// ─────────────────────────────────────────────────────────────────────────────
router.post("/send-to-cashier", async (req, res) => {
  let {
    order_ids, table_name, label, amount,
    is_item = false, item, requested_by, staff_id,
    split_payments,
  } = req.body;

  if (Array.isArray(split_payments) && split_payments.length) {
    return res.status(400).json({ error: 'Payment methods and splits must be entered by the cashier.' });
  }
  if (amount === undefined || amount === null || !Number.isFinite(Number(amount)) || Number(amount) < 0) {
    return res.status(400).json({ error: 'A valid payment amount is required.' });
  }
  if (Number(amount) === 0
    && !(is_item && isManualPourItem(item))
    && !(Array.isArray(order_ids) && order_ids.length > 0)) {
    return res.status(400).json({ error: 'A zero-value request is only allowed for a measured pour awaiting cashier pricing.' });
  }

  console.log("🔵 SEND-TO-CASHIER Request:", { amount, is_item, order_ids, table_name, requested_by });

  const sourceOrderIds = parseOrderIds(order_ids);
  if (is_item && item?._orderId) sourceOrderIds.push(Number(item._orderId));
  try {
    if (await findPendingComplimentaryRequest(sourceOrderIds, { isItem: is_item, item })) {
      return res.status(409).json({
        error: 'A complimentary request for this order is awaiting cashier review. Resolve it before requesting payment.',
      });
    }
  } catch (error) {
    console.error('Could not verify pending complimentary requests before payment:', error);
    return res.status(500).json({ error: 'Could not verify complimentary request status. Please retry.' });
  }

  if (is_item && item?._orderId && Number.isInteger(Number(item?._orderItemIndex))
    && !hasQueueUnitIndex(item)) {
    const orderId = Number(item._orderId);
    const itemIndex = Number(item._orderItemIndex);
    const client = await pool.connect();
    let queueId;
    let itemAmount;
    try {
      await client.query('BEGIN');
      const orderResult = await client.query(
        'SELECT items FROM public.orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      if (!orderResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Order not found.' });
      }
      const orderItems = Array.isArray(orderResult.rows[0].items)
        ? orderResult.rows[0].items
        : JSON.parse(orderResult.rows[0].items || '[]');
      const orderItem = orderItems[itemIndex];
      const isRejectedCredit = orderItem?.creditRejected === true;
      if (!orderItem || orderItem.name !== item.name
        || String(orderItem.status || '').toUpperCase() === 'VOIDED' || orderItem.voidProcessed === true
        || orderItem.voidRequested === true || orderItem.paymentRequested === true
        || orderItem._rowPaid === true || Boolean(orderItem.paid_at)
        || (orderItem.creditRequested === true && !isRejectedCredit)
        || (!isRejectedCredit && String(orderItem.payment_method || '').toUpperCase().includes('CREDIT'))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The selected item is no longer payable.' });
      }
      itemAmount = getOrderItemOutstandingAmount(orderItem);
      if (itemAmount <= 0 && !isManualPourItem(orderItem)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The selected item has no payable balance.' });
      }
      const sourceIds = Array.from(new Set([...parseOrderIds(order_ids), orderId]));
      const queueResult = await client.query(
        `INSERT INTO cashier_queue
           (order_ids, table_name, label, method, amount, is_item, item,
            requested_by, staff_id, credit_name, credit_phone, credit_pay_by,
            status, created_at, business_date)
         VALUES ($1::jsonb, $2, $3, NULL, $4, true, $5::jsonb, $6, $7, NULL, NULL, NULL, 'Pending', NOW(), $8::date)
         RETURNING id`,
        [
          JSON.stringify(sourceIds),
          table_name || orderItem.table_name || 'WALK-IN',
          label || orderItem.name,
          itemAmount,
          JSON.stringify({ ...item, quantity: 1 }),
          requested_by || null,
          staff_id || null,
          req.businessDate,
        ]
      );
      queueId = Number(queueResult.rows[0].id);
      orderItems[itemIndex] = {
        ...orderItem,
        paymentRequested: true,
        creditRequested: false,
        creditRejected: false,
        creditStatus: null,
        creditRejectionReason: null,
        cashierQueueId: queueId,
        payment_method: isRejectedCredit
          && String(orderItem.payment_method || '').toUpperCase().includes('CREDIT')
          ? null
          : orderItem.payment_method,
      };
      await client.query(
        `UPDATE public.orders SET items = $1::jsonb, sent_to_cashier = true, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(orderItems), orderId]
      );
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['cashier-queue', 'orders', 'credits', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-payment-request', queueId },
        eventKey: `cashier-payment-request:${queueId}`,
      });
      await client.query('COMMIT');
      await invalidateCacheGroups([
        'cashier-queue',
        'orders',
        'credits',
        'daily-summary',
        'accountant-today',
        'monthly-profit',
        'accounting-reports',
        'historical-summary',
      ]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    const notification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CASHIER_PAYMENT_REQUEST',
      title: 'New payment request',
      body: `${requested_by || 'A staff member'} sent ${table_name || 'WALK-IN'} a payment request for UGX ${Number(itemAmount).toLocaleString()}.`,
      referenceId: queueId,
      referenceType: 'cashier_queue',
      link: '/cashier',
    });
    console.log(`[CASHIER PAYMENT REQUEST] Item queue ID: ${queueId}; notifications sent: ${notification.sent || 0}, failed: ${notification.failed || 0}`);
    return res.json({ success: true, queue_id: queueId });
  }

  if (is_item && hasQueueUnitIndex(item)) {
    if (!item?._orderId || !Number.isInteger(Number(item?._orderItemIndex))) {
      return res.status(400).json({ error: 'A valid item unit is required.' });
    }
    const orderId = Number(item._orderId);
    const itemIndex = Number(item._orderItemIndex);
    const unitIndex = Number(item._unitIndex);
    const client = await pool.connect();
    let queueId;
    let unitAmount;
    try {
      await client.query('BEGIN');
      const orderResult = await client.query(
        'SELECT items FROM public.orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      if (!orderResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Order not found.' });
      }
      const orderItems = Array.isArray(orderResult.rows[0].items)
        ? orderResult.rows[0].items
        : JSON.parse(orderResult.rows[0].items || '[]');
      const orderItem = orderItems[itemIndex];
      const unitStates = orderItem ? getOrderItemUnitStates(orderItem) : [];
      const unitState = unitStates[unitIndex];
      const isRejectedCredit = unitState?.creditRejected === true
        || orderItem?.creditRejected === true;
      if (!orderItem || orderItem.name !== item.name || getOrderItemUnitCount(orderItem) < 2
        || !unitState || orderItem.voidRequested === true || unitState.paid === true
        || unitState.voidRequested === true || unitState.voidProcessed === true
        || unitState.paymentRequested === true
        || (unitState.creditRequested === true && !isRejectedCredit)
        || orderItem._rowPaid === true || Boolean(orderItem.paid_at)
        || (orderItem.creditRequested === true && !isRejectedCredit)
        || (!isRejectedCredit && String(orderItem.payment_method || '').toUpperCase().includes('CREDIT'))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The selected item unit is no longer payable.' });
      }
      unitAmount = Math.max(
        0,
        getOrderItemUnitPayableAmount(orderItem, unitIndex) - Number(unitState.paidAmount || 0)
      );
      if (unitAmount <= 0 && !isManualPourItem(orderItem)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The selected item unit has no payable balance.' });
      }
      const sourceIds = Array.from(new Set([...parseOrderIds(order_ids), orderId]));
      const queueResult = await client.query(
        `INSERT INTO cashier_queue
           (order_ids, table_name, label, method, amount, is_item, item,
            requested_by, staff_id, credit_name, credit_phone, credit_pay_by,
            status, created_at, business_date)
           VALUES ($1::jsonb, $2, $3, NULL, $4, true, $5::jsonb, $6, $7, NULL, NULL, NULL, 'Pending', NOW(), $8::date)
         RETURNING id`,
        [
          JSON.stringify(sourceIds),
          table_name || orderItem.table_name || 'WALK-IN',
          label || `${orderItem.name} · Unit ${unitIndex + 1}`,
          unitAmount,
          JSON.stringify({ ...item, quantity: 1 }),
          requested_by || null,
          staff_id || null,
          req.businessDate,
        ]
      );
      queueId = Number(queueResult.rows[0].id);
      unitStates[unitIndex] = {
        ...unitState,
        paymentRequested: true,
        creditRequested: false,
        creditRejected: false,
        creditStatus: null,
        creditRejectionReason: null,
        cashierQueueId: queueId,
      };
      const hasPendingCreditUnit = unitStates.some((state) =>
        state?.creditRequested === true && state?.creditRejected !== true
      );
      const hasRejectedCredit = unitStates.some((state) => state?.creditRejected === true);
      orderItems[itemIndex] = {
        ...orderItem,
        unitStates,
        creditRequested: hasPendingCreditUnit,
        creditRejected: !hasPendingCreditUnit && hasRejectedCredit,
        payment_method: !hasPendingCreditUnit
          && String(orderItem.payment_method || '').toUpperCase().includes('CREDIT')
          ? null
          : orderItem.payment_method,
      };
      await client.query(
        `UPDATE public.orders SET items = $1::jsonb, sent_to_cashier = true, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(orderItems), orderId]
      );
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['cashier-queue', 'orders', 'credits', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-payment-request', queueId },
        eventKey: `cashier-payment-request:${queueId}`,
      });
      await client.query('COMMIT');
      await invalidateCacheGroups([
        'cashier-queue',
        'orders',
        'credits',
        'daily-summary',
        'accountant-today',
        'monthly-profit',
        'accounting-reports',
        'historical-summary',
      ]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    const notification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CASHIER_PAYMENT_REQUEST',
      title: 'New payment request',
      body: `${requested_by || 'A staff member'} sent ${table_name || 'WALK-IN'} a payment request for UGX ${Number(unitAmount).toLocaleString()}.`,
      referenceId: queueId,
      referenceType: 'cashier_queue',
      link: '/cashier',
    });
    console.log(`[CASHIER PAYMENT REQUEST] Unit queue ID: ${queueId}; notifications sent: ${notification.sent || 0}, failed: ${notification.failed || 0}`);
    return res.json({ success: true, queue_id: queueId });
  }

  // ── Single payment ────────────────────────────────────────────────────────
  const formattedOrderIds = parseOrderIds(order_ids);

  if (!table_name && formattedOrderIds.length > 0) {
    table_name = await getTableNameFromOrderIds(formattedOrderIds);
  }
  if (!table_name) table_name = "WALK-IN";

  try {
    if (formattedOrderIds.length) {
      const sourceResult = await pool.query(
        'SELECT id, items FROM public.orders WHERE id = ANY($1::int[])',
        [formattedOrderIds]
      );
      const sourceOrders = sourceResult.rows.map((row) => ({
        ...row,
        items: Array.isArray(row.items) ? row.items : JSON.parse(row.items || '[]'),
      }));
      const selectedItems = sourceOrders.flatMap((order) => order.items.map((orderItem, index) => ({
        orderId: order.id,
        index,
        item: orderItem,
      })));
      const containsComplimentary = selectedItems.some(({ item: orderItem }) =>
        orderItem.complimentary === true || Number(orderItem.complimentaryWaivedAmount || 0) > 0
      );

      if (containsComplimentary) {
        let chargeableItems = selectedItems.filter(({ item: orderItem }) =>
          orderItem.status !== 'VOIDED'
          && orderItem.voidProcessed !== true
          && (Array.isArray(orderItem.unitStates)
            ? orderItem.unitStates.some((state) => state?.voidProcessed !== true && state?.paid !== true
              && state?.paymentRequested !== true && state?.voidRequested !== true
              && !(state?.creditRequested === true && state?.creditRejected !== true))
            : orderItem._rowPaid !== true)
          && orderItem.paymentRequested !== true
          && !(orderItem.creditRequested === true && orderItem.creditRejected !== true)
          && (orderItem.creditRejected === true
            || !String(orderItem.payment_method || '').toUpperCase().includes('CREDIT'))
        );
        if (is_item) {
          chargeableItems = chargeableItems.filter(({ orderId, index, item: orderItem }) =>
            item?._orderItemIndex !== undefined
              ? index === Number(item._orderItemIndex) && (item?._orderId === undefined || orderId === Number(item._orderId))
              : orderItem.name === item?.name
          );
          if (chargeableItems.length !== 1) {
            return res.status(409).json({ error: 'The selected item is no longer payable or could not be identified uniquely.' });
          }
        }
        amount = chargeableItems.reduce(
          (total, entry) => total + (Array.isArray(entry.item.unitStates)
            ? getOrderItemUnitStates(entry.item).reduce((unitTotal, state, unitIndex) =>
              state?.voidProcessed === true || state?.paid === true
                || state?.paymentRequested === true || state?.voidRequested === true
                || (state?.creditRequested === true && state?.creditRejected !== true)
                ? unitTotal
                : unitTotal + Math.max(
                  0,
                  getOrderItemUnitPayableAmount(entry.item, unitIndex) - Number(state?.paidAmount || 0)
                ), 0)
            : Math.max(0, getOrderItemPayableAmount(entry.item) - getOrderItemPaidAmount(entry.item))),
          0
        );
      }

      if (Number(amount) <= 0) {
        let paymentScope = selectedItems;
        if (is_item) {
          paymentScope = selectedItems.filter(({ orderId, index, item: sourceItem }) => (
            sourceItem.name === item?.name
            && (item?._orderId == null || Number(item._orderId) === Number(orderId))
            && (item?._orderItemIndex == null || Number(item._orderItemIndex) === Number(index))
          ));
          if (!paymentScope.length && item) paymentScope = [{ item }];
        }
        if (!canQueueZeroAmountForMeasuredPour(paymentScope.map(({ item: sourceItem }) => sourceItem))) {
          return res.status(409).json({ error: 'A zero-value cashier request requires an unpaid measured pour and no other amount due.' });
        }
      }
    }

    const result = await pool.query(
      `INSERT INTO cashier_queue
         (order_ids, table_name, label, method, amount, is_item, item,
          requested_by, staff_id, credit_name, credit_phone, credit_pay_by,
          status, created_at, business_date)
       VALUES ($1::jsonb, $2, $3, NULL, $4, $5, $6::jsonb, $7, $8, NULL, NULL, NULL, 'Pending', NOW(), $9::date)
       RETURNING id`,
      [
        JSON.stringify(formattedOrderIds),
        table_name,
        label || null,
        Number(amount),
        is_item,
        item ? JSON.stringify(item) : null,
        requested_by || null,
        staff_id || null,
        req.businessDate,
      ]
    );

    const newQueueId = result.rows[0].id;
    console.log(`🔵 Created cashier_queue entry #${newQueueId} for payment of UGX ${amount}`);

    if (formattedOrderIds.length) {
      await pool.query(
        `UPDATE orders SET sent_to_cashier = true WHERE id = ANY($1::int[])`,
        [formattedOrderIds]
      );
    }

    const cashierNotification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CASHIER_PAYMENT_REQUEST',
      title: 'New payment request',
      body: `${requested_by || 'A waiter'} sent ${table_name} a payment request for UGX ${Number(amount).toLocaleString()}.`,
      referenceId: newQueueId,
      referenceType: 'cashier_queue',
      link: '/cashier',
    });
    console.log(
      `[CASHIER PAYMENT REQUEST] Queue ID: ${newQueueId}; ` +
      `notifications sent: ${cashierNotification.sent || 0}, failed: ${cashierNotification.failed || 0}` +
      `${cashierNotification.noRecipients ? ', no registered Cashier devices' : ''}`
    );

    res.json({ success: true, queue_id: newQueueId });
  } catch (err) {
    console.error("send-to-cashier failed:", err);
    res.status(500).json({ error: "Failed to send to cashier" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/my-payment-requests
// ─────────────────────────────────────────────────────────────────────────────
router.get('/my-payment-requests', authenticatePaymentRequestStaff, async (req, res) => {
  const actor = req.paymentRequestActor;
  const ownedOrderClause = `(o.staff_id = $1 OR (
    o.staff_id IS NULL
    AND LOWER(COALESCE(o.staff_name, '')) = LOWER($2)
  ))`;
  const requestOrderIds = `CASE
    WHEN jsonb_typeof(cq.order_ids) = 'array' THEN cq.order_ids
    ELSE '[]'::jsonb
  END`;

  try {
    const result = await pool.query(
      `      SELECT cq.id, cq.order_ids, cq.table_name, cq.label, cq.amount, cq.method, cq.status,
              cq.is_item, cq.item, cq.credit_name, cq.credit_phone, cq.credit_pay_by,
              cq.requested_by, cq.created_at
       FROM public.cashier_queue cq
       WHERE cq.status IN ('Pending', 'PendingManagerApproval')
         AND cq.public_order_ref IS NULL
         AND EXISTS (
           SELECT 1
           FROM jsonb_array_elements_text(${requestOrderIds}) requested(order_id)
           JOIN public.orders o ON o.id = requested.order_id::integer
           WHERE ${ownedOrderClause}
         )
         AND NOT EXISTS (
           SELECT 1
           FROM jsonb_array_elements_text(${requestOrderIds}) requested(order_id)
           LEFT JOIN public.orders o ON o.id = requested.order_id::integer
           WHERE o.id IS NULL OR NOT ${ownedOrderClause}
         )
       ORDER BY cq.created_at DESC, cq.id DESC
       LIMIT 500`,
      [actor.id, actor.name]
    );
    return res.json(result.rows);
  } catch (error) {
    console.error('Staff payment request fetch failed:', error);
    return res.status(500).json({ error: 'Failed to load sent payment requests.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/payment-requests/:id/payment-method
// Update the existing pending request so it stays a single cashier queue item.
// ─────────────────────────────────────────────────────────────────────────────
router.patch(
  '/payment-requests/:id/payment-method',
  requireCashier,
  async (req, res) => {
    const queueId = Number(req.params.id);
    const method = String(req.body?.method || '').trim();
    const creditInfo = req.body?.credit_info || {};
    const requestedCreditName = typeof creditInfo.name === 'string' ? creditInfo.name.trim() : '';
    const requestedCreditPhone = typeof creditInfo.phone === 'string' ? creditInfo.phone.trim() : '';
    const requestedCreditPayBy = typeof creditInfo.pay_by === 'string' ? creditInfo.pay_by.trim() : '';
    const actor = req.cashier;
    const methods = new Set(['Cash', 'Card', 'Momo-MTN', 'Momo-Airtel', 'Credit']);
    let updatedTableName = null;

    if (!Number.isInteger(queueId) || queueId < 1) {
      return res.status(400).json({ error: 'A valid payment request is required.' });
    }
    if (!methods.has(method)) {
      return res.status(400).json({ error: 'Select a supported payment method.' });
    }
    if (method === 'Credit' && (!requestedCreditName || !requestedCreditPhone)) {
      return res.status(400).json({ error: 'Client name and phone number are required for credit requests.' });
    }

    const client = await pool.connect();
    let updatedRequest;
    try {
      await client.query('BEGIN');
      const requestResult = await client.query(
        'SELECT * FROM public.cashier_queue WHERE id = $1 FOR UPDATE',
        [queueId]
      );
      const request = requestResult.rows[0];
      if (!request) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Payment request not found.' });
      }
      if (!['Pending', 'PendingManagerApproval'].includes(request.status) || request.public_order_ref
        || (request.status === 'PendingManagerApproval' && request.method !== 'Credit')) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This request is no longer waiting for cashier processing.' });
      }
      updatedTableName = request.table_name;

      const orderIds = getQueueOrderIds(request.order_ids);
      if (!orderIds.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This payment request is not linked to an editable staff order.' });
      }
      const orderResult = await client.query(
        `SELECT id, items
         FROM public.orders
         WHERE id = ANY($1::int[])
         ORDER BY id
         FOR UPDATE`,
        [orderIds]
      );
      const ordersById = new Map(orderResult.rows.map(order => [Number(order.id), order]));
      if (orderIds.some(id => !ordersById.has(id))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The source order for this payment request is no longer available.' });
      }

      const queueItem = parseQueueItem(request.item);
      const rawQueueItemOrderId = queueItem?._orderId;
      const queueItemOrderId = rawQueueItemOrderId === undefined || rawQueueItemOrderId === null
        || rawQueueItemOrderId === ''
        ? null
        : Number(rawQueueItemOrderId);
      if (queueItemOrderId !== null
        && (!Number.isInteger(queueItemOrderId) || !ordersById.has(queueItemOrderId))) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The source order for this payment request is no longer available.' });
      }
      if (request.is_item === true && Number.isInteger(Number(queueItem?._unitIndex))) {
        const orderId = queueItemOrderId;
        const itemIndex = Number(queueItem._orderItemIndex);
        const unitIndex = Number(queueItem._unitIndex);
        const sourceOrder = ordersById.get(orderId);
        let sourceItems = sourceOrder?.items;
        if (typeof sourceItems === 'string') sourceItems = JSON.parse(sourceItems || '[]');
        const orderItem = Array.isArray(sourceItems) ? sourceItems[itemIndex] : null;
        const unitStates = orderItem ? getOrderItemUnitStates(orderItem) : [];
        const unitState = unitStates[unitIndex];
        const previousMethodIsCredit = request.method === 'Credit';
        const unitStillPending = previousMethodIsCredit
          ? unitState?.creditRequested === true
          : unitState?.paymentRequested === true;
        if (!sourceOrder || !orderItem || orderItem.name !== queueItem.name
          || !Number.isInteger(itemIndex) || itemIndex < 0
          || !Number.isInteger(unitIndex) || unitIndex < 0
          || Number(unitState?.cashierQueueId) !== queueId
          || !unitStillPending || unitState?.paid === true
          || unitState?.voidRequested === true || unitState?.voidProcessed === true
          || orderItem.voidRequested === true
          || getOrderItemUnitPayableAmount(orderItem, unitIndex) <= 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This item unit is no longer awaiting payment.' });
        }

        unitStates[unitIndex] = method === 'Credit'
          ? {
            ...unitState,
            paymentRequested: false,
            creditRequested: true,
            creditApproved: false,
            creditRejected: false,
            creditRejectionReason: null,
            creditStatus: 'PendingCashier',
            cashierQueueId: queueId,
          }
          : {
            ...unitState,
            paymentRequested: true,
            creditRequested: false,
            creditApproved: false,
            creditRejected: false,
            creditRejectionReason: null,
            creditStatus: null,
            cashierQueueId: queueId,
          };
        const updatedOrderItems = sourceItems.map((item, index) => (
          index === itemIndex ? { ...item, unitStates } : item
        ));
        await client.query(
          'UPDATE public.orders SET items = $1::jsonb, updated_at = NOW() WHERE id = $2',
          [JSON.stringify(updatedOrderItems), orderId]
        );
      }

      const sourceOrderId = Number(queueItem?._orderId) || orderIds[0];
      const creditName = method === 'Credit' ? requestedCreditName : null;
      const creditPhone = method === 'Credit' ? requestedCreditPhone : null;
      const creditPayBy = method === 'Credit' ? requestedCreditPayBy || null : null;
      const queueUpdate = await client.query(
        `UPDATE public.cashier_queue
         SET method = $1, credit_name = $2, credit_phone = $3, credit_pay_by = $4,
             status = CASE WHEN status = 'PendingManagerApproval' THEN 'Pending' ELSE status END,
             updated_at = NOW()
         WHERE id = $5 AND status IN ('Pending', 'PendingManagerApproval')
         RETURNING id, method, amount`,
        [method, creditName, creditPhone, creditPayBy, queueId]
      );
      if (!queueUpdate.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This request has already entered cashier processing.' });
      }
      updatedRequest = queueUpdate.rows[0];

      const creditResult = await client.query(
        `SELECT id FROM public.credits
         WHERE cashier_queue_id = $1
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [queueId]
      );
      if (method === 'Credit') {
        const creditValues = [
          sourceOrderId,
          request.table_name || 'WALK-IN',
          request.label || `Credit - ${request.table_name || 'WALK-IN'}`,
          Number(request.amount),
          creditName,
          creditPhone,
          creditPayBy,
          actor.name || request.requested_by || 'Staff',
        ];
        if (creditResult.rows[0]) {
          await client.query(
            `UPDATE public.credits
             SET order_id = $1, table_name = $2, label = $3, amount = $4,
                 amount_paid = 0, balance = $4, client_name = $5, client_phone = $6,
                 pay_by = $7, waiter_name = $8, requested_by = $8,
                 status = 'PendingCashier', updated_at = NOW()
             WHERE id = $9`,
            [...creditValues, creditResult.rows[0].id]
          );
        } else {
          await client.query(
            `INSERT INTO public.credits
               (order_id, cashier_queue_id, table_name, label, amount, amount_paid, balance,
                client_name, client_phone, pay_by, waiter_name, requested_by, status, created_at)
             VALUES ($1, $2, $3, $4, $5, 0, $5, $6, $7, $8, $9, $9, 'PendingCashier', NOW())`,
            [
              sourceOrderId,
              queueId,
              request.table_name || 'WALK-IN',
              request.label || `Credit - ${request.table_name || 'WALK-IN'}`,
              Number(request.amount),
              creditName,
              creditPhone,
              creditPayBy,
              actor.name || request.requested_by || 'Staff',
            ]
          );
        }
      } else if (request.method === 'Credit') {
        await client.query(
          `UPDATE public.credits
           SET status = 'Cancelled', updated_at = NOW()
           WHERE cashier_queue_id = $1
             AND status IN ('PendingCashier', 'PendingManagerApproval')`,
          [queueId]
        );
      }

      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['cashier-queue', 'credits', 'orders', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-request-update', queueId },
        eventKey: `cashier-request-update:${queueId}`,
      });
      await client.query('COMMIT');
      await invalidateCacheGroups(['cashier-queue', 'credits', 'orders', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Payment request method update failed:', error);
      return res.status(500).json({ error: 'Failed to update the existing payment request.' });
    } finally {
      client.release();
    }

    try {
      await notificationService.sendToRoles(['CASHIER'], {
        type: 'CASHIER_PAYMENT_REQUEST',
        title: 'Cashier payment method selected',
        body: `${actor.name || 'The cashier'} selected ${method} for ${updatedTableName || 'a table'} (UGX ${Number(updatedRequest.amount).toLocaleString()}).`,
        referenceId: queueId,
        referenceType: 'cashier_queue',
        link: '/cashier',
      });
    } catch (error) {
      console.error('Cashier notification failed after payment request update:', error);
    }

    return res.json({ success: true, queue_id: queueId, method: updatedRequest.method });
  }
);

router.patch('/cashier-queue/:id/forward-credit', requireCashier, async (req, res) => {
  const queueId = Number(req.params.id);
  const creditInfo = req.body?.credit_info || {};
  const creditName = typeof creditInfo.name === 'string' ? creditInfo.name.trim() : '';
  const creditPhone = typeof creditInfo.phone === 'string' ? creditInfo.phone.trim() : '';
  const creditPayBy = typeof creditInfo.pay_by === 'string' ? creditInfo.pay_by.trim() : '';
  const cashier = req.cashier;

  if (!Number.isInteger(queueId) || queueId < 1) {
    return res.status(400).json({ error: 'A valid payment request is required.' });
  }
  if (!creditName || !creditPhone) {
    return res.status(400).json({ error: 'Client name and phone number are required for credit requests.' });
  }

  const client = await pool.connect();
  let notificationDetails;
  let summaryPayments = [];
  let createdOrderIds = [];
  const efrisPaymentGroupId = randomUUID();
  try {
    await client.query('BEGIN');
    const queueResult = await client.query(
      'SELECT * FROM public.cashier_queue WHERE id = $1 FOR UPDATE',
      [queueId]
    );
    const queue = queueResult.rows[0];
    if (!queue) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment request not found.' });
    }
    if (queue.status === 'PendingManagerApproval' && queue.method === 'Credit') {
      let existingPayments = queue.payment_details;
      if (typeof existingPayments === 'string') {
        try {
          existingPayments = JSON.parse(existingPayments);
        } catch {
          existingPayments = [];
        }
      }
      const incomingPayments = Array.isArray(req.body?.payment_lines) ? req.body.payment_lines : [];
      const normalizeForCompare = (lines) => lines.map((payment) => ({
        method: String(payment?.method || '').trim(),
        amountCents: Math.round(Number(payment?.amount) * 100),
        transactionId: String(payment?.transaction_id || '').trim(),
      })).sort((left, right) => left.method.localeCompare(right.method));
      const samePayments = Array.isArray(existingPayments)
        && JSON.stringify(normalizeForCompare(existingPayments))
          === JSON.stringify(normalizeForCompare(incomingPayments));
      if (!samePayments || queue.credit_name !== creditName || queue.credit_phone !== creditPhone) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'This credit request is already with a manager. Return it to the cashier before changing the payment allocation.',
        });
      }
      await client.query('ROLLBACK');
      const paidNow = existingPayments
        .filter((payment) => payment.method !== 'Credit')
        .reduce((total, payment) => total + Number(payment.amount || 0), 0);
      const priorSales = await client.query(
        `SELECT DISTINCT o.id
         FROM public.orders o
         JOIN public.journal_entries je
           ON je.source_transaction = 'cashier_queue:' || $1::text || ':payment:' || o.id::text
         ORDER BY o.id`,
        [queueId]
      );
      return res.json({
        success: true,
        alreadyForwarded: true,
        paid_now: paidNow,
        credit_amount: Number(queue.amount),
        new_order_ids: priorSales.rows.map((row) => Number(row.id)),
        new_order_id: priorSales.rows[0]?.id || null,
      });
    }
    if (queue.status !== 'Pending' || queue.public_order_ref) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This request is no longer waiting for cashier processing.' });
    }

    const orderIds = parseOrderIds(queue.order_ids || []);
    if (!orderIds.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This request is not linked to an editable staff order.' });
    }
    const sourceResult = await client.query(
      `SELECT id, items
       FROM public.orders
       WHERE id = ANY($1::int[])
       ORDER BY id
       FOR UPDATE`,
      [orderIds]
    );
    const sourceOrders = sourceResult.rows.map((row) => {
      let items = row.items;
      if (typeof items === 'string') items = JSON.parse(items || '[]');
      if (!Array.isArray(items)) throw new Error(`Order #${row.id} has invalid item data.`);
      return { id: Number(row.id), items };
    });
    if (sourceOrders.length !== orderIds.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A source order is no longer available.' });
    }

    const amountDue = Number(queue.amount);
    let payments;
    try {
      payments = normalizeCashierCreditSplit(req.body?.payment_lines, amountDue);
    } catch (error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: error.message });
    }
    const paidPayments = payments.filter((payment) => payment.method !== 'Credit');
    const creditPayment = payments.find((payment) => payment.method === 'Credit');
    const paidNow = paidPayments.reduce((total, payment) => total + payment.amount, 0);
    let remainingDiscountAmount = await getRemainingCashierQueueDiscount(client, queueId);
    for (const order of sourceOrders) {
      order.items = order.items.map((item) => {
        if (!Array.isArray(item?.unitStates)) return item;
        const unitStates = item.unitStates.map((state) => (
          state?.creditRequested === true && Number(state.cashierQueueId) === queueId
            ? {
              ...state,
              paymentRequested: true,
              creditRequested: false,
              creditApproved: false,
              creditRejected: false,
              creditStatus: null,
              creditRejectionReason: null,
              cashierQueueId: queueId,
            }
            : state
        ));
        return { ...item, unitStates };
      });
    }

    let partialPayment;
    try {
      partialPayment = applyProportionalPartialPayment(sourceOrders, paidNow, {
        isItem: queue.is_item === true,
        targetItem: parseQueueItem(queue.item),
        paymentMethod: paidPayments.length > 1 ? 'Split' : paidPayments[0].method,
        creditQueueId: queueId,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: error.message });
    }
    const fiscalTotal = partialPayment.fiscalItems.reduce(
      (total, item) => total + Number(item.payableAmount || 0),
      0
    );
    if (!partialPayment.fiscalItems.length || Math.abs(fiscalTotal - amountDue) > 0.01) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'The full sale could not be matched to fiscal receipt items. No payment or credit was recorded.',
      });
    }

    const sourceOrdersById = new Map(sourceOrders.map((order) => [order.id, order.items]));
    const createdBy = queue.requested_by || cashier.name || 'Staff';
    for (const payment of paidPayments) {
      const revenueBreakdown = await getSaleRevenueBreakdown(orderIds, {
        item: parseQueueItem(queue.item),
        isItem: queue.is_item,
        amount: payment.amount,
        sourceOrders: sourceOrdersById,
        queryable: client,
      });
      const orderResult = await client.query(
        `INSERT INTO public.orders
           (original_order_ids, table_name, payment_method, total, status,
            staff_name, staff_id, payment_confirmed, paid_at, transaction_id,
            is_archived, created_at, date, business_date, efris_payment_group_id,
            items, efris_fiscal_items, efris_payment_lines)
         VALUES ($1::jsonb, $2, $3, $4, 'Paid', $5, $6, true, NOW(), $7,
                 false, NOW(), $8::date, $8::date, $9, $10::jsonb, $10::jsonb, $11::jsonb)
         RETURNING id`,
        [
          JSON.stringify(orderIds),
          queue.table_name || 'WALK-IN',
          payment.method.toLowerCase(),
          payment.amount,
          createdBy,
          queue.staff_id || null,
          payment.transaction_id,
          req.businessDate,
          efrisPaymentGroupId,
          JSON.stringify(partialPayment.fiscalItems),
          JSON.stringify(payments),
        ]
      );
      const createdOrderId = Number(orderResult.rows[0].id);
      createdOrderIds.push(createdOrderId);
      await createSalesJournalEntry({
        amount: payment.amount,
        discountAmount: remainingDiscountAmount,
        paymentMethod: payment.method,
        revenueBreakdown,
        description: `Cashier partial payment · ${queue.table_name || 'WALK-IN'}`,
        sourceTransaction: `cashier_queue:${queueId}:payment:${createdOrderId}`,
        postedBy: cashier.name || 'Cashier',
        postedByStaffId: cashier.id,
        entryDate: req.businessDate,
        queryable: client,
      });
      remainingDiscountAmount = 0;
    }

    for (const order of partialPayment.orders) {
      await client.query(
        'UPDATE public.orders SET items = $1::jsonb, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(order.items), order.id]
      );
    }

    const paymentDetails = JSON.stringify(payments);
    const queueUpdate = await client.query(
      `UPDATE public.cashier_queue
       SET method = 'Credit', amount = $1, payment_details = $2::jsonb,
           credit_name = $3, credit_phone = $4, credit_pay_by = $5,
           status = 'PendingManagerApproval', confirmed_by = $6,
           confirmed_by_staff_id = $7, confirmed_at = NOW(), business_date = $8::date,
           updated_at = NOW()
       WHERE id = $9 AND status = 'Pending'
       RETURNING id`,
      [
        creditPayment.amount,
        paymentDetails,
        creditName,
        creditPhone,
        creditPayBy || null,
        cashier.name || 'Cashier',
        cashier.id,
        req.businessDate,
        queueId,
      ]
    );
    if (!queueUpdate.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This request has already entered cashier processing.' });
    }

    const creditResult = await client.query(
      `SELECT id FROM public.credits
       WHERE cashier_queue_id = $1
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [queueId]
    );
    const sourceOrderId = Number(parseQueueItem(queue.item)?._orderId) || orderIds[0];
    const creditValues = [
      sourceOrderId,
      queue.table_name || 'WALK-IN',
      queue.label || `Credit - ${queue.table_name || 'WALK-IN'}`,
      creditPayment.amount,
      creditName,
      creditPhone,
      creditPayBy || null,
      cashier.name || queue.requested_by || 'Staff',
    ];
    if (creditResult.rows[0]) {
      await client.query(
        `UPDATE public.credits
         SET order_id = $1, table_name = $2, label = $3, amount = $4,
             amount_paid = 0, balance = $4, client_name = $5, client_phone = $6,
             pay_by = $7, waiter_name = $8, requested_by = $8,
             status = 'PendingManagerApproval', updated_at = NOW()
         WHERE id = $9`,
        [...creditValues, creditResult.rows[0].id]
      );
    } else {
      await client.query(
        `INSERT INTO public.credits
           (order_id, cashier_queue_id, table_name, label, amount, amount_paid, balance,
            client_name, client_phone, pay_by, waiter_name, requested_by, status, created_at)
         VALUES ($1, $2, $3, $4, $5, 0, $5, $6, $7, $8, $9, $9, 'PendingManagerApproval', NOW())`,
        [
          sourceOrderId,
          queueId,
          queue.table_name || 'WALK-IN',
          queue.label || `Credit - ${queue.table_name || 'WALK-IN'}`,
          creditPayment.amount,
          creditName,
          creditPhone,
          creditPayBy || null,
          cashier.name || queue.requested_by || 'Staff',
        ]
      );
    }

    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['cashier-queue', 'credits', 'orders', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
      payload: { source: 'cashier-partial-credit-forwarded', queueId, orderIds: createdOrderIds },
      eventKey: `cashier-partial-credit-forwarded:${queueId}`,
    });
    await client.query('COMMIT');

    summaryPayments = paidPayments;
    notificationDetails = {
      tableName: queue.table_name || 'WALK-IN',
      creditAmount: creditPayment.amount,
      paidNow,
      clientName: creditName,
      orderIds,
      payments,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Partial credit forwarding failed:', error);
    return res.status(500).json({ error: 'Failed to record the partial payment and forward the remaining balance.' });
  } finally {
    client.release();
  }

  for (const payment of summaryPayments) {
    await updateDailySummary({
      amount: payment.amount,
      grossAmount: payment.amount,
      method: payment.method,
      date: req.businessDate,
    });
  }
  await invalidateCacheGroups([
    'cashier-queue', 'credits', 'orders', 'daily-summary', 'accountant-today',
    'monthly-profit', 'accounting-reports', 'historical-summary',
  ]);
  await logActivity(pool, 'CREDIT_REQUESTED',
    `Partial payment of UGX ${Number(notificationDetails.paidNow).toLocaleString()} recorded; UGX ${Number(notificationDetails.creditAmount).toLocaleString()} credit forwarded for ${notificationDetails.tableName}.`,
    { queue_id: queueId, payments: notificationDetails.payments, new_order_ids: createdOrderIds }
  );
  try {
    await notificationService.sendToRoles(['MANAGER'], {
      type: 'CREDIT_MANAGER_APPROVAL_REQUEST',
      title: 'Credit balance needs approval',
      body: `${notificationDetails.clientName} has a credit balance for ${notificationDetails.tableName} (UGX ${Number(notificationDetails.creditAmount).toLocaleString()}).`,
      referenceId: queueId,
      referenceType: 'cashier_queue',
      link: '/staff/manager',
    });
  } catch (error) {
    console.error('Manager notification failed after partial credit forwarding:', error);
  }

  return res.json({
    success: true,
    paid_now: notificationDetails.paidNow,
    credit_amount: notificationDetails.creditAmount,
    new_order_ids: createdOrderIds,
    new_order_id: createdOrderIds[0] || null,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/cashier-queue/:id/confirm
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/cashier-queue/:id/confirm", requireCashier, async (req, res) => {
  const { id } = req.params;
  const { payment_lines } = req.body || {};
  const confirmed_by = req.cashier.name;

  console.log(`🔵 CONFIRMING payment for queue item #${id} by ${confirmed_by || 'Cashier'}`);

  try {
    const qRes = await pool.query(`SELECT * FROM cashier_queue WHERE id = $1`, [id]);
    if (!qRes.rows.length) return res.status(404).json({ error: "Queue item not found" });
    const q = qRes.rows[0];

    console.log(`📋 Queue item: method=${q.method}, amount=${q.amount}, is_item=${q.is_item}, requested_by=${q.requested_by}`);

    if (q.public_order_ref) {
      return res.status(409).json({
        error: "Website orders must be confirmed through the public-order payment flow before they can be sent to stations."
      });
    }

    if (q.status === 'Confirmed') {
      return res.json({ success: true, message: "Already confirmed" });
    }

    q.item = parseQueueItem(q.item);
    if (!q.item && q.is_item === true) {
      q.item = parseQueueItems(q.selectedItems)[0] || parseQueueItems(q.items)[0] || null;
    }
    const queuedItemReferences = [
      q.item,
      ...parseQueueItems(q.items),
      ...parseQueueItems(q.selectedItems),
    ].filter(Boolean);
    const sourceOrderIds = [...new Set([
      ...getQueueOrderIds(q.order_ids),
      ...getQueueOrderIds(q.orderIds),
      ...getQueueOrderIds(q.original_order_ids),
      ...getQueueOrderIds(q.order_id),
      ...getQueueOrderIds(q.orderId),
      ...queuedItemReferences.flatMap((item) => [
        ...getQueueOrderIds(item._orderId),
        ...getQueueOrderIds(item.order_id),
        ...getQueueOrderIds(item.orderId),
      ]),
    ].filter((orderId) => Number.isInteger(orderId) && orderId > 0))];
    const sourceOrdersResult = sourceOrderIds.length
      ? await pool.query(
        'SELECT id, items FROM public.orders WHERE id = ANY($1::int[])',
        [sourceOrderIds]
      )
      : { rows: [] };
    const sourceOrders = new Map(sourceOrdersResult.rows.map((row) => {
      let items = row.items;
      if (typeof items === 'string') items = JSON.parse(items || '[]');
      return [Number(row.id), Array.isArray(items) ? items : []];
    }));
    const selectedQueueItem = q.is_item === true
      ? resolveCashierQueueItem(q.item, sourceOrders)
      : null;
    if (q.is_item === true && !selectedQueueItem
      && (sourceOrderIds.length > 0 || !q.item)) {
      return res.status(409).json({
        error: 'The selected item could not be matched to one unpaid source item. Refresh the table and submit a new request.',
      });
    }
    if (selectedQueueItem) {
      q.item = {
        ...q.item,
        _orderId: selectedQueueItem.orderId,
        _orderItemIndex: selectedQueueItem.itemIndex,
      };
    }
    let pourPricing;
    try {
      pourPricing = prepareCashierPourPricing({
        queue: q,
        sourceOrders,
        priceEntries: req.body?.manual_pour_prices,
        cashier: req.cashier,
      });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const amountDue = pourPricing?.amount ?? Number(q.amount);

    let payments;
    try {
      payments = normalizeCashierPaymentLines(payment_lines, amountDue);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    if (q.method === 'Credit') {
      return res.status(409).json({
        error: 'Update the cashier-selected payment method before confirming this previously marked credit request.',
      });
    }
    if (q.method !== payments[0].method) {
      return res.status(409).json({ error: 'Save the cashier-selected payment method before confirming.' });
    }
    if (q.status !== 'Pending') {
      return res.status(409).json({ error: 'This request is no longer waiting for cashier processing.' });
    }
    const servingInventoryError = await consumeConfiguredServingSales({
      queue: q,
      sourceOrders,
      businessDate: req.businessDate,
      createdBy: confirmed_by,
    });
    if (servingInventoryError) {
      return res.status(409).json({ error: servingInventoryError });
    }
    if (payments.length > 1) {
      const result = await confirmSplitCashierPayment({
        queueId: Number(id),
        payments,
        confirmedBy: confirmed_by,
        confirmedByStaffId: req.cashier.id,
        businessDate: req.businessDate,
        manualPourPrices: req.body?.manual_pour_prices,
        cashier: req.cashier,
      });
      if (result.alreadyConfirmed) return res.json({ success: true, message: 'Already confirmed' });
      return res.json({
        success: true,
        split: true,
        method: 'Split',
        new_order_id: result.orderIds[0] || null,
        new_order_ids: result.orderIds,
        payments,
        amount: result.amount,
      });
    }
    const payment = payments[0];
    const paymentMethod = payment.method;
    const orderPaymentMethod = paymentMethod.toLowerCase();
    const transactionId = payment.transaction_id || '';
    if (q.is_item === true && hasQueueUnitIndex(q.item)) {
      const sourceOrderId = Number(q.item?._orderId);
      const sourceIndex = Number(q.item?._orderItemIndex);
      const unitIndex = Number(q.item?._unitIndex);
      const sourceResult = await pool.query(
        'SELECT items FROM public.orders WHERE id = $1',
        [sourceOrderId]
      );
      const sourceItems = sourceResult.rows[0]
        ? Array.isArray(sourceResult.rows[0].items)
          ? sourceResult.rows[0].items
          : JSON.parse(sourceResult.rows[0].items || '[]')
        : [];
      const sourceItem = sourceItems[sourceIndex];
      const unitState = sourceItem ? getOrderItemUnitStates(sourceItem)[unitIndex] : null;
      if (!unitState || sourceItem.voidRequested === true
        || unitState.paymentRequested !== true
        || Number(unitState.cashierQueueId) !== Number(id)
        || unitState.paid === true || unitState.voidRequested === true
        || unitState.voidProcessed === true
        || getOrderItemUnitPayableAmount(sourceItem, unitIndex) <= 0) {
        return res.status(409).json({ error: 'The selected item unit is no longer payable. Refresh the table and submit a new request.' });
      }
    }

    const revenueBreakdown = await getSaleRevenueBreakdown(sourceOrderIds, {
      item: q.item,
      isItem: q.is_item,
      amount: amountDue,
      pourOverrides: pourPricing?.overrides,
      sourceOrders,
    });
    let waiterName = null;
    if (sourceOrderIds.length) {
      waiterName = await getStaffNameFromOrderIds(sourceOrderIds, q.requested_by || null);
    }
    if (!waiterName) waiterName = q.requested_by || null;

    console.log(`👤 Waiter name resolved: "${waiterName}" for new paid order`);

    // ── 2. Stamp _rowPaid on confirmed items in original orders ─────────────
    // MUST happen before the archive check so the check sees up-to-date items.
    const confirmedItems = [];
    if (sourceOrderIds.length) {
      for (const orderId of sourceOrderIds) {
        const orderRes = await pool.query(
          `SELECT items FROM orders WHERE id = $1`,
          [orderId]
        );
        if (!orderRes.rows.length) continue;

        let items = orderRes.rows[0].items;
        if (typeof items === 'string') items = JSON.parse(items);
        if (!Array.isArray(items)) continue;

        let updated = false;
        const unitPaidItems = [];
        const updatedItems = items.map((item, itemIndex) => {
          let newItem = {
            ...applyCashierPourPrice(
              item,
              pourPricing?.overrides.get(getCashierPourPriceKey(Number(orderId), itemIndex))
            ),
          };
          if (Array.isArray(item.unitStates)) {
            item.unitStates.forEach((state, unitIndex) => {
              if (!state) return;
              newItem = applyCashierPourPrice(
                newItem,
                pourPricing?.overrides.get(getCashierPourPriceKey(Number(orderId), itemIndex, unitIndex))
              );
            });
          }
          let itemUpdated = false;
          const isSelectedQueueItem = q.is_item === true
            && selectedQueueItem?.itemIndex === itemIndex
            && selectedQueueItem?.orderId === Number(orderId);
          const isSelectedUnit = isSelectedQueueItem
            && hasQueueUnitIndex(q.item);

          if (isSelectedUnit) {
            const unitIndex = Number(q.item._unitIndex);
            const unitStates = getOrderItemUnitStates(newItem);
            const state = unitStates[unitIndex];
            if (!state || state.paid === true || state.voidProcessed === true
              || state.voidRequested === true || state.paymentRequested !== true
              || Number(state.cashierQueueId) !== Number(id)) return newItem;
            const paidAmount = getOrderItemUnitPayableAmount(newItem, unitIndex);
            if (paidAmount <= 0) return newItem;
            unitStates[unitIndex] = {
              ...state,
              paid: true,
              paidAmount,
              creditRequested: false,
              creditApproved: false,
              creditRejected: false,
              creditRejectionReason: null,
              paymentRequested: false,
              cashierQueueId: null,
              paidAt: new Date().toISOString(),
              paymentMethod: orderPaymentMethod,
              transactionId: transactionId || null,
            };
            const activeUnits = unitStates.filter(unit => unit?.voidProcessed !== true);
            newItem.unitStates = unitStates;
            newItem._rowPaid = activeUnits.length > 0 && activeUnits.every(unit => unit?.paid === true);
            newItem.paidAmount = getOrderItemPaidAmount(newItem);
            updated = true;
            itemUpdated = true;
            const unitGrossAmount = getOrderItemOriginalAmount(newItem) / unitStates.length;
            const unitPaidItem = {
              ...newItem,
              quantity: 1,
              price: unitGrossAmount,
              originalUnitPrice: unitGrossAmount,
              originalLineAmount: unitGrossAmount,
              payableAmount: paidAmount,
              paidAmount,
              line_total: paidAmount,
              _rowPaid: true,
              unitStates: undefined,
              _unitIndex: unitIndex,
              _unitCount: unitStates.length,
              _orderItemIndex: itemIndex,
              _approvedUnitSale: true,
              paid_at: new Date().toISOString(),
              payment_confirmed: true,
              payment_method: orderPaymentMethod,
              transaction_id: transactionId || null,
              paymentRequested: false,
            };
            confirmedItems.push(unitPaidItem);
            unitPaidItems.push(unitPaidItem);
            return newItem;
          }

          if (isSelectedQueueItem) {
            // Single-item payment: only stamp the matching item
            if (Array.isArray(item.unitStates)) {
              const settlement = settleCashierItemUnitsForFiscalization(newItem, {
                queueId: id,
                orderItemIndex: itemIndex,
                paymentMethod: orderPaymentMethod,
                transactionId,
              });
              newItem = settlement.item;
              confirmedItems.push(...settlement.fiscalItems);
              if (settlement.fiscalItems.length > 0) {
                updated = true;
                itemUpdated = true;
              }
            } else if (newItem._rowPaid !== true && getOrderItemPayableAmount(newItem) > 0) {
              updated = true;
              itemUpdated = true;
              newItem._rowPaid          = true;
              newItem.paidAmount        = getOrderItemPayableAmount(newItem);
              newItem.paid_at           = new Date().toISOString();
              newItem.payment_confirmed = true;
              newItem.payment_method    = orderPaymentMethod;
              newItem.transaction_id   = transactionId || null;
            }
            if (item.paymentRequested === true) {
              updated = true;
              itemUpdated = true;
              newItem.paymentRequested = false;
            }
          } else if (!q.is_item && Array.isArray(item.unitStates)) {
            const unitStates = getOrderItemUnitStates(newItem);
            unitStates.forEach((state, unitIndex) => {
              if (!state || state.paid === true || state.voidProcessed === true
                || state.voidRequested === true || state.creditRequested === true) return;
              const paidAmount = getOrderItemUnitPayableAmount(newItem, unitIndex);
              if (paidAmount <= 0) return;
              unitStates[unitIndex] = {
                ...state,
                paid: true,
                paidAmount,
                paidAt: new Date().toISOString(),
                paymentMethod: orderPaymentMethod,
                transactionId: transactionId || null,
              };
              const unitGrossAmount = isManualPourItem(newItem)
                ? getOrderItemUnitPayableAmount(newItem, unitIndex)
                : getOrderItemOriginalAmount(newItem) / unitStates.length;
              const paidUnitItem = {
                ...newItem,
                quantity: 1,
                price: unitGrossAmount,
                originalUnitPrice: unitGrossAmount,
                originalLineAmount: unitGrossAmount,
                payableAmount: paidAmount,
                paidAmount,
                line_total: paidAmount,
                _rowPaid: true,
                unitStates: undefined,
                _unitIndex: unitIndex,
                _unitCount: unitStates.length,
                _orderItemIndex: itemIndex,
                _approvedUnitSale: true,
                paid_at: new Date().toISOString(),
                payment_confirmed: true,
                payment_method: orderPaymentMethod,
                transaction_id: transactionId || null,
                ...(isManualPourItem(newItem) ? {
                  cashierPriceOverride: true,
                  cashierPricePending: false,
                  drink_serving: {
                    ...newItem.drink_serving,
                    unit_selling_price: unitGrossAmount,
                    total_selling_amount: unitGrossAmount,
                  },
                } : {}),
              };
              confirmedItems.push(paidUnitItem);
              unitPaidItems.push(paidUnitItem);
              updated = true;
              itemUpdated = true;
            });
            const activeUnits = unitStates.filter(unit => unit?.voidProcessed !== true);
            newItem.unitStates = unitStates;
            newItem._rowPaid = activeUnits.length > 0 && activeUnits.every(unit => unit?.paid === true);
            newItem.paidAmount = getOrderItemPaidAmount(newItem);
          } else if (!q.is_item) {
            // Whole-order payment: stamp every non-credit, non-voided, unpaid item
            if (
              item._rowPaid !== true &&
              getOrderItemPayableAmount(newItem) > 0 &&
              !item.creditRequested &&
              item.status !== 'VOIDED' &&
              !(item.payment_method || '').toUpperCase().includes('CREDIT')
            ) {
              updated = true;
              itemUpdated = true;
              newItem._rowPaid          = true;
              newItem.paidAmount        = getOrderItemPayableAmount(newItem);
              newItem.paid_at           = new Date().toISOString();
              newItem.payment_confirmed = true;
              newItem.payment_method    = orderPaymentMethod;
              newItem.transaction_id   = transactionId || null;
            }
            if (item.paymentRequested === true) {
              updated = true;
              itemUpdated = true;
              newItem.paymentRequested = false;
            }
          } else if (item.paymentRequested === true) {
            updated = true;
            itemUpdated = true;
            newItem.paymentRequested = false;
          }

          if (itemUpdated && !Array.isArray(item.unitStates)
            && newItem._rowPaid === true && item._rowPaid !== true) {
            const itemPaymentAmount = Math.max(
              0,
              getOrderItemPayableAmount(newItem) - getOrderItemPaidAmount(item)
            );
            confirmedItems.push({
              ...newItem,
              line_total: itemPaymentAmount,
              payableAmount: itemPaymentAmount,
              paidAmount: itemPaymentAmount,
            });
          }
          return newItem;
        });

        if (updated) {
          await pool.query(
            `UPDATE orders SET items = $1, updated_at = NOW() WHERE id = $2`,
            [JSON.stringify(updatedItems), orderId]
          );
          console.log(`✅ Updated original order #${orderId}: _rowPaid=true stamped`);
        }
        try {
          const consumption = await consumeSoldOrderItems({
            orderId,
            items: unitPaidItems.length
              ? unitPaidItems
              : q.is_item === true && hasQueueUnitIndex(q.item)
                ? []
                : updatedItems,
            businessDate: req.businessDate,
            createdBy: confirmed_by || 'Cashier',
          });
          for (const entry of consumption.filter((record) => !['CONSUMED', 'CONSUMED_COST_REVIEW', 'ALREADY_CONSUMED'].includes(record.status))) {
            console.warn(`Recipe consumption ${entry.status} for order #${orderId}: ${entry.order_item}`);
          }
        } catch (error) {
          console.error(`Recipe consumption failed for confirmed order #${orderId}:`, error.message);
        }
      }
    }
    let missingSnapshotContext = null;
    if (confirmedItems.length === 0) {
      const currentSourceResult = sourceOrderIds.length
        ? await pool.query(
          'SELECT id, items FROM public.orders WHERE id = ANY($1::int[])',
          [sourceOrderIds],
        )
        : { rows: [] };
      const currentSourceOrders = new Map(currentSourceResult.rows.map((row) => {
        let items = row.items;
        if (typeof items === 'string') items = JSON.parse(items || '[]');
        return [Number(row.id), Array.isArray(items) ? items : []];
      }));
      const snapshotResult = buildCashierPaymentSnapshotFromOrders({
        queue: q,
        sourceOrders: currentSourceOrders,
        amount: amountDue,
        paymentMethod: orderPaymentMethod,
        transactionId,
      });
      if (snapshotResult.items) {
        confirmedItems.push(...snapshotResult.items);
        for (const updatedOrder of snapshotResult.updatedOrders) {
          await pool.query(
            'UPDATE public.orders SET items = $1::jsonb, updated_at = NOW() WHERE id = $2',
            [JSON.stringify(updatedOrder.items), updatedOrder.orderId],
          );
          try {
            const orderSnapshotItems = snapshotResult.items.filter(
              (item) => Number(item._orderId) === Number(updatedOrder.orderId),
            );
            const consumption = await consumeSoldOrderItems({
              orderId: updatedOrder.orderId,
              items: orderSnapshotItems,
              businessDate: req.businessDate,
              createdBy: confirmed_by || 'Cashier',
            });
            for (const entry of consumption.filter((record) => (
              !['CONSUMED', 'CONSUMED_COST_REVIEW', 'ALREADY_CONSUMED'].includes(record.status)
            ))) {
              console.warn(`Recipe consumption ${entry.status} for order #${updatedOrder.orderId}: ${entry.order_item}`);
            }
          } catch (error) {
            console.error(`Recipe consumption failed for confirmed order #${updatedOrder.orderId}:`, error.message);
          }
        }
      } else {
        missingSnapshotContext = {
          queueId: Number(id),
          isItem: q.is_item === true,
          sourceOrderIds,
          itemReferences: queuedItemReferences.map((item) => ({
            name: item.name || null,
            itemId: item.menu_item_id ?? item.menuItemId ?? item.menuId ?? item.id ?? null,
            orderId: item._orderId ?? item.order_id ?? item.orderId ?? null,
            orderItemIndex: item._orderItemIndex ?? item.orderItemIndex ?? item.itemIndex ?? null,
          })),
          requestedAmount: Number(amountDue),
          reason: snapshotResult.reason,
        };
      }
    }
    if (confirmedItems.length === 0) {
      console.warn('Cashier payment confirmation produced no item snapshot:', missingSnapshotContext || {
        queueId: Number(id),
        isItem: q.is_item === true,
        sourceOrderIds,
        requestedAmount: Number(amountDue),
      });
      return res.status(409).json({
        error: 'No payment-specific item snapshot could be built. The payment was not recorded; refresh the table and submit a new request.',
      });
    }

    const itemSnapshot = JSON.stringify(confirmedItems);
    const newOrderRes = await pool.query(
      `INSERT INTO public.orders
         (table_name, items, efris_fiscal_items, payment_method, total, status,
          is_paid, payment_confirmed, staff_name, staff_id, original_order_ids,
          transaction_id, paid_at, created_at, updated_at, sent_to_cashier,
          is_archived, date, business_date)
       VALUES ($1, $2::jsonb, $2::jsonb, $3, $4, 'Paid', true, true, $5, $6,
               $7::jsonb, $8, NOW(), NOW(), NOW(), false, false, $9::date, $9::date)
       RETURNING id`,
      [
        q.table_name,
        itemSnapshot,
        orderPaymentMethod,
        amountDue,
        waiterName,
        q.staff_id || null,
        JSON.stringify(sourceOrderIds),
        transactionId || null,
        req.businessDate,
      ],
    );
    const newOrderId = newOrderRes.rows[0].id;
    console.log(`✅ Created paid order #${newOrderId} for UGX ${amountDue} via ${orderPaymentMethod}, staff_name="${waiterName}"`);

    await pool.query(
      `UPDATE cashier_queue
       SET status = 'Confirmed', amount = $7, method = $2, payment_details = $3::jsonb,
           confirmed_by = $1, confirmed_by_staff_id = $4, confirmed_at = NOW(), transaction_id = $5,
           business_date = $6::date
       WHERE id = $8`,
      [confirmed_by || "Cashier", paymentMethod, JSON.stringify(payments), req.cashier.id, transactionId || null, req.businessDate, amountDue, id],
    );
    await createSalesJournalEntry({
      amount: amountDue,
      discountAmount: await getRemainingCashierQueueDiscount(pool, id),
      paymentMethod,
      revenueBreakdown,
      description: `Cashier sale · ${q.table_name || 'WALK-IN'}`,
      sourceTransaction: `cashier_queue:${id}`,
      postedBy: confirmed_by || 'Cashier',
      postedByStaffId: req.cashier.id,
      entryDate: req.businessDate,
    });

    // ── 3. Archive original orders where all non-credit items are now paid ───
    // Runs AFTER Step 2 so items reflect the just-confirmed payments.
    // This is what prevents the original order from leaking into the PDF.
    if (sourceOrderIds.length) {
      for (const orderId of sourceOrderIds) {
        const checkRes = await pool.query(
          `SELECT items FROM orders WHERE id = $1`,
          [orderId]
        );
        if (!checkRes.rows.length) continue;

        let items = checkRes.rows[0].items;
        if (typeof items === 'string') items = JSON.parse(items);
        if (!Array.isArray(items)) continue;

        // A discount-settled line is complete even if it has no cash payment marker.
        const activeUnpaid = items.filter(item => {
          if (item.creditRequested === true || (item.payment_method || '').toUpperCase().includes('CREDIT')) return false;
          if (Array.isArray(item.unitStates)) {
            return item.unitStates.some((state, unitIndex) => {
              if (state?.voidProcessed === true || state?.paid === true || state?.creditRequested === true) return false;
              const due = getOrderItemUnitPayableAmount(item, unitIndex) - Number(state?.paidAmount || 0);
              return due > 0.005;
            });
          }
          return item.status !== 'VOIDED'
            && item.voidProcessed !== true
            && item._rowPaid !== true
            && item.payment_confirmed !== true
            && getOrderItemOutstandingAmount(item) > 0.005;
        });

        if (activeUnpaid.length === 0) {
          // Nothing left to pay — archive the original order so it won't
          // appear in reports or the PDF (the new paid order records the sale).
          await pool.query(
            `UPDATE orders
             SET is_archived = true, sent_to_cashier = true, updated_at = NOW()
             WHERE id = $1 AND is_archived = false`,
            [orderId]
          );
          console.log(`✅ Original order #${orderId} archived — all items settled`);
        } else {
          // Some items still pending (e.g. credit not yet approved) —
          // just mark sent_to_cashier without archiving.
          await pool.query(
            `UPDATE orders SET sent_to_cashier = true, updated_at = NOW() WHERE id = $1`,
            [orderId]
          );
          console.log(`ℹ️  Original order #${orderId} kept alive — ${activeUnpaid.length} item(s) still pending`);
        }
      }
    }

    try {
      await releaseTableOwnershipIfSettled(pool, q.table_name);
    } catch (error) {
      console.error('Cashier payment confirmed, but table ownership release failed:', error);
    }

    const grossAmount = confirmedItems.length > 0
      ? getOrderPayableTotal(confirmedItems)
      : q.is_item && q.item
        ? getOrderItemPayableAmount(q.item)
        : Number(amountDue);
    await updateDailySummary({
        amount: amountDue,
      grossAmount,
      method: orderPaymentMethod,
      orderCount: 0,
      date: req.businessDate,
    });

    await logActivity(pool, 'SALE',
      `${q.table_name || 'Table'} — UGX ${Number(amountDue).toLocaleString()} ${paymentMethod} confirmed by ${confirmed_by || 'Cashier'}`,
      { queue_id: id, method: paymentMethod, amount: amountDue, new_order_id: newOrderId }
    );

    res.json({ success: true, new_order_id: newOrderId, method: paymentMethod, amount: amountDue });
  } catch (err) {
    console.error("cashier confirm failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/cashier-queue
// ─────────────────────────────────────────────────────────────────────────────
router.get('/reports', requireCashier, async (req, res) => {
  const today = req.businessDate || currentBusinessDate();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const cashierId = Number(req.cashier.id);
  if (!Number.isInteger(cashierId) || cashierId <= 0) {
    return res.status(401).json({ error: 'Authenticated cashier identity is unavailable.' });
  }
  if (!isValidReportDate(startDate) || !isValidReportDate(endDate) || startDate > endDate) {
    return res.status(400).json({ error: 'Provide a valid reporting date range.' });
  }

  try {
    const report = await buildCashierReport(pool, {
      cashierId,
      cashierName: req.cashier.name,
      startDate,
      endDate,
    });
    res.set('Cache-Control', 'private, no-store');
    return res.json(report);
  } catch (error) {
    console.error('Cashier report failed:', error);
    return res.status(500).json({ error: 'Unable to load cashier report.' });
  }
});

router.get('/rejected-public-requests', requireCashier, async (req, res) => {
  const today = req.businessDate || currentBusinessDate();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  if (!isValidReportDate(startDate) || !isValidReportDate(endDate) || startDate > endDate) {
    return res.status(400).json({ error: 'Provide a valid reporting date range.' });
  }

  try {
    const result = await pool.query(
      `SELECT p.id,
              p.public_order_ref,
              p.customer_name,
              p.customer_email,
              p.mobile_money_number,
              p.payment_provider,
              p.delivery_type,
              p.city,
              p.location_desc,
              p.items AS order_items,
              p.total AS amount,
              COALESCE(p.rejected_at, p.updated_at, cq.updated_at, cq.created_at) AS rejected_at,
              p.reject_reason AS public_reject_reason,
              p.rejected_by,
              p.rejected_by_staff_id,
              cq.created_at AS requested_at
       FROM public.public_payment_requests p
       JOIN public.cashier_queue cq ON cq.id = p.cashier_queue_id
       WHERE p.status = 'Rejected'
         AND COALESCE(
           p.business_date,
           cq.business_date,
           (COALESCE(p.rejected_at, p.updated_at, cq.updated_at, cq.created_at) AT TIME ZONE 'Africa/Kampala')::date
         ) BETWEEN $1::date AND $2::date
       ORDER BY p.rejected_at DESC NULLS LAST, p.updated_at DESC`,
      [startDate, endDate],
    );
    res.set('Cache-Control', 'private, no-store');
    return res.json(result.rows);
  } catch (error) {
    console.error('Rejected public payment request report failed:', error);
    return res.status(500).json({ error: 'Unable to load rejected website requests.' });
  }
});

const publicPastryOrderPredicate = `EXISTS (
  SELECT 1
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items ELSE '[]'::jsonb END
  ) AS pastry_items(item)
  WHERE LOWER(BTRIM(COALESCE(pastry_items.item->>'category', ''))) IN ('pastry', 'pastries')
     OR NULLIF(BTRIM(COALESCE(pastry_items.item->>'needed_by', '')), '') IS NOT NULL
)`;

router.get("/pastry-queue", requireCashier, async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT cq.*,
              true AS is_public_order,
              true AS is_pastry_order,
              p.public_order_ref,
              p.customer_name,
              p.customer_email,
              p.mobile_money_number,
              p.payment_provider,
              p.delivery_type,
              p.city,
              p.location_desc,
              p.items AS order_items,
              p.status AS public_payment_status,
              p.preparation_status,
              p.reject_reason AS public_reject_reason
       FROM public.public_payment_requests p
       JOIN public.cashier_queue cq ON cq.id = p.cashier_queue_id
       WHERE p.status = 'Pending'
         AND cq.status = 'Pending'
         AND p.preparation_status IN ('NotSent', 'Ready')
         AND ${publicPastryOrderPredicate}
       ORDER BY cq.created_at ASC
       LIMIT 500`
    );
    res.set('Cache-Control', 'private, no-store');
    return res.json(result.rows);
  } catch (err) {
    console.error("Cashier pastry queue fetch failed:", err);
    return res.status(500).json({ error: "Failed to fetch pastry orders" });
  }
});

router.get("/cashier-queue", requireCashier, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT cq.*,
              (p.id IS NOT NULL) AS is_public_order,
              p.customer_name,
              p.customer_email,
              p.mobile_money_number,
              p.payment_provider,
              p.delivery_type,
              p.city,
              p.location_desc,
              p.items AS order_items,
              p.status AS public_payment_status,
              p.preparation_status,
              p.reject_reason AS public_reject_reason
       FROM public.cashier_queue cq
       LEFT JOIN public.public_payment_requests p ON p.cashier_queue_id = cq.id
       WHERE (
          (
            cq.status IN ('Pending', 'PendingManagerApproval')
            AND (p.id IS NULL OR p.preparation_status IN ('NotSent', 'Ready'))
          ) OR p.status = 'Rejected'
       )
         AND NOT (p.id IS NOT NULL AND ${publicPastryOrderPredicate})
         AND COALESCE(cq.business_date, (cq.created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
       ORDER BY cq.created_at ASC
       LIMIT 500`,
      [req.query.date || req.businessDate]
    );
    const sourceOrderIds = [...new Set(result.rows.flatMap((row) => getQueueOrderIds(row.order_ids)))];
    const sourceOrderResult = sourceOrderIds.length
      ? await pool.query(
        'SELECT id, items FROM public.orders WHERE id = ANY($1::int[])',
        [sourceOrderIds]
      )
      : { rows: [] };
    const sourceOrders = new Map(sourceOrderResult.rows.map((row) => {
      let items = row.items;
      if (typeof items === 'string') items = JSON.parse(items || '[]');
      if (!Array.isArray(items)) throw new Error(`Order ${row.id} has invalid item data.`);
      return [Number(row.id), items];
    }));
    const queueRows = result.rows.map((row) => {
      if (row.is_public_order) return row;
      const queueItem = parseQueueItem(row.item);
      const queue = { ...row, item: queueItem };
      const orderItems = getQueueOrderIds(row.order_ids).flatMap((orderId) => (
        (sourceOrders.get(orderId) || []).map((item, itemIndex) => ({
          ...item,
          _orderId: orderId,
          _orderItemIndex: itemIndex,
        }))
      ));
      const selectedOrderItems = row.is_item
        ? orderItems.filter((item) => (
          (queueItem?._orderId == null || Number(queueItem._orderId) === Number(item._orderId))
          && (queueItem?._orderItemIndex == null
            || Number(queueItem._orderItemIndex) === Number(item._orderItemIndex))
          && (!queueItem?.name || queueItem.name === item.name)
        ))
        : orderItems;
      const pourTargets = collectCashierPourTargets(queue, sourceOrders);
      return {
        ...row,
        item: queueItem,
        order_items: selectedOrderItems.length
          ? selectedOrderItems
          : queueItem ? [{ ...queueItem }] : [],
        manual_pour_items: pourTargets.map((target) => ({
          ...target.item,
          order_id: target.orderId,
          item_index: target.itemIndex,
          unit_index: target.unitIndex,
          quantity: target.quantity,
          paid_amount: target.paidAmount,
          estimated_due: target.dueCents / 100,
          volume_ml: Number(target.item.serving_volume_ml ?? target.item.drink_serving?.volume_ml) || null,
          price_key: getCashierPourPriceKey(target.orderId, target.itemIndex, target.unitIndex),
        })),
      };
    });
    res.json(queueRows);
  } catch (err) {
    console.error("cashier-queue fetch failed:", err);
    res.status(500).json({ error: "Failed to fetch queue" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/tables - Read-only table and payment history for cashiers
// ─────────────────────────────────────────────────────────────────────────────
router.get("/tables", requireCashier, async (req, res) => {
  try {
    const eligibleStaff = `(
      LOWER(REPLACE(COALESCE(o.staff_role, ''), ' ', '')) IN ('waiter', 'manager', 'supervisor')
      OR LOWER(REPLACE(COALESCE(s.role, ''), ' ', '')) IN ('waiter', 'manager', 'supervisor')
    )`;
    const [ordersResult, tablesResult, creditsResult] = await Promise.all([
      pool.query(
        `SELECT o.id, o.table_name, o.staff_id,
                COALESCE(NULLIF(o.staff_name, ''), s.name) AS staff_name,
                COALESCE(NULLIF(o.staff_role, ''), s.role) AS staff_role,
                o.items, o.total, o.status, o.payment_method, o.is_paid,
                o.created_at, o.timestamp, o.is_archived, o.shift_cleared, o.day_cleared
         FROM public.orders o
         LEFT JOIN public.staff s ON s.id = o.staff_id
         WHERE o.table_name IS NOT NULL
           AND UPPER(TRIM(o.table_name)) <> 'WALK-IN'
           AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
           AND ${eligibleStaff}
         ORDER BY COALESCE(o.created_at, o.timestamp) DESC, o.id DESC`
      ),
      pool.query(
        `SELECT t.id, t.name, t.status, t.last_order_id,
                t.assigned_staff_id, s.name AS assigned_staff_name
         FROM public.tables t
         LEFT JOIN public.staff s ON s.id = t.assigned_staff_id
         ORDER BY t.name ASC`
      ),
      pool.query(
        `SELECT DISTINCT c.*
         FROM public.credits c
         JOIN public.orders o
           ON (c.order_id = o.id OR (
             c.order_id IS NULL
             AND UPPER(TRIM(c.table_name)) = UPPER(TRIM(o.table_name))
           ))
         LEFT JOIN public.staff s ON s.id = o.staff_id
         WHERE c.table_name IS NOT NULL
           AND UPPER(TRIM(c.table_name)) <> 'WALK-IN'
           AND ${eligibleStaff}
         ORDER BY c.created_at DESC`
      ),
    ]);

    const orders = ordersResult.rows.map(order => {
      let items = order.items;
      if (typeof items === "string") {
        try {
          items = JSON.parse(items);
        } catch (error) {
          console.error(`Failed to parse table history items for order ${order.id}:`, error);
          items = [];
        }
      }
      return { ...order, items: Array.isArray(items) ? items : [] };
    });

    res.json({
      tables: tablesResult.rows,
      orders,
      credits: creditsResult.rows,
    });
  } catch (err) {
    console.error("Cashier table history fetch failed:", err);
    res.status(500).json({ error: "Failed to fetch table history" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/cashier-queue/:id/request-approval
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/cashier-queue/:id/request-approval", requireCashier, async (req, res) => {
  const { id } = req.params;
  const { requested_by } = req.body || {};

  try {
    const qRes = await pool.query(`SELECT * FROM cashier_queue WHERE id = $1`, [id]);
    if (!qRes.rows.length) return res.status(404).json({ error: "Queue item not found" });
    const q = qRes.rows[0];

    if (q.method !== "Credit") {
      return res.status(400).json({ error: "Only Credit queue items need manager approval" });
    }
    if (q.status !== "Pending") {
      return res.status(400).json({ error: `Already in status: ${q.status}` });
    }
    if (!q.credit_name || !q.credit_phone) {
      return res.status(400).json({
        error: "Missing client information. Client name and phone number are required for credit requests."
      });
    }

    let tableName = q.table_name;
    if (!tableName && q.order_ids?.length > 0) {
      tableName = await getTableNameFromOrderIds(q.order_ids);
      if (tableName) {
        await pool.query(
          `UPDATE cashier_queue SET table_name = $1 WHERE id = $2`,
          [tableName, id]
        );
      }
    }

    if (!tableName) {
      return res.status(400).json({
        error: "table_name is required - cannot determine table for this credit request."
      });
    }

    await pool.query(
      `UPDATE cashier_queue SET status = 'PendingManagerApproval', confirmed_by = $1 WHERE id = $2`,
      [requested_by || "Cashier", id]
    );

    await pool.query(
      `UPDATE credits SET status = 'PendingManagerApproval'
       WHERE cashier_queue_id = $1 AND status = 'PendingCashier'`,
      [id]
    );

    const managerNotification = await notificationService.sendToRoles(['MANAGER'], {
      type: 'CREDIT_MANAGER_APPROVAL_REQUEST',
      title: 'Credit request needs approval',
      body: `${q.credit_name} has a credit request for ${tableName} (UGX ${Number(q.amount).toLocaleString()}).`,
      referenceId: q.id,
      referenceType: 'cashier_queue',
      link: '/staff/manager',
    });
    console.log(
      `[CREDIT MANAGER APPROVAL] Queue ID: ${q.id}; ` +
      `manager notifications sent: ${managerNotification.sent || 0}, ` +
      `failed: ${managerNotification.failed || 0}` +
      `${managerNotification.noRecipients ? ', no registered Manager devices' : ''}`
    );

    res.json({ success: true });
  } catch (err) {
    console.error("request-approval failed:", err);
    res.status(500).json({ error: "Failed to request approval" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/cashier-queue/cancel-pending
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/cashier-queue/cancel-pending", async (req, res) => {
  const { table_name, order_ids = [], item_name, canceled_by } = req.body || {};
  const ids = parseOrderIds(order_ids);

  try {
    let base = `SELECT * FROM cashier_queue
      WHERE status IN ('Pending', 'PendingManagerApproval')`;
    const params = [];

    if (table_name) {
      params.push(String(table_name).trim());
      base += ` AND table_name = $${params.length}`;
    }

    if (ids.length) {
      params.push(ids);
      base += ` AND order_ids::jsonb @> $${params.length}::jsonb`;
    }

    base += ` ORDER BY created_at DESC LIMIT 1`;

    const qRes = await pool.query(base, params);
    if (!qRes.rows.length) {
      return res.json({ success: true, cancelled: false, message: "No pending request found" });
    }

    const q = qRes.rows[0];
    const pendingIds = parseOrderIds(q.order_ids || []);

    if (q.method === "Credit") {
      await pool.query(
        `UPDATE credits
         SET status = 'Cancelled', reject_reason = NULL, updated_at = NOW()
         WHERE cashier_queue_id = $1
           AND status IN ('PendingCashier', 'PendingManagerApproval')`,
        [q.id]
      );
    }

    if (pendingIds.length > 0) {
      for (const orderId of pendingIds) {
        const orderRes = await pool.query(`SELECT items FROM orders WHERE id = $1`, [orderId]);
        if (!orderRes.rows.length) continue;

        let items = orderRes.rows[0].items;
        if (typeof items === "string") items = JSON.parse(items);
        if (!Array.isArray(items)) continue;

        const updatedItems = items.map((item, itemIndex) => {
          const matchesItemName = item_name && item.name && String(item.name).trim().toLowerCase() === String(item_name).trim().toLowerCase();
          const isSelectedUnit = q.is_item === true
            && q.item?.name === item.name
            && Number(q.item?._orderItemIndex) === itemIndex
            && Number(q.item?._orderId) === Number(orderId)
            && hasQueueUnitIndex(q.item);
          if (isSelectedUnit && Array.isArray(item.unitStates)) {
            const unitIndex = Number(q.item._unitIndex);
            const unitStates = getOrderItemUnitStates(item);
            const state = unitStates[unitIndex];
            if (Number(state?.cashierQueueId) === Number(q.id)) {
              unitStates[unitIndex] = q.method === 'Credit'
                ? {
                  ...state,
                  creditRequested: false,
                  creditApproved: false,
                  creditRejected: false,
                  creditStatus: 'Cancelled',
                  cashierQueueId: null,
                }
                : { ...state, paymentRequested: false, cashierQueueId: null };
              return { ...item, unitStates };
            }
          }
          if (q.is_item && item_name && matchesItemName) {
            return {
              ...item,
              paymentRequested: false,
              creditRequested: false,
              cashierQueueId: null,
            };
          }

          if (!q.is_item || !item_name) {
            return {
              ...item,
              paymentRequested: false,
              creditRequested: false,
            };
          }

          return item;
        });

        await pool.query(
          `UPDATE orders SET items = $1, sent_to_cashier = false, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(updatedItems), orderId]
        );
      }
    }

    await pool.query(
      `UPDATE cashier_queue
       SET status = 'Cancelled', confirmed_by = $1, confirmed_at = NOW()
       WHERE id = $2`,
      [canceled_by || "Waiter", q.id]
    );

    res.json({ success: true, cancelled: true, queue_id: q.id });
  } catch (err) {
    console.error("cancel pending request failed:", err);
    res.status(500).json({ error: "Failed to cancel pending cashier request" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/cashier-queue/:id/reject
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/cashier-queue/:id/reject", requireCashier, async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body || {};

  try {
    const qRes = await pool.query(
      `SELECT order_ids, table_name, item, is_item, method FROM cashier_queue WHERE id = $1`,
      [id]
    );
    if (!qRes.rows.length) return res.status(404).json({ error: "Queue item not found" });
    const q = qRes.rows[0];

      if (q.method === "Credit") {
        return res.status(403).json({
          error: "Cashiers cannot reject credit requests. Forward to the manager for approval or rejection."
        });
      }

    const ids = q.order_ids || [];

    await pool.query(
      `UPDATE cashier_queue
       SET status = 'Rejected', confirmed_by = $1, confirmed_by_staff_id = $2,
           reject_reason = $3, confirmed_at = NOW()
       WHERE id = $4`,
      [req.cashier.name, req.cashier.id, reason || "Rejected by cashier", id]
    );

    if (ids.length > 0) {
      for (const orderId of ids) {
        const orderRes = await pool.query(
          `SELECT items FROM orders WHERE id = $1`,
          [orderId]
        );
        if (orderRes.rows.length) {
          let items = orderRes.rows[0].items;
          if (typeof items === 'string') items = JSON.parse(items);
          if (Array.isArray(items)) {
            const updatedItems = items.map((item, itemIndex) => {
              const isSelectedUnit = q.is_item === true
                && q.item?.name === item.name
                && Number(q.item?._orderItemIndex) === itemIndex
                && Number(q.item?._orderId) === Number(orderId)
                && hasQueueUnitIndex(q.item);
              if (isSelectedUnit && Array.isArray(item.unitStates)) {
                const unitIndex = Number(q.item._unitIndex);
                const unitStates = getOrderItemUnitStates(item);
                const state = unitStates[unitIndex];
                if (Number(state?.cashierQueueId) === Number(id)) {
                  unitStates[unitIndex] = { ...state, paymentRequested: false, cashierQueueId: null };
                  return { ...item, unitStates };
                }
              }
              if (item.paymentRequested === true) {
                return { ...item, paymentRequested: false };
              }
              return item;
            });
            await pool.query(
              `UPDATE orders SET items = $1, updated_at = NOW() WHERE id = $2`,
              [JSON.stringify(updatedItems), orderId]
            );
          }
        }
      }
      await pool.query(
        `UPDATE orders SET sent_to_cashier = false, status = 'Served'
         WHERE id = ANY($1::int[]) AND status NOT IN ('Paid','Credit')`,
        [ids]
      );
    }

    if (q.table_name) {
      try {
        await pool.query(
          `UPDATE credits SET status = 'Rejected', reject_reason = $1
           WHERE UPPER(table_name) = UPPER($2)
             AND status IN ('PendingCashier', 'PendingManagerApproval')`,
          [reason || "Rejected by cashier", q.table_name]
        );
      } catch (e) {
        console.error("Failed to update credit status:", e.message);
      }
    }

    await logActivity(pool, 'REJECT',
      `Payment rejected — ${reason || 'No reason given'}`,
      { queue_id: id }
    );
    res.json({ success: true });
  } catch (err) {
    console.error("cashier reject failed:", err);
    res.status(500).json({ error: "Failed to reject" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/credit-approvals
// ─────────────────────────────────────────────────────────────────────────────
router.get("/credit-approvals", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT cq.*,
              c.client_name, c.client_phone, c.pay_by, c.amount as credit_amount
       FROM cashier_queue cq
       LEFT JOIN credits c ON c.cashier_queue_id = cq.id
       WHERE cq.status = 'PendingManagerApproval'
       ORDER BY cq.created_at ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("credit-approvals fetch failed:", err);
    res.status(500).json({ error: "Failed to fetch credit approvals" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/credit-approvals/:id/approve
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/credit-approvals/:id/approve", async (req, res) => {
  const { id } = req.params;
  const { approved_by } = req.body || {};

  try {
    const qRes = await pool.query(`SELECT * FROM cashier_queue WHERE id = $1`, [id]);
    if (!qRes.rows.length) return res.status(404).json({ error: "Approval request not found" });
    const q = qRes.rows[0];

    if (q.status !== "PendingManagerApproval") {
      return res.status(400).json({ error: `Cannot approve — current status: ${q.status}` });
    }
    if (!q.credit_name || !q.credit_phone) {
      return res.status(400).json({
        error: "Cannot approve credit: missing client information. Please reject and have the waiter resend."
      });
    }

    let tableName = q.table_name;
    if (!tableName && q.order_ids?.length > 0) {
      const orderRes = await pool.query(
        `SELECT table_name FROM orders WHERE id = $1`,
        [q.order_ids[0]]
      );
      tableName = orderRes.rows[0]?.table_name || null;
    }
    if (!tableName) {
      return res.status(400).json({ error: "Cannot approve credit: table_name is missing." });
    }

    const creditRecord = await pool.query(
      'SELECT id FROM public.credits WHERE cashier_queue_id = $1 ORDER BY id LIMIT 1',
      [id]
    );
    const creditId = creditRecord.rows[0]?.id;
    const creditRevenue = await getSaleRevenueBreakdown(parseOrderIds(q.order_ids || []), {
      item: q.item,
      isItem: q.is_item,
      amount: q.amount,
      includeCreditRequested: true,
    });
    await createSalesJournalEntry({
      amount: q.amount,
      discountAmount: await getRemainingCashierQueueDiscount(pool, id),
      paymentMethod: 'Credit',
      revenueBreakdown: creditRevenue,
      description: `Approved credit sale · ${q.credit_name || tableName}`,
      sourceTransaction: creditId ? `credit:${creditId}` : `credit_queue:${id}`,
      postedBy: approved_by || 'Manager',
      entryDate: req.businessDate,
    });

    await pool.query(
      `UPDATE cashier_queue
       SET status = 'Approved', confirmed_by = $1, confirmed_at = NOW(), business_date = $2::date
       WHERE id = $3`,
      [approved_by || "Manager", req.businessDate, id]
    );

    const creditUpdateRes = await pool.query(
      `UPDATE credits
       SET status = 'Approved', approved_by = $1, approved_at = NOW()
       WHERE cashier_queue_id = $2
         AND status IN ('PendingCashier', 'PendingManagerApproval')
       RETURNING id`,
      [approved_by || "Manager", id]
    );

    if (!creditUpdateRes.rows.length) {
      await pool.query(
        `INSERT INTO credits
           (order_id, table_name, label, amount, amount_paid, balance,
            client_name, client_phone, pay_by, approved_by, status, cashier_queue_id, created_at)
         VALUES ($1, $2, $3, $4, 0, $4, $5, $6, $7, $8, 'Approved', $9, NOW())`,
        [
          q.order_ids?.[0] || null,
          tableName,
          q.label || `Credit – ${tableName}`,
          Number(q.amount),
          q.credit_name || null,
          q.credit_phone || null,
          q.credit_pay_by || null,
          approved_by || "Manager",
          id
        ]
      );
    }

    if (q.order_ids?.length) {
      let creditItem = q.item;
      if (typeof creditItem === 'string') creditItem = JSON.parse(creditItem);
      for (const orderId of q.order_ids) {
        if (q.is_item === true
          && creditItem?._orderId != null
          && Number(creditItem._orderId) !== Number(orderId)) continue;

        const orderRes = await pool.query(
          `SELECT items, status FROM orders WHERE id = $1`,
          [orderId]
        );
        if (!orderRes.rows.length) continue;

        let items = orderRes.rows[0].items;
        if (typeof items === 'string') items = JSON.parse(items);
        if (!Array.isArray(items)) continue;

        const creditItems = applyApprovedCreditToItems(items, {
          targetItem: q.is_item === true ? creditItem : null,
          markAllUnpaid: q.is_item !== true,
        });

        if (!creditItems.changed) {
          console.warn(`Credit items were not found in order #${orderId} for cashier request #${id}.`);
        }

        const newStatus = deriveOrderStatus(creditItems.items, orderRes.rows[0].status);
        await pool.query(
          `UPDATE orders
           SET items = $1,
               status = $2,
               sent_to_cashier = false,
               updated_at = NOW()
           WHERE id = $3`,
          [JSON.stringify(creditItems.items), newStatus, orderId]
        );
        try {
          const unitCreditIndex = q.is_item === true
            && creditItem?._unitIndex !== undefined
            && creditItem?._unitIndex !== null
            ? Number(creditItem._unitIndex)
            : null;
          const approvedCreditItems = creditItems.items.flatMap((item, itemIndex) => {
            if (unitCreditIndex !== null) {
              if (itemIndex !== Number(creditItem._orderItemIndex)
                || item.unitStates?.[unitCreditIndex]?.creditApproved !== true) return [];
              const unitCount = getOrderItemUnitCount(item);
              const unitPrice = getOrderItemOriginalAmount(item) / unitCount;
              return [{
                ...item,
                quantity: 1,
                price: unitPrice,
                originalUnitPrice: unitPrice,
                originalLineAmount: unitPrice,
                payableAmount: getOrderItemUnitPayableAmount(item, unitCreditIndex),
                unitStates: undefined,
                _unitIndex: unitCreditIndex,
                _unitCount: unitCount,
                _orderItemIndex: itemIndex,
                _approvedCreditSale: true,
              }];
            }
            return item.creditRequested === true || String(item.payment_method || '').toUpperCase().includes('CREDIT')
              ? [{ ...item, _approvedCreditSale: true }]
              : [];
          });
          await consumeSoldOrderItems({ orderId, items: approvedCreditItems, businessDate: req.businessDate, createdBy: approved_by || 'Manager' });
        } catch (error) {
          console.error(`Recipe consumption failed for approved credit order #${orderId}:`, error.message);
        }
        console.log(`✅ Order #${orderId} updated. Credit item stamped. Status: ${newStatus}`);
      }
    }

    await logActivity(pool, 'CREDIT_APPROVED',
      `Credit approved — ${tableName} · ${q.credit_name || 'Client'} · UGX ${Number(q.amount).toLocaleString()} by ${approved_by || 'Manager'}`,
      { queue_id: id, amount: q.amount, client: q.credit_name }
    );

    const cashierNotification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CREDIT_APPROVED',
      title: 'Credit request approved',
      body: `${q.credit_name || 'Client'}'s credit for ${tableName} (UGX ${Number(q.amount).toLocaleString()}) was approved by ${approved_by || 'Manager'}.`,
      referenceId: q.id,
      referenceType: 'cashier_queue',
      link: '/cashier',
    });
    console.log(
      `[CREDIT APPROVED NOTIFICATION] Queue ID: ${q.id}; cashier notifications sent: ` +
      `${cashierNotification.sent || 0}, failed: ${cashierNotification.failed || 0}`
    );

    res.json({ success: true });
  } catch (err) {
    console.error("credit approve failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/cashier-history
// ─────────────────────────────────────────────────────────────────────────────
router.get("/cashier-history", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT cq.*,
              COALESCE(cq.efris_status, e.efris_status) AS efris_status,
              COALESCE(cq.efris_fdn, e.efris_fdn) AS efris_fdn,
              COALESCE(cq.efris_verification_code, e.efris_verification_code) AS efris_verification_code,
              COALESCE(cq.efris_qr_code, e.efris_qr_code) AS efris_qr_code,
              COALESCE(cq.efris_error, e.efris_error) AS efris_error
       FROM cashier_queue cq
       LEFT JOIN LATERAL (
         SELECT o.efris_status,
                o.efris_fdn,
                o.efris_verification_code,
                o.efris_qr_code,
                o.efris_error
         FROM public.orders o
         JOIN jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(cq.order_ids) = 'array' THEN cq.order_ids ELSE '[]'::jsonb END
         ) AS order_id(value) ON o.id = order_id.value::integer
         ORDER BY o.id ASC
         LIMIT 1
       ) e ON TRUE
       WHERE cq.status IN ('Confirmed', 'Rejected')
         AND cq.method != 'Credit'
         AND COALESCE(cq.business_date, (cq.created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
       ORDER BY cq.confirmed_at DESC NULLS LAST
       LIMIT 500`,
      [req.businessDate]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("cashier-history failed:", err);
    res.status(500).json({ error: "Failed to fetch history" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/credits
// ─────────────────────────────────────────────────────────────────────────────
router.get("/credits", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM credits ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("credits fetch failed:", err);
    res.status(500).json({ error: "Failed to fetch credits" });
  }
});

router.get("/my-credits", authenticatePaymentRequestStaff, async (req, res) => {
  const actor = req.paymentRequestActor;
  try {
    const result = await pool.query(
      `SELECT c.*,
              COALESCE(c.amount - c.amount_paid, c.amount) AS balance,
              COALESCE(
                NULLIF(BTRIM(cq.requested_by), ''),
                NULLIF(BTRIM(c.waiter_name), ''),
                NULLIF(BTRIM(o.staff_name), '')
              ) AS owner_name,
              COALESCE(cq.staff_id, o.staff_id) AS owner_staff_id,
              COALESCE(
                json_agg(
                  json_build_object(
                    'id', cs.id,
                    'amount_paid', cs.amount_paid,
                    'method', cs.method,
                    'transaction_id', cs.transaction_id,
                    'notes', cs.notes,
                    'settled_by', cs.settled_by,
                    'created_at', cs.created_at,
                    'business_date', cs.business_date
                  ) ORDER BY cs.created_at DESC
                ) FILTER (WHERE cs.id IS NOT NULL),
                '[]'
              ) AS settlements
       FROM public.credits c
       LEFT JOIN public.credit_settlements cs ON cs.credit_id = c.id
       LEFT JOIN public.cashier_queue cq ON cq.id = c.cashier_queue_id
       LEFT JOIN public.orders o ON o.id = c.order_id
       WHERE COALESCE(cq.staff_id, o.staff_id) = $1
          OR (
            COALESCE(cq.staff_id, o.staff_id) IS NULL
            AND LOWER(COALESCE(
              NULLIF(BTRIM(cq.requested_by), ''),
              NULLIF(BTRIM(c.waiter_name), ''),
              NULLIF(BTRIM(o.staff_name), ''),
              ''
            )) = LOWER($2)
          )
       GROUP BY c.id, cq.requested_by, cq.staff_id, o.staff_name, o.staff_id
       ORDER BY c.created_at DESC`,
      [actor.id, actor.name]
    );
    return res.json(result.rows);
  } catch (error) {
    console.error('Staff credits fetch failed:', error);
    return res.status(500).json({ error: 'Failed to load your credits.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/cashier-ops/staff/credit-settlements
// ─────────────────────────────────────────────────────────────────────────────
router.get("/staff/credit-settlements", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         cs.amount_paid,
         cs.method       AS settle_method,
         cs.created_at   AS settled_at,
         c.waiter_name,
         c.table_name,
         c.client_name,
         c.id            AS credit_id
       FROM credit_settlements cs
       JOIN credits c ON cs.credit_id = c.id
       WHERE COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
       ORDER BY cs.created_at DESC`,
      [req.businessDate]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Staff credit settlements fetch failed:", err);
    res.status(500).json({ error: "Failed to fetch credit settlements" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/cashier-ops/credits/:id/settle
// ─────────────────────────────────────────────────────────────────────────────
router.patch("/credits/:id/settle", requireCashier, async (req, res) => {
  const { id } = req.params;
  const { method, transaction_id, notes, amount_paid } = req.body || {};

  const creditId = Number(id);
  const payment = Number(amount_paid);
  const paymentMethod = String(method || "Cash").trim();
  const transactionId = String(transaction_id || '').trim();
  const requestKey = String(req.get('Idempotency-Key') || '').trim();
  if (!Number.isSafeInteger(creditId) || creditId <= 0) {
    return res.status(400).json({ error: 'A valid credit ID is required.' });
  }
  if (!Number.isFinite(payment)
    || payment <= 0
    || payment > 9999999999.99
    || Math.abs(payment * 100 - Math.round(payment * 100)) > 1e-7) {
    return res.status(400).json({ error: 'amount_paid must be a positive number.' });
  }
  if (!/^[a-zA-Z0-9._:-]{16,128}$/.test(requestKey)) {
    return res.status(400).json({ error: 'A valid Idempotency-Key is required for credit settlement.' });
  }
  let paymentAccount;
  try {
    paymentAccount = resolvePaymentDebitAccountCode(paymentMethod);
  } catch {
    return res.status(400).json({ error: 'Choose a valid payment method.' });
  }
  if (!['1001', '1002', '1006', '1007'].includes(paymentAccount)) {
    return res.status(400).json({ error: 'Choose a valid payment method.' });
  }
  if (/^momo-/i.test(paymentMethod) && !isMomoTransactionIdLastFour(transactionId)) {
    return res.status(400).json({ error: 'Enter the last 4 digits of the mobile money transaction ID.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cRes = await client.query(`SELECT * FROM credits WHERE id = $1 FOR UPDATE`, [creditId]);
    if (!cRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Credit not found" });
    }
    const credit = cRes.rows[0];
    const existingResult = await client.query(
      `SELECT * FROM credit_settlements WHERE request_key = $1`,
      [requestKey]
    );
    if (existingResult.rows.length) {
      const existing = existingResult.rows[0];
      if (Number(existing.credit_id) !== creditId
        || Number(existing.settled_by_staff_id) !== Number(req.cashier.id)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This settlement request key was already used for another cashier or credit.' });
      }
      await client.query('COMMIT');
      return res.json({
        success: true,
        credit_id: creditId,
        settlement: existing,
        fully_settled: credit.status === 'FullySettled',
        remaining_balance: Number(credit.balance) || 0,
        total_paid: Number(credit.amount_paid) || 0,
        duplicate: true,
      });
    }
    if (!['Approved', 'PartiallySettled'].includes(credit.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot settle a credit with status: ${credit.status}` });
    }
    const creditAmount = Number(credit.amount);
    const previouslyPaid = Number(credit.amount_paid) || 0;
    const outstanding = creditAmount - previouslyPaid;
    if (!Number.isFinite(creditAmount) || outstanding <= 0 || payment > outstanding) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Settlement amount exceeds the outstanding credit balance.' });
    }
    const totalPaid = previouslyPaid + payment;
    const remainingBalance = creditAmount - totalPaid;
    const newStatus = remainingBalance <= 0 ? 'FullySettled' : 'PartiallySettled';
    const settlementResult = await client.query(
      `INSERT INTO credit_settlements
         (credit_id, amount_paid, method, transaction_id, notes, settled_by, settled_by_staff_id, request_key, business_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date)
       RETURNING *`,
      [
        creditId,
        payment,
        paymentMethod,
        transactionId || null,
        notes || null,
        req.cashier.name,
        req.cashier.id,
        requestKey,
        req.businessDate,
      ]
    );
    const settlement = settlementResult.rows[0];

    await createReceivableSettlementJournalEntry({
      amount: payment,
      paymentMethod,
      sourceTransaction: `credit_settlement:${settlement.id}`,
      postedBy: req.cashier.name,
      postedByStaffId: req.cashier.id,
      entryDate: req.businessDate,
      queryable: client,
    });
    await client.query(
      `UPDATE credits
       SET paid = $1, paid_at = CASE WHEN $1 THEN NOW() ELSE paid_at END,
           settle_method = $2, settle_txn = $3, amount_paid = $4,
           balance = $5, status = $6, updated_at = NOW()
       WHERE id = $7`,
      [remainingBalance <= 0, paymentMethod, transactionId || null, totalPaid, remainingBalance, newStatus, creditId]
    );

    if (credit.order_id) {
      const targetResult = credit.cashier_queue_id
        ? await client.query('SELECT is_item, item FROM cashier_queue WHERE id = $1', [credit.cashier_queue_id])
        : { rows: [] };
      const queueItem = targetResult.rows[0];
      let targetItem = queueItem?.item;
      if (typeof targetItem === 'string') targetItem = JSON.parse(targetItem);
      const orderRes = await client.query(
        `SELECT items FROM orders WHERE id = $1 FOR UPDATE`,
        [credit.order_id]
      );
      if (orderRes.rows.length) {
        let orderItems = orderRes.rows[0].items;
        if (typeof orderItems === 'string') orderItems = JSON.parse(orderItems);
        if (Array.isArray(orderItems)) {
          const targetIndex = targetItem?._orderItemIndex != null
            && Number.isInteger(Number(targetItem._orderItemIndex))
            ? Number(targetItem._orderItemIndex)
            : null;
          const unitIndex = targetItem?._unitIndex != null
            && Number.isInteger(Number(targetItem._unitIndex))
            ? Number(targetItem._unitIndex)
            : null;
          let updatedItemCount = 0;
          const updatedItems = orderItems.map((item, index) => {
            const matchesTarget = targetIndex !== null
              ? index === targetIndex
              : item.creditRequested === true
                && (!credit.label || String(item.name || '').toLowerCase() === String(credit.label).toLowerCase());
            if (!matchesTarget || item.creditRequested !== true) return item;
            if (unitIndex !== null && queueItem?.is_item) {
              const result = applyUnitCreditSettlement(item, unitIndex, {
                amountPaid: totalPaid,
                balance: remainingBalance,
                status: newStatus,
                method: paymentMethod,
              });
              if (result.changed) updatedItemCount += 1;
              return result.item;
            }
            updatedItemCount += 1;
            return {
              ...item,
              _rowPaid: remainingBalance <= 0,
              paid_at: remainingBalance <= 0 ? new Date().toISOString() : item.paid_at,
              payment_method: remainingBalance <= 0 ? paymentMethod : item.payment_method,
              is_partially_paid: remainingBalance > 0,
              partial_payment_method: remainingBalance > 0 ? paymentMethod : item.partial_payment_method,
              partial_paid_at: remainingBalance > 0 ? new Date().toISOString() : item.partial_paid_at,
              partial_amount_paid: totalPaid,
              remaining_balance: remainingBalance,
              creditRequested: remainingBalance > 0,
              creditStatus: newStatus,
              creditAmountPaid: totalPaid,
              creditBalance: remainingBalance,
              creditInitialPaidAmount: Number(
                item.creditInitialPaidAmount ?? item.paidAmount ?? item.amount_paid ?? 0
              ),
            };
          });
          if (targetItem && updatedItemCount === 0) {
            throw new Error(`Credit item for credit #${creditId} was not found on order #${credit.order_id}.`);
          }
          if (updatedItemCount) {
            const payableItems = updatedItems.filter(item =>
              item.status !== 'VOIDED' && item.voidProcessed !== true && getOrderItemPayableAmount(item) > 0
            );
            const allItemsSettled = payableItems.length > 0 && payableItems.every(item =>
              Array.isArray(item.unitStates)
                ? item.unitStates.filter(unit => unit?.voidProcessed !== true).every(unit => unit?.paid === true)
                : item._rowPaid === true || Boolean(item.paid_at) || item.status === 'Paid'
            );
            await client.query(
              `UPDATE orders
               SET items = $1, status = CASE WHEN $2 THEN 'Paid' ELSE status END,
                   payment_method = CASE WHEN $2 THEN $3 ELSE payment_method END,
                   paid_at = CASE WHEN $2 THEN COALESCE(paid_at, NOW()) ELSE paid_at END
               WHERE id = $4`,
              [JSON.stringify(updatedItems), allItemsSettled, paymentMethod, credit.order_id]
            );
          }
        }
      }
    }

    await releaseTableOwnershipIfSettled(client, credit.table_name);

    await client.query(
      `INSERT INTO daily_summary (summary_date, total_settled_credits, updated_at)
       VALUES ($1::date, $2, NOW())
       ON CONFLICT (summary_date) DO UPDATE SET
         total_settled_credits = daily_summary.total_settled_credits + EXCLUDED.total_settled_credits,
         updated_at = NOW()`,
      [req.businessDate, payment]
    );
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['credits', 'cashier-queue', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
      payload: { source: 'cashier-ops-credit-settlement', creditId, settlementId: settlement.id },
      eventKey: `cashier-ops-credit-settlement:${settlement.id}`,
    });
    await client.query('COMMIT');
    res.json({
      success: true,
      fully_settled: remainingBalance <= 0,
      remaining_balance: remainingBalance,
      total_paid: totalPaid,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error("settle credit failed:", err);
    res.status(err.statusCode || 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

export default router;