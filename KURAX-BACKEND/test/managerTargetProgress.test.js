import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/manager_target_progress_test';
const [{ default: pool }, { default: managerRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/managerRoutes.js'),
]);

test('daily target progress uses income statement gross sales and approved voids', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('AS voided_sales')) {
      return { rows: [{ voided_sales: '0', voided_cogs: '0' }] };
    }
    if (sql.includes("SELECT item->>'station' AS station")) {
      return {
        rows: [{
          station: 'Other',
          category: 'Other',
          amount: '200000',
          gross_amount: '295000',
          menu_discount_amount: '25000',
          special_discount_amount: '0',
          complimentary_waived_amount: '70000',
        }],
      };
    }
    if (sql.includes('FROM public.void_requests vr')) {
      return {
        rows: [{
          station: 'Other',
          category: 'Other',
          amount: '45000',
          gross_amount: '45000',
        }],
      };
    }
    if (sql.includes('FROM business_targets')) {
      return { rows: [{ revenue_goal: '30000000' }] };
    }
    return { rows: [{}] };
  };

  const app = express();
  app.use((req, _res, next) => {
    req.businessDate = '2026-12-31';
    next();
  });
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/target-progress?day=2026-12-31`
    );
    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.grossSales, 340000);
    assert.equal(data.totalDiscounts, 25000);
    assert.equal(data.complimentaryWaived, 70000);
    assert.equal(data.voidedSales, 45000);
    assert.equal(data.netSales, 200000);
    assert.equal(data.remaining, 29660000);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
