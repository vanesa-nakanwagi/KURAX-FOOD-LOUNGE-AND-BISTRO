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

function getMeasuredPourUnitPrice(item = {}, state = {}) {
  const cashierPrice = Number(state?.cashierPricePerPour);
  return Number.isFinite(cashierPrice) && cashierPrice > 0
    ? cashierPrice
    : getConfiguredUnitPrice(item);
}

export function getOrderItemUnitPrice(item = {}) {
  if (isConfiguredServing(item)) {
    const configuredPrice = Number(
      item.price ?? item.unit_price ?? item.originalUnitPrice ?? item.original_unit_price ?? 0
    );
    return Number.isFinite(configuredPrice) ? configuredPrice : 0;
  }
  if (isMeasuredPour(item)) {
    const cashierPrice = Number(item.cashierPricePerPour);
    if (Number.isFinite(cashierPrice) && cashierPrice > 0) return cashierPrice;
    if (Array.isArray(item.unitStates) && item.unitStates.length > 0) {
      const prices = item.unitStates.map(state => getMeasuredPourUnitPrice(item, state));
      return prices.reduce((total, price) => total + price, 0) / getOrderItemUnitCount(item);
    }
    return getConfiguredUnitPrice(item);
  }
  const servingUnitPrice = Number(item.drink_serving?.unit_selling_price);
  if (Number.isFinite(servingUnitPrice) && servingUnitPrice > 0) return servingUnitPrice;
  const configuredPrice = getConfiguredUnitPrice(item);
  if (configuredPrice > 0) return configuredPrice;
  return Number(item.price ?? item.unit_price ?? 0);
}

export function getOrderItemOriginalAmount(item = {}) {
  if (isMeasuredPour(item)) {
    if (Array.isArray(item.unitStates) && item.unitStates.length > 0) {
      return item.unitStates.reduce(
        (total, state) => total + getMeasuredPourUnitPrice(item, state),
        0
      );
    }
    return getOrderItemUnitPrice(item) * Number(item.quantity || 1);
  }

  if (item.drink_serving) {
    const servingUnitPrice = getOrderItemUnitPrice(item);
    if (Number.isFinite(servingUnitPrice) && servingUnitPrice >= 0) {
      return servingUnitPrice * Number(item.quantity || 1);
    }
  }

  const original = Number(item.originalLineAmount);
  if (Number.isFinite(original) && original >= 0) return original;
  return Number(item.originalUnitPrice ?? item.price ?? item.unit_price ?? 0)
    * Number(item.quantity || 1);
}

export function getOrderItemPayableAmount(item = {}) {
  const original = getOrderItemOriginalAmount(item);
  if (isMeasuredPour(item) && Array.isArray(item.unitStates) && item.unitStates.length > 0
      && item.complimentary !== true
      && Number(item.complimentaryWaivedAmount || 0) <= 0) {
    return original;
  }
  const payable = Number(item.payableAmount);
  if (Number(item.specialBillDiscountAmount) > 0) {
    if (Number.isFinite(payable) && payable >= 0 && payable <= original) return payable;
    return Math.max(0, original - Number(item.specialBillDiscountAmount));
  }
  if (isMeasuredPour(item) && item.complimentary !== true && original > 0
      && Number.isFinite(payable) && payable === 0) {
    return original;
  }
  if (item.complimentary === true && Number.isFinite(payable) && payable >= 0) return payable;
  if (item.complimentary === true) {
    return Math.max(0, original - Number(item.complimentaryWaivedAmount || 0));
  }
  return original;
}

export function getOrderItemPaidAmount(item = {}) {
  const paid = Number(item.paidAmount ?? item.partial_amount_paid ?? item.amount_paid);
  if (Number.isFinite(paid) && paid >= 0) return paid;
  return item._rowPaid === true ? getOrderItemPayableAmount(item) : 0;
}

