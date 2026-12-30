import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/credit_rejection_test';
const [{ default: pool }, { default: managerRoutes }, { default: notificationService }] = await Promise.all([
  import('../db.js'),
  import('../routes/managerRoutes.js'),
  import('../helpers/notificationService.js'),
]);

test('manager rejection preserves a cashier payment and leaves the remaining item balance due', async () => {
  const queue = {
    id: 55,
    status: 'PendingManagerApproval',
    method: 'Credit',
    order_ids: [1],
    is_item: false,
    staff_id: 12,
    requested_by: 'Waiter One',
    table_name: 'TABLE 1',
    credit_name: 'Customer One',
  };
  const credit = {
    id: 8,
    cashier_queue_id: 55,
    status: 'PendingManagerApproval',
    client_name: 'Customer One',
    table_name: 'TABLE 1',
    amount: 5000,
  };
  const order = {
    id: 1,
    staff_id: 12,
    status: 'Preparing',
    items: [{
      name: 'Meal',
      quantity: 1,
      price: 15000,
      paidAmount: 10000,
      partial_amount_paid: 10000,
      partial_payment_method: 'Cash',
      is_partially_paid: true,
      creditRequested: true,
      payment_method: 'Credit',
      cashierQueueId: 55,
    }],
  };
  const client = {
    async query(sql, params = []) {
      if (sql.includes('FROM public.cashier_queue') && sql.includes('FOR UPDATE')) {
        return { rows: [{ ...queue }] };
      }
      if (sql.includes('FROM public.credits') && sql.includes('FOR UPDATE')) {
        return { rows: [{ ...credit }] };
      }
      if (sql.includes('FROM public.orders') && sql.includes('FOR UPDATE')) {
        return { rows: [{ ...order }] };
      }
      if (sql.includes('UPDATE public.cashier_queue')) {
        queue.status = 'Rejected';
        return { rows: [] };
      }
      if (sql.includes('UPDATE public.credits')) {
        credit.status = 'Rejected';
        return { rows: [] };
      }
      if (sql.includes('UPDATE public.orders SET items')) {
        order.items = JSON.parse(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const originalConnect = pool.connect;
  const originalSendToUser = notificationService.sendToUser;
  const originalSendToRoles = notificationService.sendToRoles;
  pool.connect = async () => client;
  notificationService.sendToUser = async () => ({ sent: 1, failed: 0 });
  notificationService.sendToRoles = async () => ({ sent: 1, failed: 0 });

  try {
    const app = express();
    app.use(express.json());
    app.use('/api/manager', managerRoutes);
    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/manager/credits/55/reject`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rejected_by: 'Manager One', reason: 'Not approved' }),
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.success, true);
      assert.equal(queue.status, 'Rejected');
      assert.equal(credit.status, 'Rejected');
      assert.equal(order.items[0].creditRejected, true);
      assert.equal(order.items[0].creditRequested, false);
      assert.equal(order.items[0].payment_method, null);
      assert.equal(order.items[0].paidAmount, 10000);
      assert.equal(order.items[0].partial_amount_paid, 10000);
      assert.equal(order.items[0].price - order.items[0].paidAmount, 5000);
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    pool.connect = originalConnect;
    notificationService.sendToUser = originalSendToUser;
    notificationService.sendToRoles = originalSendToRoles;
  }
});
