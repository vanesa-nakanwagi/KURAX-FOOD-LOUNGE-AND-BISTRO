import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/shisha_order_append_test';
process.env.JWT_SECRET = 'shisha-order-append-test-secret';
const [{ default: pool }, { default: shishaRoutes }, { createSessionToken }, { default: notificationService }] = await Promise.all([
  import('../db.js'),
  import('../routes/shishaRoutes.js'),
  import('../middleware/sessionTokens.js'),
  import('../helpers/notificationService.js'),
]);

const waiter = {
  id: 21,
  name: 'Shisha Waiter',
  email: 'waiter@kurax.test',
  role: 'SHISHA_WAITER',
};

function authToken() {
  return createSessionToken({ ...waiter, scope: 'shisha' });
}

async function withServer(handler) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-30';
    next();
  });
  app.use('/api/shisha', shishaRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await handler(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function mockOrderSubmission({ existingOrder = null } = {}) {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalSendToRoles = notificationService.sendToRoles;
  const originalSendToUser = notificationService.sendToUser;
  const calls = [];
  let order = existingOrder ? { ...existingOrder } : null;
  let nextOrderId = 90;
  let nextItemId = 101;

  pool.query = async (sql) => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...waiter }] };
    }
    if (sql.includes('FROM public.shisha_orders o') && sql.includes('JOIN public.shisha_staff w')) {
      return { rows: order ? [{ ...order, waiter_name: waiter.name, items: [] }] : [] };
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  };

  pool.connect = async () => ({
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM public.shisha_packages')) {
        return { rows: [{ id: 5, name: 'Mint', price: '5000' }] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT * FROM public.shisha_orders') && sql.includes('FOR UPDATE')) {
        const reusable = existingOrder
          && existingOrder.shisha_waiter_id === waiter.id
          && ['PENDING', 'ASSIGNED', 'PREPARING', 'READY'].includes(existingOrder.order_status)
          && existingOrder.payment_status === 'UNPAID'
          && Number(existingOrder.amount_paid) === 0
          && existingOrder.day_cleared !== true;
        return { rows: reusable ? [{ ...existingOrder }] : [] };
      }
      if (sql.includes('INSERT INTO public.shisha_orders')) {
        order = {
          id: nextOrderId,
          shisha_waiter_id: waiter.id,
          table_id: params[1],
          total_amount: params[2],
          outstanding_amount: params[2],
          notes: params[3],
          business_date: params[4],
          order_status: 'PENDING',
          payment_status: 'UNPAID',
          amount_paid: 0,
          assigned_chef_id: null,
          day_cleared: false,
        };
        return { rows: [{ ...order }] };
      }
      if (sql.includes('INSERT INTO public.shisha_order_items')) {
        return { rows: [{ id: nextItemId++ }] };
      }
      if (sql.includes('UPDATE public.shisha_orders') && sql.includes('SET total_amount=$1')) {
        order = {
          ...order,
          total_amount: params[0],
          outstanding_amount: params[1],
          notes: params[2],
        };
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO public.shisha_production_work')) return { rows: [] };
      if (sql.includes('UPDATE public.shisha_production_work')) {
        return { rows: params[2].map((itemId, index) => ({ id: itemId + index })) };
      }
      if (sql.includes('INSERT INTO public.shisha_production_events')) return { rows: [] };
      if (sql.includes('INSERT INTO public.shisha_order_status_history')) return { rows: [] };
      if (sql.includes('UPDATE public.shisha_orders SET order_status = $1')) {
        order = { ...order, order_status: params[0] };
        return { rows: [] };
      }
      throw new Error(`Unexpected client query: ${sql}`);
    },
    release() {},
  });
  notificationService.sendToRoles = async () => ({ sent: 1, failed: 0 });
  notificationService.sendToUser = async () => ({ sent: 1, failed: 0 });

  return {
    calls,
    restore() {
      pool.query = originalQuery;
      pool.connect = originalConnect;
      notificationService.sendToRoles = originalSendToRoles;
      notificationService.sendToUser = originalSendToUser;
    },
  };
}

