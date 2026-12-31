import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import express from 'express';
import { once } from 'node:events';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/shisha_payment_route_test';
process.env.JWT_SECRET = 'shisha-payment-route-test-secret';
const [{ default: pool }, { default: shishaRoutes }, { createSessionToken }, { default: notificationService }] = await Promise.all([
  import('../db.js'),
  import('../routes/shishaRoutes.js'),
  import('../middleware/sessionTokens.js'),
  import('../helpers/notificationService.js'),
]);

async function withServer(handler) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-23';
    next();
  });
  app.use('/api/shisha', shishaRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    await handler(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function authToken(role, id) {
  return createSessionToken({
    id,
    name: `Shisha ${role}`,
    email: `${role.toLowerCase()}@kurax.test`,
    role,
    scope: 'shisha',
  });
}

function mockAuth(actor) {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...actor }] };
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  };
  return () => { pool.query = originalQuery; };
}

test('Shisha HODs and mixers can claim items using their own PIN', async () => {
  for (const actor of [
    { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' },
    { id: 51, name: 'Shisha Mixer', email: 'mixer@kurax.test', role: 'SHISHA_CHEF' },
  ]) {
    const restoreAuth = mockAuth(actor);
    const authQuery = pool.query;
    const originalConnect = pool.connect;
    const poolCalls = [];
    const clientCalls = [];
    const pin = '4826';
    const pinSalt = `shisha-pin-test-salt-${actor.id}`;
    const work = { id: actor.id + 37, order_id: 7, status: 'Unclaimed', staff_id: null };
    const claimed = {
      ...work,
      status: 'Claimed',
      staff_id: actor.id,
      staff_name: actor.name,
    };
    pool.query = async (sql, params = []) => {
      poolCalls.push({ sql, params });
      if (sql.includes('SELECT locked_until > NOW() AS locked')) return { rows: [{ locked: false }] };
      if (sql.includes('WHERE id=$1 AND role=$2 AND is_active=true')) {
        return {
          rows: [{
            id: actor.id,
            name: actor.name,
            pin_salt: pinSalt,
            pin_hash: scryptSync(pin, pinSalt, 64).toString('hex'),
          }],
        };
      }
      if (sql.includes('DELETE FROM public.shisha_production_pin_attempts')) return { rows: [] };
      return authQuery(sql, params);
    };
    pool.connect = async () => ({
      async query(sql, params = []) {
        clientCalls.push({ sql, params });
        if (sql.includes('SELECT order_id FROM public.shisha_production_work')) {
          return { rows: [{ order_id: work.order_id }] };
        }
        if (sql.includes('SELECT * FROM public.shisha_production_work')) return { rows: [work] };
        if (sql.includes('UPDATE public.shisha_production_work')) return { rows: [claimed] };
        return { rows: [] };
      },
      release() {},
    });

    try {
      await withServer(async url => {
        const response = await fetch(`${url}/api/shisha/production/work/${work.id}/claim`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ pin }),
        });
        const result = await response.json();

        assert.equal(response.status, 200);
        assert.equal(result.claimant_id, actor.id);
        assert.equal(result.staff_id, actor.id);
        assert.equal(result.staff_name, actor.name);
        assert.ok(poolCalls.some(({ sql, params }) =>
          sql.includes('WHERE id=$1 AND role=$2') && params[0] === actor.id && params[1] === actor.role
        ));
        assert.ok(clientCalls.some(({ sql, params }) =>
          sql.includes('UPDATE public.shisha_production_work')
            && params[0] === actor.id
            && params[1] === actor.name
        ));
      });
    } finally {
      pool.connect = originalConnect;
      restoreAuth();
    }
  }
});

test('Shisha waiter cannot submit a payment method in a payment request', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  let connected = false;
  pool.connect = async () => {
    connected = true;
    throw new Error('Payment requests with a selected method must not reach the database.');
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/orders/7/payment-request`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ payment_method: 'CASH' }),
      });

      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /without choosing a method/i);
      assert.equal(connected, false);
    });
  } finally {
    pool.connect = originalConnect;
    restoreAuth();
  }
});

test('Shisha waiter cannot send a payment request without selecting an item unit', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  let connected = false;
  pool.connect = async () => {
    connected = true;
    throw new Error('A request without an item unit must not reach the database.');
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/orders/7/payment-request`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /select a valid Shisha item unit/i);
      assert.equal(connected, false);
    });
  } finally {
    pool.connect = originalConnect;
    restoreAuth();
  }
});

