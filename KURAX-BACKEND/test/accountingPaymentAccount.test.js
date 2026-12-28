import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../db.js';

import {
  accountingEntryTypeSql,
  aggregateIncomeStatementRevenue,
  buildAccountTransactionJournalLines,
  buildAccountTransferJournalLines,
  buildSalesRevenueBreakdown,
  calculateCashFlowTotals,
  DEFAULT_ACCOUNTS,
  getAccountTransactionOptions,
  getAuditTrail,
  getIncomeStatement,
  resolveAccountTransferTargets,
  resolveIncomeStatementRevenueCode,
  resolvePaymentDebitAccountCode,
  resolveRevenueAccountCode,
  resolveExpenseAccountCode,
  syncConfirmedCashierSales,
} from '../helpers/accounting.js';

test('cashier petty cash maps to the Sundry expense account', () => {
  const sundryAccount = DEFAULT_ACCOUNTS.find(({ code }) => code === '5011');

  assert.equal(sundryAccount?.name, 'Sundry');
  assert.equal(sundryAccount?.category, 'Expense');
  assert.equal(resolveExpenseAccountCode('Sundry'), '5011');
});

test('default chart of accounts keeps MTN and Airtel without the generic mobile-money account', () => {
  const accountCodes = DEFAULT_ACCOUNTS.map(({ code }) => code);

  assert.equal(accountCodes.includes('1003'), false);
  assert.equal(accountCodes.includes('1006'), true);
  assert.equal(accountCodes.includes('1007'), true);
});

test('accounting entry groups distinguish COGS journals, sales journals, and other entries', () => {
  const entryTypeSql = accountingEntryTypeSql();

  assert.match(entryTypeSql, /account_code = '5010'/);
  assert.match(entryTypeSql, /sales_account\.category = 'Revenue'/);
  assert.match(entryTypeSql, /ELSE 'other'/);
});

test('audit trail date filters use the journal business date and local business dates', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    return { rows: [{ total_records: '0' }] };
  });

  await getAuditTrail({
    startDate: '2026-12-22',
    endDate: '2026-12-22',
    limit: 20,
  });

  assert.match(queries[0], /FROM dated_audit_entries/);
  assert.match(queries[0], /entry_date::date FROM public\.journal_entries/);
  assert.match(queries[0], /details->>'business_date'/);
  assert.match(queries[0], /audit_date BETWEEN \$1::date AND \$2::date/);
});

test('sales are posted to the revenue account for their department', () => {
  assert.equal(resolveRevenueAccountCode('Kitchen'), '4001');
  assert.equal(resolveRevenueAccountCode('Bar'), '4002');
  assert.equal(resolveRevenueAccountCode('Barman'), '4002');
  assert.equal(resolveRevenueAccountCode('Barista'), '4003');
});

test('unknown or missing sales departments are rejected', () => {
  assert.throws(() => resolveRevenueAccountCode(), /Unsupported sales department/);
  assert.throws(() => resolveRevenueAccountCode('Shisha'), /Unsupported sales department/);
});

test('income statement keeps paid sales and approved credit sales in their departments', () => {
  const revenue = aggregateIncomeStatementRevenue([
    { station: 'Kitchen', amount: '50000' },
    { station: 'Barman', amount: '25000' },
    { station: 'Barista', amount: '25000' },
  ]);

  assert.deepEqual(revenue, { '4001': 50000, '4002': 25000, '4003': 25000 });
  assert.equal(resolveIncomeStatementRevenueCode('', 'Coffee'), '4003');
});

test('income statement excludes source orders that have cashier payment copies', async (t) => {
  const queries = [];
  let departmentSummaryIndex = 0;
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return {
        rows: [
          { code: '4001', name: 'Food Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
          { code: '5010', name: 'Cost of Goods Sold', category: 'Expense', credit_total: '0', debit_total: '0' },
        ],
      };
    }
    if (sql.includes('COUNT(DISTINCT o.id) FILTER')) {
      const summaries = [
        { total_sales: '35000', payable_amount: '35000' },
        {},
        {},
      ];
      return { rows: [summaries[departmentSummaryIndex++] || {}] };
    }
    if (sql.includes('FROM public.orders o')) {
      return {
        rows: [{
          station: 'Kitchen',
          category: 'Food',
          amount: '35000',
          gross_amount: '35000',
          menu_discount_amount: '0',
          special_discount_amount: '0',
        }],
      };
    }
    return { rows: [] };
  });

  const report = await getIncomeStatement('2026-11-24', '2026-11-24');
  const salesQuery = queries.find((sql) => sql.includes('FROM public.orders o'));
  const refundsQuery = queries.find((sql) => sql.includes('FROM public.void_requests vr'));

  assert.match(salesQuery, /payment_copy\.original_order_ids @> jsonb_build_array\(o\.id\)/);
  assert.match(salesQuery, /item->'drink_serving'->>'unit_selling_price'/);
  assert.match(salesQuery, /GREATEST\(/);
  assert.match(salesQuery, /recognized_unit\.value->>'paid'/);
  assert.match(salesQuery, /item->>'partial_amount_paid'/);
  assert.match(salesQuery, /o\.business_date/);
  assert.match(salesQuery, /WHEN COALESCE\(item->>'voidProcessed', 'false'\) = 'true'/);
  assert.match(salesQuery, /complimentaryWaivedAmount/);
  assert.match(salesQuery, /menuDiscountAmount/);
  assert.match(salesQuery, /UPPER\(COALESCE\(item->>'payment_method', ''\)\) = 'COMPLIMENTARY'/);
  assert.match(refundsQuery, /item->'drink_serving'->>'unit_selling_price'/);
  assert.equal(report.grossSales, 35000);
  assert.equal(report.totalRevenue, 35000);
});

