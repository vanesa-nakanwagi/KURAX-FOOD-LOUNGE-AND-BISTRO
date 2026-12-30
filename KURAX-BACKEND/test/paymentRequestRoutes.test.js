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
const cashier = { id: 90, name: 'Cashier One', role: 'CASHIER' };

function makeRequestHarness({
  queueStatus = 'Pending',
  ownerId = actor.id,
  hasCreditRecord = queueStatus === 'PendingManagerApproval',
  queueOverrides = {},
  orderItems,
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
    ...queueOverrides,
  };
  const order = {
    id: 1,
    staff_id: ownerId,
    staff_name: ownerId === actor.id ? actor.name : 'Another Waiter',
    items: orderItems || [{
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
      if (sql.includes('INSERT INTO public.orders')) {
        return { rows: [{ id: calls.length }] };
      }
      if (sql.includes('INSERT INTO cashier_queue')) {
        return { rows: [{ id: 56 }] };
      }
      if (sql.includes('INSERT INTO public.journal_entries')) {
        return { rows: [{ id: calls.length }] };
      }
      if (sql.includes('SELECT items FROM public.orders WHERE id = $1')) {
        return { rows: [{ items: order.items }] };
      }
      if (sql.includes('UPDATE public.orders SET items')) {
        order.items = JSON.parse(params[0]);
        return { rows: [] };
      }
      if (sql.includes('UPDATE public.cashier_queue')) {
        if (sql.includes("SET method = 'Credit', amount = $1")) {
          queue.method = 'Credit';
          queue.amount = params[0];
          queue.payment_details = JSON.parse(params[1]);
          queue.credit_name = params[2];
          queue.credit_phone = params[3];
          queue.status = 'PendingManagerApproval';
        } else if (sql.includes("SET status = 'Confirmed'")) {
          queue.status = 'Confirmed';
          queue.method = 'Split';
        } else {
          queue.method = params[0];
          queue.status = 'Pending';
        }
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
    if (sql.includes('SELECT staff_name FROM orders')) return { rows: [{ staff_name: order.staff_name }] };
    if (sql.includes('FROM public.orders') && sql.includes('ANY($1::int[])')) {
      return { rows: [{ id: order.id, items: order.items }] };
    }
    if (sql.includes('SELECT items FROM orders WHERE id = $1')
      || sql.includes('SELECT items FROM public.orders WHERE id = $1')) {
      return { rows: [{ items: order.items }] };
    }
    if (sql.includes('INSERT INTO public.orders')) return { rows: [{ id: 900 }] };
    if (sql.includes('UPDATE cashier_queue')) {
      queue.status = 'Confirmed';
      return { rows: [{ id: queue.id }] };
    }
    if (sql.includes('UPDATE orders SET items = $1')) {
      order.items = JSON.parse(params[0]);
      return { rows: [] };
    }
    if (sql.includes('FROM public.chart_of_accounts')) {
      return { rows: [{ code: params[0], name: `Account ${params[0]}` }] };
    }
    if (sql.includes('SELECT * FROM cashier_queue WHERE id = $1')) return { rows: [{ ...queue }] };
    if (sql.includes('FROM public.public_payment_requests p')) {
      return {
        rows: [{
          id: 8,
          public_order_ref: 'KX-0123456789',
          customer_name: 'Customer One',
          amount: '25000.00',
          public_reject_reason: 'Payment could not be verified',
        }],
      };
    }
    if (sql.includes('FROM public.cashier_queue cq')) return { rows: [{ ...queue }] };
    if (sql.includes('FROM public.credits c')) return { rows: [{ id: 8, owner_staff_id: actor.id }] };
    if (sql.includes('INSERT INTO cashier_queue')) return { rows: [{ id: 56 }] };
    return { rows: [] };
  };
  pool.connect = async () => client;

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-22';
    next();
  });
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

function makeCreditSettlementHarness() {
  const calls = [];
  const credit = {
    id: 8,
    amount: '10000.00',
    amount_paid: '2000.00',
    balance: '8000.00',
    status: 'PartiallySettled',
    order_id: null,
    cashier_queue_id: null,
  };
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM credits WHERE id = $1 FOR UPDATE')) return { rows: [{ ...credit }] };
      if (sql.includes('SELECT * FROM credit_settlements WHERE request_key = $1')) return { rows: [] };
      if (sql.includes('INSERT INTO credit_settlements')) {
        return {
          rows: [{
            id: 77,
            credit_id: params[0],
            amount_paid: params[1],
            method: params[2],
            settled_by_staff_id: params[6],
            request_key: params[7],
          }],
        };
      }
      if (sql.includes('INSERT INTO public.journal_entries')) return { rows: [{ id: 90, reference: 'JE-90' }] };
      return { rows: [] };
    },
    release() {},
  };
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  pool.query = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM public.chart_of_accounts')) {
      return { rows: [{ code: params[0], name: `Account ${params[0]}`, is_active: true }] };
    }
    return { rows: [] };
  };
  pool.connect = async () => client;
  return {
    calls,
    restore() {
      pool.query = originalQuery;
      pool.connect = originalConnect;
    },
  };
}