async function submitOrder(url) {
  return fetch(`${url}/api/shisha/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      table_id: 'TEST 3',
      notes: 'Extra mint',
      items: [{ package_id: 5, quantity: 2 }],
    }),
  });
}

test('adds items to the same waiter table ticket while it is being prepared', async () => {
  const mock = mockOrderSubmission({
    existingOrder: {
      id: 44,
      shisha_waiter_id: waiter.id,
      table_id: 'test 3',
      total_amount: 12000,
      outstanding_amount: 12000,
      amount_paid: 0,
      payment_status: 'UNPAID',
      order_status: 'PREPARING',
      assigned_chef_id: 33,
      notes: 'Less ice',
      business_date: '2026-12-30',
      day_cleared: false,
    },
  });

  try {
    await withServer(async url => {
      const response = await submitOrder(url);
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.id, 44);
      assert.equal(result.reused_existing_order, true);
      assert.ok(mock.calls.some(call => call.sql.includes('LOWER(BTRIM(table_id))')));
      assert.equal(mock.calls.some(call => call.sql.includes('INSERT INTO public.shisha_orders')), false);
      assert.deepEqual(
        mock.calls.find(call => call.sql.includes('UPDATE public.shisha_production_work')).params,
        [33, 'Preparing', [101]]
      );
      assert.ok(mock.calls.some(call => (
        call.sql.includes("INSERT INTO public.shisha_order_status_history")
        && call.params[3] === 'ITEMS_ADDED'
      )));
    });
  } finally {
    mock.restore();
  }
});

test('reopens a ready-but-unserved Shisha order when new items are added', async () => {
  const mock = mockOrderSubmission({
    existingOrder: {
      id: 45,
      shisha_waiter_id: waiter.id,
      table_id: 'TEST 3',
      total_amount: 12000,
      outstanding_amount: 12000,
      amount_paid: 0,
      payment_status: 'UNPAID',
      order_status: 'READY',
      assigned_chef_id: null,
      notes: null,
      business_date: '2026-12-30',
      day_cleared: false,
    },
  });

  try {
    await withServer(async url => {
      const response = await submitOrder(url);
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.id, 45);
      assert.equal(result.order_status, 'PENDING');
      assert.equal(result.reused_existing_order, true);
      assert.equal(mock.calls.some(call => call.sql.includes('UPDATE public.shisha_production_work')), false);
    });
  } finally {
    mock.restore();
  }
});

test('creates a new Shisha ticket when the active order has a payment in progress', async () => {
  const mock = mockOrderSubmission({
    existingOrder: {
      id: 47,
      shisha_waiter_id: waiter.id,
      table_id: 'TEST 3',
      total_amount: 12000,
      outstanding_amount: 12000,
      amount_paid: 0,
      payment_status: 'PENDING',
      order_status: 'PREPARING',
      assigned_chef_id: 33,
      notes: null,
      business_date: '2026-12-30',
      day_cleared: false,
    },
  });

  try {
    await withServer(async url => {
      const response = await submitOrder(url);
      const result = await response.json();

      assert.equal(response.status, 201);
      assert.equal(result.id, 90);
      assert.equal(result.reused_existing_order, false);
      assert.ok(mock.calls.some(call => call.sql.includes('INSERT INTO public.shisha_orders')));
    });
  } finally {
    mock.restore();
  }
});

test('creates a new Shisha ticket after the previous table order was served', async () => {
  const mock = mockOrderSubmission({
    existingOrder: {
      id: 46,
      shisha_waiter_id: waiter.id,
      table_id: 'TEST 3',
      total_amount: 12000,
      outstanding_amount: 12000,
      amount_paid: 0,
      payment_status: 'UNPAID',
      order_status: 'SERVED',
      assigned_chef_id: null,
      notes: null,
      business_date: '2026-12-30',
      day_cleared: false,
    },
  });

  try {
    await withServer(async url => {
      const response = await submitOrder(url);
      const result = await response.json();

      assert.equal(response.status, 201);
      assert.equal(result.id, 90);
      assert.equal(result.reused_existing_order, false);
      assert.ok(mock.calls.some(call => call.sql.includes('INSERT INTO public.shisha_orders')));
    });
  } finally {
    mock.restore();
  }
});
