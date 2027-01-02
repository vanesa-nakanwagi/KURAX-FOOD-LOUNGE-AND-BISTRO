import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../db.js';

import {
  accountingEntryTypeSql,
  aggregateIncomeStatementRevenue,
  buildAccountTransactionJournalLines,
  buildAccountTransferJournalLines,
  buildInventoryPurchaseValueAdjustmentJournalLines,
  buildInventoryValueAdjustmentJournalLines,
  buildOpeningInventoryCorrectionJournalLines,
  buildSalesJournalLineAmounts,
  buildSalesRevenueBreakdown,
  calculateIncomeStatementTotals,
  calculateCashFlowTotals,
  DEFAULT_ACCOUNTS,
  getAccountTransactionOptions,
  getAuditTrail,
  getBalanceSheet,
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

test('sales discounts are debited separately while gross department revenue is credited', () => {
  const discountAccount = DEFAULT_ACCOUNTS.find(({ code }) => code === '4090');
  const lines = buildSalesJournalLineAmounts({
    amount: 30000,
    discountAmount: 10000,
    paymentAccountCode: '1001',
    revenueBreakdown: [{ accountCode: '4001', amount: 30000 }],
  });

  assert.equal(discountAccount?.name, 'Sales Discounts');
  assert.equal(discountAccount?.normal_balance, 'Debit');
  assert.deepEqual(lines, [
    { accountCode: '1001', debit: 30000 },
    { accountCode: '4090', debit: 10000 },
    { accountCode: '4001', credit: 40000 },
  ]);
  assert.equal(
    lines.reduce((sum, line) => sum + Number(line.debit || 0), 0),
    lines.reduce((sum, line) => sum + Number(line.credit || 0), 0),
  );
});

test('accounting entry groups distinguish COGS journals, sales journals, and other entries', () => {
  const entryTypeSql = accountingEntryTypeSql();

  assert.match(entryTypeSql, /account_code = '5010'/);
  assert.match(entryTypeSql, /sales_account\.category = 'Revenue'/);
  assert.match(entryTypeSql, /ELSE 'other'/);
});

test('inventory value adjustments post to inventory and COGS in the direction matching the stock change', () => {
  assert.deepEqual(buildInventoryValueAdjustmentJournalLines(100), [
    { accountCode: '1201', accountName: 'Inventory', debit: 100, credit: 0 },
    { accountCode: '5010', accountName: 'Cost of Goods Sold', debit: 0, credit: 100 },
  ]);
  assert.deepEqual(buildInventoryValueAdjustmentJournalLines(-50), [
    { accountCode: '1201', accountName: 'Inventory', debit: 0, credit: 50 },
    { accountCode: '5010', accountName: 'Cost of Goods Sold', debit: 50, credit: 0 },
  ]);
  assert.deepEqual(buildInventoryValueAdjustmentJournalLines(0.004), []);
});

test('purchase value corrections adjust the selected payment account by the value difference', () => {
  const quantityIncreaseValue = (3 * 500) - (2 * 500);
  assert.deepEqual(buildInventoryPurchaseValueAdjustmentJournalLines(quantityIncreaseValue, 'Cash'), [
    { accountCode: '1201', accountName: 'Inventory', debit: 500, credit: 0 },
    { accountCode: '1001', accountName: 'Counter Cash', debit: 0, credit: 500 },
  ]);
  assert.deepEqual(buildInventoryPurchaseValueAdjustmentJournalLines(800, 'Cash'), [
    { accountCode: '1201', accountName: 'Inventory', debit: 800, credit: 0 },
    { accountCode: '1001', accountName: 'Counter Cash', debit: 0, credit: 800 },
  ]);
  assert.deepEqual(buildInventoryPurchaseValueAdjustmentJournalLines(-800, 'Momo-MTN'), [
    { accountCode: '1201', accountName: 'Inventory', debit: 0, credit: 800 },
    { accountCode: '1006', accountName: 'MTN Mobile Money', debit: 800, credit: 0 },
  ]);
  assert.deepEqual(buildInventoryPurchaseValueAdjustmentJournalLines(800, 'Card'), [
    { accountCode: '1201', accountName: 'Inventory', debit: 800, credit: 0 },
    { accountCode: '1002', accountName: 'Bank', debit: 0, credit: 800 },
  ]);
  assert.deepEqual(buildInventoryPurchaseValueAdjustmentJournalLines(800, 'Momo-Airtel'), [
    { accountCode: '1201', accountName: 'Inventory', debit: 800, credit: 0 },
    { accountCode: '1007', accountName: 'Airtel Money', debit: 0, credit: 800 },
  ]);
  assert.throws(
    () => buildInventoryPurchaseValueAdjustmentJournalLines(800, 'Credit'),
    /require Cash, Bank\/Card, MTN, or Airtel/
  );
});

test('opening inventory corrections post to inventory and the original equity account', () => {
  const equityAccount = { code: '3001', name: "Owner's Capital" };

  assert.deepEqual(buildOpeningInventoryCorrectionJournalLines(900000, equityAccount), [
    { accountCode: '1201', accountName: 'Inventory', debit: 900000, credit: 0 },
    { accountCode: '3001', accountName: "Owner's Capital", debit: 0, credit: 900000 },
  ]);
  assert.deepEqual(buildOpeningInventoryCorrectionJournalLines(-100000, equityAccount), [
    { accountCode: '1201', accountName: 'Inventory', debit: 0, credit: 100000 },
    { accountCode: '3001', accountName: "Owner's Capital", debit: 100000, credit: 0 },
  ]);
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
  assert.equal(resolveIncomeStatementRevenueCode('Other'), '4005');
  assert.equal(resolveIncomeStatementRevenueCode('', 'Miscellaneous fees'), '4005');
});

test('income statement reconciles gross sales, discounts, voids, inventory COGS, and profit', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: {
      '4001': { gross: 100, net: 80 },
      '4002': { gross: 50, net: 50 },
      '4004': { gross: 40, net: 40 },
    },
    voidsByCode: { '4001': { gross: 10, net: 8 } },
    inventoryOpening: 50,
    inventoryPurchases: 20,
    inventoryClosing: 30,
    cogsLedgerAmount: 35,
    operatingExpenses: 25,
  });

  assert.equal(report.revenue['4004'], undefined);
  assert.equal(report.grossSales, 160);
  assert.equal(report.totalDiscounts, 22);
  assert.equal(report.voidedSales, 8);
  assert.equal(report.netSales, 130);
  assert.equal(report.costOfGoodsSold, 40);
  assert.equal(report.cogsReconciliationVariance, 5);
  assert.equal(report.grossProfit, 90);
  assert.equal(report.netProfit, 65);
  assert.equal(report.profitCalculationStatus, 'REVIEW_REQUIRED');
  assert.equal(report.grossProfitMargin, (90 / 130) * 100);
  assert.equal(report.netProfitMargin, (65 / 130) * 100);
});

