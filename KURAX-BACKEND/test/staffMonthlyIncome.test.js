import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/staff_monthly_income_test';
const [{ default: pool }, { default: summaryRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/summaryRoutes.js'),
]);

test('staff monthly income includes confirmed cashier queue payments', async () => {
  const calls = [];
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    calls.push(sql);
    if (sql.includes('FROM cashier_queue cq')) {
      return {
        rows: [{
          total: '42000',
          transaction_count: '2',
          cash_amount: '42000',
          card_amount: '0',
          mtn_amount: '0',
          airtel_amount: '0',
        }],
      };
    }
    if (sql.includes('FROM staff WHERE id = $1')) {
      return {
        rows: [{
          name: 'Test Waiter',
          role: 'WAITER',
          daily_order_target: 30,
          monthly_income_target: 1000000,
        }],
      };
    }
    if (sql.includes('FROM credit_settlements cs')) {
      return {
        rows: [{
          total: '0',
          settlement_count: '0',
          cash_amount: '0',
          card_amount: '0',
          mtn_amount: '0',
          airtel_amount: '0',
        }],
      };
    }
    throw new Error('Unexpected monthly income query.');
  };

  const app = express();
  app.use('/api/summaries', summaryRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/summaries/staff-monthly-income?staffId=17&month=2026-12`
    );
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.monthly_income, 42000);
    assert.equal(result.breakdown.from_cashier_queue.amount, 42000);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  const queueQuery = calls.find(sql => sql.includes('FROM cashier_queue cq'));
  assert.match(queueQuery, /cq\.status = 'Confirmed'/);
  assert.match(queueQuery, /cq\.staff_id = \$1/);
  assert.match(queueQuery, /cq\.business_date/);
});
