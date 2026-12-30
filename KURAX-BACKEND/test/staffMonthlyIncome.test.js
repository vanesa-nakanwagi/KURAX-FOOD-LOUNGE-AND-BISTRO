import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/staff_monthly_income_test';
const [{ default: pool }, { default: summaryRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/summaryRoutes.js'),
]);

test('staff monthly income includes payments matched by staff ID or requester name for all dashboards', async () => {
  const calls = [];
  const originalQuery = pool.query;
  const staffMembers = new Map([
    ['17', { name: 'Test Waiter', role: 'WAITER' }],
    ['18', { name: 'Test Manager', role: 'MANAGER' }],
    ['19', { name: 'Test Supervisor', role: 'SUPERVISOR' }],
  ]);
  pool.query = async (sql, values) => {
    calls.push({ sql, values });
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
      const member = staffMembers.get(String(values[0]));
      return {
        rows: member ? [{
          ...member,
          daily_order_target: 30,
          monthly_income_target: 1000000,
        }] : [],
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
    for (const [staffId, staff] of staffMembers) {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/summaries/staff-monthly-income?staffId=${staffId}&month=2026-12`
      );
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.role, staff.role);
      assert.equal(result.monthly_income, 42000);
      assert.equal(result.breakdown.from_cashier_queue.amount, 42000);
    }
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  const queueCalls = calls.filter(call => call.sql.includes('FROM cashier_queue cq'));
  assert.equal(queueCalls.length, 3);
  queueCalls.forEach((call, index) => {
    assert.match(call.sql, /cq\.status = 'Confirmed'/);
    assert.match(call.sql, /cq\.staff_id = \$1/);
    assert.match(call.sql, /cq\.requested_by/);
    assert.match(call.sql, /cq\.business_date/);
    assert.equal(call.values[2], [...staffMembers.values()][index].name);
  });
});
