import {
  getOrderItemOriginalAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitPayableAmount,
  getOrderItemUnitStates,
  roundMoney,
} from './complimentaryItems.js';

function moneyCents(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

export function buildSafeLegacyFullPaymentSnapshot({
  payment,
  sourceOrders,
  hasOtherPayments = false,
} = {}) {
  const sourceIds = Array.isArray(payment?.original_order_ids)
    ? payment.original_order_ids.map(Number)
    : [];
  const paymentTotalCents = moneyCents(payment?.total);
  const paymentMethod = String(payment?.payment_method || '').trim().toLowerCase();
  if (!sourceIds.length || !Array.isArray(sourceOrders) || hasOtherPayments
    || payment?.efris_payment_group_id || paymentMethod === 'split'
    || paymentTotalCents == null || paymentTotalCents <= 0
    || sourceOrders.length !== sourceIds.length) {
    return null;
  }

  const sourceTotalCents = sourceOrders.reduce((total, order) => {
    const orderTotalCents = moneyCents(order?.total);
    return orderTotalCents == null ? null : total + orderTotalCents;
  }, 0);
  if (sourceTotalCents == null || sourceTotalCents !== paymentTotalCents) return null;

  const itemSnapshot = [];
  for (const order of sourceOrders) {
    if (!Array.isArray(order?.items)) return null;
    for (const [itemIndex, item] of order.items.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      if (item.voidProcessed === true || String(item.status || '').toUpperCase() === 'VOIDED') continue;
      if (item.creditRequested === true
        || String(item.payment_method || '').toUpperCase().includes('CREDIT')
        || item.complimentary === true
        || Number(item.complimentaryWaivedAmount || 0) > 0) {
        return null;
      }

      if (Array.isArray(item.unitStates)) {
        const states = getOrderItemUnitStates(item);
        const grossPerUnit = getOrderItemOriginalAmount(item) / states.length;
        for (const [unitIndex, state] of states.entries()) {
          if (state?.voidProcessed === true || state?.voidRequested === true) continue;
          const unitAmount = getOrderItemUnitPayableAmount(item, unitIndex);
          if (unitAmount <= 0) continue;
          const paidAmount = Number(state?.paidAmount || 0);
          if (paidAmount > 0 && moneyCents(paidAmount) !== moneyCents(unitAmount)) return null;
          itemSnapshot.push({
            ...item,
            quantity: 1,
            price: grossPerUnit,
            originalUnitPrice: grossPerUnit,
            originalLineAmount: grossPerUnit,
            payableAmount: unitAmount,
            paidAmount: unitAmount,
            line_total: unitAmount,
            unitStates: undefined,
            _unitIndex: unitIndex,
            _unitCount: states.length,
            _orderItemIndex: itemIndex,
          });
        }
        continue;
      }

      const payableAmount = getOrderItemPayableAmount(item);
      if (payableAmount <= 0) continue;
      const paidAmount = getOrderItemPaidAmount(item);
      if (paidAmount > 0 && moneyCents(paidAmount) !== moneyCents(payableAmount)) return null;
      itemSnapshot.push({
        ...item,
        payableAmount,
        paidAmount: payableAmount,
        line_total: payableAmount,
      });
    }
  }

  const snapshotTotalCents = itemSnapshot.reduce(
    (total, item) => total + (moneyCents(item.payableAmount) || 0),
    0,
  );
  return itemSnapshot.length > 0 && snapshotTotalCents === paymentTotalCents
    ? itemSnapshot
    : null;
}

export function resolveCashierQueueItem(queueItem, sourceOrders) {
  if (!queueItem || !(sourceOrders instanceof Map)) return null;

  const itemName = String(queueItem.name || '').trim().toLowerCase();
  const queueItemId = queueItem.menu_item_id
    ?? queueItem.menuItemId
    ?? queueItem.menuId
    ?? queueItem.id;
  const hintedOrderId = Number(queueItem._orderId ?? queueItem.orderId ?? queueItem.order_id);
  const candidateOrders = Number.isInteger(hintedOrderId) && sourceOrders.has(hintedOrderId)
    ? [[hintedOrderId, sourceOrders.get(hintedOrderId)]]
    : [...sourceOrders.entries()];
  const hintedIndex = Number(
    queueItem._orderItemIndex ?? queueItem.orderItemIndex ?? queueItem.itemIndex,
  );
  const matchesItem = (item) => {
    if (!item || typeof item !== 'object') return false;
    const sourceItemId = item.menu_item_id ?? item.menuItemId ?? item.menuId ?? item.id;
    return (queueItemId != null && sourceItemId != null
      && String(sourceItemId) === String(queueItemId))
      || (Boolean(itemName)
        && String(item.name || '').trim().toLowerCase() === itemName);
  };

  if (Number.isInteger(hintedIndex) && hintedIndex >= 0) {
    const [orderId, items] = candidateOrders.find(([candidateId]) => (
      Number(candidateId) === hintedOrderId
    )) || [];
    const item = Array.isArray(items) ? items[hintedIndex] : null;
    if (matchesItem(item)) {
      return { orderId: Number(orderId), itemIndex: hintedIndex, item };
    }
  }

  const matches = candidateOrders.flatMap(([orderId, items]) => (
    Array.isArray(items)
      ? items.flatMap((item, itemIndex) => (
        matchesItem(item)
          ? [{ orderId: Number(orderId), itemIndex, item }]
          : []
      ))
      : []
  ));
  return matches.length === 1 ? matches[0] : null;
}

export function buildCashierItemFiscalSnapshot(item, {
  amount,
  paymentMethod,
  transactionId,
  paidAt = new Date().toISOString(),
} = {}) {
  const paymentAmount = roundMoney(Number(amount));
  if (!item || !item.name || !Number.isFinite(paymentAmount) || paymentAmount <= 0) return null;

  return {
    ...item,
    _rowPaid: true,
    paidAmount: paymentAmount,
    line_total: paymentAmount,
    payableAmount: paymentAmount,
    paid_at: paidAt,
    payment_confirmed: true,
    payment_method: paymentMethod,
    transaction_id: transactionId || null,
    paymentRequested: false,
  };
}

function getCashierQueueItemReferences(queue) {
  const selectedItems = Array.isArray(queue?.selectedItems) ? queue.selectedItems : [];
  const queuedItems = Array.isArray(queue?.items) ? queue.items : [];
  if (queue?.is_item === true) {
    return [queue.item || selectedItems[0] || queuedItems[0]].filter(Boolean);
  }
  return selectedItems.length ? selectedItems : queuedItems;
}

function getCashierFiscalItemIneligibilityReason(item) {
  if (!item || typeof item !== 'object') return 'The selected source item is invalid.';
  if (item._rowPaid === true || item.paid_at) return 'The selected source item is already paid.';
  if (item.voidProcessed === true || String(item.status || '').toUpperCase() === 'VOIDED') {
    return 'The selected source item is voided.';
  }
  if (item.creditRequested === true || String(item.payment_method || '').toUpperCase().includes('CREDIT')) {
    return 'The selected source item is credit-only.';
  }
  if (item.complimentary === true || Number(item.complimentaryWaivedAmount || 0) > 0) {
    return 'The selected source item is complimentary.';
  }
  return null;
}

function cents(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

export function buildCashierPaymentSnapshotFromOrders({
  queue,
  sourceOrders,
  amount,
  paymentMethod,
  transactionId,
  paidAt = new Date().toISOString(),
} = {}) {
  const failure = (reason) => ({ items: null, updatedOrders: [], reason });
  if (!(sourceOrders instanceof Map)) return failure('Source orders were not available as a map.');

  const explicitItems = getCashierQueueItemReferences(queue);
  let entries;
  if (queue?.is_item === true || explicitItems.length > 0) {
    entries = explicitItems.map((reference) => {
      const resolved = resolveCashierQueueItem(reference, sourceOrders);
      if (resolved) return { ...resolved, reference };
      return sourceOrders.size === 0
        ? { orderId: null, itemIndex: null, item: reference, reference }
        : null;
    });
    if (!entries.length || entries.some((entry) => !entry)) {
      return failure('A queued item could not be matched to a unique source-order line.');
    }
  } else {
    entries = [...sourceOrders.entries()].flatMap(([orderId, items]) => (
      Array.isArray(items)
        ? items.map((item, itemIndex) => ({
          orderId: Number(orderId),
          itemIndex,
          item,
          reference: null,
        }))
        : []
    ));
  }

  const requestedAmountCents = cents(amount);
  if (requestedAmountCents == null || requestedAmountCents <= 0) {
    return failure('The payment amount is not a positive valid amount.');
  }

  const updatedOrders = new Map();
  const snapshots = [];
  const seenEntries = new Set();
  let snapshotTotalCents = 0;
  const queueId = Number(queue?.id);

  for (const entry of entries) {
    const { orderId, itemIndex, reference } = entry;
    let item = entry.item;
    const ineligibilityReason = getCashierFiscalItemIneligibilityReason(item);
    if (ineligibilityReason) {
      if (queue?.is_item === true || explicitItems.length > 0) {
        return failure(ineligibilityReason);
      }
      continue;
    }
    if (queue?.is_item !== true && item.paymentRequested === true) continue;
    if (queue?.is_item === true && item.paymentRequested === true
      && Number(item.cashierQueueId) !== queueId) {
      return failure('The selected item is pending on a different cashier request.');
    }

    const entryKey = `${orderId ?? 'queue'}:${itemIndex ?? 'item'}`;
    if (seenEntries.has(entryKey)) return failure('The queue references the same item more than once.');
    seenEntries.add(entryKey);

    const updatedItems = orderId != null
      ? updatedOrders.get(orderId) || [...sourceOrders.get(orderId)]
      : null;
    if (updatedItems) item = updatedItems[itemIndex];

    const requestedUnitIndex = Number(
      reference?._unitIndex ?? reference?.unitIndex,
    );
    const hasRequestedUnitIndex = (reference?._unitIndex != null || reference?.unitIndex != null)
      && Number.isInteger(requestedUnitIndex)
      && requestedUnitIndex >= 0;
    const unitStates = Array.isArray(item.unitStates) ? [...item.unitStates] : [];
    if (unitStates.length > 0) {
      const unitIndexes = hasRequestedUnitIndex
        ? [requestedUnitIndex]
        : unitStates.map((_, index) => index);
      const originalAmount = getOrderItemOriginalAmount(item);
      const grossPerUnit = originalAmount / unitStates.length;
      const fiscalUnits = [];

      for (const unitIndex of unitIndexes) {
        const state = unitStates[unitIndex];
        if (!state || state.paid === true || state.voidProcessed === true
          || state.voidRequested === true || state.creditRequested === true) {
          continue;
        }
        if (state.paymentRequested === true
          && Number(state.cashierQueueId) !== queueId) {
          continue;
        }
        if (queue?.is_item === true && hasRequestedUnitIndex
          && (state.paymentRequested !== true
            || Number(state.cashierQueueId) !== queueId)) {
          return failure('The selected item unit is not pending on this cashier request.');
        }

        const payableAmount = roundMoney(Math.max(
          0,
          getOrderItemUnitPayableAmount(item, unitIndex) - Number(state.paidAmount || 0),
        ));
        if (payableAmount <= 0) continue;

        unitStates[unitIndex] = {
          ...state,
          paid: true,
          paidAmount: roundMoney(Number(state.paidAmount || 0) + payableAmount),
          paymentRequested: false,
          cashierQueueId: null,
          paidAt,
          paymentMethod: String(paymentMethod || '').toLowerCase(),
          transactionId: transactionId || null,
        };
        fiscalUnits.push({
          ...item,
          quantity: 1,
          price: grossPerUnit,
          originalUnitPrice: grossPerUnit,
          originalLineAmount: grossPerUnit,
          payableAmount,
          paidAmount: payableAmount,
          line_total: payableAmount,
          _rowPaid: true,
          unitStates: undefined,
          _unitIndex: unitIndex,
          _unitCount: unitStates.length,
          _orderId: orderId ?? item._orderId ?? item.orderId ?? null,
          _orderItemIndex: itemIndex ?? item._orderItemIndex ?? item.itemIndex ?? null,
          _approvedUnitSale: true,
          paid_at: paidAt,
          payment_confirmed: true,
          payment_method: String(paymentMethod || '').toLowerCase(),
          transaction_id: transactionId || null,
          paymentRequested: false,
        });
      }

      if (!fiscalUnits.length) {
        if (queue?.is_item === true || explicitItems.length > 0) {
          return failure('The selected item has no unpaid eligible units.');
        }
        continue;
      }
      snapshots.push(...fiscalUnits);
      snapshotTotalCents += fiscalUnits.reduce(
        (total, fiscalItem) => total + (cents(fiscalItem.payableAmount) || 0),
        0,
      );
      if (updatedItems) {
        const activeUnits = unitStates.filter((state) => state?.voidProcessed !== true);
        updatedItems[itemIndex] = {
          ...item,
          unitStates,
          _rowPaid: activeUnits.length > 0 && activeUnits.every((state) => state?.paid === true),
          paidAmount: getOrderItemPaidAmount({ ...item, unitStates }),
        };
        updatedOrders.set(orderId, updatedItems);
      }
      continue;
    }

    if (hasRequestedUnitIndex && orderId != null) {
      return failure('The selected item unit could not be found in its source order.');
    }
    const payableAmount = getOrderItemPayableAmount(item);
    const paidAmount = getOrderItemPaidAmount(item);
    const outstandingAmount = roundMoney(Math.max(0, payableAmount - paidAmount));
    if (outstandingAmount <= 0) {
      if (queue?.is_item === true || explicitItems.length > 0) {
        return failure('The selected item has no outstanding payable balance.');
      }
      continue;
    }

    const fiscalItem = buildCashierItemFiscalSnapshot(item, {
      amount: outstandingAmount,
      paymentMethod: String(paymentMethod || '').toLowerCase(),
      transactionId,
      paidAt,
    });
    snapshots.push({
      ...fiscalItem,
      _orderId: orderId ?? item._orderId ?? item.orderId ?? null,
      _orderItemIndex: itemIndex ?? item._orderItemIndex ?? item.itemIndex ?? null,
    });
    snapshotTotalCents += cents(outstandingAmount);
    if (updatedItems) {
      updatedItems[itemIndex] = {
        ...item,
        _rowPaid: true,
        paidAmount: payableAmount,
        paid_at: paidAt,
        payment_confirmed: true,
        payment_method: String(paymentMethod || '').toLowerCase(),
        transaction_id: transactionId || null,
        paymentRequested: false,
        cashierQueueId: null,
      };
      updatedOrders.set(orderId, updatedItems);
    }
  }

  if (!snapshots.length) return failure('No unpaid eligible source items were found.');
  if (snapshotTotalCents !== requestedAmountCents) {
    return failure(
      `Resolved item total UGX ${snapshotTotalCents / 100} does not match payment amount UGX ${requestedAmountCents / 100}.`,
    );
  }
  return {
    items: snapshots,
    updatedOrders: [...updatedOrders.entries()].map(([orderId, items]) => ({ orderId, items })),
  };
}

export function settleCashierItemUnitsForFiscalization(item, {
  queueId,
  orderItemIndex,
  paymentMethod,
  transactionId,
  paidAt = new Date().toISOString(),
} = {}) {
  const unitStates = getOrderItemUnitStates(item);
  const fiscalItems = [];
  const unitGrossAmount = unitStates.length > 0
    ? getOrderItemOriginalAmount(item) / unitStates.length
    : 0;

  unitStates.forEach((state, unitIndex) => {
    if (!state || state.paid === true || state.voidProcessed === true
      || state.voidRequested === true || state.creditRequested === true
      || (state.paymentRequested === true && Number(state.cashierQueueId) !== Number(queueId))) {
      return;
    }

    const paidAmount = roundMoney(Math.max(
      0,
      getOrderItemUnitPayableAmount(item, unitIndex) - Number(state.paidAmount || 0),
    ));
    if (paidAmount <= 0) return;

    unitStates[unitIndex] = {
      ...state,
      paid: true,
      paidAmount: roundMoney(Number(state.paidAmount || 0) + paidAmount),
      paymentRequested: false,
      cashierQueueId: null,
      paidAt,
      paymentMethod,
      transactionId: transactionId || null,
    };
    fiscalItems.push({
      ...item,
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
      _orderItemIndex: orderItemIndex,
      _approvedUnitSale: true,
      paid_at: paidAt,
      payment_confirmed: true,
      payment_method: paymentMethod,
      transaction_id: transactionId || null,
      paymentRequested: false,
    });
  });

  const activeUnits = unitStates.filter((state) => state?.voidProcessed !== true);
  const updatedItem = {
    ...item,
    unitStates,
    _rowPaid: activeUnits.length > 0 && activeUnits.every((state) => state?.paid === true),
    paidAmount: getOrderItemPaidAmount({ ...item, unitStates }),
  };

  return { item: updatedItem, fiscalItems };
}
