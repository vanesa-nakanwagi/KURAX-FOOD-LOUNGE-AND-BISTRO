import {
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitPayableAmount,
} from './complimentaryItems.js';

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function cents(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const result = Math.round(parsed * 100);
  return Number.isSafeInteger(result) ? result : null;
}

function getStoredPourAmount(item = {}) {
  const quantity = Number(item.quantity || 1);
  const candidates = [
    item.payableAmount,
    item.line_total,
    item.lineTotal,
    item.drink_serving?.total_selling_amount,
    Number(item.drink_serving?.unit_selling_price) * quantity,
    Number(item.price ?? item.unit_price) * quantity,
  ];
  const storedAmount = candidates.map(Number).find((value) => Number.isFinite(value) && value > 0);
  return storedAmount || 0;
}

function getPourUnitPayable(item, unitIndex) {
  const payable = getOrderItemUnitPayableAmount(item, unitIndex);
  if (payable > 0 || item.cashierPriceOverride === true) return payable;
  const hasUnitPrice = Array.isArray(item.unitStates)
    && item.unitStates.some((state) => Number(state?.cashierPricePerPour) > 0);
  if (hasUnitPrice) return 0;
  const quantity = Math.max(1, Number(item.quantity || 1));
  return roundMoney(getStoredPourAmount(item) / quantity);
}

function getPourItemPayable(item) {
  const payable = getOrderItemPayableAmount(item);
  if (payable > 0 || item.cashierPriceOverride === true) return payable;
  return getStoredPourAmount(item);
}

function isCreditItem(item = {}) {
  return item.creditRequested === true
    || item._approvedCreditSale === true
    || String(item.payment_method || '').toUpperCase().includes('CREDIT');
}

export function isManualPourItem(item = {}) {
  return !['shot', 'wine_glass'].includes(String(item.serving_type || '').trim().toLowerCase())
    && Number(item.serving_volume_ml ?? item.drink_serving?.volume_ml) > 0;
}

function targetKey(orderId, itemIndex, unitIndex = null) {
  return `${orderId ?? 'detached'}:${itemIndex ?? -1}:${unitIndex ?? ''}`;
}

function getQueueItem(queue) {
  if (typeof queue.item === 'string') {
    try {
      return JSON.parse(queue.item);
    } catch {
      return null;
    }
  }
  return queue.item && typeof queue.item === 'object' ? queue.item : null;
}

function isSelectedQueueItem(queue, queueItem, orderId, itemIndex, item) {
  if (queue.is_item !== true) return true;
  if (!queueItem) return false;
  if (queueItem._orderId != null && Number(queueItem._orderId) !== orderId) return false;
  if (queueItem._orderItemIndex != null && Number(queueItem._orderItemIndex) !== itemIndex) return false;
  return !queueItem.name || queueItem.name === item.name;
}

export function collectCashierPourTargets(queue, sourceOrders) {
  const queueItem = getQueueItem(queue);
  const targets = [];

  if (!sourceOrders.size && queue.is_item === true && isManualPourItem(queueItem || {})) {
    const item = queueItem;
    if (item._unitIndex != null) {
      targets.push({
        orderId: item._orderId ?? null,
        itemIndex: item._orderItemIndex ?? null,
        unitIndex: Number(item._unitIndex),
        item,
        quantity: 1,
        paidAmount: 0,
        dueCents: cents(queue.amount) || 0,
      });
    } else {
      const quantity = Number(item.quantity || 1);
      targets.push({
        orderId: item._orderId ?? null,
        itemIndex: item._orderItemIndex ?? null,
        unitIndex: null,
        item,
        quantity,
        paidAmount: getOrderItemPaidAmount(item),
        dueCents: cents(Math.max(0, getOrderItemPayableAmount(item) - getOrderItemPaidAmount(item))) || 0,
      });
    }
    return targets;
  }

  for (const [orderId, items] of sourceOrders) {
    items.forEach((item, itemIndex) => {
      if (!isManualPourItem(item)
        || item.voidProcessed === true
        || String(item.status || '').toUpperCase() === 'VOIDED'
        || item._rowPaid === true
        || isCreditItem(item)
        || !isSelectedQueueItem(queue, queueItem, orderId, itemIndex, item)) return;

      if (Array.isArray(item.unitStates)) {
        item.unitStates.forEach((state, unitIndex) => {
          if (!state || state.paid === true || state.voidProcessed === true
            || state.voidRequested === true || state.creditRequested === true
            || (queueItem?._unitIndex != null && Number(queueItem._unitIndex) !== unitIndex)) return;
          const unitPayable = getPourUnitPayable(item, unitIndex);
          const unitDue = unitPayable - Number(state.paidAmount || 0);
          const hasCashierPrice = Number(cents(state.cashierPricePerPour)) > 0;
          if (unitDue <= 0 && (unitPayable > 0 || hasCashierPrice)) return;
          targets.push({
            orderId,
            itemIndex,
            unitIndex,
            item,
            quantity: 1,
            paidAmount: Number(state.paidAmount || 0),
            dueCents: cents(unitDue),
          });
        });
        return;
      }

      if (item.payment_method && String(item.payment_method).toUpperCase().includes('CREDIT')) return;
      const quantity = Number(item.quantity || 1);
      const paidAmount = getOrderItemPaidAmount(item);
      const payable = getPourItemPayable(item);
      const due = Math.max(0, payable - paidAmount);
      if (due <= 0 && (payable > 0 || paidAmount > 0)) return;
      targets.push({
        orderId,
        itemIndex,
        unitIndex: null,
        item,
        quantity,
        paidAmount,
        dueCents: cents(due),
      });
    });
  }

  if (queue.is_item === true && queueItem?._orderItemIndex == null) {
    const matchingTargets = targets.filter((target) => target.item.name === queueItem?.name);
    if (matchingTargets.length !== 1) {
      throw new Error('The measured pour could not be matched to one source order item.');
    }
  }
  return targets;
}

