function isConfiguredServing(item = {}) {
  return ['shot', 'wine_glass'].includes(String(item.serving_type || '').trim().toLowerCase());
}

function isMeasuredPour(item = {}) {
  return !isConfiguredServing(item)
    && Number(item.serving_volume_ml ?? item.drink_serving?.volume_ml) > 0;
}

function getConfiguredUnitPrice(item = {}) {
  const candidates = [
    item.drink_serving?.unit_selling_price,
    item.cashierPricePerPour,
    item.price,
    item.unit_price,
    item.originalUnitPrice,
    item.original_unit_price,
  ];
  const configuredPrice = candidates
    .map(Number)
    .find(price => Number.isFinite(price) && price > 0);
  if (configuredPrice !== undefined) return configuredPrice;

  const quantity = Number(item.quantity || 1);
  if (!Number.isFinite(quantity) || quantity <= 0) return 0;
  const lineAmount = [item.originalLineAmount, item.line_total, item.lineTotal]
    .map(Number)
    .find(amount => Number.isFinite(amount) && amount > 0);
  return lineAmount === undefined ? 0 : lineAmount / quantity;
}

export function isManualMeasuredPour(item = {}) {
  return isMeasuredPour(item) && getConfiguredUnitPrice(item) <= 0;
}

export function getOrderItemUnitPrice(item = {}) {
  if (isConfiguredServing(item)) {
    return Number(item.price ?? item.unit_price ?? item.originalUnitPrice ?? item.original_unit_price ?? 0);
  }
  if (isMeasuredPour(item)) {
    if (Array.isArray(item.unitStates) && item.unitStates.length > 0) {
      return item.unitStates.reduce((total, state) => {
        const cashierPrice = Number(state?.cashierPricePerPour);
        return total + (
          Number.isFinite(cashierPrice) && cashierPrice > 0
            ? cashierPrice
            : getConfiguredUnitPrice(item)
        );
      }, 0) / item.unitStates.length;
    }
    return getConfiguredUnitPrice(item);
  }
  const servingPrice = Number(item.drink_serving?.unit_selling_price);
  if (Number.isFinite(servingPrice) && servingPrice > 0) return servingPrice;
  return getConfiguredUnitPrice(item);
}

export function getOrderItemOriginalAmount(item = {}) {
  if (isMeasuredPour(item)) {
    const quantity = Number(item.quantity || 1);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error('Order item price and quantity must be valid non-negative values.');
    }
    if (Array.isArray(item.unitStates) && item.unitStates.length > 0) {
      return roundMoney(item.unitStates.reduce((total, state) => {
        const cashierPrice = Number(state?.cashierPricePerPour);
        return total + (
          Number.isFinite(cashierPrice) && cashierPrice > 0
            ? cashierPrice
            : getConfiguredUnitPrice(item)
        );
      }, 0));
    }
    return roundMoney(getOrderItemUnitPrice(item) * quantity);
  }

  if (item.drink_serving) {
    const unitPrice = getOrderItemUnitPrice(item);
    const quantity = Number(item.quantity || 1);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error('Order item price and quantity must be valid non-negative values.');
    }
    return roundMoney(unitPrice * quantity);
  }

  const storedOriginal = Number(item.originalLineAmount);
  if (Number.isFinite(storedOriginal) && storedOriginal >= 0) return roundMoney(storedOriginal);
  const unitPrice = getOrderItemUnitPrice(item);
  const quantity = Number(item.quantity || 1);
  if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(quantity) || quantity <= 0) {
    throw new Error('Order item price and quantity must be valid non-negative values.');
  }
  return roundMoney(unitPrice * quantity);
}

export function getOrderItemWaivedAmount(item = {}) {
  const originalAmount = getOrderItemOriginalAmount(item);
  const storedWaiver = Number(item.complimentaryWaivedAmount ?? 0);
  if (!Number.isFinite(storedWaiver) || storedWaiver < 0 || storedWaiver > originalAmount) {
    throw new Error('The complimentary amount must be between zero and the original item total.');
  }
  return roundMoney(storedWaiver);
}

export function getOrderItemMaxComplimentaryWaiver(item = {}) {
  return roundMoney(Math.max(0, getOrderItemOriginalAmount(item) - getOrderItemPaidAmount(item)));
}

