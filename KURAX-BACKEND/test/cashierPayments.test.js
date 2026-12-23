import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCashierCreditSplit,
  normalizeCashierPaymentLines,
} from '../helpers/cashierPayments.js';
import {
  buildSafeLegacyFullPaymentSnapshot,
  buildCashierItemFiscalSnapshot,
  buildCashierPaymentSnapshotFromOrders,
  resolveCashierQueueItem,
  settleCashierItemUnitsForFiscalization,
} from '../helpers/cashierFiscalItems.js';

test('accepts a single cashier-selected method for the exact amount due', () => {
  assert.deepEqual(normalizeCashierPaymentLines([
    { method: 'Cash', amount: '30000' },
  ], 30000), [
    { method: 'Cash', amount: 30000, transaction_id: null },
  ]);
});

test('accepts an exact split across cash and mobile money', () => {
  assert.deepEqual(normalizeCashierPaymentLines([
    { method: 'Cash', amount: '10000' },
    { method: 'Momo-MTN', amount: '20000', transaction_id: '1234' },
  ], 30000), [
    { method: 'Cash', amount: 10000, transaction_id: null },
    { method: 'Momo-MTN', amount: 20000, transaction_id: '1234' },
  ]);
});

test('rejects split amounts below or above the amount due', () => {
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Cash', amount: 10000 },
    { method: 'Momo-Airtel', amount: 19000, transaction_id: '1234' },
  ], 30000), /must total/);
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Cash', amount: 10000 },
    { method: 'Momo-Airtel', amount: 21000, transaction_id: '1234' },
  ], 30000), /must total/);
});

