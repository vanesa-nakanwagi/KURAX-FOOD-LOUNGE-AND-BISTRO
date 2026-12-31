import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getOpenStationItems,
  partitionShishaHodOrders,
  partitionShishaOrders,
  partitionShishaPaymentRequests,
  partitionShishaWaiterOrders,
} from './shishaOrderFilters.js';

test('fully paid Shisha orders are separated from incoming orders', () => {
  const paid = { id: 1, payment_status: 'FULLY_PAID' };
  const partiallyPaid = { id: 2, payment_status: 'PARTIALLY_PAID' };
  const unpaid = { id: 3, payment_status: 'UNPAID' };

  assert.deepEqual(partitionShishaOrders([paid, partiallyPaid, unpaid]), {
    incoming: [partiallyPaid, unpaid],
    fullyPaid: [paid],
  });
});

test('partitions Shisha HOD orders into open, closed, and credit tables', () => {
  const open = { id: 1, payment_status: 'PARTIALLY_PAID' };
  const closed = { id: 2, payment_status: 'FULLY_PAID', has_credit_request: true };
  const credit = { id: 3, payment_status: 'PARTIALLY_PAID', has_credit_request: true };
  const outstanding = { id: 4, payment_status: 'OUTSTANDING' };

  assert.deepEqual(partitionShishaHodOrders([open, closed, credit, outstanding]), {
    open: [open],
    closed: [closed],
    credit: [credit, outstanding],
  });
});

test('moves outstanding credit requests out of pending payments', () => {
  const pending = { id: 1, payment_method: 'PENDING', status: 'PENDING' };
  const credit = { id: 2, payment_method: 'CREDIT', status: 'OUTSTANDING', credit_balance: 12000 };
  const settledCredit = { id: 3, payment_method: 'CREDIT', status: 'CONFIRMED', credit_balance: 0 };

  assert.deepEqual(partitionShishaPaymentRequests([pending, credit, settledCredit]), {
    pending: [pending],
    credit: [credit],
  });
});

test('notified Shisha tickets leave Open station while unfinished items remain', () => {
  const notified = {
    id: 1,
    payment_status: 'UNPAID',
    items: [{ id: 11, quantity: 1, production_status: 'Completed', notified_at: '2026-12-23T12:00:00Z' }],
  };
  const partiallyNotified = {
    id: 2,
    payment_status: 'UNPAID',
    items: [
      { id: 21, quantity: 1, production_status: 'Completed', notified_at: '2026-12-23T12:00:00Z' },
      { id: 22, quantity: 1, production_status: 'Preparing', notified_at: null },
    ],
  };
  const voided = {
    id: 3,
    payment_status: 'FULLY_PAID',
    items: [{ id: 31, quantity: 1, production_status: 'Voided', approved_void_quantity: 1 }],
  };

  assert.deepEqual(partitionShishaOrders([notified, partiallyNotified, voided]), {
    incoming: [partiallyNotified],
    fullyPaid: [],
  });
  assert.deepEqual(getOpenStationItems(partiallyNotified), [partiallyNotified.items[1]]);
});

test('partitions Shisha waiter orders into live, served, paid, and credit filters', () => {
  const live = { id: 1, order_status: 'READY', payment_status: 'UNPAID' };
  const served = { id: 2, order_status: 'SERVED', payment_status: 'PARTIALLY_PAID' };
  const paid = { id: 3, order_status: 'READY', payment_status: 'FULLY_PAID' };
  const credit = { id: 4, order_status: 'SERVED', payment_status: 'OUTSTANDING', has_credit_request: true };

  assert.deepEqual(partitionShishaWaiterOrders([live, served, paid, credit]), {
    live: [live],
    served: [served, credit],
    paid: [paid],
    credit: [credit],
  });
});
