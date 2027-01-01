import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/complimentary_report_test';
process.env.JWT_SECRET = 'complimentary-report-route-test-secret';
const [{ default: pool }, { default: reportRoutes }, { createSessionToken }] = await Promise.all([
  import('../db.js'),
  import('../routes/reportRoutes.js'),
  import('../middleware/sessionTokens.js'),
]);

const accountant = { id: 91, name: 'Report Accountant', role: 'ACCOUNTANT', is_active: true };

async function withServer(app, callback) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('complimentary item report returns the sender name and role for PDF exports', async () => {
  const queries = [];
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    queries.push(sql);
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [accountant] };
    }
    if (sql.includes('WITH complimentary_lines AS')) {
      return {
        rows: [{
          order_id: 12,
          order_reference: 'KX-12',
          item_name: 'Tea',
          sent_by: 'Waiter One',
          sent_by_role: 'WAITER',
          marked_by: 'Cashier One',
          marked_by_role: 'CASHIER',
          waived_amount: '5000',
          business_date: '2027-01-01',
        }],
      };
    }
    return { rows: [] };
  };

  try {
    const app = express();
    app.use('/api/reports', reportRoutes);
    const token = createSessionToken({ ...accountant, scope: 'restaurant' });

    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/reports/complimentary-items?startDate=2027-01-01&endDate=2027-01-01`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.rows[0].sent_by, 'Waiter One');
      assert.equal(result.rows[0].sent_by_role, 'WAITER');
      assert.equal(result.rows[0].marked_by, 'Cashier One');
      assert.equal(result.rows[0].marked_by_role, 'CASHIER');
    });
  } finally {
    pool.query = originalQuery;
  }

  const reportQuery = queries.find(sql => sql.includes('WITH complimentary_lines AS'));
  assert.ok(reportQuery);
  assert.match(reportQuery, /FROM public\.complimentary_correction_requests correction/);
  assert.match(reportQuery, /COALESCE\(marker\.role, 'Unknown'\) AS marked_by_role/);
});
