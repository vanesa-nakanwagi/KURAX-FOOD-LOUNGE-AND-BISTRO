import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/accountant_historical_summary_test';
const { default: pool } = await import('../db.js');
const originalQuery = pool.query;
pool.query = async () => ({ rows: [] });
const { default: accountantRoutes } = await import('../routes/accountantRoutes.js');
pool.query = originalQuery;

async function withServer(app, callback) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('historical summary transaction details are selected by business date', async () => {
  const calls = [];
  pool.query = async (sql) => {
    calls.push(sql);
    return { rows: [] };
  };

  try {
    const app = express();
    app.use((req, res, next) => {
      req.businessDate = '2026-12-21';
      next();
    });
    app.use('/api/accountant', accountantRoutes);

    await withServer(app, async (url) => {
      const response = await fetch(
        `${url}/api/accountant/accounting/historical-summary?startDate=2026-12-21&endDate=2026-12-21`,
      );
      assert.equal(response.status, 200);
    });
  } finally {
    pool.query = originalQuery;
  }

  const ordersQuery = calls.find(sql => sql.includes('FROM public.orders o') && sql.includes('AS transaction_at'));
  const creditsQuery = calls.find(sql => sql.includes('FROM public.credits'));
  const settlementsQuery = calls.find(sql => sql.includes('FROM public.credit_settlements cs'));
  const shishaOrdersQuery = calls.find(sql => sql.includes('FROM public.shisha_orders'));
  const shishaPaymentsQuery = calls.find(sql => sql.includes('FROM public.shisha_payments p'));

  assert.match(ordersQuery, /COALESCE\(o\.business_date/);
  assert.match(creditsQuery, /COALESCE\(business_date/);
  assert.match(settlementsQuery, /COALESCE\(cs\.business_date/);
  assert.match(shishaOrdersQuery, /business_date BETWEEN/);
  assert.match(shishaPaymentsQuery, /p\.business_date BETWEEN/);
});
