import {
  getOrderItemOriginalAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitPayableAmount,
  getOrderItemUnitStates,
  roundMoney,
} from './complimentaryItems.js';

function isVoided(item) {
  return item?.voidProcessed === true || String(item?.status || '').toUpperCase() === 'VOIDED';
}

function matchesTarget(orderId, itemIndex, item, target) {
  if (!target) return true;
  if (target._orderId != null && Number(target._orderId) !== orderId) return false;
  if (target._orderItemIndex != null && Number(target._orderItemIndex) !== itemIndex) return false;
  return !target.name || String(target.name).trim() === String(item?.name || '').trim();
}

export function applyProportionalPartialPayment(orders, amount, {
  isItem = false,
  targetItem = null,
  paymentMethod = 'Split',
  creditQueueId = null,
  paidAt = new Date().toISOString(),
} = {}) {
  const amountCents = Math.round(Number(amount) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error('The amount paid now must be a positive valid amount.');
  }

  const updatedOrders = orders.map((order) => ({
    ...order,
    items: Array.isArray(order.items) ? order.items.map((item) => ({ ...item })) : [],
  }));
  const balances = [];

  updatedOrders.forEach((order, orderIndex) => {
    order.items.forEach((item, itemIndex) => {
      if (!item || typeof item !== 'object' || isVoided(item)
        || item._rowPaid === true || item.creditRequested === true
        || String(item.payment_method || '').toUpperCase().includes('CREDIT')
        || !matchesTarget(Number(order.id), itemIndex, item, isItem ? targetItem : null)) return;

      if (Array.isArray(item.unitStates)) {
        const states = getOrderItemUnitStates(item);
        states.forEach((state, unitIndex) => {
          if (!state || state.paid === true || state.creditRequested === true
            || state.voidProcessed === true || state.voidRequested === true
            || (isItem && targetItem?._unitIndex != null
              && Number(targetItem._unitIndex) !== unitIndex)) return;
          const balanceCents = Math.max(0, Math.round(
            (getOrderItemUnitPayableAmount(item, unitIndex) - Number(state.paidAmount || 0)) * 100
          ));
          if (balanceCents > 0) {
            balances.push({ orderIndex, itemIndex, unitIndex, balanceCents });
          }
        });
        return;
      }

      const balanceCents = Math.max(0, Math.round(
        (getOrderItemPayableAmount(item) - getOrderItemPaidAmount(item)) * 100
      ));
      if (balanceCents > 0) balances.push({ orderIndex, itemIndex, balanceCents });
    });
  });

  const totalBalanceCents = balances.reduce((total, entry) => total + entry.balanceCents, 0);
  if (amountCents >= totalBalanceCents) {
    throw new Error('The payment made now must be less than the unpaid bill balance.');
  }

  const fiscalItems = balances.map(({ orderIndex, itemIndex, unitIndex, balanceCents }) => {
    const item = updatedOrders[orderIndex].items[itemIndex];
    const payableAmount = roundMoney(balanceCents / 100);
    if (unitIndex == null) {
      return {
        ...item,
        payableAmount,
        paidAmount: payableAmount,
        line_total: payableAmount,
        _orderId: Number(updatedOrders[orderIndex].id),
        _orderItemIndex: itemIndex,
      };
    }

    const unitStates = getOrderItemUnitStates(item);
    const unitGrossAmount = getOrderItemOriginalAmount(item) / unitStates.length;
    return {
      ...item,
      quantity: 1,
      price: unitGrossAmount,
      originalUnitPrice: unitGrossAmount,
      originalLineAmount: unitGrossAmount,
      payableAmount,
      paidAmount: payableAmount,
      line_total: payableAmount,
      _rowPaid: true,
      unitStates: undefined,
      _orderId: Number(updatedOrders[orderIndex].id),
      _orderItemIndex: itemIndex,
      _unitIndex: unitIndex,
      _unitCount: unitStates.length,
      _approvedUnitSale: true,
    };
  });

  const allocations = balances.map((entry) => {
    const proportionalCents = amountCents * entry.balanceCents / totalBalanceCents;
    return {
      ...entry,
      allocatedCents: Math.floor(proportionalCents),
      remainder: proportionalCents % 1,
    };
  });
  let unallocatedCents = amountCents - allocations.reduce(
    (total, entry) => total + entry.allocatedCents,
    0
  );
  allocations
    .slice()
    .sort((left, right) => right.remainder - left.remainder)
    .forEach((entry) => {
      if (unallocatedCents <= 0) return;
      entry.allocatedCents += 1;
      unallocatedCents -= 1;
    });

  allocations.forEach(({ orderIndex, itemIndex, unitIndex, balanceCents, allocatedCents }) => {
    const item = updatedOrders[orderIndex].items[itemIndex];
    if (allocatedCents <= 0) {
      if (creditQueueId != null && unitIndex != null) {
        const states = getOrderItemUnitStates(item);
        states[unitIndex] = {
          ...states[unitIndex],
          paymentRequested: false,
          creditRequested: true,
          creditApproved: false,
          creditRejected: false,
          creditStatus: 'PendingManagerApproval',
          cashierQueueId: creditQueueId,
        };
        item.unitStates = states;
      } else if (creditQueueId != null) {
        item.creditRequested = true;
        item.creditApproved = false;
        item.creditRejected = false;
        item.creditStatus = 'PendingManagerApproval';
        item.cashierQueueId = creditQueueId;
      }
      return;
    }

    const lineIsPartial = allocatedCents < balanceCents;
    if (unitIndex != null) {
      const states = getOrderItemUnitStates(item);
      const state = states[unitIndex];
      const paidCents = Math.round(Number(state.paidAmount || 0) * 100) + allocatedCents;
      states[unitIndex] = {
        ...state,
        paid: !lineIsPartial,
        paidAmount: roundMoney(paidCents / 100),
        paymentRequested: false,
        creditRequested: lineIsPartial && creditQueueId != null,
        creditApproved: false,
        creditRejected: false,
        creditStatus: lineIsPartial && creditQueueId != null ? 'PendingManagerApproval' : null,
        cashierQueueId: lineIsPartial && creditQueueId != null ? creditQueueId : null,
        paidAt: lineIsPartial ? state.paidAt || null : paidAt,
        partial_paid_at: lineIsPartial ? paidAt : null,
        partial_payment_method: lineIsPartial ? paymentMethod : null,
        is_partially_paid: lineIsPartial,
        paymentMethod: lineIsPartial ? state.paymentMethod || null : paymentMethod,
      };
      item.unitStates = states;
      const activeUnits = states.filter((stateEntry) => stateEntry?.voidProcessed !== true);
      item._rowPaid = activeUnits.length > 0 && activeUnits.every((stateEntry) => stateEntry?.paid === true);
      item.paidAmount = roundMoney(states.reduce(
        (total, stateEntry) => total + Number(stateEntry?.paidAmount || 0),
        0
      ));
      if (item._rowPaid) {
        item.paid_at = paidAt;
        item.payment_confirmed = true;
        item.payment_method = paymentMethod;
        item.is_partially_paid = false;
      } else {
        item.is_partially_paid = item.paidAmount > 0;
        item.partial_amount_paid = item.paidAmount;
        item.partial_paid_at = paidAt;
        item.partial_payment_method = paymentMethod;
      }
      return;
    }

    const paidCents = Math.round(getOrderItemPaidAmount(item) * 100) + allocatedCents;
    item.paidAmount = roundMoney(paidCents / 100);
    item.paymentRequested = false;
    if (lineIsPartial) {
      item.is_partially_paid = true;
      item.partial_amount_paid = item.paidAmount;
      item.partial_paid_at = paidAt;
      item.partial_payment_method = paymentMethod;
      if (creditQueueId != null) {
        item.creditRequested = true;
        item.creditApproved = false;
        item.creditRejected = false;
        item.creditStatus = 'PendingManagerApproval';
        item.cashierQueueId = creditQueueId;
      } else {
        item.cashierQueueId = null;
      }
      return;
    }

    item._rowPaid = true;
    item.cashierQueueId = null;
    item.is_partially_paid = false;
    item.paid_at = paidAt;
    item.payment_confirmed = true;
    item.payment_method = paymentMethod;
  });

  return {
    orders: updatedOrders,
    fiscalItems,
    appliedAmount: amountCents / 100,
    remainingAmount: (totalBalanceCents - amountCents) / 100,
  };
}