test('cashier can load rejected public requests for a validated reporting period', async () => {
  const { app, calls } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(
      `${url}/api/cashier-ops/rejected-public-requests?startDate=2026-12-01&endDate=2026-12-15`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.length, 1);
    assert.equal(result[0].public_order_ref, 'KX-0123456789');
    const reportQuery = calls.find((call) => call.sql.includes('FROM public.public_payment_requests p'));
    assert.deepEqual(reportQuery.params, ['2026-12-01', '2026-12-15']);
    assert.match(reportQuery.sql, /p\.status = 'Rejected'/);
    assert.match(reportQuery.sql, /p\.business_date/);
  });
});

test('cashier rejected public request report defaults to the active business date', async () => {
  const { app, calls } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/rejected-public-requests`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(response.status, 200);
    const reportQuery = calls.find((call) => call.sql.includes('FROM public.public_payment_requests p'));
    assert.deepEqual(reportQuery.params, ['2026-12-22', '2026-12-22']);
  });
});

test('cashier rejected public request report rejects invalid date ranges', async () => {
  const { app, calls } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(
      `${url}/api/cashier-ops/rejected-public-requests?startDate=2026-12-16&endDate=2026-12-01`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    assert.equal(response.status, 400);
    assert.equal(calls.some((call) => call.sql.includes('FROM public.public_payment_requests p')), false);
  });
});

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

test('staff can only load credit records owned by their authenticated account', async () => {
  const { app, calls } = makeRequestHarness();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const unauthorized = await fetch(`${url}/api/cashier-ops/my-credits`);
    assert.equal(unauthorized.status, 401);

    const response = await fetch(`${url}/api/cashier-ops/my-credits`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = await response.json();
    const query = calls.find(call => call.sql.includes('FROM public.credits c'));

    assert.equal(response.status, 200);
    assert.deepEqual(result, [{ id: 8, owner_staff_id: actor.id }]);
    assert.equal(query.params[0], actor.id);
    assert.match(query.sql, /COALESCE\(cq\.staff_id, o\.staff_id\) = \$1/);
  });
});

test('staff request method is ignored and split allocation must wait for cashier', async () => {
  const { app, calls } = makeRequestHarness();

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        table_name: 'TABLE 1',
        amount: 30000,
        method: 'Momo-MTN',
        credit_info: { name: 'Customer One', phone: '0700000000' },
      }),
    });
    const result = await response.json();
    const insert = calls.find(call => call.sql.includes('INSERT INTO cashier_queue'));

    assert.equal(response.status, 200);
    assert.equal(result.queue_id, 56);
    assert.match(insert.sql, /VALUES\s*\(\$1::jsonb, \$2, \$3, NULL,/);
    assert.equal(insert.params[3], 30000);

    const splitResponse = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        table_name: 'TABLE 1',
        amount: 30000,
        split_payments: [{ method: 'Cash', amount: 10000 }, { method: 'Momo-MTN', amount: 20000 }],
      }),
    });
    assert.equal(splitResponse.status, 400);
    assert.equal(calls.filter(call => call.sql.includes('INSERT INTO cashier_queue')).length, 1);
  });
});

test('zero-value cashier requests are allowed only for measured pours awaiting pricing', async () => {
  const { app, calls, order } = makeRequestHarness({
    orderItems: [{
      name: 'Wine',
      quantity: 1,
      serving_volume_ml: 50,
      drink_serving: { volume_ml: 50, unit_selling_price: 0 },
    }],
  });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_ids: [1],
        table_name: 'TABLE 1',
        amount: 0,
        is_item: true,
        item: {
          name: 'Wine',
          _orderId: 1,
          _orderItemIndex: 0,
          serving_volume_ml: 50,
          drink_serving: { volume_ml: 50, unit_selling_price: 0 },
        },
      }),
    });

    assert.equal(response.status, 200);
    assert.equal(calls.find(call => call.sql.includes('INSERT INTO cashier_queue')).params[3], 0);

    order.items = [{ name: 'Mojito', quantity: 1, price: 15000 }];
    const rejected = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_ids: [1],
        table_name: 'TABLE 1',
        amount: 0,
      }),
    });
    assert.equal(rejected.status, 409);
    assert.equal(calls.filter(call => call.sql.includes('INSERT INTO cashier_queue')).length, 1);
  });
});

test('sending one single-quantity item marks only that item as pending', async () => {
  const { app, calls, order } = makeRequestHarness({
    orderItems: [
      { name: 'Tea', quantity: 1, price: 5000 },
      { name: 'Cake', quantity: 1, price: 7000 },
    ],
  });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_ids: [1],
        table_name: 'TABLE 1',
        amount: 5000,
        is_item: true,
        item: { name: 'Tea', _orderId: 1, _orderItemIndex: 0 },
      }),
    });

    assert.equal(response.status, 200);
    assert.equal(order.items[0].paymentRequested, true);
    assert.equal(order.items[0].cashierQueueId, 56);
    assert.equal(order.items[1].paymentRequested, undefined);
    assert.equal(order.items[1].name, 'Cake');
    assert.ok(calls.some(call =>
      call.sql.includes('UPDATE public.orders SET items = $1::jsonb, sent_to_cashier = true')
    ));
  });
});

test('rejected split-credit item is sent to cashier for only its unpaid balance', async () => {
  const { app, calls, order } = makeRequestHarness({
    orderItems: [{
      name: 'Meal',
      quantity: 1,
      price: 15000,
      originalLineAmount: 15000,
      paidAmount: 10000,
      partial_amount_paid: 10000,
      partial_payment_method: 'Cash',
      creditRequested: true,
      creditRejected: true,
      payment_method: 'Credit',
    }],
  });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/send-to-cashier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_ids: [1],
        table_name: 'TABLE 1',
        amount: 15000,
        is_item: true,
        item: { name: 'Meal', _orderId: 1, _orderItemIndex: 0 },
      }),
    });

    assert.equal(response.status, 200);
    const queueInsert = calls.find(call => call.sql.includes('INSERT INTO cashier_queue'));
    assert.equal(queueInsert.params[3], 5000);
    assert.equal(order.items[0].paymentRequested, true);
    assert.equal(order.items[0].creditRequested, false);
    assert.equal(order.items[0].paidAmount, 10000);
    assert.equal(order.items[0].payment_method, null);
  });
});

test('staff cannot change payment methods', async () => {
  const { app, calls, queue, order } = makeRequestHarness();
  const token = createSessionToken({ ...actor, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'Cash' }),
    });
    const result = await response.json();

    assert.equal(response.status, 403);
    assert.notEqual(result.queue_id, 55);
    assert.equal(queue.method, 'Momo-MTN');
    assert.equal(order.items[0].unitStates[0].paymentRequested, true);
    assert.equal(calls.some(call => call.sql.includes('UPDATE public.cashier_queue')), false);
  });
});

test('cashier selects a method and updates the existing request in place', async () => {
  const { app, calls, queue, order } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/payment-requests/55/payment-method`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'Cash' }),
    });

    assert.equal(response.status, 200);
    assert.equal(queue.method, 'Cash');
    assert.equal(order.items[0].unitStates[0].paymentRequested, true);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.cashier_queue')), false);
    assert.equal(calls.some(call => call.sql.includes('UPDATE public.cashier_queue')), true);
  });
});

