import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCashierCreditSplit,
  normalizeCashierPaymentLines,
} from '../helpers/cashierPayments.js';
import { settleCashierItemUnitsForFiscalization } from '../helpers/cashierFiscalItems.js';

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
