import {
  getOrderItemOriginalAmount,
  getOrderItemPaidAmount,
  getOrderItemUnitPayableAmount,
  getOrderItemUnitStates,
  roundMoney,
} from './complimentaryItems.js';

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
