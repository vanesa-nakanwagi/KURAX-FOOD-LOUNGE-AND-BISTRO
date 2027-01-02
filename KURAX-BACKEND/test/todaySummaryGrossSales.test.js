import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/today_summary_gross_sales_test';
const [{ default: pool }, { default: summaryRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/summaryRoutes.js'),
]);

test('today summary sources gross sales from the income statement', async () => {
  const originalQuery = pool.query;
  let departmentSummaryCount = 0;
  pool.query = async (sql) => {
    if (sql.includes('COUNT(DISTINCT o.id)::int AS total_orders')) {
      departmentSummaryCount += 1;
      return { rows: [{ total_sales: '75000', payable_amount: '50000' }] };
    }
    if (sql.includes('SUM(main_items.gross_total)')) {
      return {
        rows: [{
          gross_sales: '111000',
          net_sales: '50000',
          collected_sales: '90000',
          payable_sales: '100000',
          cash: '90000',
          card: '0',
          mtn: '0',
          airtel: '0',
          total_discounts: '10000',
          order_count: '1',
        }],
      };
    }
    if (sql.includes('AS complimentary_paid')) {
      return { rows: [{ complimentary_paid: '0', complimentary_waived: '0' }] };
    }
    if (sql.includes('AS voided_sales')) {
      return { rows: [{ voided_sales: '45000', voided_cogs: '0' }] };
    }
    if (sql.includes('AS cash_sales')) {
      return { rows: [{ cash_sales: '0', petty_expenses: '0' }] };
    }
    if (sql.includes('FROM public.void_requests vr')) {
      return {
        rows: [{ station: 'Kitchen', category: 'Food', amount: '45000', gross_amount: '45000' }],
      };
    }
    if (sql.includes('FROM public.orders o') && sql.includes('AS amount')) return { rows: [] };
    if (sql.includes('SELECT * FROM daily_summary')) return { rows: [{ day_closed: false }] };
    return { rows: [{}] };
  };

  const app = express();
  app.use((req, res, next) => {
    req.businessDate = '2026-12-31';
    req.businessDateMode = 'HISTORICAL';
    next();
  });
  app.use('/api/summaries', summaryRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/summaries/today`);
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(departmentSummaryCount, 3);
    assert.equal(result.gross_sales, 270000);
    assert.equal(result.total_voided_amount, 45000);
    assert.equal(
      result.net_sales,
      result.gross_sales
        - result.total_discounts
        - result.complimentary_waived
        - result.total_voided_amount
    );
    assert.equal(result.net_sales_after_complimentary, result.net_sales);
    assert.notEqual(result.net_sales, 50000);
    assert.notEqual(result.total_discounts, 10000);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
