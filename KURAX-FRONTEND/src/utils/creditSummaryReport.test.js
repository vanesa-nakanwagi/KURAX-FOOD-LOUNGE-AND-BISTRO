import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCreditSummaryCsv } from './creditSummaryReport.js';

test('credit summary report lists client and each partial payment', () => {
  const csv = buildCreditSummaryCsv([{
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
  }], { staffName: 'Waiter A', period: 'day', periodValue: '2026-12-23' });

  assert.match(csv, /"Jane Client","'\+256700000000","225","Table 6","2026-12-20","100000","2026-12-22","20000"/);
  assert.match(csv, /"2026-12-23","10000","30000","70000","PartiallySettled","Mobile Money","TXN-1"/);
  assert.match(csv, /"Total paid","30000"/);
});

test('report includes legacy paid totals when settlement details are missing', () => {
  const csv = buildCreditSummaryCsv([{
    id: 13,
    client_name: 'Client B',
    amount: 50000,
    amount_paid: 15000,
    balance: 35000,
    status: 'PartiallySettled',
  }]);

  assert.match(csv, /"Payment detail unavailable; legacy paid total"/);
  assert.match(csv, /"15000","15000","35000","PartiallySettled"/);
});

test('CSV escapes spreadsheet formulas and embedded quotes', () => {
  const csv = buildCreditSummaryCsv([{
    id: 14,
    client_name: '=CMD\("unsafe"\)',
    amount: 0,
  }]);

  assert.match(csv, /"'=CMD\(""unsafe""\)"/);
});
