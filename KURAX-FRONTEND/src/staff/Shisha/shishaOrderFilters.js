export function isFullyPaidShishaOrder(order) {
  return String(order?.payment_status || '').toUpperCase() === 'FULLY_PAID';
}

export function partitionShishaHodOrders(orders = []) {
  return orders.reduce((groups, order) => {
    if (isFullyPaidShishaOrder(order)) {
      groups.closed.push(order);
    } else if (
      order?.has_credit_request === true
      || String(order?.payment_status || '').toUpperCase() === 'OUTSTANDING'
    ) {
      groups.credit.push(order);
    } else {
      groups.open.push(order);
    }
    return groups;
  }, { open: [], closed: [], credit: [] });
}

export function partitionShishaPaymentRequests(requests = []) {
  return requests.reduce((groups, request) => {
    const status = String(request?.status || '').toUpperCase();
    const paymentMethod = String(request?.payment_method || '').toUpperCase();
    const isCredit = paymentMethod === 'CREDIT' || status === 'OUTSTANDING';
    const creditBalance = Number(request?.credit_balance ?? request?.amount ?? 0);

    if (isCredit && status === 'OUTSTANDING' && creditBalance > 0) {
      groups.credit.push(request);
    } else if (status === 'PENDING') {
      groups.pending.push(request);
    }

    return groups;
  }, { pending: [], credit: [] });
}

export function getOpenStationItems(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  return items.filter(item => {
    const quantity = Number(item?.quantity) || 0;
    const approvedVoidQuantity = Number(item?.approved_void_quantity) || 0;
    const isVoided = String(item?.production_status || '').toLowerCase() === 'voided'
      || (quantity > 0 && approvedVoidQuantity >= quantity);
    return !item?.notified_at && !isVoided;
  });
}

export function partitionShishaOrders(orders = []) {
  return orders.reduce((groups, order) => {
    const items = Array.isArray(order?.items) ? order.items : [];
    if (items.length && getOpenStationItems(order).length === 0) return groups;
    groups[isFullyPaidShishaOrder(order) ? 'fullyPaid' : 'incoming'].push(order);
    return groups;
  }, { incoming: [], fullyPaid: [] });
}

export function partitionShishaWaiterOrders(orders = []) {
  return orders.reduce((groups, order) => {
    const isServed = String(order?.order_status || '').toUpperCase() === 'SERVED';
    const isPaid = isFullyPaidShishaOrder(order);
    if (isServed) {
      groups.served.push(order);
    } else if (!isPaid) {
      groups.live.push(order);
    }
    if (isPaid) groups.paid.push(order);
    if (order?.has_credit_request === true) groups.credit.push(order);
    return groups;
  }, { live: [], served: [], paid: [], credit: [] });
}