export function prepareCashierPourPricing({ queue, sourceOrders, priceEntries, cashier }) {
  const targets = collectCashierPourTargets(queue, sourceOrders);
  if (targets.length === 0) {
    if (Array.isArray(priceEntries) && priceEntries.length > 0) {
      throw new Error('Cashier-entered prices are only allowed for measured pours.');
    }
    return null;
  }
  if (!Array.isArray(priceEntries)) {
    throw new Error('Enter a price for every measured pour before confirming payment.');
  }

  const entriesByKey = new Map();
  for (const entry of priceEntries) {
    const orderId = entry?.order_id == null ? null : Number(entry.order_id);
    const itemIndex = entry?.item_index == null ? null : Number(entry.item_index);
    const unitIndex = entry?.unit_index == null ? null : Number(entry.unit_index);
    const unitPriceCents = cents(entry?.unit_price);
    if ((orderId !== null && (!Number.isInteger(orderId) || orderId < 1))
      || (itemIndex !== null && (!Number.isInteger(itemIndex) || itemIndex < 0))
      || (unitIndex !== null && (!Number.isInteger(unitIndex) || unitIndex < 0))
      || unitPriceCents === null || unitPriceCents <= 0) {
      throw new Error('Enter a positive valid price for each measured pour.');
    }
    const key = targetKey(orderId, itemIndex, unitIndex);
    if (entriesByKey.has(key)) throw new Error('A measured pour price was submitted more than once.');
    entriesByKey.set(key, {
      orderId,
      itemIndex,
      unitIndex,
      unitPrice: unitPriceCents / 100,
      unitPriceCents,
    });
  }
  if (entriesByKey.size !== targets.length) {
    throw new Error('Enter a price for every measured pour before confirming payment.');
  }

  const overrides = new Map();
  let deltaCents = 0;
  for (const target of targets) {
    const key = targetKey(target.orderId, target.itemIndex, target.unitIndex);
    const price = entriesByKey.get(key);
    if (!price) throw new Error('Enter a price for every measured pour before confirming payment.');
    const linePriceCents = price.unitPriceCents * target.quantity;
    if (!Number.isSafeInteger(linePriceCents)) {
      throw new Error('The measured pour price is too large.');
    }
    const alreadyPaidCents = cents(target.paidAmount) || 0;
    const newDueCents = linePriceCents - alreadyPaidCents;
    if (newDueCents <= 0) {
      throw new Error('A pour price must exceed any amount already paid for that item.');
    }
    deltaCents += newDueCents - target.dueCents;
    overrides.set(key, {
      ...price,
      cashier: String(cashier?.name || 'Cashier'),
      cashierId: Number(cashier?.id) || null,
    });
  }

  const currentAmountCents = cents(queue.amount);
  const amountCents = currentAmountCents === null ? null : currentAmountCents + deltaCents;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error('The cashier-entered pour prices must leave a positive amount due.');
  }

  return {
    amount: roundMoney(amountCents / 100),
    amountDelta: roundMoney(deltaCents / 100),
    targets,
    overrides,
    entries: [...overrides.values()].map(({ orderId, itemIndex, unitIndex, unitPrice }) => ({
      order_id: orderId,
      item_index: itemIndex,
      unit_index: unitIndex,
      unit_price: unitPrice,
    })),
  };
}

export function applyCashierPourPrice(item, override, pricedAt = new Date().toISOString()) {
  if (!override) return item;
  if (override.unitIndex !== null && override.unitIndex !== undefined) {
    const unitStates = Array.isArray(item.unitStates) ? [...item.unitStates] : [];
    unitStates[override.unitIndex] = {
      ...unitStates[override.unitIndex],
      cashierPricePerPour: override.unitPrice,
      cashierPriceSetBy: override.cashier,
      cashierPriceSetByStaffId: override.cashierId,
      cashierPriceSetAt: pricedAt,
    };
    const cashierPricePending = unitStates.some((state) => (
      state?.voidProcessed !== true
      && !(Number.isFinite(Number(state?.cashierPricePerPour))
        && Number(state.cashierPricePerPour) > 0)
    ));
    return { ...item, unitStates, cashierPricePending };
  }

  const quantity = Number(item.quantity || 1);
  const lineTotal = roundMoney(override.unitPrice * quantity);
  return {
    ...item,
    price: override.unitPrice,
    unit_price: override.unitPrice,
    list_price: override.unitPrice,
    originalUnitPrice: override.unitPrice,
    original_unit_price: override.unitPrice,
    originalLineAmount: lineTotal,
    payableAmount: lineTotal,
    line_total: lineTotal,
    lineTotal,
    cashierPriceSetBy: override.cashier,
    cashierPriceSetByStaffId: override.cashierId,
    cashierPriceSetAt: pricedAt,
    cashierPriceOverride: true,
    cashierPricePending: false,
    menuDiscountAmount: 0,
    ...(item.drink_serving ? {
      drink_serving: {
        ...item.drink_serving,
        unit_selling_price: override.unitPrice,
        total_selling_amount: lineTotal,
        cashier_price_set_by: override.cashier,
        cashier_price_set_by_staff_id: override.cashierId,
        cashier_price_set_at: pricedAt,
      },
    } : {}),
  };
}

export function getCashierPourPriceKey(orderId, itemIndex, unitIndex = null) {
  return targetKey(orderId, itemIndex, unitIndex);
}