test('special bill discount lowers net sales without increasing gross sales', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: {
      '4001': { gross: 40000, net: 40000, discountAmount: 10000 },
    },
    recordedDiscounts: 10000,
    inventoryOpening: 0,
    inventoryPurchases: 0,
    inventoryClosing: 0,
    inventoryDataAvailable: false,
  });

  assert.equal(report.grossSales, 40000);
  assert.equal(report.totalDiscounts, 10000);
  assert.equal(report.netSales, 30000);
});

test('inventory revaluation changes profit once through COGS without changing operating expenses', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: { '4001': { gross: 1000, net: 1000 } },
    inventoryOpening: 200,
    inventoryPurchases: 200,
    inventoryClosing: 300,
    cogsLedgerAmount: 100,
    operatingExpenses: 50,
  });

  assert.equal(report.costOfGoodsSold, 100);
  assert.equal(report.totalOperatingExpenses, 50);
  assert.equal(report.netProfit, 850);
  assert.equal(report.profitCalculationStatus, 'CALCULATED');
});

test('income statement includes inventory value edits without counting their COGS offset twice', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: { '4001': { gross: 30000, net: 30000 } },
    inventoryOpening: 0,
    inventoryPurchases: 1000,
    inventoryClosing: 1000,
    cogsLedgerAmount: -800,
    inventoryEditAdjustments: 800,
  });

  assert.equal(report.costOfGoodsSold, 0);
  assert.equal(report.cogsLedgerAmount, -800);
  assert.equal(report.adjustedCogsLedgerAmount, 0);
  assert.equal(report.cogsReconciliationVariance, 0);
  assert.equal(report.profitCalculationStatus, 'CALCULATED');
});