test('income statement excludes fully waived items and reports voids separately', async (t) => {
  const queries = [];
  let salesRows = [];
  let refundRows = [];
  let departmentSummaryIndex = 0;
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return {
        rows: [
          { code: '4001', name: 'Food Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
        ],
      };
    }
    if (sql.includes('COUNT(DISTINCT o.id) FILTER')) {
      const current = salesRows[0] || {};
      const summary = departmentSummaryIndex++ % 3 === 0
        ? { total_sales: current.gross_amount || '0', payable_amount: current.amount || '0' }
        : {};
      return { rows: [summary] };
    }
    if (sql.includes('FROM public.orders o')) return { rows: salesRows };
    if (sql.includes('FROM public.void_requests vr')) return { rows: refundRows };
    return { rows: [] };
  });

  salesRows = [{ station: 'Kitchen', category: 'Food', amount: '0', gross_amount: '5000' }];
  const fullComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(fullComp.totalRevenue, 0);
  assert.equal(fullComp.grossSales, 5000);

  salesRows = [{ station: 'Kitchen', category: 'Food', amount: '4000', gross_amount: '4000' }];
  const partialComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(partialComp.totalRevenue, 4000);

  refundRows = [{ station: 'Kitchen', category: 'Food', amount: '4000' }];
  const voidedPartialComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(voidedPartialComp.totalRevenue, 4000);
  assert.equal(voidedPartialComp.voidedSales, 4000);

  const refundsQuery = queries.find((sql) => sql.includes('FROM public.void_requests vr'));
  const refundProjection = refundsQuery.slice(0, refundsQuery.indexOf('FROM public.void_requests vr'));
  assert.match(refundProjection, /GREATEST\(/);
  assert.match(refundProjection, /complimentaryWaivedAmount/);
  const salesQuery = queries.find((sql) => sql.includes('FROM public.orders o'));
  const departmentSalesQuery = queries.find((sql) => sql.includes('COUNT(DISTINCT o.id) FILTER'));
  assert.match(salesQuery, /complimentaryWaivedAmount/);
  assert.match(departmentSalesQuery, /UPPER\(COALESCE\(order_items\.item->>'payment_method', ''\)\) = 'COMPLIMENTARY'/);
  assert.match(departmentSalesQuery, /complimentaryWaivedAmount/);
});

test('income statement produces 165000 gross sales and 160000 net sales for the December scenario', async (t) => {
  let departmentSummaryIndex = 0;
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return {
        rows: [
          { code: '4001', name: 'Food Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
          { code: '4002', name: 'Bar Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
          { code: '4003', name: 'Barista Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
        ],
      };
    }
    if (sql.includes('COUNT(DISTINCT o.id) FILTER')) {
      const summaries = [
        { total_sales: '60000', payable_amount: '55000' },
        { total_sales: '90000', payable_amount: '90000' },
        { total_sales: '15000', payable_amount: '15000' },
      ];
      return { rows: [summaries[departmentSummaryIndex++] || {}] };
    }
    if (sql.includes('FROM public.orders o')) {
      return {
        rows: [
          { station: 'Kitchen', category: 'Food', amount: '60000', gross_amount: '60000' },
          { station: 'Bar', category: 'Bar', amount: '90000', gross_amount: '90000' },
          { station: 'Barista', category: 'Coffee', amount: '10000', gross_amount: '10000' },
          { station: 'Kitchen', category: 'Food', amount: '0', gross_amount: '5000' },
          { station: 'Kitchen', category: 'Food', amount: '0', gross_amount: '0' },
        ],
      };
    }
    if (sql.includes('FROM public.void_requests vr')) {
      return { rows: [{ station: 'Kitchen', category: 'Food', amount: '5000' }] };
    }
    return { rows: [] };
  });

  const report = await getIncomeStatement('2026-12-01', '2026-12-31');

  assert.equal(report.grossSales, 165000);
  assert.equal(report.voidedSales, 5000);
  assert.equal(report.netSales, 160000);
});

