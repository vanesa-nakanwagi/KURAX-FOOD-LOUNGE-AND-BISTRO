import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCashierReport } from '../helpers/cashierReports.js';

test('cashier report scopes reads to authenticated staff and summarizes their successful tenders', async () => {
  const calls = [];
  const queryable = {
    async query(text, values) {
      calls.push({ text, values });
      if (text.includes('FROM public.cashier_queue')) {
        return {
          rows: [
            {
              id: 11,
              amount: '30000',
              method: 'Split',
              payment_details: [
                { amount: 10000, method: 'Cash' },
                { amount: 20000, method: 'Momo-MTN' },
              ],
              status: 'Confirmed',
              report_date: '2025-02-01',
            },
            {
              id: 12,
              amount: '5000',
              method: 'Card',
              payment_details: [{ amount: 5000, method: 'Card' }],
              status: 'Confirmed',
              report_date: '2025-02-01',
            },
            {
              id: 13,
              amount: '9000',
              method: 'Cash',
              status: 'Rejected',
              report_date: '2025-02-01',
            },
          ],
        };
      }
      if (text.includes('jsonb_array_elements')) {
        return {
          rows: [{
            order_id: 8,
            public_order_ref: 'ORD-8',
            table_name: 'T3',
            item_index: 0,
            item_name: 'Chicken',
            waived_amount: '8000',
            reason: 'Customer recovery',
            timestamp: '2025-02-01T10:00:00.000Z',
            report_date: '2025-02-01',
          }],
        };
      }
      if (text.includes('FROM public.credit_settlements')) {
        return {
          rows: [{
            id: 7,
            credit_id: 3,
            amount_paid: '4000',
            method: 'Cash',
            report_date: '2025-02-01',
            created_at: '2025-02-01T10:00:00.000Z',
          }],
        };
      }
      if (text.includes("cashier_expense:%")) {
        return {
          rows: [
            {
              id: 31,
              reference: 'CEXP-31',
              report_date: '2025-02-01',
              posted_at: '2025-02-01T09:00:00.000Z',
              description: 'Office supplies',
              status: 'Posted',
              posted_by_staff_id: 42,
              source_transaction: 'cashier_expense:31',
              amount: '3000',
              tenders: [{ account_code: '1001', amount: 3000 }],
              reversal_id: null,
            },
            {
              id: 32,
              reference: 'CEXP-32',
              report_date: '2025-02-01',
              posted_at: '2025-02-01T08:00:00.000Z',
              description: 'Transport',
              status: 'Posted',
              posted_by_staff_id: 55,
              source_transaction: 'cashier_expense:32',
              amount: '1500',
              tenders: [{ account_code: '1001', amount: 1500 }],
              reversal_id: 99,
              reversal_reference: 'REV-99',
              reversal_date: '2025-02-01',
              reversal_at: '2025-02-01T12:00:00.000Z',
              reversal_reason: 'Wrong expense',
              reversal_staff_id: 42,
            },
            {
              id: 33,
              reference: 'PETTY-33',
              source_transaction: 'cashier_petty_cash:33',
              report_date: '2025-02-01',
              posted_at: '2025-02-01T07:00:00.000Z',
              description: 'Cleaning supplies',
              status: 'Posted',
              posted_by_staff_id: 42,
              amount: '2500',
              tenders: [{ account_code: '1001', amount: 2500 }],
              reversal_id: null,
            },
          ],
        };
      }
      return {
        rows: [{
          id: 22,
          reference: 'REV-22',
          report_date: '2025-02-01',
          posted_at: '2025-02-01T11:00:00.000Z',
          description: 'Sale reversal',
          amount: '2000',
          tenders: [{ account_code: '1001', amount: 2000 }],
        }],
      };
    },
  };

  const report = await buildCashierReport(queryable, {
    cashierId: 42,
    cashierName: 'Cashier A',
    startDate: '2025-02-01',
    endDate: '2025-02-28',
  });

  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.match(call.text, /\$1/);
    assert.deepEqual(call.values, [42, '2025-02-01', '2025-02-28']);
  }
  assert.equal(report.cashierName, 'Cashier A');
  assert.deepEqual(report.summary, {
    transactionCount: 3,
    totalCollected: 39000,
    cash: 12000,
    mobileMoney: 20000,
    card: 5000,
    splitPayments: 1,
    creditSettlements: 4000,
    cashierExpenses: 3000,
    pettyCashExpenses: 2500,
    expenseReversals: 1500,
    pettyCashExpenseReversals: 0,
    refunds: 2000,
    complimentaryItems: 1,
    complimentaryWaived: 8000,
    netCollected: 37000,
  });
  assert.equal(report.transactions.find((transaction) => transaction.status === 'Rejected').amount, 9000);
  assert.equal(report.transactions.filter((transaction) => transaction.status === 'Confirmed').length, 3);
  assert.ok(report.transactions.some((transaction) => transaction.type === 'Refund / reversal'));
  assert.ok(report.transactions.some((transaction) => transaction.reference === 'CEXP-31'));
  assert.ok(report.transactions.some((transaction) => transaction.reference === 'PETTY-33' && transaction.type === 'Petty cash expense'));
  assert.ok(report.transactions.some((transaction) => transaction.type === 'Complimentary item' && transaction.amount === 8000));
  assert.ok(report.transactions.some((transaction) => transaction.type === 'Expense reversal' && transaction.reference === 'REV-99'));
  assert.match(calls[1].text, /complimentaryApprovedBy/);
  assert.match(calls[1].text, /original_order_ids/);
  assert.match(calls[3].text, /cashier_petty_cash:%/);
});