test('income statement supports zero COGS when inventory ledger data establishes the roll-forward', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: { '4001': { gross: 30000, net: 30000 } },
    inventoryOpening: 0,
    inventoryPurchases: 1000,
    inventoryClosing: 1000,
    cogsLedgerAmount: 0,
    inventoryDataAvailable: true,
  });

  assert.equal(report.costOfGoodsSold, 0);
  assert.equal(report.grossProfit, 30000);
  assert.equal(report.profitCalculationStatus, 'CALCULATED');
});

test('income statement requires inventory cost evidence before reporting profit', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: { '4001': { gross: 100, net: 100 } },
    operatingExpenses: 20,
    inventoryDataAvailable: false,
  });

  assert.equal(report.costOfGoodsSold, null);
  assert.equal(report.grossProfit, null);
  assert.equal(report.netProfit, null);
  assert.equal(report.profitCalculationStatus, 'INCOMPLETE_INVENTORY_COST_DATA');
});

test('opening inventory posted during the reporting period is included as opening stock, not purchases', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: { '4001': { gross: 1000, net: 1000 } },
    inventoryOpening: 0,
    openingInventoryAdditions: 300,
    inventoryPurchases: 100,
    inventoryClosing: 250,
    cogsLedgerAmount: 150,
    operatingExpenses: 0,
  });

  assert.equal(report.openingInventoryAdditions, 300);
  assert.equal(report.costOfGoodsSold, 150);
  assert.equal(report.grossProfit, 850);
  assert.equal(report.netProfit, 850);
});

test('corrected opening inventory value does not appear as negative COGS or profit', () => {
  const report = calculateIncomeStatementTotals({
    salesByCode: {},
    inventoryOpening: 0,
    openingInventoryAdditions: 6000000,
    inventoryPurchases: 0,
    inventoryClosing: 6000000,
    cogsLedgerAmount: 0,
    operatingExpenses: 0,
  });

  assert.equal(report.costOfGoodsSold, 0);
  assert.equal(report.grossProfit, 0);
  assert.equal(report.netProfit, 0);
  assert.equal(report.profitCalculationStatus, 'CALCULATED');
});