test('cashier confirmation rejects payment allocations that do not equal the amount due', async () => {
  const { app, calls } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/cashier-queue/55/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_lines: [
          { method: 'Cash', amount: 5000 },
          { method: 'Momo-MTN', amount: 9000, transaction_id: '1234' },
        ],
      }),
    });
    const result = await response.json();

    assert.equal(response.status, 400);
    assert.match(result.error, /must total/);
    assert.equal(calls.some(call => call.sql === 'BEGIN'), false);
  });
});

test('cashier confirms a 10000 single-item cash payment and saves its fiscal snapshot', async () => {
  const { app, calls, queue } = makeRequestHarness({
    queueOverrides: {
      order_ids: [1],
      label: 'Test drink',
      amount: 10000,
      method: 'Cash',
      is_item: true,
      item: {
        name: 'Test drink',
        menuItemId: 501,
        orderId: 1,
        orderItemIndex: 0,
      },
    },
    orderItems: [{
      name: 'Test drink',
      menu_item_id: 501,
      quantity: 1,
      price: 10000,
    }],
  });
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/cashier-queue/55/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_lines: [{ method: 'Cash', amount: 10000 }] }),
    });
    const result = await response.json();
    const insert = calls.find((call) => (
      call.sql.includes('INSERT INTO public.orders')
      && call.sql.includes('efris_fiscal_items')
    ));

    assert.equal(response.status, 200);
    assert.equal(result.amount, 10000);
    assert.equal(queue.status, 'Confirmed');
    assert.ok(insert);
    const snapshot = JSON.parse(insert.params[1]);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].name, 'Test drink');
    assert.equal(snapshot[0].payableAmount, 10000);
  });
});