test('Shisha waiter can request a void for one selected item unit', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  const originalNotify = notificationService.sendToRoles;
  const calls = [];
  const notifications = [];
  pool.connect = async () => ({
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM public.shisha_orders WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ id: 7, shisha_waiter_id: actor.id, order_status: 'SERVED', outstanding_amount: 60000 }] };
      }
      if (sql.includes('SELECT * FROM public.shisha_order_items WHERE id=$1 AND order_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 25, order_id: 7, quantity: 2, unit_price: 25000, package_name: 'Monday Special' }] };
      }
      if (sql.includes('AS approved_quantity')) {
        return { rows: [{ approved_quantity: 0, pending_quantity: 0, order_pending_amount: 0 }] };
      }
      if (sql.includes('INSERT INTO public.shisha_void_requests')) {
        return { rows: [{ id: 31, order_id: 7, order_item_id: 25, order_item_unit: params[2], quantity: params[4], amount: params[6] }] };
      }
      return { rows: [] };
    },
    release() {},
  });
  notificationService.sendToRoles = async (...args) => {
    notifications.push(args);
    return { sent: 1, failed: 0 };
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/orders/7/void-requests`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ item_id: 25, unit_index: 2, quantity: 1, reason: 'One item was damaged' }),
      });
      const result = await response.json();
      const insert = calls.find(call => call.sql.includes('INSERT INTO public.shisha_void_requests'));

      assert.equal(response.status, 201);
      assert.equal(result.quantity, 1);
      assert.equal(result.amount, 25000);
      assert.equal(insert.params[2], 2);
      assert.equal(insert.params[4], 1);
      assert.equal(insert.params[6], 25000);
      assert.equal(result.notification_sent, true);
      assert.deepEqual(notifications, [[
        ['SHISHA_HOD'],
        {
          type: 'SHISHA_VOID_REQUEST',
          title: 'Shisha Void Request',
          body: 'Shisha Waiter requested a void for Monday Special (unit 2) on SH-0007.',
          department: 'Shisha',
          referenceId: 31,
          referenceType: 'SHISHA_VOID_REQUEST',
          link: '/shisha?tab=voids',
        },
        'shisha',
      ]]);
    });
  } finally {
    pool.connect = originalConnect;
    notificationService.sendToRoles = originalNotify;
    restoreAuth();
  }
});

test('Shisha waiter can request payment for one specific item unit', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  const originalNotify = notificationService.sendToRoles;
  const calls = [];
  pool.connect = async () => ({
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM public.shisha_orders WHERE id=$1 FOR UPDATE')) {
        return { rows: [{
          id: 7,
          shisha_waiter_id: actor.id,
          order_status: 'PAYMENT_PENDING',
          total_amount: 60000,
          amount_paid: 0,
          outstanding_amount: 60000,
        }] };
      }
      if (sql.includes('SELECT * FROM public.shisha_order_items WHERE id=$1 AND order_id=$2 FOR UPDATE')) {
        return { rows: [{ id: 25, order_id: 7, quantity: 2, unit_price: 25000, package_name: 'Monday Special' }] };
      }
      if (sql.includes('AS has_void_request')) {
        return { rows: [{ paid_amount: 0, has_void_request: false, has_active_payment_request: false }] };
      }
      if (sql.includes('SELECT id FROM public.shisha_payment_requests')) return { rows: [] };
      if (sql.includes('INSERT INTO public.shisha_payment_requests')) return { rows: [{ id: 18 }] };
      return { rows: [] };
    },
    release() {},
  });
  notificationService.sendToRoles = async () => ({ sent: 1, failed: 0 });

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/orders/7/payment-request`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ item_id: 25, unit_index: 2 }),
      });
      const result = await response.json();
      const insert = calls.find(call => call.sql.includes('INSERT INTO public.shisha_payment_requests'));

      assert.equal(response.status, 201);
      assert.equal(result.requested_amount, 25000);
      assert.equal(result.order_item_id, 25);
      assert.equal(result.order_item_unit, 2);
      assert.ok(insert.sql.includes('order_item_id, order_item_unit'));
      assert.equal(insert.params[2], 25000);
      assert.equal(insert.params[4], 25);
      assert.equal(insert.params[5], 2);
    });
  } finally {
    pool.connect = originalConnect;
    notificationService.sendToRoles = originalNotify;
    restoreAuth();
  }
});

