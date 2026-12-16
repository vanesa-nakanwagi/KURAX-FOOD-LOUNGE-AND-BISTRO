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
  const itemName = String(queueItem?.name || '').trim().toLowerCase();
  if (!itemName || !(sourceOrders instanceof Map)) return null;

  const hintedOrderId = Number(queueItem._orderId);
  const candidateOrders = Number.isInteger(hintedOrderId) && sourceOrders.has(hintedOrderId)
    ? [[hintedOrderId, sourceOrders.get(hintedOrderId)]]
    : [...sourceOrders.entries()];
  const hintedIndex = Number(queueItem._orderItemIndex);

  if (Number.isInteger(hintedIndex)) {
    const [orderId, items] = candidateOrders.find(([candidateId]) => (
      Number(candidateId) === hintedOrderId
    )) || [];
    const item = Array.isArray(items) ? items[hintedIndex] : null;
    if (item && String(item.name || '').trim().toLowerCase() === itemName) {
      return { orderId: Number(orderId), itemIndex: hintedIndex, item };
    }
  }

  const matches = candidateOrders.flatMap(([orderId, items]) => (
    Array.isArray(items)
      ? items.flatMap((item, itemIndex) => (
        String(item?.name || '').trim().toLowerCase() === itemName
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

export function matchesCashierItemOutstandingAmount(item, amount) {
  const paymentAmount = roundMoney(Number(amount));
  if (!item || item._rowPaid === true || item.voidProcessed === true
    || String(item.status || '').toUpperCase() === 'VOIDED'
    || item.creditRequested === true
    || String(item.payment_method || '').toUpperCase().includes('CREDIT')
    || !Number.isFinite(paymentAmount) || paymentAmount <= 0) {
    return false;
  }

  const outstandingAmount = roundMoney(Math.max(
    0,
    getOrderItemPayableAmount(item) - getOrderItemPaidAmount(item),
  ));
  return outstandingAmount > 0
    && Math.round(outstandingAmount * 100) === Math.round(paymentAmount * 100);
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