test('cashier confirms one queued unit without including paid or other queued sibling units', async () => {
  const { app, calls, queue, order } = makeRequestHarness({
    queueOverrides: {
      label: 'Mojito · Unit 2',
      amount: 15000,
      method: 'Cash',
    },
  });
  queue.item._unitIndex = 1;
  order.items[0].unitStates[0] = { paid: true, paidAmount: 15000 };
  order.items[0].unitStates[1] = {
    paymentRequested: true,
    cashierQueueId: 55,
  };
  order.items[1] = {
    name: 'Another item',
    quantity: 1,
    price: 5000,
    _rowPaid: false,
  };
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/cashier-queue/55/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_lines: [{ method: 'Cash', amount: 15000 }] }),
    });
    const result = await response.json();
    const insert = calls.find((call) => (
      call.sql.includes('INSERT INTO public.orders')
      && call.sql.includes('efris_fiscal_items')
    ));

    assert.equal(response.status, 200);
    assert.equal(result.amount, 15000);
    assert.equal(queue.status, 'Confirmed');
    const snapshot = JSON.parse(insert.params[1]);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].name, 'Mojito');
    assert.equal(snapshot[0]._unitIndex, 1);
    assert.equal(snapshot[0].payableAmount, 15000);
  });
});

test('cashier confirms a 10000 multi-item cash payment and saves every paid line', async () => {
  const { app, calls, queue } = makeRequestHarness({
    queueOverrides: {
      order_ids: [],
      orderId: 1,
      label: 'Full Table',
      amount: 10000,
      method: 'Cash',
      is_item: false,
      item: null,
    },
    orderItems: [
      { name: 'Test snack', quantity: 1, price: 4000 },
      { name: 'Test juice', quantity: 1, price: 6000 },
    ],
  });
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/cashier-queue/55/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_lines: [{ method: 'Cash', amount: 10000 }] }),
    });
    const result = await response.json();
    const insert = calls.find((call) => (
      call.sql.includes('INSERT INTO public.orders')
      && call.sql.includes('efris_fiscal_items')
    ));

    assert.equal(response.status, 200);
    assert.equal(result.amount, 10000);
    assert.equal(queue.status, 'Confirmed');
    assert.ok(insert);
    const snapshot = JSON.parse(insert.params[1]);
    assert.deepEqual(snapshot.map((item) => item.name), ['Test snack', 'Test juice']);
    assert.equal(snapshot.reduce((total, item) => total + item.payableAmount, 0), 10000);
  });
});

