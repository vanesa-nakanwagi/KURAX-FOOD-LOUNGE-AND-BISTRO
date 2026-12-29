import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCreditSummarySections } from './creditSummaryReport.js';

test('credit summary separates balances from each partial payment', () => {
  const sections = buildCreditSummarySections([{
    id: 12,
    client_name: 'Jane Client',
    client_phone: '+256700000000',
    order_id: 225,
    table_name: 'Table 6',
    business_date: '2026-12-20',
    amount: 100000,
    amount_paid: 30000,
    balance: 70000,
    status: 'PartiallySettled',
    settlements: [
      { amount_paid: 20000, method: 'Cash', business_date: '2026-12-22', settled_by: 'Cashier A' },
      { amount_paid: 10000, method: 'Mobile Money', business_date: '2026-12-23', transaction_id: 'TXN-1' },
    ],
  }]);

  assert.deepEqual(sections[0].rows, [
    ['Credit records', 1],
    ['Total credit amount', 'UGX 100,000'],
    ['Total paid (excluding rejected credits)', 'UGX 30,000'],
    ['Outstanding (excluding rejected credits)', 'UGX 70,000'],
  ]);
  assert.deepEqual(sections[1].rows[0], [
    '#12',
    'Jane Client\n+256700000000',
    'Order #225\nTable 6',
    '2026-12-20',
    'UGX 100,000',
    'UGX 30,000',
    'UGX 70,000\nPartiallySettled',
  ]);
  assert.deepEqual(sections[2].rows, [
    ['#12', '2026-12-22', 'UGX 20,000', 'Cash', 'Cashier A', '-'],
    ['#12', '2026-12-23', 'UGX 10,000', 'Mobile Money', '-', 'TXN-1'],
  ]);
});

test('credit summary includes legacy payments and excludes rejected amounts from paid totals', () => {
  const sections = buildCreditSummarySections([
    {
      id: 13,
      client_name: 'Client B',
      amount: 50000,
      amount_paid: 15000,
      balance: 35000,
      status: 'PartiallySettled',
    },
    {
      id: 14,
      amount: 20000,
      amount_paid: 20000,
      balance: 0,
      status: 'Rejected',
    },
  ]);

  assert.equal(sections[0].rows[0][1], 2);
  assert.equal(sections[0].rows[1][1], 'UGX 70,000');
  assert.equal(sections[0].rows[2][1], 'UGX 15,000');
  assert.equal(sections[0].rows[3][1], 'UGX 35,000');
  assert.deepEqual(sections[2].rows[0], [
    '#13',
    '-',
    'UGX 15,000',
    '-',
    '-',
    'Payment detail unavailable; legacy paid total',
  ]);
});
