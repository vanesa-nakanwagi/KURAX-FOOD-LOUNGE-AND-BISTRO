import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCashierCreditSplit,
  normalizeCashierPaymentLines,
} from '../helpers/cashierPayments.js';
import {
  buildSafeLegacyFullPaymentSnapshot,
  buildCashierItemFiscalSnapshot,
  matchesCashierItemOutstandingAmount,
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

  test('matches a single-item payment only to the uniquely selected line outstanding amount', () => {
    const item = {
      name: 'Tusker Cider',
      quantity: 1,
      price: 7000,
      paidAmount: 0,
    };
    assert.equal(matchesCashierItemOutstandingAmount(item, 7000), true);
    assert.equal(matchesCashierItemOutstandingAmount(item, 6999), false);
    assert.equal(matchesCashierItemOutstandingAmount({ ...item, _rowPaid: true }, 7000), false);
    assert.equal(matchesCashierItemOutstandingAmount({ ...item, paidAmount: 1000 }, 7000), false);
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
