import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/order_staff_scope_test';
process.env.JWT_SECRET = 'order-staff-scope-test-secret';
const [{ default: pool }, { default: orderRoutes }, { createSessionToken }] = await Promise.all([
  import('../db.js'),
  import('../routes/orderRoutes.js'),
  import('../middleware/sessionTokens.js'),
]);

const actor = { id: 12, role: 'WAITER' };

function makeApp() {
  const queries = [];
  pool.query = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM public.staff')) return { rows: [{ ...actor, is_active: true }] };
    if (sql.includes('FROM orders o')) return { rows: [] };
    return { rows: [] };
  };
  const app = express();
  app.use('/api/orders', orderRoutes);
  return { app, queries };
}

async function withServer(app, callback) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('staff order queries require authentication and enforce the token staff ID', async () => {
  const { app, queries } = makeApp();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const unauthenticated = await fetch(`${url}/api/orders?staff_id=${actor.id}`);
    assert.equal(unauthenticated.status, 401);

    const anotherStaff = await fetch(`${url}/api/orders?staff_id=13`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(anotherStaff.status, 403);

    const ownOrders = await fetch(`${url}/api/orders?staff_id=${actor.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(ownOrders.status, 200);
    assert.deepEqual(await ownOrders.json(), []);
    assert.equal(queries.filter(query => query.sql.includes('FROM orders o')).length, 1);
  });
});