export function getOrderItemPayableAmount(item = {}) {
  const originalAmount = getOrderItemOriginalAmount(item);
  if (isMeasuredPour(item)
    && Array.isArray(item.unitStates)
    && item.unitStates.length > 0
    && item.complimentary !== true
    && Number(item.complimentaryWaivedAmount || 0) <= 0) {
    return originalAmount;
  }
  const storedPayable = Number(item.payableAmount);
  if (isMeasuredPour(item) && item.complimentary !== true && originalAmount > 0
      && Number.isFinite(storedPayable) && storedPayable === 0) {
    return originalAmount;
  }
  if (Number.isFinite(storedPayable) && storedPayable >= 0 && storedPayable <= originalAmount) {
    return roundMoney(storedPayable);
  }
  if (item.complimentary !== true) return originalAmount;
  return roundMoney(originalAmount - getOrderItemWaivedAmount(item));
}

export function getOrderItemPaidAmount(item = {}) {
  if (Array.isArray(item.unitStates)) {
    return roundMoney(item.unitStates.reduce((total, state) =>
      total + Number(state?.paidAmount || 0), 0));
  }
  const storedPaid = Number(item.paidAmount ?? item.partial_amount_paid ?? item.amount_paid);
  if (Number.isFinite(storedPaid) && storedPaid >= 0) return roundMoney(storedPaid);
  return item._rowPaid === true ? getOrderItemPayableAmount(item) : 0;
}

export function getOrderItemOutstandingAmount(item = {}) {
  if (Array.isArray(item.unitStates)) {
    return roundMoney(item.unitStates.reduce((total, state, unitIndex) => {
      if (state?.paid === true || state?.voidProcessed === true) return total;
      return total + Math.max(
        0,
        getOrderItemUnitPayableAmount(item, unitIndex) - Number(state?.paidAmount || 0)
      );
    }, 0));
  }
  return roundMoney(Math.max(0, getOrderItemPayableAmount(item) - getOrderItemPaidAmount(item)));
}

export function getOrderItemUnitCount(item = {}) {
  const quantity = Number(item.quantity || 1);
  return Number.isFinite(quantity) && quantity > 0 ? Math.max(1, Math.floor(quantity)) : 1;
}

export function getOrderItemUnitStates(item = {}) {
  const count = getOrderItemUnitCount(item);
  return Array.from({ length: count }, (_, index) => item.unitStates?.[index] || {});
}

export function getOrderItemUnitPayableAmount(item = {}, unitIndex = 0) {
  const count = getOrderItemUnitCount(item);
  if (!Number.isInteger(unitIndex) || unitIndex < 0 || unitIndex >= count) return 0;
  if (isMeasuredPour(item) && Array.isArray(item.unitStates) && item.unitStates.length > 0) {
    const cashierPrice = Number(item.unitStates[unitIndex]?.cashierPricePerPour);
    return Number.isFinite(cashierPrice) && cashierPrice > 0
      ? roundMoney(cashierPrice)
      : roundMoney(getConfiguredUnitPrice(item));
  }
  const cashierPrice = Number(item.unitStates?.[unitIndex]?.cashierPricePerPour);
  if (Number.isFinite(cashierPrice) && cashierPrice > 0) return roundMoney(cashierPrice);
  const total = getOrderItemPayableAmount(item);
  const perUnit = roundMoney(total / count);
  return unitIndex === count - 1
    ? roundMoney(total - perUnit * (count - 1))
    : perUnit;
}

