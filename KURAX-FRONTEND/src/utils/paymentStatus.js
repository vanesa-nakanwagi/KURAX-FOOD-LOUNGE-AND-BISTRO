import { getOrderItemOriginalAmount, getOrderItemUnitCount } from "./orderItemAmounts.js";

export function isManagerCreatedOrder(order) {
  const role = String(order?.staff_role || order?.staff_role_name || order?.role || "")
    .trim()
    .toUpperCase();
  return role === "MANAGER";
}

export function isOrderOwnedByStaff(order, staffId, staffName) {
  const orderStaffId = order?.staff_id ?? order?.staffId;
  if (orderStaffId != null && String(orderStaffId).trim() !== "") {
    return staffId != null
      && String(staffId).trim() !== ""
      && String(orderStaffId) === String(staffId);
  }

  const ownerName = String(order?.staff_name ?? order?.waiterName ?? order?.staffName ?? "")
    .trim()
    .toLowerCase();
  const currentName = String(staffName || "").trim().toLowerCase();
  return Boolean(currentName && currentName !== "staff member" && ownerName === currentName);
}

export function getOrderBusinessDate(order) {
  const businessDate = order?.business_date;
  if (typeof businessDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(businessDate)) {
    return businessDate.slice(0, 10);
  }

  const dateValue = businessDate || order?.timestamp || order?.created_at;
  if (!dateValue) return null;
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function isPaymentMirrorOrder(order) {
  let sourceOrderIds = order?.original_order_ids;
  if (typeof sourceOrderIds === "string") {
    try {
      sourceOrderIds = JSON.parse(sourceOrderIds);
    } catch {
      return false;
    }
  }
  return Array.isArray(sourceOrderIds) && sourceOrderIds.length > 0;
}

export function isOrderItemVoided(item) {
  const voidProcessed = String(item?.voidProcessed ?? "").toLowerCase();
  return !item
    || String(item.status || "").toUpperCase() === "VOIDED"
    || item.voidProcessed === true
    || voidProcessed === "true"
    || voidProcessed === "t";
}

export function hasVoidedOrderItems(items = []) {
  return (Array.isArray(items) ? items : []).some(isOrderItemVoided);
}

export function isItemFullyPaid(item) {
  if (!item) return false;

  if (item.creditRequested === true && item.creditRejected !== true) {
    return item._rowPaid === true && item.is_partially_paid !== true;
  }

  if (Array.isArray(item.unitStates)) {
    const activeStates = item.unitStates.filter(state => state?.voidProcessed !== true);
    return activeStates.length > 0 && activeStates.every(state => state?.paid === true);
  }
  return item._rowPaid === true || item.status === "Paid" || Boolean(item.paid_at);
}

export function getOrderItemsWithPaymentState(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const orderMarkedPaid = order?.status === "Paid" || order?.is_paid === true || order?.isPaid === true;
  const hasItemPaymentState = items.some(item =>
    isItemFullyPaid(item)
    || Number(item?.paidAmount) > 0
    || item?.payment_confirmed === true
    || (Array.isArray(item?.unitStates) && item.unitStates.some(state =>
      state?.paid === true || Number(state?.paidAmount) > 0
    ))
  );
  const useOrderPaymentFallback = orderMarkedPaid && !hasItemPaymentState;

  return items.map(item => ({
    ...item,
    _orderStatus: order?.status,
    _rowPaid: isItemFullyPaid(item)
      || (useOrderPaymentFallback && item.complimentary !== true
        && !(item.creditRequested === true && item.creditRejected !== true)),
  }));
}

export function getActiveOrderItems(items = []) {
  return (Array.isArray(items) ? items : []).filter(item => {
    if (isOrderItemVoided(item)) return false;
    if (isItemFullyPaid(item)) return false;
    return item.creditRequested !== true || item.creditRejected === true;
  });
}

export function isItemReadyForService(item) {
  return item?.readyForService === true
    && item.served !== true
    && !isItemFullyPaid(item)
    && !isOrderItemVoided(item);
}

export function isOrderItemServed(item) {
  return item?.served === true || String(item?._orderStatus || "").toLowerCase() === "served";
}

export function isOrderPartiallyServed(items = []) {
  const activeItems = getActiveOrderItems(items);
  return activeItems.some(isOrderItemServed)
    && activeItems.some(item => !isOrderItemServed(item));
}

export function getOrderServiceState(items = []) {
  const activeItems = (Array.isArray(items) ? items : []).filter(item => !isOrderItemVoided(item));
  const hasServedItems = activeItems.some(isOrderItemServed);
  const hasOutstandingItems = activeItems.some(item => !isItemFullyPaid(item));

  return {
    hasServedItems,
    isLive: hasOutstandingItems,
    isServed: hasServedItems,
  };
}

export function getServiceTabItems(items = [], tab) {
  const rows = Array.isArray(items) ? items : [];
  const isOutstandingServiceItem = item =>
    !isOrderItemVoided(item)
    && !isItemFullyPaid(item)
    && !hasOutstandingCreditItems({ items: [item] });
  if (tab === "Served") {
    return rows.filter(item => isOrderItemServed(item) && isOutstandingServiceItem(item));
  }
  if (tab === "Live") {
    return rows.filter(isOutstandingServiceItem);
  }
  return rows;
}

export function getReadyOrderItemLines(items = []) {
  const uniqueLines = new Map();
  (Array.isArray(items) ? items : []).forEach(item => {
    if (!isItemReadyForService(item) || isOrderItemServed(item)) return;
    if (item._orderId == null || item._orderItemIndex == null) return;
    if (
      item.voidRequested === true
      || item.paymentRequested === true
      || (item.creditRequested === true && item.creditRejected !== true)
      || item.complimentaryRequestPending === true
    ) return;

    const key = `${item._orderId}:${item._orderItemIndex}`;
    if (!uniqueLines.has(key)) uniqueLines.set(key, item);
  });
  return Array.from(uniqueLines.values());
}

export function hasReadyForServiceItems(order) {
  let items = order?.items;
  if (typeof items === "string") {
    try { items = JSON.parse(items); } catch { return false; }
  }
  return Array.isArray(items) && items.some(isItemReadyForService);
}

export function getPaidOrderItems(orders = []) {
  const paymentSourceOrderIds = new Set();
  orders.forEach(order => {
    let sourceIds = order?.original_order_ids;
    if (typeof sourceIds === "string") {
      try { sourceIds = JSON.parse(sourceIds); } catch { sourceIds = []; }
    }
    if (Array.isArray(sourceIds)) {
      sourceIds.forEach(sourceId => {
        if (sourceId != null) paymentSourceOrderIds.add(String(sourceId));
      });
    }
  });

  const paidItems = [];
  orders.forEach(order => {
    if (paymentSourceOrderIds.has(String(order?.id))) return;
    let orderItems = order?.items || [];
    if (typeof orderItems === "string") {
      try { orderItems = JSON.parse(orderItems); } catch { orderItems = []; }
    }
    if (!Array.isArray(orderItems)) return;
    orderItems.forEach((item, itemIndex) => {
      if (Array.isArray(item.unitStates)) {
        const unitCount = getOrderItemUnitCount(item);
        const originalUnitAmount = getOrderItemOriginalAmount(item) / unitCount;
        item.unitStates.forEach((state, unitIndex) => {
          if (state?.paid !== true || state?.voidProcessed === true) return;
          const paidAmount = Number(state.paidAmount);
          paidItems.push({
            order,
            item: {
              ...item,
              quantity: 1,
              price: originalUnitAmount,
              originalUnitPrice: originalUnitAmount,
              originalLineAmount: originalUnitAmount,
              payableAmount: Number.isFinite(paidAmount) ? paidAmount : originalUnitAmount,
              paidAmount: Number.isFinite(paidAmount) ? paidAmount : originalUnitAmount,
              unitStates: undefined,
              _rowPaid: true,
              _unitIndex: unitIndex,
              _unitCount: unitCount,
            },
            itemIndex,
            unitIndex,
          });
        });
      } else if (isItemFullyPaid(item)) paidItems.push({ order, item, itemIndex });
    });
  });
  return paidItems;
}

export function hasOutstandingCreditItems(order) {
  let items = order?.items;
  if (typeof items === "string") {
    try {
      items = JSON.parse(items);
    } catch {
      return false;
    }
  }
  return Array.isArray(items) &&
    items.some(item => Array.isArray(item?.unitStates)
      ? item.unitStates.some(state =>
        state?.creditRequested === true
        && state?.creditRejected !== true
        && item?.creditRejected !== true
        && state?.paid !== true
        && state?.voidProcessed !== true
      )
      : item?.creditRequested === true
        && item?.creditRejected !== true
        && !isItemFullyPaid(item));
}