test('income statement reconciles departmental sales and posted inventory roll-forward', async (t) => {
  const queries = [];
  let departmentSummaryIndex = 0;
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return { rows: [
        ...['4001', '4002', '4003', '4005'].map((code) => ({
          code, name: `Revenue ${code}`, category: 'Revenue', credit_total: '0', debit_total: '0',
        })),
        { code: '5010', name: 'Cost of Goods Sold', category: 'Expense', credit_total: '0', debit_total: '35' },
        { code: '5001', name: 'Rent', category: 'Expense', credit_total: '0', debit_total: '10' },
        { code: '5011', name: 'Sundry', category: 'Expense', credit_total: '0', debit_total: '20' },
      ] };
    }
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
      const summaries = [
        { total_sales: '100', payable_amount: '90' },
        { total_sales: '50', payable_amount: '50' },
        { total_sales: '30', payable_amount: '30' },
      ];
      return { rows: [summaries[departmentSummaryIndex++] || {}] };
    }
    if (sql.includes('FROM public.orders o')) {
      return { rows: [{ station: 'Other', category: 'Other', amount: '10', gross_amount: '15' }] };
    }
    if (sql.includes('FROM public.void_requests vr')) {
      return { rows: [{ station: 'Kitchen', category: 'Food', amount: '9', gross_amount: '10' }] };
    }
    if (sql.includes('AS opening_inventory')) {
      return { rows: [{ opening_inventory: '100', closing_inventory: '80', inventory_ledger_entries: '5' }] };
    }
    if (sql.includes('AS amount') && sql.includes('original.source_transaction')) {
      return { rows: [{ amount: '20' }] };
    }
    return { rows: [] };
  });

  const report = await getIncomeStatement('2026-12-01', '2026-12-31');

  assert.deepEqual(report.revenue.map(({ account_code, amount }) => [account_code, amount]), [
    ['4001', 110], ['4002', 50], ['4003', 30], ['4005', 15],
  ]);
  assert.equal(report.grossSales, 205);
  assert.equal(report.totalDiscounts, 16);
  assert.equal(report.voidedSales, 9);
  assert.equal(report.netSales, 180);
  assert.equal(report.inventoryRollForward.openingInventory, 100);
  assert.equal(report.inventoryRollForward.inventoryPurchases, 20);
  assert.equal(report.inventoryRollForward.closingInventory, 80);
  assert.equal(report.costOfGoodsSold, 40);
  assert.equal(report.cogsLedgerAmount, 35);
  assert.equal(report.cogsReconciliationVariance, 5);
  assert.equal(report.totalOperatingExpenses, 30);
  assert.equal(report.grossProfit, 140);
  assert.equal(report.netProfit, 110);
  assert.equal(report.expenses.find(({ account_code }) => account_code === '5011')?.amount, 20);
  assert.equal(report.profitCalculationStatus, 'REVIEW_REQUIRED');
  assert.match(queries.find((sql) => sql.includes('AS opening_inventory')), /je\.status IN \('Posted', 'Reversed'\)/);
  assert.match(queries.find((sql) => sql.includes('AS opening_inventory')), /gl\.source_transaction LIKE 'OPENING-INVENTORY:%'/);
  assert.match(queries.find((sql) => sql.includes('AS opening_inventory')), /OPENING-INVENTORY-CORRECTION:%/);
  assert.match(queries.find((sql) => sql.includes('FROM public.chart_of_accounts coa')), /opening_inventory_lines/);
  assert.match(queries.find((sql) => sql.includes('FROM public.chart_of_accounts coa')), /Accountant inventory edit/);
  assert.match(queries.find((sql) => sql.includes('original.source_transaction')), /entry\.reversal_of/);
  assert.match(queries.find((sql) => sql.includes('original.source_transaction')), /entry\.source_transaction LIKE 'INV-EDIT-%'/);
  assert.match(queries.find((sql) => sql.includes('original.source_transaction')), /inventory_edit_adjustments/);
  assert.equal(queries.some((sql) => /FROM public\.shisha_(orders|void_requests)/i.test(sql)), false);
  assert.equal(report.revenue.some(({ account_code, account_name }) => (
    account_code === '4004' || /shisha/i.test(account_name)
  )), false);
  assert.doesNotMatch(report.inventoryCostCoverageNote, /shisha/i);
});

