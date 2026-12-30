import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/discount_audit_void_test';
process.env.JWT_SECRET = 'discount-audit-void-test-secret';
const [{ default: pool }, { default: reportRoutes }, { createSessionToken }] = await Promise.all([
  import('../db.js'),
  import('../routes/reportRoutes.js'),
  import('../middleware/sessionTokens.js'),
]);
const originalQuery = pool.query;

test('discount audit reports the saved value of an approved single-unit void', async () => {
  const queries = [];
  pool.query = async (sql) => {
    queries.push(sql);
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [{ id: 8, name: 'Accountant', role: 'ACCOUNTANT', is_active: true }] };
    }
    if (sql.includes('AS gross_sales')) {
      return { rows: [{ gross_sales: '100000', menu_discounts: '0', special_discounts: '0' }] };
    }
    if (sql.includes('FROM public.special_bill_discount_audit')) return { rows: [] };
    if (sql.includes('AS sold_at')) return { rows: [] };
    if (sql.includes('AS void_amount')) {
      return {
        rows: [{
          id: 44,
          order_id: 501,
          item_name: 'Triple Sec · Unit 1',
          void_amount: '90000',
        }],
      };
    }
    throw new Error(`Unexpected report query: ${sql}`);
  };

  const app = express();
  app.use('/api/reports', reportRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const token = createSessionToken({
    id: 8,
    name: 'Accountant',
    role: 'ACCOUNTANT',
    scope: 'restaurant',
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/reports/discount-audit?startDate=2026-12-30&endDate=2026-12-30`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const result = await response.json();
    const voidQuery = queries.find(sql => sql.includes('AS void_amount'));

    assert.equal(response.status, 200);
    assert.equal(result.summary.approved_voids, 90000);
    assert.equal(result.approved_voids[0].void_amount, '90000');
    assert.match(voidQuery, /NULLIF\(vr\.original_price, 0\) \* COALESCE/);
    assert.match(voidQuery, /unit_states\.state->>'voidRequestId' = vr\.id::text/);
    assert.match(voidQuery, /REGEXP_REPLACE\(vr\.item_name/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
