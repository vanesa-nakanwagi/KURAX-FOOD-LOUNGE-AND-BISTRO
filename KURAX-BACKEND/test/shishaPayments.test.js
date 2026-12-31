import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeShishaPaymentLines } from '../helpers/shishaPayments.js';

test('accepts a Shisha payment split across distinct methods totaling the balance', () => {
  assert.deepEqual(normalizeShishaPaymentLines([
    { method: 'CASH', amount: '10000', notes: 'Ignore payment notes' },
    { method: 'MTN Mobile Money', amount: '20000', transaction_id: '1234', notes: 'Ignore payment notes' },
  ], 30000), [
    { method: 'CASH', amount: 10000, transaction_id: null },
    { method: 'MTN_MOBILE_MONEY', amount: 20000, transaction_id: '1234' },
  ]);
});

test('cash and card do not require transaction IDs', () => {
  assert.deepEqual(normalizeShishaPaymentLines([
    { method: 'CASH', amount: 10000 },
    { method: 'CARD', amount: 20000 },
  ], 30000).map(({ method, transaction_id }) => ({ method, transaction_id })), [
    { method: 'CASH', transaction_id: null },
    { method: 'CARD', transaction_id: null },
  ]);
});

test('allows a single partial receipt but requires multi-method splits to match the balance', () => {
  assert.equal(normalizeShishaPaymentLines([
    { method: 'CASH', amount: 10000 },
  ], 30000)[0].amount, 10000);

  assert.throws(() => normalizeShishaPaymentLines([
    { method: 'CASH', amount: 10000 },
    { method: 'CARD', amount: 10000, transaction_id: 'CARD-123' },
  ], 30000), /must total/);
});

test('allows partial multi-method repayments when settling an existing credit', () => {
  assert.deepEqual(normalizeShishaPaymentLines([
    { method: 'CASH', amount: 5000 },
    { method: 'CARD', amount: 3000 },
  ], 20000, { allowPartialSplit: true }).map(({ method, amount }) => ({ method, amount })), [
    { method: 'CASH', amount: 5000 },
    { method: 'CARD', amount: 3000 },
  ]);
});

test('requires a credit line to balance tender amounts to the full outstanding amount', () => {
  assert.deepEqual(normalizeShishaPaymentLines([
    { method: 'CASH', amount: 10000 },
    { method: 'CREDIT', amount: 20000 },
  ], 30000).map(({ method, amount }) => ({ method, amount })), [
    { method: 'CASH', amount: 10000 },
    { method: 'CREDIT', amount: 20000 },
  ]);
});

test('rejects duplicate methods, invalid mobile-money references, and overpayment', () => {
  assert.throws(() => normalizeShishaPaymentLines([
    { method: 'CASH', amount: 10000 },
    { method: 'CASH', amount: 20000 },
  ], 30000), /only once/);
  for (const transactionId of ['', '123', '12345', '12A4']) {
    assert.throws(() => normalizeShishaPaymentLines([
      { method: 'AIRTEL_MONEY', amount: 30000, transaction_id: transactionId },
    ], 30000), /last 4 digits/);
  }
  assert.throws(() => normalizeShishaPaymentLines([
    { method: 'CASH', amount: 30001 },
  ], 30000), /cannot exceed/);
});
