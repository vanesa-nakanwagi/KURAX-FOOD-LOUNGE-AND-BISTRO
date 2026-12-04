import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/cashier_history_revenue_test';
const [{ default: pool }, { default: orderRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/orderRoutes.js'),
]);

test('cashier history includes mixed-credit rows with collected tenders', async () => {
  const queueRow = {
    id: 55,
    method: 'Credit',
    status: 'PendingManagerApproval',
    amount: 105000,
    payment_details: [
      { method: 'Cash', amount: 100000 },
      { method: 'Credit', amount: 105000 },
    ],
  };
  let capturedQuery = '';
  let capturedParams = [];
  pool.query = async (sql, params = []) => {
    capturedQuery = sql;
    capturedParams = params;
    return { rows: [queueRow] };
  };

  const app = express();
  app.use('/api/orders', orderRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/orders/cashier-history?date=2026-12-04`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [queueRow]);
    assert.deepEqual(capturedParams, ['2026-12-04']);
    assert.match(capturedQuery, /cq\.status IN \('PendingManagerApproval', 'Approved'\)/);
    assert.match(capturedQuery, /jsonb_array_elements\(CASE/);
    assert.match(capturedQuery, /payment_detail\.value->>'method'[\s\S]*<> 'CREDIT'/);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
