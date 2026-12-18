import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMonthlyFinancials, getDailyFinancials, getMonthlyFinancials } from '../helpers/monthlyFinancials.js';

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
            collected_sales: '90000',
            payable_sales: '100000',
            cash: '60000',
            card: '0',
            mtn: '30000',
            airtel: '0',
            order_count: '2',
          }],
        };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '7000', complimentary_waived: '3000' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '5000', cash: '5000', card: '0', mtn: '0', airtel: '0', settlement_count: '1' }] };
      }
      if (sql.includes('FROM petty_cash')) return { rows: [{ total: '2000' }] };
      if (sql.includes('cashier_expense:%')) return { rows: [{ total: '1000' }] };
      if (sql.includes('AS credit_balance')) return { rows: [{ credit_balance: '4000' }] };
      if (sql.includes('AS voided_sales')) return { rows: [{ voided_sales: '0', cancelled_sales: '0' }] };
      if (sql.includes('FROM public.cashier_queue cq')) {
        return { rows: [{ cash: '0', card: '0', mtn: '0', airtel: '0' }] };
      }
      throw new Error('Unexpected daily financial query.');
    },
  };

  const financials = await getDailyFinancials(fakePool, selectedDate);

  assert.equal(queries.length, 8);
  assert.ok(queries.every(({ params }) => params[0] === selectedDate));
  assert.ok(queries.some(({ sql }) => sql.includes('entry.entry_date = $1::date')));
  assert.ok(queries.some(({ sql }) => sql.includes("direction = 'OUT' AND entry_date = $1::date")));
  assert.equal(financials.grossSales, 100000);
  assert.equal(financials.totalCollected, 95000);
  assert.equal(financials.totalOrderValue, 100000);
  assert.equal(financials.actualRevenueCollected, 95000);
  assert.equal(financials.outstandingBalance, 5000);
  assert.equal(financials.voidedSales, 0);
  assert.equal(financials.cancelledSales, 0);
  assert.equal(financials.expenses, 3000);
  assert.equal(financials.currentCash, 92000);
  assert.equal(financials.complimentaryPaid, 7000);
  assert.equal(financials.complimentaryWaived, 3000);
  assert.equal(financials.creditBalance, 4000);
  const salesQuery = queries.find(({ sql }) => sql.includes('AS gross_sales')).sql;
  assert.match(salesQuery, /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
  assert.doesNotMatch(salesQuery, /mirror\.original_order_ids/);
});

test('monthly sales use source order items and include paid public website orders while fulfillment is pending', async () => {
  const queries = [];
  const fakePool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('AS gross_sales')) {
        return {
          rows: [{
            gross_sales: '24000',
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
      if (sql.includes('AS voided_sales')) return { rows: [{ voided_sales: '0', cancelled_sales: '0' }] };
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
  assert.equal(financials.grossSales, 24000);
  assert.equal(financials.totalCollected, 24000);
  assert.equal(financials.salesBreakdown.mtn, 24000);
  assert.equal(financials.creditBalance, 30000);
  assert.match(queries.find(query => query.includes('AS credit_balance')), /month_settlement\.created_at/);
  assert.match(queries.find(query => query.includes('AS credit_balance')), /PARTIALLYSETTLED/);
  assert.equal(financials.orderCount, 1);
  assert.match(queries.find(query => query.includes('AS voided_sales')), /FROM public\.void_requests/);
  assert.match(queries.find(query => query.includes('FROM public.cashier_queue cq')), /UPPER\(COALESCE\(cq\.method,''\)\) = 'SPLIT'/);
});

test('a UGX 150000 item with a UGX 50000 waiver reports gross sales of UGX 150000 and collections of UGX 100000', async () => {
  const queries = [];
  const fakePool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('AS gross_sales')) {
        return {
          rows: [{
            gross_sales: '150000',
            collected_sales: '100000',
            cash: '0',
            card: '0',
            mtn: '100000',
            airtel: '0',
            complimentary_paid: '100000',
            complimentary_waived: '50000',
            order_count: '1',
          }],
        };
      }
      if (sql.includes('AS complimentary_paid')) {
        return { rows: [{ complimentary_paid: '100000', complimentary_waived: '50000' }] };
      }
      if (sql.includes('AS credit_settlements')) {
        return { rows: [{ credit_settlements: '0', cash: '0', card: '0', mtn: '0', airtel: '0', settlement_count: '0' }] };
      }
      if (sql.includes('FROM petty_cash')) return { rows: [{ total: '5000' }] };
      if (sql.includes('AS total')) return { rows: [{ total: '0' }] };
      if (sql.includes('monthly_expenses')) return { rows: [] };
      return { rows: [{ total: '0' }] };
    },
  };

  const financials = await getMonthlyFinancials(fakePool, '2026-10');

  assert.match(queries[0], /originalLineAmount/);
  assert.match(queries[0], /payableAmount/);
  assert.doesNotMatch(queries[0], /BOOL_OR\(COALESCE\(item->>'complimentary'/);
  assert.equal(financials.grossSales, 150000);
  assert.equal(financials.collectedSales, 100000);
  assert.equal(financials.totalCollected, 100000);
  assert.equal(financials.complimentaryPaid, 100000);
  assert.equal(financials.complimentaryWaived, 50000);
  assert.equal(financials.currentCash, 95000);
  const complimentaryQuery = queries.find(query => query.includes('AS complimentary_paid'));
  assert.match(complimentaryQuery, /AS complimentary_waived/);
  assert.match(complimentaryQuery, /o\.original_order_ids/);
  assert.match(complimentaryQuery, /complimentaryWaivedAmount/);
  assert.match(complimentaryQuery, /payment_confirmed/);
  assert.match(queries[0], /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
});

test('monthly financial totals use collected sales for cash, not gross sales', () => {
  const financials = calculateMonthlyFinancials({
    grossSales: 49000,
    collectedSales: 24000,
    creditSettlements: 1000,
    expenses: 5000,
  });

  assert.equal(financials.grossSales, 49000);
  assert.equal(financials.currentCash, 20000);
});
