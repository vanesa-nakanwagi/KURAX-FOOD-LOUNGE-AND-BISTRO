import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/payment_request_test';
process.env.JWT_SECRET = 'payment-request-route-test-secret';
const [{ default: pool }, { default: paymentRoutes }, { createSessionToken }, { default: notificationService }] = await Promise.all([
  import('../db.js'),
  import('../routes/sendToCashierRoutes.js'),
  import('../middleware/sessionTokens.js'),
  import('../helpers/notificationService.js'),
]);
notificationService.sendToRoles = async () => ({ sent: 1, failed: 0 });

const actor = { id: 12, name: 'Waiter One', role: 'WAITER' };

function makeRequestHarness({
  queueStatus = 'Pending',
  ownerId = actor.id,
  hasCreditRecord = queueStatus === 'PendingManagerApproval',
} = {}) {
  const queue = {
    id: 55,
    status: queueStatus,
    order_ids: [1],
    table_name: 'TABLE 1',
    label: 'Mojito · Unit 1',
    amount: 15000,
    method: queueStatus === 'PendingManagerApproval' ? 'Credit' : 'Momo-MTN',
    is_item: true,
    item: {
      name: 'Mojito',
      _orderId: 1,
      _orderItemIndex: 0,
      _unitIndex: 0,
    },
    requested_by: actor.name,
    public_order_ref: null,
  };
  const order = {
    id: 1,
    staff_id: ownerId,
    staff_name: ownerId === actor.id ? actor.name : 'Another Waiter',
    items: [{
      name: 'Mojito',
      quantity: 2,
      price: 15000,
      unitStates: [
        {
          paymentRequested: queue.method !== 'Credit',
          creditRequested: queue.method === 'Credit',
          cashierQueueId: 55,
        },
        {},
      ],
    }],
  };
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'SELECT * FROM public.cashier_queue WHERE id = $1 FOR UPDATE') {
        return { rows: [{ ...queue }] };
      }
      if (sql.includes('FROM public.orders') && sql.includes('FOR UPDATE')) {
        return { rows: [{ ...order }] };
      }
      if (sql.includes('UPDATE public.orders SET items')) {
        order.items = JSON.parse(params[0]);
        return { rows: [] };
      }
      if (sql.includes('UPDATE public.cashier_queue')) {
        queue.method = params[0];
        queue.status = 'Pending';
        return { rows: [{ id: queue.id, method: queue.method, amount: queue.amount, status: queue.status }] };
      }
      if (sql.includes('SELECT id FROM public.credits')) return { rows: hasCreditRecord ? [{ id: 8 }] : [] };
      return { rows: [] };
    },
    release() {},
  };

  pool.query = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [{ ...actor, is_active: true }] };
    }
    if (sql.includes('FROM public.cashier_queue cq')) return { rows: [{ ...queue }] };
    return { rows: [] };
  };
  pool.connect = async () => client;

  const app = express();
  app.use(express.json());
  app.use('/api/cashier-ops', paymentRoutes);
  return { app, calls, queue, order };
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

test('authenticated staff can load their active cashier requests', async () => {
  const { app } = makeRequestHarness();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/my-payment-requests`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.length, 1);
    assert.equal(result[0].id, 55);
  });
});

test('staff updates the existing cashier queue request and item unit in place', async () => {
  const { app, calls, queue, order } = makeRequestHarness();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'Cash' }),
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.queue_id, 55);
    assert.equal(queue.method, 'Cash');
    assert.equal(order.items[0].unitStates[0].paymentRequested, true);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.cashier_queue')), false);
    assert.equal(calls.some(call => call.sql.includes('UPDATE public.cashier_queue')), true);
  });
});

test('staff cannot edit a pending request belonging to another staff member', async () => {
  const { app, calls } = makeRequestHarness({ ownerId: 99 });
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'Cash' }),
    });
    assert.equal(response.status, 403);
    assert.equal(calls.some(call => call.sql.includes('UPDATE public.cashier_queue')), false);
  });
});

test('switching a pending request to Credit keeps one cashier queue row', async () => {
  const { app, calls, order } = makeRequestHarness();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'Credit',
        credit_info: { name: 'Customer One', phone: '0700000000' },
      }),
    });

    assert.equal(response.status, 200);
    assert.equal(order.items[0].unitStates[0].creditRequested, true);
    assert.equal(order.items[0].unitStates[0].paymentRequested, false);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.credits')), true);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.cashier_queue')), false);
  });
});

test('a credit request awaiting manager review can be updated and returned to cashier', async () => {
  const { app, calls, queue, order } = makeRequestHarness({ queueStatus: 'PendingManagerApproval' });
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'Cash' }),
    });

    assert.equal(response.status, 200);
    assert.equal(queue.status, 'Pending');
    assert.equal(order.items[0].unitStates[0].creditRequested, false);
    assert.equal(order.items[0].unitStates[0].paymentRequested, true);
    assert.equal(calls.some(call => call.sql.includes("SET status = 'Cancelled'")), true);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.cashier_queue')), false);
  });
});
