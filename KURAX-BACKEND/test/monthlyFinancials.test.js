import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateMonthlyFinancials,
  getDailyFinancials,
  getMonthlyFinancials,
  reconcileSpecialBillDiscountTotals,
} from '../helpers/monthlyFinancials.js';
import { getCashAndBankBalance, getMonthlyCashAndBankBalances } from '../helpers/pettyCash.js';

test('daily financials scope sales, settlements, petty cash, and expenses to the selected date', async () => {
  const queries = [];
  const selectedDate = '2026-11-29';
  const fakePool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('AS gross_sales')) {
        return {
          rows: [{
            gross_sales: '100000',
            net_sales: '95000',
            collected_sales: '90000',
            payable_sales: '100000',
            cash: '58000',
            card: '0',
            mtn: '30000',
            airtel: '0',
            total_discounts: '2000',
            order_count: '2',
          }],
        };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '0', complimentary_waived: '3000' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '5000', cash: '5000', card: '0', mtn: '0', airtel: '0', settlement_count: '1' }] };
      }
      if (sql.includes('FROM petty_cash')) return { rows: [{ total: '2000' }] };
      if (sql.includes('cashier_expense:%')) return { rows: [{ total: '1000' }] };
      if (sql.includes('AS credit_balance')) return { rows: [{ credit_balance: '4000' }] };
      if (sql.includes('AS voided_sales')) return { rows: [{ voided_sales: '0', voided_cogs: '0' }] };
      if (sql.includes("entry.source_transaction ~ '^PUR-[0-9]+$'")) {
        return { rows: [{ total: '2750', cash: '1000', card: '500', mtn: '300', airtel: '200', bought_on_credit: '750' }] };
      }
      if (sql.includes('FROM public.cashier_queue cq')) {
        return { rows: [{ cash: '2000', card: '0', mtn: '0', airtel: '0' }] };
      }
      if (sql.includes('FROM public.chart_of_accounts coa')) {
        return { rows: [{
          cash_balance: '10000',
          bank_balance: '15000',
          mtn_balance: '0',
          airtel_balance: '0',
          receivables_balance: '0',
          inventory_balance: '0',
          total_current_assets: '25000',
        }] };
      }
      throw new Error('Unexpected daily financial query.');
    },
  };

  const financials = await getDailyFinancials(fakePool, selectedDate);

  assert.equal(queries.length, 10);
  assert.ok(queries.every(({ params }) => params[0] === selectedDate));
  assert.ok(queries.some(({ sql }) => sql.includes('entry.entry_date = $1::date')));
  assert.ok(queries.some(({ sql }) => sql.includes("direction = 'OUT' AND entry_date = $1::date")));
  const purchaseQuery = queries.find(({ sql }) => sql.includes("entry.source_transaction ~ '^PUR-[0-9]+$'"));
  assert.ok(purchaseQuery);
  const voidAuditQuery = queries.find(({ sql }) => sql.includes('AS voided_cogs'));
  assert.ok(voidAuditQuery);
  assert.match(voidAuditQuery.sql, /voided_order\.business_date/);
  assert.match(voidAuditQuery.sql, /voided_order\.timestamp/);
  assert.doesNotMatch(voidAuditQuery.sql, /vr\.created_at AT TIME ZONE/);
  assert.match(voidAuditQuery.sql, /it\.business_date = \$1::date/);
  assert.match(voidAuditQuery.sql, /it\.transaction_type = 'WASTE'/);
  assert.match(voidAuditQuery.sql, /special_bill_discount_audit/);
  assert.match(voidAuditQuery.sql, /LOWER\(COALESCE\(cq\.status, ''\)\) = 'confirmed'/);
  assert.match(purchaseQuery.sql, /entry\.entry_date = \$1::date/);
  assert.match(purchaseQuery.sql, /entry\.status IN \('Posted', 'Reversed'\)/);
  assert.match(purchaseQuery.sql, /original\.source_transaction/);
  assert.match(purchaseQuery.sql, /gl\.account_code = '1201'/);
  assert.match(purchaseQuery.sql, /entry\.source_transaction LIKE 'INV-EDIT-%'/);
  assert.match(purchaseQuery.sql, /purchase_payment_line\.account_code IN \('1001', '1002', '1006', '1007'\)/);
  assert.match(purchaseQuery.sql, /AS bought_on_credit/);
  assert.doesNotMatch(purchaseQuery.sql, /FROM public\.purchase_receipts/);
  assert.doesNotMatch(purchaseQuery.sql, /AS bank|AS other/);
  assert.equal(financials.grossSales, 100000);
  assert.equal(financials.netSales, 95000);
  assert.equal(financials.totalDiscounts, 2000);
  assert.equal(financials.totalCollected, 95000);
  assert.equal(financials.salesBreakdown.cash, 60000);
  assert.equal(financials.salesBreakdown.mtn, 30000);
  assert.equal(financials.totalOrderValue, 100000);
  assert.equal(financials.actualRevenueCollected, 95000);
  assert.equal(financials.outstandingBalance, 4000);
  assert.equal(financials.voidedSales, 0);
  assert.equal(financials.voidedCogs, 0);
  assert.equal(financials.expenses, 3000);
  assert.equal(financials.inventoryPurchases, 2750);
  assert.equal(financials.inventoryPurchaseBreakdown.cash, 1000);
  assert.equal(financials.inventoryPurchaseBreakdown.card, 500);
  assert.equal(financials.inventoryPurchaseBreakdown.boughtOnCredit, 750);
  assert.equal(financials.currentCash, 89250);
  assert.equal(financials.cashAndBankBalance, 25000);
  assert.equal(financials.cashBalance, 10000);
  assert.equal(financials.bankBalance, 15000);
  assert.equal(financials.balanceSheetAssets.totalCurrentAssets, 25000);
  const splitTenderQuery = queries.find(({ sql }) => sql.includes('FROM public.cashier_queue cq'));
  assert.ok(splitTenderQuery);
  assert.match(splitTenderQuery.sql, /cq\.status IN \('PendingManagerApproval', 'Approved', 'Rejected'\)/);
  const cashAndBankQuery = queries.find(({ sql }) => sql.includes('FROM public.chart_of_accounts coa'));
  assert.match(cashAndBankQuery.sql, /gl\.entry_date <= \$1::date/);
  assert.match(cashAndBankQuery.sql, /main_entry\.system_type = 'MAIN'/);
  assert.match(cashAndBankQuery.sql, /main_entry\.status IN \('Posted', 'Reversed'\)/);
  assert.match(cashAndBankQuery.sql, /coa\.code = '1006'/);
  assert.match(cashAndBankQuery.sql, /coa\.code = '1101'/);
  assert.match(cashAndBankQuery.sql, /coa\.code = '1201'/);
  assert.equal(financials.complimentaryPaid, 0);
  assert.equal(financials.complimentaryWaived, 3000);
  const complimentaryQuery = queries.find(({ sql }) => sql.includes('AS complimentary_paid'));
  assert.match(complimentaryQuery.sql, /complimentaryPaidAmount/);
  assert.equal(financials.creditBalance, 4000);
  const salesQuery = queries.find(({ sql }) => sql.includes('AS gross_sales')).sql;
  assert.match(salesQuery, /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
  assert.match(salesQuery, /AS total_discounts/);
  assert.doesNotMatch(salesQuery, /mirror\.original_order_ids/);
});

