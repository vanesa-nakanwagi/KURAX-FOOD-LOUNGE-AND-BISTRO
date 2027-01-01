import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/business_date_event_reports_test';
const [
  { default: pool },
  { createSessionToken },
  { default: accountantRoutes },
  { default: departmentRoutes },
  { default: inventoryRoutes },
  { default: orderRoutes },
  { default: productionRoutes },
  { default: shishaRoutes },
  { default: staffRoutes },
] =
  await Promise.all([
    import('../db.js'),
    import('../middleware/sessionTokens.js'),
    import('../routes/accountantRoutes.js'),
    import('../routes/departmentRoutes.js'),
    import('../routes/inventoryRoutes.js'),
    import('../routes/orderRoutes.js'),
    import('../routes/productionRoutes.js'),
    import('../routes/shishaRoutes.js'),
    import('../routes/staffRoutes.js'),
  ]);
const originalQuery = pool.query;

async function requestWithRoutes(path, calls) {
  pool.query = async (sql) => {
    calls.push(sql);
    if (sql.includes('SELECT id, name') && sql.includes('FROM public.staff')) {
      return { rows: [{ id: 1, name: 'Manager', role: 'MANAGER', is_active: true }] };
    }
    if (sql.includes('AS total_orders') && sql.includes('FROM public.orders o')) {
      return { rows: [{ total_orders: 0 }] };
    }
    if (sql.includes('LEFT JOIN public.shisha_production_work work')) {
      return { rows: [
        { mixer_id: 50, mixer_name: 'Shisha HOD', handler_role: 'SHISHA_HOD', total_orders: 1, total_sales: 40000, voided_total: 0 },
        { mixer_id: 51, mixer_name: 'Shisha Mixer', handler_role: 'SHISHA_CHEF', total_orders: 1, total_sales: 60000, voided_total: 5000 },
      ] };
    }
    if (sql.includes('AS voided_quantity')) {
      return { rows: [{ voided_total: 5000, voided_quantity: 1 }] };
    }
    if (sql.includes('FROM public.shisha_orders') && sql.includes('AS total_orders')) {
      return { rows: [{ total_orders: 0, total_sales: 0, amount_collected: 0, outstanding_balance: 0 }] };
    }
    return { rows: [] };
  };

  const app = express();
  app.use((req, _res, next) => {
    req.businessDate = '2026-12-21';
    next();
  });
  app.use('/api/accountant', accountantRoutes);
  app.use('/api/departments', departmentRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/production', productionRoutes);
  app.use('/api/shisha', shishaRoutes);
  app.use('/api/staff', staffRoutes);
  const token = createSessionToken({ id: 1, name: 'Manager', role: 'MANAGER', scope: 'restaurant' });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    pool.query = originalQuery;
  }
}

test('department void and production performance reports retain source business dates', async () => {
  const departmentCalls = [];
  const departmentResponse = await requestWithRoutes(
    '/api/departments/kitchen/reports?from=2026-12-21&to=2026-12-21',
    departmentCalls,
  );
  assert.equal(departmentResponse.status, 200);
  assert.ok(departmentCalls.some(sql => sql.includes('report_order.business_date')));
  assert.ok(departmentCalls.some(sql => sql.includes('source_order.business_date')));
  const departmentVoidQuery = departmentCalls.find(sql => (
    sql.includes('FROM public.void_requests vr')
    && sql.includes("ticket_items.item->>'voidRequestId'")
  ));
  assert.ok(departmentVoidQuery);
  assert.match(departmentVoidQuery, /ticket_items\.item->>'voidRequestId'/);
  assert.match(departmentVoidQuery, /unit_state\.value->>'voidRequestId'/);
  assert.doesNotMatch(departmentVoidQuery, /COALESCE\(ticket_items\.item->>'station'/);

  const productionVoidQuery = departmentCalls.find(sql => (
    sql.includes('FROM public.void_requests vr') && sql.includes('approved_voids')
  ));
  assert.ok(productionVoidQuery);
  assert.match(productionVoidQuery, /approved_voids\.voided_total/);
  assert.match(productionVoidQuery, /work\.item_index/);
  assert.match(productionVoidQuery, /unit_state\.value->>'voidRequestId'/);

  const productionCalls = [];
  const productionResponse = await requestWithRoutes(
    '/api/production/history?from=2026-12-21&to=2026-12-21',
    productionCalls,
  );
  assert.equal(productionResponse.status, 200);
  assert.ok(productionCalls.some(sql => sql.includes('source_order.business_date')));
});

test('department sales reports use station ticket business dates for order totals', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/departments/kitchen/reports?from=2026-12-31&to=2026-12-31',
    calls,
  );
  assert.equal(response.status, 200);

  const orderSalesQuery = calls.find(sql => sql.includes('COUNT(DISTINCT o.id)') && sql.includes('FROM public.orders o'));
  assert.ok(orderSalesQuery);
  assert.match(orderSalesQuery, /COUNT\(DISTINCT o\.id\)::int AS total_orders/);
  assert.match(orderSalesQuery, /FROM public\.kitchen_tickets report_ticket/);
  assert.match(orderSalesQuery, /report_ticket\.ticket_date BETWEEN \$1::date AND \$2::date/);
  assert.doesNotMatch(orderSalesQuery, /COALESCE\(o\.business_date/);

  const completedOrdersQuery = calls.find(sql => sql.includes('AS completed_orders') && sql.includes('FROM public.kitchen_tickets'));
  assert.ok(completedOrdersQuery);
  assert.match(completedOrdersQuery, /t\.ticket_date BETWEEN \$1::date AND \$2::date/);
});