export function markOrderItemPaidAfterComplimentaryConfirmation(item, {
  amount,
  paymentMethod,
  transactionId,
  paidAt,
}) {
  const paymentAmount = roundMoney(amount);
  const priorPaidAmount = getOrderItemPaidAmount(item);
  const zeroPaymentMethod = priorPaidAmount > 0
    ? item.partial_payment_method
      || (String(item.payment_method || '').toUpperCase() !== 'COMPLIMENTARY'
        ? item.payment_method
        : 'Split')
    : 'Complimentary';
  const updatedItem = {
    ...item,
    paymentRequested: false,
    payment_confirmed: true,
    payment_method: paymentAmount > 0 ? paymentMethod : zeroPaymentMethod,
    complimentaryPaidAmount: roundMoney(
      Number(item.complimentaryPaidAmount || 0)
        + (item.complimentary === true ? paymentAmount : 0)
    ),
    transaction_id: paymentAmount > 0 ? transactionId || null : null,
    paid_at: paidAt,
  };
  if (!Array.isArray(item.unitStates)) {
    updatedItem._rowPaid = true;
    updatedItem.paidAmount = roundMoney(getOrderItemPaidAmount(item) + paymentAmount);
    return updatedItem;
  }

  const unitStates = getOrderItemUnitStates(item);
  const activeIndexes = unitStates
    .map((state, index) => state?.voidProcessed !== true ? index : -1)
    .filter((index) => index >= 0);
  const unpaidIndexes = activeIndexes.filter((index) => unitStates[index]?.paid !== true);
  const totalDueCents = unpaidIndexes.reduce(
    (total, index) => total + Math.round(getOrderItemUnitPayableAmount(item, index) * 100),
    0
  );
  const paymentCents = Math.round(paymentAmount * 100);
  let distributedCents = 0;
  unpaidIndexes.forEach((index, position) => {
    const unitDueCents = Math.round(getOrderItemUnitPayableAmount(item, index) * 100);
    const paidCents = position === unpaidIndexes.length - 1
      ? paymentCents - distributedCents
      : totalDueCents > 0
        ? Math.round(paymentCents * unitDueCents / totalDueCents)
        : 0;
    distributedCents += paidCents;
    unitStates[index] = {
      ...unitStates[index],
      paid: true,
      paidAmount: roundMoney(Number(unitStates[index]?.paidAmount || 0) + paidCents / 100),
      paymentRequested: false,
      paidAt,
      paymentMethod: paymentAmount > 0 ? paymentMethod : 'Complimentary',
      transactionId: paymentAmount > 0 ? transactionId || null : null,
    };
  });
  if (paymentCents > 0 && unpaidIndexes.length === 0 && activeIndexes.length) {
    const index = activeIndexes[activeIndexes.length - 1];
    unitStates[index] = {
      ...unitStates[index],
      paidAmount: roundMoney(Number(unitStates[index]?.paidAmount || 0) + paymentAmount),
    };
  }
  updatedItem.unitStates = unitStates;
  updatedItem._rowPaid = activeIndexes.every((index) => unitStates[index]?.paid === true);
  updatedItem.paidAmount = getOrderItemPaidAmount(updatedItem);
  return updatedItem;
}

export function applyComplimentaryTerms(item, {
  complimentary,
  waivedAmount,
  actorId,
  actorName,
  reason = '',
  markedAt = new Date().toISOString(),
}) {
  const originalAmount = getOrderItemOriginalAmount(item);
  const normalizedWaiver = complimentary ? Number(waivedAmount) : 0;
  if (!Number.isFinite(normalizedWaiver) || normalizedWaiver < 0 || normalizedWaiver > originalAmount) {
    throw new Error('The complimentary amount must be between zero and the original item total.');
  }

  const unitPrice = getOrderItemUnitPrice(item);
  const nextWaiver = roundMoney(normalizedWaiver);
  return {
    ...item,
    originalUnitPrice: roundMoney(unitPrice),
    originalLineAmount: originalAmount,
    complimentary: complimentary === true && nextWaiver > 0,
    complimentaryWaivedAmount: nextWaiver,
    payableAmount: roundMoney(originalAmount - nextWaiver),
    complimentaryBy: nextWaiver > 0 ? Number(actorId) : null,
    complimentaryByName: nextWaiver > 0 ? String(actorName || '').trim() : null,
    complimentaryAt: nextWaiver > 0 ? markedAt : null,
    complimentaryReason: nextWaiver > 0 ? String(reason || '').trim().slice(0, 500) : '',
  };
}

export function getOrderPayableTotal(items = []) {
  return roundMoney(items.reduce((total, item) => {
    if (item?.voidProcessed === true || String(item?.status || '').toUpperCase() === 'VOIDED') return total;
    if (Array.isArray(item?.unitStates)) {
      return total + getOrderItemUnitStates(item).reduce((unitTotal, state, index) =>
        state?.voidProcessed === true
          ? unitTotal
          : unitTotal + getOrderItemUnitPayableAmount(item, index), 0);
    }
    return total + getOrderItemPayableAmount(item);
  }, 0));
}

export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}