test('sales revenue is proportionally assigned to item departments and excludes voided items', () => {
  const breakdown = buildSalesRevenueBreakdown([
    { station: 'Kitchen', price: 10000, quantity: 2 },
    { station: 'Bar', price: 5000, quantity: 1 },
    { station: 'Barista', price: 5000, quantity: 1, status: 'VOIDED' },
  ], 25000);

  assert.deepEqual(breakdown, [
    { accountCode: '4001', amount: 20000 },
    { accountCode: '4002', amount: 5000 },
  ]);
  assert.equal(breakdown.reduce((sum, line) => sum + line.amount, 0), 25000);
});

test('all card receipts post directly to the bank account', () => {
  assert.equal(resolvePaymentDebitAccountCode('Card'), '1002');
  assert.equal(resolvePaymentDebitAccountCode('Visa', 'Pending'), '1002');
  assert.equal(resolvePaymentDebitAccountCode('Card', 'Settled'), '1002');
  assert.equal(resolvePaymentDebitAccountCode('Credit Card', 'fully settled'), '1002');
});

test('non-card receipts use their payment method account', () => {
  assert.equal(resolvePaymentDebitAccountCode('Cash', 'Settled'), '1001');
  assert.equal(resolvePaymentDebitAccountCode('Momo-MTN'), '1006');
  assert.equal(resolvePaymentDebitAccountCode('MTN Mobile Money'), '1006');
  assert.equal(resolvePaymentDebitAccountCode('Airtel'), '1007');
  assert.equal(resolvePaymentDebitAccountCode('Airtel Money'), '1007');
  assert.throws(() => resolvePaymentDebitAccountCode('Mobile Money'), {
    message: 'Unsupported payment method: Mobile Money',
  });
  assert.equal(resolvePaymentDebitAccountCode('Credit'), '1101');
});

test('cash credits from payments are outflows and reduce closing cash', () => {
  assert.deepEqual(calculateCashFlowTotals({
    periodCashDebits: 0,
    periodCashCredits: 6000000,
    openingCashDebits: 0,
    openingCashCredits: 0,
  }), {
    cashIn: 0,
    cashOut: 6000000,
    openingCash: 0,
    netChangeInCash: -6000000,
    closingCash: -6000000,
  });
});

test('unknown payment methods are rejected rather than posted to cash', () => {
  assert.throws(() => resolvePaymentDebitAccountCode('Unknown tender'), /Unsupported payment method/);
});

test('sales reconciliation recognizes already-posted split-tender journals', async (t) => {
  let query = '';
  t.mock.method(pool, 'query', async (sql) => {
    query = sql;
    return { rows: [] };
  });

  assert.equal(await syncConfirmedCashierSales(), 0);
  assert.match(query, /LOWER\(COALESCE\(cq\.method, ''\)\) = 'split'/);
  assert.match(query, /je\.source_transaction LIKE 'cashier_queue:' \|\| cq\.id::text \|\| ':payment:%'/);
});

test('internal cash-to-bank transfers resolve the correct chart-of-accounts entries and balanced journal lines', () => {
  const source = resolveAccountTransferTargets({ sourceName: 'Counter Cash', destinationName: 'Bank Account' });
  const lines = buildAccountTransferJournalLines({
    amount: 500000,
    sourceAccount: source.source,
    destinationAccount: source.destination,
    description: 'Cash deposit',
  });

  assert.equal(source.source.code, '1001');
  assert.equal(source.destination.code, '1002');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].accountCode, '1002');
  assert.equal(lines[0].debit, 500000);
  assert.equal(lines[1].accountCode, '1001');
  assert.equal(lines[1].credit, 500000);
  assert.equal(lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0), 0);
});

test('transfer validation rejects same accounts, unsupported account types, and malformed amounts', () => {
  assert.throws(() => resolveAccountTransferTargets({ sourceName: 'Counter Cash', destinationName: 'Counter Cash' }), /different/i);
  assert.throws(() => resolveAccountTransferTargets({ sourceName: 'Food Sales', destinationName: 'Bank' }), /eligible/i);
  assert.throws(() => buildAccountTransferJournalLines({ amount: 0, sourceAccount: { code: '1001' }, destinationAccount: { code: '1002' } }), /valid.*amount/i);
});