test('Shisha HOD cannot confirm an item payment above that unit request', async () => {
  const actor = { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  let insertedPayment = false;
  pool.connect = async () => ({
    async query(sql) {
      if (sql.includes('SELECT * FROM public.shisha_payment_requests WHERE id=$1 FOR UPDATE')) {
        return { rows: [{
          id: 12,
          order_id: 7,
          order_item_id: 25,
          order_item_unit: 2,
          amount: 20000,
          status: 'PENDING',
          payment_method: 'PENDING',
          requested_by: 21,
        }] };
      }
      if (sql.includes('SELECT * FROM public.shisha_orders WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ id: 7, total_amount: 60000, amount_paid: 0, outstanding_amount: 60000 }] };
      }
      if (sql.includes('INSERT INTO public.shisha_payments')) insertedPayment = true;
      return { rows: [] };
    },
    release() {},
  });

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/payments/12/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ payment_lines: [{ method: 'CASH', amount: 30000 }] }),
      });

      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /cannot exceed the outstanding balance/i);
      assert.equal(insertedPayment, false);
    });
  } finally {
    pool.connect = originalConnect;
    restoreAuth();
  }
});

test('Shisha HOD can confirm a payment split across methods', async () => {
  const actor = { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  const calls = [];
  let paidTotal = 0;
  const paymentRequest = {
    id: 12,
    order_id: 7,
    requested_by: 21,
    payment_method: 'PENDING',
    amount: 50000,
    status: 'PENDING',
  };
  const order = {
    id: 7,
    order_status: 'SERVED',
    payment_status: 'PENDING',
    total_amount: 50000,
    amount_paid: 0,
    outstanding_amount: 50000,
  };
  pool.connect = async () => ({
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM public.shisha_payment_requests WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ ...paymentRequest }] };
      }
      if (sql.includes('SELECT * FROM public.shisha_orders WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ ...order }] };
      }
      if (sql.includes('INSERT INTO public.shisha_payments')) {
        paidTotal += Number(params[3]);
        return { rows: [{
          id: calls.length,
          order_id: params[0],
          payment_request_id: params[1],
          payment_method: params[2],
          amount: params[3],
          transaction_id: params[4],
        }] };
      }
      if (sql.includes('SELECT COALESCE(SUM(amount),0) AS total FROM public.shisha_payments')) {
        return { rows: [{ total: paidTotal }] };
      }
      return { rows: [] };
    },
    release() {},
  });

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/payments/12/confirm`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payment_lines: [
            { method: 'CASH', amount: 20000 },
            { method: 'MTN_MOBILE_MONEY', amount: 30000, transaction_id: '1234' },
          ],
        }),
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.payment_method, 'SPLIT');
      assert.equal(result.amount_received, 50000);
      assert.equal(result.amount_paid, 50000);
      assert.equal(result.outstanding_amount, 0);
      assert.deepEqual(
        calls.filter(call => call.sql.includes('INSERT INTO public.shisha_payments')).map(call => [call.params[2], Number(call.params[3])]),
        [['CASH', 20000], ['MTN_MOBILE_MONEY', 30000]]
      );
      assert.ok(calls.some(call => call.sql.includes("SET payment_method=$1, amount=$2, status='CONFIRMED'")));
    });
  } finally {
    pool.connect = originalConnect;
    restoreAuth();
  }
});

test('Shisha HOD can record a partial credit repayment split across methods', async () => {
  const actor = { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' };
  const restoreAuth = mockAuth(actor);
  const originalConnect = pool.connect;
  const calls = [];
  let orderPaid = 30000;
  let creditPaid = 0;
  const order = {
    id: 7,
    order_status: 'PARTIALLY_PAID',
    payment_status: 'PARTIALLY_PAID',
    total_amount: 50000,
    amount_paid: 30000,
    outstanding_amount: 20000,
  };
  const creditRequest = {
    id: 19,
    order_id: 7,
    payment_method: 'CREDIT',
    amount: 20000,
    status: 'OUTSTANDING',
  };
  pool.connect = async () => ({
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM public.shisha_orders WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ ...order }] };
      }
      if (sql.includes("payment_method='CREDIT' AND status='OUTSTANDING'")) {
        return { rows: [{ ...creditRequest }] };
      }
      if (sql.includes('SELECT COALESCE(SUM(amount),0) AS total FROM public.shisha_payments WHERE payment_request_id=$1')) {
        return { rows: [{ total: creditPaid }] };
      }
      if (sql.includes('INSERT INTO public.shisha_payments')) {
        orderPaid += Number(params[3]);
        creditPaid += Number(params[3]);
        return { rows: [{
          id: calls.length,
          order_id: params[0],
          payment_request_id: params[1],
          payment_method: params[2],
          amount: params[3],
          transaction_id: params[4],
        }] };
      }
      if (sql.includes('SELECT COALESCE(SUM(amount),0) AS total FROM public.shisha_payments WHERE order_id=$1')) {
        return { rows: [{ total: orderPaid }] };
      }
      return { rows: [] };
    },
    release() {},
  });

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/orders/7/payments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken(actor.role, actor.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payment_request_id: creditRequest.id,
          payment_lines: [
            { method: 'CASH', amount: 5000 },
            { method: 'CARD', amount: 3000 },
          ],
        }),
      });
      const result = await response.json();

      assert.equal(response.status, 201);
      assert.equal(result.amount_received, 8000);
      assert.equal(result.outstanding_amount, 12000);
      assert.equal(creditPaid, 8000);
      assert.ok(!calls.some(call => call.sql.includes("SET status='CONFIRMED'")));
    });
  } finally {
    pool.connect = originalConnect;
    restoreAuth();
  }
});

test('Shisha waiter performance is scoped to the waiter and active business date', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params = []) => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...actor }] };
    }
    if (sql.includes('WITH daily_orders AS')) {
      calls.push({ sql, params });
      return { rows: [{
        daily_order_count: '2',
        daily_sales: '80000',
        daily_outstanding: '10000',
        daily_collected: '70000',
        daily_credit_received: '5000',
        monthly_order_count: '7',
        monthly_sales: '250000',
        monthly_outstanding: '15000',
        monthly_collected: '235000',
        monthly_credit_received: '12000',
        outstanding_count: '1',
        outstanding_amount: '3000',
      }] };
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/performance`, {
        headers: { Authorization: `Bearer ${authToken(actor.role, actor.id)}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.deepEqual(calls[0].params, [actor.id, '2026-12-23', '2026-12-01']);
      assert.match(calls[0].sql, /shisha_waiter_id = \$1/);
      assert.match(calls[0].sql, /business_date BETWEEN \$3::date AND \$2::date/);
      assert.equal(result.business_date, '2026-12-23');
      assert.equal(result.daily.sales, 80000);
      assert.equal(result.daily.collected, 70000);
      assert.equal(result.monthly.sales, 250000);
      assert.equal(result.credit.outstanding_amount, 3000);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('Shisha performance endpoint denies HOD access', async () => {
  const actor = { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' };
  const originalQuery = pool.query;
  let performanceQueryCalled = false;
  pool.query = async sql => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...actor }] };
    }
    if (sql.includes('WITH daily_orders AS')) performanceQueryCalled = true;
    throw new Error(`Unexpected pool query: ${sql}`);
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/performance`, {
        headers: { Authorization: `Bearer ${authToken(actor.role, actor.id)}` },
      });
      assert.equal(response.status, 403);
      assert.equal(performanceQueryCalled, false);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('Shisha waiter credit summary returns their credit balances and settlement details', async () => {
  const actor = { id: 21, name: 'Shisha Waiter', email: 'waiter@kurax.test', role: 'SHISHA_WAITER' };
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params = []) => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...actor }] };
    }
    calls.push({ sql, params });
    return { rows: [{
      id: 18,
      order_id: 7,
      table_name: 'Table 5',
      client_name: 'Client One',
      business_date: '2026-12-23',
      amount: '5000',
      amount_paid: '2000',
      balance: '3000',
      status: 'PartiallySettled',
      settlements: [{ amount_paid: '2000', method: 'CASH', business_date: '2026-12-24' }],
    }] };
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/credit-summary`, {
        headers: { Authorization: `Bearer ${authToken(actor.role, actor.id)}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result[0].balance, '3000');
      assert.equal(result[0].settlements[0].method, 'CASH');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].params, [actor.id]);
      assert.match(calls[0].sql, /o\.shisha_waiter_id = \$1 AND r\.payment_method = 'CREDIT'/);
      assert.match(calls[0].sql, /jsonb_agg/);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('Shisha credit summary endpoint denies HOD access', async () => {
  const actor = { id: 50, name: 'Shisha HOD', email: 'hod@kurax.test', role: 'SHISHA_HOD' };
  const originalQuery = pool.query;
  let creditSummaryQueryCalled = false;
  pool.query = async sql => {
    if (sql.includes('SELECT id, name, email, role FROM public.shisha_staff WHERE id = $1 AND is_active = true')) {
      return { rows: [{ ...actor }] };
    }
    if (sql.includes('FROM public.shisha_payment_requests r')) creditSummaryQueryCalled = true;
    throw new Error(`Unexpected pool query: ${sql}`);
  };

  try {
    await withServer(async url => {
      const response = await fetch(`${url}/api/shisha/credit-summary`, {
        headers: { Authorization: `Bearer ${authToken(actor.role, actor.id)}` },
      });
      assert.equal(response.status, 403);
      assert.equal(creditSummaryQueryCalled, false);
    });
  } finally {
    pool.query = originalQuery;
  }
});