test('income statement reports an edited inventory value as purchases and reconciles its COGS entry', async (t) => {
  const queries = [];
  let departmentSummaryIndex = 0;
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return { rows: [
        { code: '4001', name: 'Food Sales', category: 'Revenue', credit_total: '0', debit_total: '0' },
        { code: '5010', name: 'Cost of Goods Sold', category: 'Expense', credit_total: '0', debit_total: '0' },
      ] };
    }
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
      const summaries = [
        { total_sales: '30000', payable_amount: '30000' },
        {},
        {},
      ];
      return { rows: [summaries[departmentSummaryIndex++] || {}] };
    }
    if (sql.includes('AS opening_inventory')) {
      return { rows: [{
        opening_inventory: '0',
        closing_inventory: '1000',
        inventory_ledger_entries: '3',
      }] };
    }
    if (sql.includes('AS inventory_edit_adjustments')) {
      return { rows: [{ amount: '1000', inventory_edit_adjustments: '0' }] };
    }
    return { rows: [] };
  });

  const report = await getIncomeStatement('2026-12-01', '2026-12-31');

  assert.equal(report.inventoryRollForward.inventoryPurchases, 1000);
  assert.equal(report.inventoryRollForward.closingInventory, 1000);
  assert.equal(report.costOfGoodsSold, 0);
  assert.equal(report.inventoryEditAdjustments, 0);
  assert.equal(report.adjustedCogsLedgerAmount, 0);
  assert.equal(report.cogsReconciliationVariance, 0);
  assert.equal(report.profitCalculationStatus, 'CALCULATED');
  assert.match(queries.find((sql) => sql.includes('AS inventory_edit_adjustments')), /entry\.source_transaction LIKE 'INV-EDIT-%'/);
  assert.match(queries.find((sql) => sql.includes('AS inventory_edit_adjustments')), /adjustment_cogs\.account_code = '5010'/);
});

test('income statement reconciles special, menu, and combo discounts without double counting', async (t) => {
  let summaryIndex = 0;
  let summaryRows = [
    { total_sales: '50000', payable_amount: '40000', special_bill_discount_amount: '10000' },
    {},
    {},
  ];
  let auditedItems = [{
    station: 'kitchen',
    price: 20000,
    quantity: 2,
    specialBillDiscountAmount: 10000,
  }];
  let auditDiscountAmount = '10000';
  let auditOriginalBillAmount = '0';
  const queries = [];
  t.mock.method(pool, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM public.chart_of_accounts coa')) return { rows: [] };
    if (sql.includes('FROM public.special_bill_discount_audit audit')) {
      return {
        rows: [{
          discount_amount: auditDiscountAmount,
          original_bill_amount: auditOriginalBillAmount,
          items: auditedItems,
        }],
      };
    }
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
      return { rows: [summaryRows[summaryIndex++] || {}] };
    }
    if (sql.includes('AS opening_inventory')) {
      return { rows: [{ inventory_ledger_entries: 0 }] };
    }
    return { rows: [] };
  });

  const legacyReport = await getIncomeStatement('2026-12-01', '2026-12-31');
  assert.equal(legacyReport.grossSales, 50000);
  assert.equal(legacyReport.totalDiscounts, 10000);
  assert.equal(legacyReport.netSales, 40000);
  assert.equal(legacyReport.specialBillDiscounts, 10000);
  assert.match(queries.find((sql) => sql.includes('FROM public.special_bill_discount_audit audit')), /LOWER\(COALESCE\(cq\.status, ''\)\) = 'confirmed'/);
  assert.match(queries.find((sql) => sql.includes('FROM public.special_bill_discount_audit audit')), /cq\.business_date/);
  assert.match(queries.find((sql) => sql.includes('FROM public.special_bill_discount_audit audit')), /MAX\(audit\.original_bill_amount\)/);

  summaryRows = [
    { total_sales: '40000', payable_amount: '40000', special_bill_discount_amount: '0' },
    {},
    {},
  ];
  auditedItems = [{
    station: 'kitchen',
    price: 20000,
    quantity: 2,
  }];
  summaryIndex = 0;
  const preservedReport = await getIncomeStatement('2026-12-01', '2026-12-31');
  assert.equal(preservedReport.grossSales, 40000);
  assert.equal(preservedReport.totalDiscounts, 10000);
  assert.equal(preservedReport.netSales, 30000);
  assert.equal(preservedReport.specialBillDiscounts, 10000);

  summaryRows = [
    { total_sales: '40000', payable_amount: '40000', discount_amount: '10000' },
    {},
    {},
  ];
  auditedItems = [];
  auditDiscountAmount = '0';
  summaryIndex = 0;
  const menuAndComboReport = await getIncomeStatement('2026-12-01', '2026-12-31');
  assert.equal(menuAndComboReport.grossSales, 40000);
  assert.equal(menuAndComboReport.totalDiscounts, 10000);
  assert.equal(menuAndComboReport.netSales, 30000);
  assert.equal(menuAndComboReport.menuDiscounts, 10000);

  summaryRows = [
    { total_sales: '30000', payable_amount: '20000', special_bill_discount_amount: '10000' },
    {},
    {},
  ];
  auditedItems = [{
    station: 'kitchen',
    price: 15000,
    quantity: 2,
    specialBillDiscountAmount: 10000,
  }];
  auditDiscountAmount = '10000';
  auditOriginalBillAmount = '40000';
  summaryIndex = 0;
  const reconstructedReport = await getIncomeStatement('2026-12-01', '2026-12-31');
  assert.equal(reconstructedReport.grossSales, 40000);
  assert.equal(reconstructedReport.totalDiscounts, 10000);
  assert.equal(reconstructedReport.netSales, 30000);
});