export function getOrderItemOutstandingAmount(item = {}) {
  if (Array.isArray(item.unitStates)) {
    return item.unitStates.reduce((total, state, unitIndex) => {
      if (state?.paid === true || state?.voidProcessed === true) return total;
      const paid = Number(state?.paidAmount || 0);
      return total + Math.max(0, getOrderItemUnitPayableAmount(item, unitIndex) - paid);
    }, 0);
  }
  return Math.max(0, getOrderItemPayableAmount(item) - getOrderItemPaidAmount(item));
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
    return getMeasuredPourUnitPrice(item, item.unitStates[unitIndex]);
  }
  const total = getOrderItemPayableAmount(item);
  const perUnit = Math.round((total / count + Number.EPSILON) * 100) / 100;
  return unitIndex === count - 1
    ? Math.round((total - perUnit * (count - 1) + Number.EPSILON) * 100) / 100
    : perUnit;
}

export function expandOrderItemUnits(item = {}, metadata = {}) {
  const count = getOrderItemUnitCount(item);
  const states = getOrderItemUnitStates(item);
  const isPour = isMeasuredPour(item);
  const originalPerUnit = getOrderItemOriginalAmount(item) / count;
  const inheritedPaid = item._rowPaid === true || Boolean(item.paid_at);
  const inheritedPaidAmount = Array.isArray(item.unitStates) ? 0 : getOrderItemPaidAmount(item);
  const payableByUnit = states.map((state, index) => getOrderItemUnitPayableAmount(item, index));
  const payableTotal = payableByUnit.reduce((total, amount) => total + amount, 0);
  const inheritedPaidCents = Math.round(inheritedPaidAmount * 100);
  let allocatedPaidCents = 0;
  const inheritedCreditRequested = item.creditRequested === true && item.creditRejected !== true;
  const inheritedCreditApproved = item.creditApproved === true;
  const inheritedCreditRejected = item.creditRejected === true;
  return states.map((state, index) => {
    const voided = state.voidProcessed === true || item.voidProcessed === true
      || String(item.status || '').toUpperCase() === 'VOIDED';
    const paid = state.paid === true || (!Array.isArray(item.unitStates) && inheritedPaid);
    const payable = getOrderItemUnitPayableAmount(item, index);
    const cashierPrice = Number(state.cashierPricePerPour);
    const unitPrice = isPour ? getMeasuredPourUnitPrice(item, state) : originalPerUnit;
    const defaultPaidAmount = state.paidAmount !== undefined
      ? Number(state.paidAmount)
      : paid
        ? payable
        : !Array.isArray(item.unitStates) && payableTotal > 0
          ? (index === count - 1
            ? inheritedPaidCents - allocatedPaidCents
            : Math.round(inheritedPaidCents * payableByUnit[index] / payableTotal))
            / 100
          : 0;
    if (state.paidAmount === undefined && !paid && !Array.isArray(item.unitStates)) {
      allocatedPaidCents += Math.round(defaultPaidAmount * 100);
    }
    return {
      ...item,
      ...metadata,
      quantity: 1,
      price: unitPrice,
      originalUnitPrice: unitPrice,
      originalLineAmount: unitPrice,
      payableAmount: payable,
      complimentaryWaivedAmount: Number(item.complimentaryWaivedAmount || 0) / count,
      paidAmount: defaultPaidAmount,
      unitStates: undefined,
      _unitCount: count,
      _unitIndex: count > 1 ? index : undefined,
      _unitPaid: paid,
      _unitVoided: voided,
      _rowPaid: paid,
      cashierPricePerPour: isPour && Number.isFinite(cashierPrice) && cashierPrice > 0
        ? cashierPrice
        : undefined,
      cashierPriceOverride: isPour && (
        Number.isFinite(cashierPrice) && cashierPrice > 0
        || item.cashierPriceOverride === true
      ),
      paymentRequested: state.paymentRequested === true || item.paymentRequested === true,
      creditRequested: state.creditRequested === undefined
        ? inheritedCreditRequested
        : state.creditRequested === true && state.creditRejected !== true,
      creditApproved: state.creditApproved === true || inheritedCreditApproved,
      creditRejected: state.creditRejected === true || inheritedCreditRejected,
      is_partially_paid: state.is_partially_paid === true || item.is_partially_paid === true,
      voidRequested: state.voidRequested === true || item.voidRequested === true,
      voidProcessed: voided,
    };
  });
}
