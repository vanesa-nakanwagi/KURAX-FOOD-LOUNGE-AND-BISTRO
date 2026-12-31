import test from 'node:test';
import assert from 'node:assert/strict';
import { getExpectedClosingBalances } from './reconciliationBalances.js';

test('closing reconciliation prefers account balances over daily receipt totals', () => {
  const balances = getExpectedClosingBalances({
    cash_on_counter: '142000',
    bank_card_available_balance: '180000',
    mtn_available_balance: '10000',
    airtel_available_balance: '0',
    total_card: '300000',
    card_reconciliation_expected: '200000',
  }, {
    cash: 45000,
    card: 300000,
    mtn: 10000,
    airtel: 0,
  });

  assert.deepEqual(balances, {
    cash: 142000,
    card: 180000,
    mtn: 10000,
    airtel: 0,
  });
});

test('closing reconciliation falls back to receipt expectations when balances are unavailable', () => {
  const balances = getExpectedClosingBalances({
    card_reconciliation_expected: '200000',
  }, {
    cash: 45000,
    card: 300000,
    mtn: 10000,
    airtel: 0,
  });

  assert.deepEqual(balances, {
    cash: 45000,
    card: 200000,
    mtn: 10000,
    airtel: 0,
  });
});