test('cashier split confirmation returns the amount after committing payment', async () => {
  const { app, queue } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const response = await fetch(`${url}/api/cashier-ops/cashier-queue/55/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_lines: [
          { method: 'Momo-MTN', amount: 10000, transaction_id: '1234' },
          { method: 'Cash', amount: 5000 },
        ],
      }),
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(result.split, true);
    assert.equal(result.amount, 15000);
    assert.equal(queue.status, 'Confirmed');
  });
});

test('cashier selecting Credit stores the details and keeps one cashier queue row', async () => {
  const { app, calls, order } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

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
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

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

test('cashier records the paid portion and forwards only the credit balance', async () => {
  const { app, calls, queue, order } = makeRequestHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });

  await withServer(app, async (url) => {
    const requestUrl = `${url}/api/cashier-ops/cashier-queue/55/forward-credit`;
    const requestOptions = {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_lines: [
          { method: 'Cash', amount: 10000 },
          { method: 'Credit', amount: 5000 },
        ],
        credit_info: { name: 'Customer One', phone: '0700000000' },
      }),
    };
    const response = await fetch(requestUrl, requestOptions);
    const result = await response.json();
    const retryResponse = await fetch(requestUrl, requestOptions);
    const retryResult = await retryResponse.json();

    assert.equal(response.status, 200);
    assert.equal(result.paid_now, 10000);
    assert.equal(result.credit_amount, 5000);
    assert.equal(retryResponse.status, 200);
    assert.equal(retryResult.alreadyForwarded, true);
    assert.equal(queue.status, 'PendingManagerApproval');
    assert.equal(queue.amount, 5000);
    assert.equal(order.items[0].unitStates[0].paidAmount, 10000);
    assert.equal(order.items[0].unitStates[0].paid, false);
    assert.equal(order.items[0].unitStates[0].paymentRequested, false);
    assert.equal(order.items[0].unitStates[0].creditRequested, true);
    assert.equal(order.items[0].unitStates[0].cashierQueueId, 55);
    const paidOrderInsert = calls.find(call => call.sql.includes('INSERT INTO public.orders'));
    assert.ok(paidOrderInsert);
    assert.equal(paidOrderInsert.sql.includes('efris_payment_group_id'), true);
    assert.deepEqual(
      JSON.parse(paidOrderInsert.params[9]).map(item => item.payableAmount),
      [15000]
    );
    assert.deepEqual(
      JSON.parse(paidOrderInsert.params[10]).map(payment => [payment.method, payment.amount]),
      [['Cash', 10000], ['Credit', 5000]]
    );
    assert.deepEqual(result.new_order_ids, [calls.indexOf(paidOrderInsert) + 1]);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.credits')), true);
  });
});

test('legacy cashier credit settlements post receivable collections atomically and idempotently', async () => {
  const harness = makeCreditSettlementHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-22';
    next();
  });
  app.use('/api/cashier-ops', paymentRoutes);

  try {
    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/cashier-ops/credits/8/settle`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'settlement-request-0001',
        },
        body: JSON.stringify({ amount_paid: 3000, method: 'Cash' }),
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.fully_settled, false);
      assert.equal(result.remaining_balance, 5000);
      assert.equal(result.total_paid, 5000);
      assert.equal(harness.calls.some(call => call.sql === 'BEGIN'), true);
      assert.equal(harness.calls.some(call => call.sql === 'COMMIT'), true);
      assert.equal(harness.calls.some(call => call.sql === 'ROLLBACK'), false);
      const journalInsert = harness.calls.find(call => call.sql.includes('INSERT INTO public.journal_entries'));
      assert.equal(journalInsert.params[4], 'credit_settlement:77');
      const ledgerLines = harness.calls
        .filter(call => call.sql.includes('INSERT INTO public.general_ledger'))
        .map(call => call.params);
      assert.deepEqual(ledgerLines.map(line => [line[1], Number(line[3]), Number(line[4])]), [
        ['1001', 3000, 0],
        ['1101', 0, 3000],
      ]);
      const summaryUpdate = harness.calls.find(call => call.sql.includes('INSERT INTO daily_summary'));
      assert.deepEqual(summaryUpdate.params, ['2026-12-22', 3000]);
    });
  } finally {
    harness.restore();
  }
});

test('cashier credit settlements reject overpayments before posting a receipt', async () => {
  const harness = makeCreditSettlementHarness();
  const token = createSessionToken({ ...cashier, scope: 'restaurant' });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-22';
    next();
  });
  app.use('/api/cashier-ops', paymentRoutes);

  try {
    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/cashier-ops/credits/8/settle`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'settlement-request-0002',
        },
        body: JSON.stringify({ amount_paid: 8000.01, method: 'Cash' }),
      });
      const result = await response.json();

      assert.equal(response.status, 400);
      assert.match(result.error, /exceeds the outstanding credit balance/);
      assert.equal(harness.calls.some(call => call.sql.includes('INSERT INTO credit_settlements')), false);
      assert.equal(harness.calls.some(call => call.sql.includes('INSERT INTO public.journal_entries')), false);
      assert.equal(harness.calls.some(call => call.sql === 'ROLLBACK'), true);
    });
  } finally {
    harness.restore();
  }
});