test('whole-item cashier confirmation snapshots only unpaid, non-voided units', () => {
  const item = {
    name: 'Tusker Cider',
    quantity: 3,
    price: 7000,
    originalLineAmount: 21000,
    unitStates: [
      {},
      { paid: true, paidAmount: 7000 },
      { voidProcessed: true },
    ],
  };

  const result = settleCashierItemUnitsForFiscalization(item, {
    queueId: 12,
    orderItemIndex: 4,
    paymentMethod: 'cash',
  });

  test('resolves a stale item index only when the source item name is unique', () => {
    const sourceOrders = new Map([
      [12, [{ name: 'Other item' }, { name: 'Tusker Cider' }]],
    ]);
    assert.deepEqual(
      resolveCashierQueueItem({
        name: 'Tusker Cider',
        _orderId: 12,
        _orderItemIndex: 0,
      }, sourceOrders),
      { orderId: 12, itemIndex: 1, item: { name: 'Tusker Cider' } },
    );
    assert.equal(resolveCashierQueueItem({
      name: 'Tusker Cider',
      _orderId: 12,
    }, new Map([[12, [{ name: 'Tusker Cider' }, { name: 'Tusker Cider' }]]])), null);
  });

  test('builds a payment snapshot from only the cashier-selected item and amount', () => {
    const snapshot = buildCashierItemFiscalSnapshot({
      name: 'Tusker Cider',
      quantity: 1,
    }, {
      amount: 7000,
      paymentMethod: 'cash',
    });
    assert.deepEqual({
      ...snapshot,
      paid_at: undefined,
    }, {
      name: 'Tusker Cider',
      quantity: 1,
      _rowPaid: true,
      paidAmount: 7000,
      line_total: 7000,
      payableAmount: 7000,
      paid_at: undefined,
      payment_confirmed: true,
      payment_method: 'cash',
      transaction_id: null,
      paymentRequested: false,
    });
    assert.ok(Number.isFinite(Date.parse(snapshot.paid_at)));
  });

  test('builds a 10000 single-item cashier snapshot using menu-item ID aliases', () => {
    const sourceOrders = new Map([
      [17, [{ name: 'Test drink', menu_item_id: 501, quantity: 1, price: 10000 }]],
    ]);
    const result = buildCashierPaymentSnapshotFromOrders({
      queue: {
        id: 55,
        is_item: true,
        item: { name: 'Test drink', menuItemId: 501, orderId: 17, orderItemIndex: 0 },
      },
      sourceOrders,
      amount: 10000,
      paymentMethod: 'cash',
    });

    assert.equal(result.reason, undefined);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].payableAmount, 10000);
    assert.equal(result.items[0]._orderId, 17);
    assert.equal(result.updatedOrders[0].items[0]._rowPaid, true);
  });

  test('builds only the requested unit snapshot when sibling units are settled or queued', () => {
    const sourceOrders = new Map([
      [19, [{
        name: 'Test cans',
        quantity: 3,
        price: 10000,
        originalLineAmount: 30000,
        unitStates: [
          { paid: true, paidAmount: 10000 },
          { paymentRequested: true, cashierQueueId: 88 },
          { paymentRequested: true, cashierQueueId: 57 },
        ],
      }]],
    ]);
    const result = buildCashierPaymentSnapshotFromOrders({
      queue: {
        id: 57,
        is_item: true,
        item: {
          name: 'Test cans',
          _orderId: 19,
          _orderItemIndex: 0,
          _unitIndex: 2,
        },
      },
      sourceOrders,
      amount: 10000,
      paymentMethod: 'cash',
    });

    assert.equal(result.reason, undefined);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]._unitIndex, 2);
    assert.equal(result.items[0].payableAmount, 10000);
    assert.deepEqual(result.updatedOrders[0].items[0].unitStates.map((state) => state.paid === true), [
      true,
      false,
      true,
    ]);
  });

  test('builds a 10000 table snapshot from all unpaid source-order items', () => {
    const sourceOrders = new Map([
      [18, [
        { name: 'Test snack', quantity: 1, price: 4000 },
        { name: 'Test juice', quantity: 1, price: 6000 },
      ]],
    ]);
    const result = buildCashierPaymentSnapshotFromOrders({
      queue: { id: 56, orderId: 18, is_item: false },
      sourceOrders,
      amount: 10000,
      paymentMethod: 'cash',
    });

    assert.equal(result.reason, undefined);
    assert.equal(result.items.length, 2);
    assert.equal(result.items.reduce((total, item) => total + item.payableAmount, 0), 10000);
    assert.equal(result.updatedOrders[0].items.every((item) => item._rowPaid), true);

    const mismatch = buildCashierPaymentSnapshotFromOrders({
      queue: { id: 56, orderId: 18, is_item: false },
      sourceOrders,
      amount: 9000,
      paymentMethod: 'cash',
    });
    assert.equal(mismatch.items, null);
    assert.match(mismatch.reason, /does not match payment amount/);
  });

  test('table payment excludes a sibling item already queued for the cashier', () => {
    const sourceOrders = new Map([
      [20, [
        { name: 'Tea', quantity: 1, price: 5000, paymentRequested: true, cashierQueueId: 88 },
        { name: 'Cake', quantity: 1, price: 7000 },
      ]],
    ]);
    const result = buildCashierPaymentSnapshotFromOrders({
      queue: { id: 99, order_ids: [20], is_item: false },
      sourceOrders,
      amount: 7000,
      paymentMethod: 'cash',
    });

    assert.equal(result.reason, undefined);
    assert.deepEqual(result.items.map(item => item.name), ['Cake']);
    assert.equal(result.updatedOrders[0].items[0].paymentRequested, true);
    assert.equal(result.updatedOrders[0].items[1]._rowPaid, true);
  });

  test('an item request can settle its own pending item line', () => {
    const sourceOrders = new Map([
      [21, [
        { name: 'Tea', quantity: 1, price: 5000, paymentRequested: true, cashierQueueId: 88 },
        { name: 'Cake', quantity: 1, price: 7000 },
      ]],
    ]);
    const result = buildCashierPaymentSnapshotFromOrders({
      queue: {
        id: 88,
        order_ids: [21],
        is_item: true,
        item: { name: 'Tea', _orderId: 21, _orderItemIndex: 0 },
      },
      sourceOrders,
      amount: 5000,
      paymentMethod: 'cash',
    });

    assert.equal(result.reason, undefined);
    assert.deepEqual(result.items.map(item => item.name), ['Tea']);
    assert.equal(result.updatedOrders[0].items[0].paymentRequested, false);
    assert.equal(result.updatedOrders[0].items[0].cashierQueueId, null);
  });

  test('allows legacy snapshot backfill only for one full, non-split payment', () => {
    const payment = {
      original_order_ids: [17],
      payment_method: 'cash',
      total: 30000,
    };
    const sourceOrders = [{
      id: 17,
      total: 30000,
      items: [
        { name: 'Tusker Cider', quantity: 2, price: 10000 },
        { name: 'Minute Maid', quantity: 1, price: 10000 },
      ],
    }];

    const snapshot = buildSafeLegacyFullPaymentSnapshot({ payment, sourceOrders });
    assert.equal(snapshot.length, 2);
    assert.equal(snapshot.reduce((total, item) => total + item.payableAmount, 0), 30000);
    assert.equal(buildSafeLegacyFullPaymentSnapshot({
      payment: { ...payment, payment_method: 'split' },
      sourceOrders,
    }), null);
    assert.equal(buildSafeLegacyFullPaymentSnapshot({
      payment,
      sourceOrders,
      hasOtherPayments: true,
    }), null);
    assert.equal(buildSafeLegacyFullPaymentSnapshot({
      payment: { ...payment, total: 20000 },
      sourceOrders,
    }), null);
    assert.equal(buildSafeLegacyFullPaymentSnapshot({
      payment,
      sourceOrders: [{
        ...sourceOrders[0],
        items: [{ name: 'Tusker Cider', quantity: 2, price: 10000, paidAmount: 5000 }],
      }],
    }), null);
  });

  assert.equal(result.fiscalItems.length, 1);
  assert.equal(result.fiscalItems[0].line_total, 7000);
  assert.equal(result.fiscalItems[0]._unitIndex, 0);
  assert.equal(result.fiscalItems[0]._orderItemIndex, 4);
  assert.deepEqual(result.item.unitStates.map((state) => state.paid === true), [true, true, false]);
});

