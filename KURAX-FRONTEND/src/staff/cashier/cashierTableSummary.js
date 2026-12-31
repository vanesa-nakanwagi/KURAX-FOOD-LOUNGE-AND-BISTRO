import {
  getOrderItemOutstandingAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
} from "../../utils/orderItemAmounts.js";

export function itemTotal(item) {
  return getOrderItemPayableAmount(item);
}

export function isVoided(item) {
  return String(item.status || "").toUpperCase() === "VOIDED" || item.voidProcessed === true;
}

function creditStatus(item) {
  return String(item.creditStatus || "").toLowerCase().replace(/[\s_-]/g, "");
}

function hasCreditHistory(item = {}) {
  return item.creditRequested === true
    || item.creditRejected === true
    || item.is_partially_paid === true
    || Boolean(item.creditStatus)
    || String(item.payment_method || "").toUpperCase().includes("CREDIT")
    || (Array.isArray(item.unitStates) && item.unitStates.some(hasCreditHistory));
}

function hasOutstandingCreditMarker(item = {}) {
  if (item.creditRejected === true || creditStatus(item) === "rejected") return false;
  const status = creditStatus(item);
  const hasPositiveBalance = Number(
    item.remaining_balance ?? item.creditBalance ?? item.credit_balance ?? 0
  ) > 0;
  return item.creditRequested === true
    || String(item.payment_method || "").toUpperCase().includes("CREDIT")
    || (item.is_partially_paid === true
      && getOrderItemOutstandingAmount(item) > 0)
    || (["approved", "partiallysettled", "unsettled"].includes(status) && hasPositiveBalance)
    || (Array.isArray(item.unitStates) && item.unitStates.some(hasOutstandingCreditMarker));
}

export function paidAmount(item, order) {
  const total = itemTotal(item);
  if (Array.isArray(item.unitStates)) {
    return Math.max(0, total - getOrderItemOutstandingAmount(item));
  }
  const recordedPaid = getOrderItemPaidAmount(item);
  if (recordedPaid > 0) return recordedPaid;
  if (item._rowPaid === true || item.paid_at || String(item.status || "").toLowerCase() === "paid") {
    return total;
  }
  const hasItemPaymentDetails = Array.isArray(order.items) && order.items.some(orderItem =>
    orderItem._rowPaid === true
    || orderItem.paid_at
    || hasCreditHistory(orderItem)
    || Number(orderItem.partial_amount_paid || 0) > 0
    || ["paid", "voided"].includes(String(orderItem.status || "").toLowerCase())
  );
  if (!hasItemPaymentDetails && (order.is_paid === true || String(order.status || "").toLowerCase() === "paid")) {
    return total;
  }
  const partial = Number(item.partial_amount_paid || item.amount_paid || 0);
  return partial > 0 ? Math.min(partial, total) : 0;
}

export function isCredited(item, order) {
  if (hasOutstandingCreditMarker(item)) return true;
  const hasItemCreditDetails = Array.isArray(order.items) && order.items.some(hasCreditHistory);
  return !hasItemCreditDetails
    && (String(order.payment_method || "").toUpperCase() === "CREDIT"
      || String(order.status || "").toLowerCase() === "credit");
}

export function itemPaymentLabel(item, order) {
  if (isVoided(item)) return "Voided";
  const paid = paidAmount(item, order);
  const total = itemTotal(item);
  if (item.complimentary === true && total === 0) return "Complimentary";
  if (paid >= total && total > 0) return "Paid";
  if (isCredited(item, order)) return paid > 0 ? "Partially paid" : "Credited";
  if (paid > 0) return "Partially paid";
  if (item.paymentRequested === true) return "Awaiting cashier";
  return "Unpaid";
}

export function creditBalance(credit) {
  const status = String(credit.status || "").toLowerCase().replace(/[\s_-]/g, "");
  if (status === "fullysettled" || status === "rejected" || credit.paid === true) return 0;
  const recordedBalance = Number(credit.balance || 0);
  const calculatedBalance = Number(credit.amount || 0) - Number(credit.amount_paid || 0);
  return Math.max(0, recordedBalance || calculatedBalance);
}

export function getTableSummary(table) {
  let total = 0;
  let paid = 0;
  let unpaid = 0;
  let itemCreditBalance = 0;
  let voidedCount = 0;

  table.orders.forEach(order => {
    const items = Array.isArray(order.items) ? order.items : [];
    if (items.length === 0) {
      const status = String(order.status || "").toLowerCase();
      if (["voided", "cancelled"].includes(status)) return;
      const orderTotal = Number(order.total || 0);
      total += orderTotal;
      if (order.is_paid === true || status === "paid") {
        paid += orderTotal;
      } else if (isCredited({}, order)) {
        itemCreditBalance += orderTotal;
      } else {
        unpaid += orderTotal;
      }
      return;
    }

    items.forEach(item => {
      const amount = itemTotal(item);
      if (isVoided(item)) {
        voidedCount += 1;
        return;
      }
      total += amount;
      const paidForItem = paidAmount(item, order);
      paid += paidForItem;
      const due = Math.max(0, amount - paidForItem);
      if (due > 0) {
        if (isCredited(item, order)) itemCreditBalance += due;
        else unpaid += due;
      }
    });
  });

  const recordedCreditBalance = table.credits.reduce((sum, credit) => sum + creditBalance(credit), 0);
  const outstandingCredits = recordedCreditBalance > 0 ? recordedCreditBalance : itemCreditBalance;
  const hasOutstandingCredits = outstandingCredits > 0;
  const hasVoided = voidedCount > 0;
  const isOpen = unpaid > 0 && !hasOutstandingCredits;
  const isClosed = unpaid <= 0 && !hasOutstandingCredits;
  return {
    total,
    paid,
    unpaid,
    outstandingCredits,
    hasOutstandingCredits,
    voidedCount,
    hasVoided,
    isOpen,
    isClosed,
  };
}