test('department complimentary collections exclude payments made before complimentary approval', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/departments/kitchen/reports?from=2026-12-21&to=2026-12-21',
    calls,
  );
  assert.equal(response.status, 200);

  const summaryQuery = calls.find(sql => sql.includes('AS complimentary_collected_amount'));
  assert.ok(summaryQuery);
  assert.match(summaryQuery, /complimentaryPaidAmount/);
  assert.doesNotMatch(summaryQuery, /WHEN source_item\.item->>'_rowPaid'='true' THEN/);
  assert.doesNotMatch(summaryQuery, /SELECT SUM\(credit\.amount_paid\)/);
});

test('Shisha production history filters by its order business date', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/shisha/production/history?from=2026-12-21&to=2026-12-21',
    calls,
  );
  assert.equal(response.status, 200);
  assert.ok(calls.some(sql => sql.includes('order_row.business_date')));
});

test('Shisha sales report includes item claims by HODs and mixers', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/shisha/reports?from=2026-12-21&to=2026-12-21',
    calls,
  );
  const result = await response.json();
  const handlerQuery = calls.find(sql => sql.includes('LEFT JOIN public.shisha_production_work work'));
  const summaryQuery = calls.find(sql => sql.includes('COUNT(*)::int AS total_orders'));
  const waiterQuery = calls.find(sql => sql.includes('AS waiter_id') && sql.includes('AS total_sales'));

  assert.equal(response.status, 200);
  assert.ok(handlerQuery);
  assert.ok(summaryQuery);
  assert.ok(waiterQuery);
  assert.match(summaryQuery, /FROM public\.shisha_orders o/);
  assert.match(summaryQuery, /SUM\(LEAST\(o\.total_amount/);
  assert.match(summaryQuery, /r\.payment_method='CREDIT' AND r\.status='OUTSTANDING'/);
  assert.doesNotMatch(summaryQuery, /SUM\(total_amount\)/);
  assert.match(waiterQuery, /SUM\(LEAST\(o\.total_amount/);
  assert.match(handlerQuery, /COALESCE\(work\.staff_id, o\.assigned_chef_id\)/);
  assert.match(handlerQuery, /c\.role AS handler_role/);
  assert.deepEqual(
    result.by_mixer.map(row => [row.mixer_name, row.handler_role]).sort((a, b) => a[0].localeCompare(b[0])),
    [['Shisha HOD', 'SHISHA_HOD'], ['Shisha Mixer', 'SHISHA_CHEF']]
  );
});

test('consolidated department Shisha metrics filter by business date', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/departments/reports/consolidated?from=2026-12-21&to=2026-12-21',
    calls,
  );
  assert.equal(response.status, 200);
  assert.ok(calls.some(sql => sql.includes('FROM public.shisha_orders') && sql.includes('business_date BETWEEN')));
  assert.ok(calls.some(sql => sql.includes('LEFT JOIN public.shisha_orders o') && sql.includes('o.business_date BETWEEN')));
});

test('inventory COGS sales use the order business date', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/inventory/reports/cogs?startDate=2026-12-21&endDate=2026-12-21',
    calls,
  );
  assert.equal(response.status, 200);
  const salesQuery = calls.find(sql => sql.includes('FROM public.orders o') && sql.includes('approved_credit'));
  assert.ok(salesQuery);
  assert.match(salesQuery, /COALESCE\(o\.business_date/);
  assert.doesNotMatch(salesQuery, /approved_credit\.approved_at.*AT TIME ZONE 'Africa\/Kampala'\)::date BETWEEN/s);
  assert.doesNotMatch(salesQuery, /item->>'paid_at'.*AT TIME ZONE 'Africa\/Kampala'\)::date BETWEEN/s);
});

test('accounting settlement and receivables filters prefer business dates', async () => {
  const dailyCalls = [];
  const dailyResponse = await requestWithRoutes('/api/accountant/director/daily-summary', dailyCalls);
  assert.equal(dailyResponse.status, 200);
  assert.ok(dailyCalls.some(sql => sql.includes('cs.business_date') && sql.includes('total_settled')));

  const receivableCalls = [];
  const receivableResponse = await requestWithRoutes(
    '/api/accountant/accounting/accounts-receivable?startDate=2026-12-21&endDate=2026-12-21',
    receivableCalls,
  );
  assert.equal(receivableResponse.status, 200);
  assert.ok(receivableCalls.some(sql => sql.includes('COALESCE(c.business_date')));

  const payableCalls = [];
  const payableResponse = await requestWithRoutes(
    '/api/accountant/accounting/accounts-payable?startDate=2026-12-21&endDate=2026-12-21',
    payableCalls,
  );
  assert.equal(payableResponse.status, 200);
  assert.ok(payableCalls.some(sql => sql.includes('COALESCE(c.business_date') && sql.includes('pr.business_date')));
});

test('void history uses the active business date', async () => {
  const calls = [];
  const response = await requestWithRoutes('/api/orders/void-requests/history', calls);
  assert.equal(response.status, 200);
  const historyQuery = calls.find(sql => sql.includes('FROM void_requests vr') && sql.includes('vr.status IN'));
  assert.match(historyQuery, /o\.business_date/);
  assert.doesNotMatch(historyQuery, /CURRENT_DATE/);
});

test('staff performance reports use order business dates and active-month defaults', async () => {
  const calls = [];
  const response = await requestWithRoutes(
    '/api/staff/performance-summary?period=daily&date=2026-12-21',
    calls,
  );
  assert.equal(response.status, 200);
  const performanceQuery = calls.find(sql => sql.includes('FROM staff s') && sql.includes('total_revenue'));
  assert.ok(performanceQuery);
  assert.match(performanceQuery, /o\.business_date/);
  assert.doesNotMatch(performanceQuery, /DATE\(o\.timestamp\)/);
});
