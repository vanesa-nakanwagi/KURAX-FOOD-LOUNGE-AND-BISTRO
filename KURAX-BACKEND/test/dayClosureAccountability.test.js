import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizePostedCashbookTransactions } from '../helpers/dayClosureAccountability.js';

test('day-close accountability totals posted receipts and payments by cash account', () => {
  assert.deepEqual(summarizePostedCashbookTransactions([
    {
      transaction_type: 'Receipt',
      amount: '15000',
      cash_account_code: '1001',
      cash_account_name: 'Counter Cash',
      cash_account_type: 'Cash',
    },
    {
      transaction_type: 'Payment',
      amount: '5000',
      cash_account_code: '1001',
      cash_account_name: 'Counter Cash',
      cash_account_type: 'Cash',
    },
    {
      transaction_type: 'Payment',
      amount: '2000',
      cash_account_code: '1002',
      cash_account_name: 'Bank',
      cash_account_type: 'Bank Account',
    },
  ]), {
    total_receipts: 15000,
    total_payments: 7000,
    by_account: [
      {
        cash_account_code: '1001',
        cash_account_name: 'Counter Cash',
        cash_account_type: 'Cash',
        receipts: 15000,
        payments: 5000,
      },
      {
        cash_account_code: '1002',
        cash_account_name: 'Bank',
        cash_account_type: 'Bank Account',
        receipts: 0,
        payments: 2000,
      },
    ],
  });
});
