import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCashierPaymentLines } from '../helpers/cashierPayments.js';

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