test('audited special bill discounts lower net sales without inflating gross or double counting', () => {
  const legacy = reconcileSpecialBillDiscountTotals(
    { net_sales: 40000, total_discounts: 0, special_bill_discounts: 0 },
    { special_bill_discounts: 10000 },
  );
  const reflected = reconcileSpecialBillDiscountTotals(
    { net_sales: 30000, total_discounts: 10000, special_bill_discounts: 10000 },
    { special_bill_discounts: 10000 },
  );

  assert.deepEqual(legacy, { totalDiscounts: 10000, netSales: 30000 });
  assert.deepEqual(reflected, { totalDiscounts: 10000, netSales: 30000 });
});

test('daily sales breakdown includes paid cash tenders after the remaining credit is rejected', async () => {
  const queries = [];
  const fakePool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('AS gross_sales')) {
        return { rows: [{
          gross_sales: '70000',
          net_sales: '55000',
          collected_sales: '45000',
          payable_sales: '55000',
          cash: '0',
          card: '0',
          mtn: '0',
          airtel: '0',
          order_count: '1',
        }] };
      }
      if (sql.includes('FROM public.cashier_queue cq')) {
        return { rows: [{ cash: '45000', card: '0', mtn: '0', airtel: '0' }] };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '0', complimentary_waived: '0' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '0', cash: '0', card: '0', mtn: '0', airtel: '0', settlement_count: '0' }] };
      }
      if (sql.includes("entry.source_transaction ~ '^PUR-[0-9]+$'")) {
        return { rows: [{ total: '0', cash: '0', card: '0', mtn: '0', airtel: '0', bought_on_credit: '0' }] };
      }
      if (sql.includes('FROM petty_cash')) return { rows: [{ total: '0' }] };
      if (sql.includes('cashier_expense:%')) return { rows: [{ total: '0' }] };
      if (sql.includes('AS credit_balance')) return { rows: [{ credit_balance: '10000' }] };
      if (sql.includes('AS voided_sales')) return { rows: [{ voided_sales: '0', voided_cogs: '0' }] };
      if (sql.includes('FROM public.chart_of_accounts coa')) {
        return { rows: [{
          cash_balance: '45000',
          bank_balance: '0',
          mtn_balance: '0',
          airtel_balance: '0',
          receivables_balance: '10000',
          inventory_balance: '0',
          total_current_assets: '55000',
        }] };
      }
      throw new Error('Unexpected daily financial query.');
    },
  };

  const financials = await getDailyFinancials(fakePool, '2026-12-30');

  const splitTenderQuery = queries.find(sql => sql.includes('FROM public.cashier_queue cq'));
  assert.match(splitTenderQuery, /cq\.status IN \('PendingManagerApproval', 'Approved', 'Rejected'\)/);
  assert.equal(financials.salesBreakdown.cash, 45000);
  assert.equal(financials.collectedSales, 45000);
  assert.equal(financials.outstandingBalance, 10000);
  assert.equal(financials.netSales, 55000);
});