test('balance sheet includes unclosed earnings so petty cash expenses reduce equity', async (t) => {
  let balanceSheetQuery = '';
  t.mock.method(pool, 'query', async (sql) => {
    balanceSheetQuery = sql;
    return {
      rows: [
        {
          code: '1001',
          name: 'Cash on Hand',
          category: 'Asset',
          account_type: 'Current Asset',
          current_debit: '800',
          current_credit: '0',
          prior_debit: '1000',
          prior_credit: '0',
        },
        {
          code: '3001',
          name: 'Opening Equity',
          category: 'Equity',
          account_type: 'Equity',
          current_debit: '0',
          current_credit: '1000',
          prior_debit: '0',
          prior_credit: '800',
        },
        {
          code: '4001',
          name: 'Food Sales',
          category: 'Revenue',
          account_type: 'Sales',
          current_debit: '0',
          current_credit: '500',
          prior_debit: '0',
          prior_credit: '500',
        },
        {
          code: '5011',
          name: 'Sundry',
          category: 'Expense',
          account_type: 'Operating Expense',
          current_debit: '700',
          current_credit: '0',
          prior_debit: '300',
          prior_credit: '0',
        },
      ],
    };
  });

  const report = await getBalanceSheet('2026-12-30');

  assert.match(balanceSheetQuery, /coa\.category IN \('Asset', 'Liability', 'Equity', 'Revenue', 'Expense'\)/);
  assert.equal(report.assets.total_assets, 800);
  assert.equal(report.equity.accounts.find(({ account_code }) => account_code === 'UNCL')?.balance, -200);
  assert.equal(report.equity.total_equity, 800);
  assert.equal(report.total_liabilities_and_equity, 800);
  assert.equal(report.difference, 0);
  assert.equal(report.prior_year_difference, 0);
});