test('classified deposits debit the selected cash account and credit the capital source', () => {
  const lines = buildAccountTransactionJournalLines({
    transactionType: 'Deposit',
    amount: 1000000,
    account: { code: '1005', name: 'Kurax Savings', category: 'Asset', account_type: 'Savings', is_active: true },
    counterpartAccount: { code: '3001', name: "Owner's Capital", category: 'Equity', account_type: 'Capital', is_active: true },
    classification: 'OWNER_CAPITAL:3001',
  });

  assert.deepEqual(lines.map(({ accountCode, debit, credit }) => ({ accountCode, debit, credit })), [
    { accountCode: '1005', debit: 1000000, credit: 0 },
    { accountCode: '3001', debit: 0, credit: 1000000 },
  ]);
});

test('classified withdrawals debit an expense and credit the selected paying account', () => {
  const lines = buildAccountTransactionJournalLines({
    transactionType: 'Withdrawal',
    amount: 80000,
    account: { code: '1002', name: 'Bank', category: 'Asset', account_type: 'Bank', is_active: true },
    counterpartAccount: { code: '5003', name: 'Utilities', category: 'Expense', account_type: 'Operating Expense', is_active: true },
    classification: 'EXPENSE_PAYMENT:5003',
  });

  assert.deepEqual(lines.map(({ accountCode, debit, credit }) => ({ accountCode, debit, credit })), [
    { accountCode: '5003', debit: 80000, credit: 0 },
    { accountCode: '1002', debit: 0, credit: 80000 },
  ]);
});

test('classified transactions reject unknown purposes and mismatched counterpart accounts', () => {
  const input = {
    transactionType: 'Deposit',
    amount: 1000,
    account: { code: '1001', name: 'Counter Cash', category: 'Asset', account_type: 'Cash', is_active: true },
    counterpartAccount: { code: '4001', name: 'Food Sales', category: 'Revenue', account_type: 'Sales', is_active: true },
  };
  assert.throws(() => buildAccountTransactionJournalLines({ ...input, classification: '' }), /classification/i);
  assert.throws(() => buildAccountTransactionJournalLines({ ...input, classification: 'OWNER_CAPITAL:3001' }), /does not match/i);
});

test('transaction options only offer active postable mappings from the Chart of Accounts', () => {
  const options = getAccountTransactionOptions([
    { code: '1001', name: 'Counter Cash', category: 'Asset', account_type: 'Cash', is_active: true, is_postable: true },
    { code: '1002', name: 'Bank', category: 'Asset', account_type: 'Bank Account', is_active: true, is_postable: true },
    { code: '2001', name: 'Accounts Payable', category: 'Liability', account_type: 'Payable', is_active: true, is_postable: true },
    { code: '2101', name: 'Loan Payable', category: 'Liability', account_type: 'Loan', is_active: true, is_postable: true },
    { code: '3001', name: "Owner's Capital", category: 'Equity', account_type: 'Capital', is_active: true, is_postable: true },
    { code: '4006', name: 'Other Income', category: 'Revenue', account_type: 'Other Income', is_active: true, is_postable: true },
    { code: '5003', name: 'Utilities', category: 'Expense', account_type: 'Operating Expense', is_active: true, is_postable: true },
    { code: '5004', name: 'Inactive expense', category: 'Expense', account_type: 'Expense', is_active: false, is_postable: true },
    { code: '5005', name: 'Parent expense', category: 'Expense', account_type: 'Expense', is_active: true, is_postable: false },
  ]);

  assert.deepEqual(options.moneyAccounts.map((account) => account.code), ['1001', '1002']);
  assert.ok(options.deposit.some((option) => option.value === 'OWNER_CAPITAL:3001'));
  assert.ok(options.deposit.some((option) => option.value === 'LOAN_PROCEEDS:2101'));
  assert.ok(options.deposit.some((option) => option.value === 'OTHER_INCOME:4006'));
  assert.ok(options.withdrawal.some((option) => option.value === 'SUPPLIER_SETTLEMENT:2001' && option.requiresReference));
  assert.ok(options.withdrawal.some((option) => option.value === 'EXPENSE_PAYMENT:5003'));
  assert.ok(!options.withdrawal.some((option) => ['5004', '5005'].includes(option.counterpartAccountCode)));
});

test('deposit and withdrawal require a cash-like selected account and positive amount', () => {
  const input = {
    transactionType: 'Deposit',
    amount: 1000,
    counterpartAccount: { code: '3001', name: "Owner's Capital", category: 'Equity', account_type: 'Capital', is_active: true },
    classification: 'OWNER_CAPITAL:3001',
  };
  assert.throws(() => buildAccountTransactionJournalLines({ ...input, account: { code: '1201', category: 'Asset', account_type: 'Inventory', is_active: true } }), /cash, bank/i);
  assert.throws(() => buildAccountTransactionJournalLines({ ...input, amount: -1, account: { code: '1001', name: 'Counter Cash', category: 'Asset', account_type: 'Cash', is_active: true } }), /valid transaction amount/i);
});