test('monthly sales include paid public orders and approved void audit values', async () => {
  const queries = [];
  const fakePool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('AS gross_sales')) {
        return {
          rows: [{
            gross_sales: '24000',
            net_sales: '24000',
            collected_sales: '24000',
            payable_sales: '24000',
            cash: '0',
            card: '0',
            mtn: '24000',
            airtel: '0',
            complimentary_paid: '0',
            complimentary_waived: '0',
            order_count: '1',
          }],
        };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '0', complimentary_waived: '0' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '0', cash: '0', card: '0', mtn: '0', airtel: '0', settlement_count: '0' }] };
      }
      if (sql.includes('AS credit_balance')) return { rows: [{ credit_balance: '30000' }] };
      if (sql.includes('AS voided_sales')) return { rows: [{ voided_sales: '15000', voided_cogs: '2500' }] };
      if (sql.includes("entry.source_transaction ~ '^PUR-[0-9]+$'")) {
        return { rows: [{ total: '5000', cash: '0', card: '0', mtn: '5000', airtel: '0', bought_on_credit: '0' }] };
      }
      if (sql.includes('FROM public.chart_of_accounts coa')) {
        return { rows: [{
          cash_balance: '10000',
          bank_balance: '15000',
          mtn_balance: '0',
          airtel_balance: '0',
          receivables_balance: '30000',
          inventory_balance: '0',
          total_current_assets: '55000',
        }] };
      }
      if (sql.includes('AS total')) return { rows: [{ total: '0' }] };
      if (sql.includes('monthly_expenses')) return { rows: [] };
      return { rows: [{ total: '0' }] };
    },
  };

  const financials = await getMonthlyFinancials(fakePool, '2026-10');

  assert.match(queries[0], /o\.public_order_ref IS NOT NULL/);
  assert.match(queries[0], /creditApproved/);
  assert.match(queries[0], /_rowPaid/);
  assert.match(queries[0], /voidProcessed/);
  assert.match(queries[0], /cancelled/);
  assert.match(queries[0], /main_items\.collected_total/);
  assert.match(queries[0], /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
  assert.doesNotMatch(queries[0], /mirror\.original_order_ids/);
  assert.match(queries[0], /o\.business_date >= \(\$1 \|\| '-01'\)::date/);
  assert.doesNotMatch(queries[0], /SUM\(main_items\.total\)/);
  const purchaseQuery = queries.find(query => query.includes("entry.source_transaction ~ '^PUR-[0-9]+$'"));
  assert.ok(purchaseQuery);
  assert.match(purchaseQuery, /TO_CHAR\(entry\.entry_date, 'YYYY-MM'\) = \$1/);
  assert.match(purchaseQuery, /SUM\(gl\.debit - gl\.credit\) FILTER \(WHERE gl\.account_code = '1201'\)/);
  assert.match(purchaseQuery, /entry\.status IN \('Posted', 'Reversed'\)/);
  assert.equal(financials.grossSales, 24000);
  assert.equal(financials.netSales, 24000);
  assert.equal(financials.totalCollected, 24000);
  assert.equal(financials.salesBreakdown.mtn, 24000);
  assert.equal(financials.inventoryPurchases, 5000);
  assert.equal(financials.inventoryPurchaseBreakdown.mtn, 5000);
  assert.equal(financials.currentCash, 19000);
  assert.equal(financials.cashAndBankBalance, 25000);
  assert.equal(financials.cashBalance, 10000);
  assert.equal(financials.bankBalance, 15000);
  assert.deepEqual(financials.balanceSheetAssets, {
    cash: 10000,
    bank: 15000,
    mtn: 0,
    airtel: 0,
    receivables: 30000,
    inventory: 0,
    otherCurrentAssets: 0,
    totalCurrentAssets: 55000,
  });
  assert.equal(financials.outstandingBalance, 30000);
  assert.equal(financials.creditBalance, 30000);
  assert.equal(financials.voidedSales, 15000);
  assert.equal(financials.voidedCogs, 2500);
  assert.match(queries.find(query => query.includes('AS credit_balance')), /month_settlement\.created_at/);
  assert.match(queries.find(query => query.includes('AS credit_balance')), /PARTIALLYSETTLED/);
  assert.equal(financials.orderCount, 1);
  const voidAuditQuery = queries.find(query => query.includes('AS voided_sales'));
  assert.match(voidAuditQuery, /FROM public\.void_requests/);
  assert.match(voidAuditQuery, /voided_order\.business_date/);
  assert.match(voidAuditQuery, /voided_order\.timestamp/);
  assert.doesNotMatch(voidAuditQuery, /TO_CHAR\(\(vr\.created_at AT TIME ZONE/);
  assert.match(voidAuditQuery, /FROM public\.inventory_transactions it/);
  assert.match(voidAuditQuery, /it\.transaction_type = 'WASTE'/);
  assert.match(voidAuditQuery, /WASTE-ORDER-/);
  assert.match(voidAuditQuery, /AS voided_cogs/);
  assert.match(voidAuditQuery, /NULLIF\(vr\.original_price, 0\)/);
  assert.match(voidAuditQuery, /originalLineAmount/);
  assert.match(voidAuditQuery, /unit_selling_price/);
  const splitTenderQuery = queries.find(query => query.includes('FROM public.cashier_queue cq'));
  assert.match(splitTenderQuery, /UPPER\(COALESCE\(cq\.method,''\)\) = 'SPLIT'/);
  assert.match(splitTenderQuery, /cq\.status IN \('PendingManagerApproval', 'Approved', 'Rejected'\)/);
});

test('cash paid before a complimentary waiver is not reported as paid during comp approval', async () => {
  const queries = [];
  const fakePool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('AS gross_sales')) {
        return {
          rows: [{
            gross_sales: '15000',
            net_sales: '10000',
            collected_sales: '10000',
            cash: '10000',
            card: '0',
            mtn: '0',
            airtel: '0',
            complimentary_paid: '0',
            complimentary_waived: '5000',
            order_count: '1',
          }],
        };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '0', complimentary_waived: '5000' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '0', cash: '0', card: '0', mtn: '0', airtel: '0', settlement_count: '0' }] };
      }
      if (sql.includes('FROM petty_cash')) return { rows: [{ total: '5000' }] };
      if (sql.includes('FROM public.chart_of_accounts coa')) {
        return { rows: [{
          cash_balance: '10000',
          bank_balance: '15000',
          mtn_balance: '0',
          airtel_balance: '0',
          receivables_balance: '0',
          inventory_balance: '0',
          total_current_assets: '25000',
        }] };
      }
      if (sql.includes('AS total')) return { rows: [{ total: '0' }] };
      if (sql.includes('monthly_expenses')) return { rows: [] };
      return { rows: [{ total: '0' }] };
    },
  };

  const financials = await getMonthlyFinancials(fakePool, '2026-10');

  assert.match(queries[0], /originalLineAmount/);
  assert.match(queries[0], /payableAmount/);
  assert.doesNotMatch(queries[0], /BOOL_OR\(COALESCE\(item->>'complimentary'/);
  assert.equal(financials.grossSales, 15000);
  assert.equal(financials.netSales, 10000);
  assert.equal(financials.collectedSales, 10000);
  assert.equal(financials.totalCollected, 10000);
  assert.equal(financials.complimentaryPaid, 0);
  assert.equal(financials.complimentaryWaived, 5000);
  assert.equal(financials.currentCash, 5000);
  assert.equal(financials.cashAndBankBalance, 25000);
  assert.equal(financials.cashBalance, 10000);
  assert.equal(financials.bankBalance, 15000);
  const complimentaryQuery = queries.find(query => query.includes('AS complimentary_paid'));
  assert.match(complimentaryQuery, /AS complimentary_waived/);
  assert.match(complimentaryQuery, /o\.original_order_ids/);
  assert.match(complimentaryQuery, /complimentaryWaivedAmount/);
  assert.match(complimentaryQuery, /complimentaryPaidAmount/);
  assert.match(complimentaryQuery, /payment_confirmed/);
  assert.match(queries[0], /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
});

test('monthly chart balance snapshots include posted transactions and their reversals', async () => {
  let capturedQuery = '';
  let capturedParams = [];
  const expectedRows = [
    { day: 1, cash_balance: '10000', bank_balance: '2000' },
    { day: 2, cash_balance: '5000', bank_balance: '2000' },
  ];
  const balances = await getMonthlyCashAndBankBalances({
    async query(sql, params) {
      capturedQuery = sql;
      capturedParams = params;
      return { rows: expectedRows };
    },
  }, '2026-10');

  assert.equal(capturedParams[0], '2026-10');
  assert.match(capturedQuery, /generate_series/);
  assert.match(capturedQuery, /je\.status IN \('Posted', 'Reversed'\)/);
  assert.doesNotMatch(capturedQuery, /je\.reversal_of IS NULL/);
  assert.match(capturedQuery, /'cash', 'bank', 'bank account'/);
  assert.match(capturedQuery, /FILTER \(WHERE coa\.account_type = 'cash'\)/);
  assert.match(capturedQuery, /FILTER \(WHERE coa\.account_type IN \('bank', 'bank account'\)\)/);
  assert.deepEqual(balances, expectedRows);
});

test('daily current assets reconcile to their balance-sheet ledger balances', async () => {
  let capturedQuery = '';
  let capturedParams = [];
  const balances = await getCashAndBankBalance({
    async query(sql, params) {
      capturedQuery = sql;
      capturedParams = params;
      return {
        rows: [{
          cash_balance: '715000',
          bank_balance: '115000',
          mtn_balance: '10000',
          airtel_balance: '4000',
          receivables_balance: '90000',
          inventory_balance: '249940',
          total_current_assets: '1183940',
        }],
      };
    },
  }, '2026-12-26');

  assert.deepEqual(capturedParams, ['2026-12-26']);
  assert.match(capturedQuery, /coa\.category = 'Asset'/);
  assert.match(capturedQuery, /gl\.entry_date <= \$1::date/);
  assert.match(capturedQuery, /main_entry\.status IN \('Posted', 'Reversed'\)/);
  assert.equal(balances.total, 830000);
  assert.deepEqual(balances.balanceSheetAssets, {
    cash: 715000,
    bank: 115000,
    mtn: 10000,
    airtel: 4000,
    receivables: 90000,
    inventory: 249940,
    otherCurrentAssets: 0,
    totalCurrentAssets: 1183940,
  });
});

test('monthly financial totals use collected sales for cash, not gross sales', () => {
  const financials = calculateMonthlyFinancials({
    grossSales: 49000,
    collectedSales: 24000,
    creditSettlements: 1000,
    expenses: 5000,
    inventoryPurchases: 2000,
  });

  assert.equal(financials.grossSales, 49000);
  assert.equal(financials.collectedSales, 24000);
  assert.equal(financials.creditSettlements, 1000);
  assert.equal(financials.expenses, 5000);
  assert.equal(financials.inventoryPurchases, 2000);
  assert.equal(financials.currentCash, 18000);
});