test('income statement rejects invalid reporting date ranges before querying', async (t) => {
  t.mock.method(pool, 'query', async () => {
    assert.fail('Invalid date input must not run report queries.');
  });

  await assert.rejects(getIncomeStatement('2026-02-30', '2026-03-01'), {
    statusCode: 400,
    message: 'Enter a valid reporting date range.',
  });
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
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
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
  assert.equal(report.costOfGoodsSold, null);
  assert.equal(report.profitCalculationStatus, 'INCOMPLETE_INVENTORY_COST_DATA');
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
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
      const current = salesRows[0] || {};
      const summary = departmentSummaryIndex++ % 3 === 0 && current.station !== 'Other'
        ? {
          total_sales: current.gross_amount || '0',
          payable_amount: current.amount || '0',
          complimentary_waived_amount: current.complimentary_waived_amount || '0',
        }
        : {};
      return { rows: [summary] };
    }
    if (sql.includes('FROM public.orders o')) return { rows: salesRows };
    if (sql.includes('FROM public.void_requests vr')) return { rows: refundRows };
    return { rows: [] };
  });

  salesRows = [{
    station: 'Kitchen',
    category: 'Food',
    amount: '0',
    gross_amount: '5000',
    complimentary_waived_amount: '5000',
  }];
  const fullComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(fullComp.totalRevenue, 0);
  assert.equal(fullComp.grossSales, 5000);
  assert.equal(fullComp.totalDiscounts, 0);
  assert.equal(fullComp.complimentaryWaived, 5000);

  salesRows = [{ station: 'Kitchen', category: 'Food', amount: '4000', gross_amount: '4000' }];
  const partialComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(partialComp.totalRevenue, 4000);

  salesRows = [{
    station: 'Kitchen',
    category: 'Food',
    amount: '9000',
    gross_amount: '15000',
    complimentary_waived_amount: '5000',
  }];
  const partlyPaidAndWaived = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(partlyPaidAndWaived.totalRevenue, 9000);
  assert.equal(partlyPaidAndWaived.grossSales, 15000);
  assert.equal(partlyPaidAndWaived.totalDiscounts, 1000);
  assert.equal(partlyPaidAndWaived.complimentaryWaived, 5000);

  salesRows = [{
    station: 'Other',
    category: 'Other',
    amount: '3000',
    gross_amount: '5000',
    complimentary_waived_amount: '2000',
  }];
  const otherComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(otherComp.totalRevenue, 3000);
  assert.equal(otherComp.totalDiscounts, 0);
  assert.equal(otherComp.complimentaryWaived, 2000);

  salesRows = [{ station: 'Kitchen', category: 'Food', amount: '0', gross_amount: '0' }];
  refundRows = [{ station: 'Kitchen', category: 'Food', amount: '4000', gross_amount: '4000' }];
  const voidedPartialComp = await getIncomeStatement('2026-12-26', '2026-12-26');
  assert.equal(voidedPartialComp.totalRevenue, 0);
  assert.equal(voidedPartialComp.grossSales, 4000);
  assert.equal(voidedPartialComp.voidedSales, 4000);

  const refundsQuery = queries.find((sql) => sql.includes('FROM public.void_requests vr'));
  const refundProjection = refundsQuery.slice(0, refundsQuery.indexOf('FROM public.void_requests vr'));
  assert.match(refundProjection, /GREATEST\(/);
  assert.match(refundProjection, /complimentaryWaivedAmount/);
  const salesQuery = queries.find((sql) => sql.includes('FROM public.orders o'));
  const departmentSalesQuery = queries.find((sql) => sql.includes('AS total_orders') && sql.includes('AS payable_amount'));
  assert.match(salesQuery, /complimentaryWaivedAmount/);
  assert.match(departmentSalesQuery, /UPPER\(COALESCE\(order_items\.item->>'payment_method', ''\)\) = 'COMPLIMENTARY'/);
  assert.match(departmentSalesQuery, /complimentaryWaivedAmount/);
});

test('income statement includes approved voids in gross sales and nets them exactly once', async (t) => {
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
    if (sql.includes('AS total_orders') && sql.includes('AS payable_amount')) {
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
      return { rows: [{ station: 'Kitchen', category: 'Food', amount: '5000', gross_amount: '5000' }] };
    }
    return { rows: [] };
  });

  const report = await getIncomeStatement('2026-12-01', '2026-12-31');

  assert.equal(report.grossSales, 170000);
  assert.equal(report.totalDiscounts, 5000);
  assert.equal(report.voidedSales, 5000);
  assert.equal(report.netSales, 160000);
});

test('income statement voids use approved request values and order business dates', async (t) => {
  let voidsQuery = '';
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('FROM public.void_requests vr')) {
      voidsQuery = sql;
    }
    return { rows: [] };
  });

  await getIncomeStatement('2026-12-31', '2026-12-31');

  assert.match(voidsQuery, /UPPER\(COALESCE\(vr\.status, ''\)\) = 'APPROVED'/);
  assert.match(voidsQuery, /vr\.original_price/);
  assert.match(voidsQuery, /order_items\.item->>'voidRequestId' = vr\.id::text/);
  assert.match(voidsQuery, /unit_state\.value->>'voidRequestId' = vr\.id::text/);
  assert.match(voidsQuery, /o\.business_date/);
  assert.doesNotMatch(voidsQuery, /selected_item\.item->>'payment_confirmed'/);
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