test('requires a valid transaction ID for each mobile-money payment', () => {
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Momo-MTN', amount: 30000 },
  ], 30000), /transaction ID/);
  for (const transactionId of ['123', '12345', '12A4', 'MTN-1234']) {
    assert.throws(() => normalizeCashierPaymentLines([
      { method: 'Momo-Airtel', amount: 30000, transaction_id: transactionId },
    ], 30000), /last 4 digits/);
  }
});

test('rejects credit in the payment confirmation or split', () => {
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Credit', amount: 30000 },
  ], 30000), /manager approval/);
});

test('rejects duplicate methods and non-positive allocations', () => {
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Cash', amount: 10000 },
    { method: 'Cash', amount: 20000 },
  ], 30000), /only once/);
  assert.throws(() => normalizeCashierPaymentLines([
    { method: 'Cash', amount: 0 },
  ], 30000), /positive/);
});

test('accepts a paid-now tender plus the exact remaining credit balance', () => {
  assert.deepEqual(normalizeCashierCreditSplit([
    { method: 'Cash', amount: '100000' },
    { method: 'Credit', amount: '105000' },
  ], 205000), [
    { method: 'Cash', amount: 100000, transaction_id: null },
    { method: 'Credit', amount: 105000, transaction_id: null },
  ]);
});

test('rejects credit splits whose paid-now and credit amounts do not total the bill', () => {
  assert.throws(() => normalizeCashierCreditSplit([
    { method: 'Cash', amount: 100000 },
    { method: 'Credit', amount: 104999 },
  ], 205000), /must total/);
  assert.throws(() => normalizeCashierCreditSplit([
    { method: 'Credit', amount: 205000 },
  ], 205000), /at least one payment method/);
});
