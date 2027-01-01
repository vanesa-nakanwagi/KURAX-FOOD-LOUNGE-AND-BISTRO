import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { inflateSync } from 'node:zlib';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/manager_report_pdf_test';
const [{ default: pool, ensureDatabaseSchema }, { default: managerRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/managerRoutes.js'),
]);

function extractPdfText(pdf) {
  const source = pdf.toString('latin1');
  const streams = [];
  const streamPattern = /stream\r?\n/g;
  let match;

  while ((match = streamPattern.exec(source))) {
    const end = source.indexOf('\nendstream', streamPattern.lastIndex);
    if (end < 0) break;
    const stream = Buffer.from(source.slice(streamPattern.lastIndex, end), 'latin1');
    try {
      streams.push(inflateSync(stream).toString('latin1'));
    } catch {
      // Ignore non-deflated PDF streams such as metadata.
    }
    streamPattern.lastIndex = end + '\nendstream'.length;
  }

  return streams.flatMap(stream => Array.from(
    stream.matchAll(/<([0-9a-f]+)>/gi),
    ([, hex]) => Buffer.from(hex, 'hex').toString('latin1')
  )).join('\n');
}

test('database startup creates and migrates void-request price and quantity columns', async () => {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (sql) => {
    statements.push(sql);
    return { rows: [] };
  };

  try {
    await ensureDatabaseSchema();
    const createTable = statements.find(sql => sql.includes('CREATE TABLE IF NOT EXISTS public.void_requests'));
    const migrateColumns = statements.find(sql => sql.includes('ALTER TABLE IF EXISTS public.void_requests'));

    assert.match(createTable, /original_price NUMERIC\(12,2\)/);
    assert.match(createTable, /original_quantity NUMERIC\(12,3\)/);
    assert.match(migrateColumns, /ADD COLUMN IF NOT EXISTS original_price NUMERIC\(12,2\)/);
    assert.match(migrateColumns, /ADD COLUMN IF NOT EXISTS original_quantity NUMERIC\(12,3\)/);
  } finally {
    pool.query = originalQuery;
  }
});

test('weekly manager report PDF exports without querying nonexistent credit requester fields', async () => {
  const originalQuery = pool.query;
  let settlementQuery = '';
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('AS source_id')) {
      return { rows: [] };
    }
    if (sql.includes('FROM credit_settlements cs')) {
      settlementQuery = sql;
      return { rows: [] };
    }
    if (sql.includes('COUNT(*) AS total_transactions')) {
      return {
        rows: [{
          total_transactions: '0',
          total_revenue: '0',
          total_cash: '0',
          total_mtn: '0',
          total_airtel: '0',
          total_card: '0',
        }],
      };
    }
    if (sql.includes('FROM credits c') && sql.includes('partially_paid')) {
      return {
        rows: [{
          total_settled: '0',
          settled_count: '0',
          total_approved: '0',
          approved_count: '0',
          total_pending: '0',
          pending_count: '0',
          total_rejected: '0',
          rejected_count: '0',
          partially_outstanding: '0',
          partially_count: '0',
          partially_paid: '0',
        }],
      };
    }
    if (sql.includes('FROM petty_cash WHERE')) {
      return { rows: [{ total_out: '0', out_count: '0' }] };
    }
    throw new Error(`Unexpected manager PDF query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/export-pdf?type=weekly&date=2026-12-24`
    );
    const pdf = Buffer.from(await response.arrayBuffer());

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/pdf/);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    assert.match(settlementQuery, /c\.forwarded_by/);
    assert.doesNotMatch(settlementQuery, /c\.requested_by/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('staff performance PDF matches monthly cashier income and excludes unassigned orders', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('o.items')) {
      return {
        rows: [
          {
            id: 1,
            staff_id: 7,
            staff_name: 'Waiter',
            role: 'WAITER',
            total: '100000',
            status: 'paid',
            payment_method: 'Cash',
            payment_confirmed: true,
            order_date: new Date('2026-12-26T10:00:00Z'),
            items: [{
              name: 'Meal',
              price: 100000,
              quantity: 1,
              line_total: 100000,
              complimentaryWaivedAmount: 20000,
              complimentary: true,
              payment_method: 'Cash',
              status: 'PAID',
            }],
          },
          {
            id: 2,
            staff_id: 7,
            staff_name: 'Waiter',
            role: 'WAITER',
            total: '30000',
            status: 'credit',
            payment_method: 'Credit',
            payment_confirmed: false,
            order_date: new Date('2026-12-26T11:00:00Z'),
            items: [{
              name: 'Drink',
              price: 30000,
              quantity: 1,
              creditRequested: true,
              payment_method: 'Credit',
            }],
          },
          {
            id: 3,
            staff_id: null,
            staff_name: 'Public Webs',
            role: 'WAITER',
            total: '45000',
            status: 'paid',
            payment_method: 'Cash',
            payment_confirmed: true,
            order_date: new Date('2026-12-26T12:00:00Z'),
            items: [{ name: 'Web order', price: 45000, quantity: 1, payment_method: 'Cash', status: 'PAID' }],
          },
        ],
      };
    }
    if (sql.includes('FROM cashier_queue cq') && sql.includes("cq.method = 'Credit'")) {
      return {
        rows: [{
          total: '0',
          transaction_count: '0',
          cash_amount: '0',
          card_amount: '0',
          mtn_amount: '0',
          airtel_amount: '0',
        }],
      };
    }
    if (sql.includes('FROM cashier_queue cq')) {
      return {
        rows: [{
          total: '150000',
          transaction_count: '1',
          cash_amount: '150000',
          card_amount: '0',
          mtn_amount: '0',
          airtel_amount: '0',
        }],
      };
    }
    if (sql.includes('FROM credit_settlements cs')) {
      return {
        rows: [{
          total: '5000',
          settlement_count: '1',
          cash_amount: '5000',
          card_amount: '0',
          mtn_amount: '0',
          airtel_amount: '0',
        }],
      };
    }
    if (sql.includes('FROM staff s') && sql.includes('monthly_income_target')) {
      return {
        rows: [{
          staff_id: 7,
          staff_name: 'Waiter',
          role: 'WAITER',
          monthly_target: '200000',
          daily_order_goal: '5',
        }],
      };
    }
    if (sql.includes('FROM business_targets')) return { rows: [] };
    throw new Error(`Unexpected staff performance PDF query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/export-staff-pdf?month=2026-12&paymentStatus=all`
    );
    const pdf = Buffer.from(await response.arrayBuffer());

    assert.equal(response.status, 200);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    const pdfText = extractPdfText(pdf);
    assert.match(pdfText, /UGX 150,000/);
    assert.match(pdfText, /UGX 155,000/);
    assert.doesNotMatch(pdfText, /Public Webs/);
    assert.match(pdfText, /T\s*otal Re\s*v\s*en\s*ue Made b\s*y All Staff/);
    assert.match(pdfText, /Credits Settled/);
    assert.match(pdfText, /Credit Collected\/P\s*aid/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('staff sales performance includes credit collections, targets, and all-staff totals', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('o.items')) {
      return {
        rows: [{
          id: 1,
          staff_id: 7,
          staff_name: 'Waiter',
          role: 'WAITER',
          total: '100000',
          status: 'paid',
          payment_method: 'Cash',
          payment_confirmed: true,
          order_date: new Date('2026-12-26T10:00:00Z'),
          items: [{ name: 'Meal', price: 100000, quantity: 1, payment_method: 'Cash', status: 'PAID' }],
        }],
      };
    }
    if (sql.includes('FROM staff s') && sql.includes('monthly_income_target')) {
      return {
        rows: [{
          staff_id: 7,
          staff_name: 'Waiter',
          role: 'WAITER',
          monthly_target: '200000',
          daily_order_goal: '5',
        }],
      };
    }
    if (sql.includes('FROM credits c') && sql.includes('JOIN credit_settlements cs')) {
      return { rows: [{ staff_name: 'Waiter', settled_credits: '25000' }] };
    }
    throw new Error(`Unexpected staff sales performance query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/staff-sales-performance?startDate=2026-12-26&endDate=2026-12-26`
    );
    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.staff[0].staff_name, 'Waiter');
    assert.equal(data.staff[0].orders_count, 1);
    assert.equal(data.staff[0].gross_revenue, 100000);
    assert.equal(data.staff[0].settled_credits, 25000);
    assert.equal(data.staff[0].total_collected, 125000);
    assert.equal(data.staff[0].monthly_target, 200000);
    assert.equal(data.staff[0].daily_order_goal, 5);
    assert.equal(data.staff[0].progress, 50);
    assert.equal(data.summary.total_revenue, 125000);
    assert.equal(data.summary.total_credit_settled, 25000);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('monthly manager report PDF completes through the monthly financials path', async () => {
  const originalQuery = pool.query;
  let financialAuditQuery = '';
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('AS source_id')) {
      return {
        rows: [
          {
            source_id: 1,
            type: 'order',
            table_name: 'TABLE 1',
            staff_name: 'Waiter',
            amount: '860000',
            method: 'Cash',
            timestamp: new Date('2026-12-26T10:00:00Z'),
            status: 'Paid',
            items: [{ name: 'Meal', price: 860000, quantity: 1, _rowPaid: true }],
            payment_confirmed: true,
            role: 'WAITER',
            original_order_ids: [],
          },
          {
            source_id: 2,
            type: 'order',
            table_name: 'TABLE 2',
            staff_name: 'Waiter',
            amount: '290000',
            method: 'Credit',
            timestamp: new Date('2026-12-26T11:00:00Z'),
            status: 'Credit',
            items: [{ name: 'Meal', price: 290000, quantity: 1, creditRequested: true, payment_method: 'Credit' }],
            payment_confirmed: false,
            role: 'WAITER',
            original_order_ids: [],
          },
        ],
      };
    }
    if (sql.includes('AS gross_sales')) {
      return {
        rows: [{
          gross_sales: '860000',
          collected_sales: '860000',
          payable_sales: '0',
          order_count: '1',
        }],
      };
    }
    if (sql.includes('AS complimentary_paid')) {
      return { rows: [{ complimentary_paid: '0', complimentary_waived: '0' }] };
    }
    if (sql.includes('AS credit_settlements')) {
      return { rows: [{ credit_settlements: '0', settlement_count: '0' }] };
    }
    if (sql.includes('AS credit_balance')) {
      return { rows: [{ credit_balance: '0' }] };
    }
    if (sql.includes('AS voided_sales')) {
      financialAuditQuery = sql;
      return { rows: [{ voided_sales: '0', voided_cogs: '0' }] };
    }
    if (sql.includes('FROM public.chart_of_accounts coa')) {
      return { rows: [{ cash_balance: '0', bank_balance: '0' }] };
    }
    if (sql.includes('FROM public.cashier_queue cq')) {
      return { rows: [{ cash: '0', card: '0', mtn: '0', airtel: '0' }] };
    }
    if (sql.includes("entry.source_transaction ~ '^PUR-[0-9]+$'")) {
      return { rows: [{ total: '0' }] };
    }
    if (sql.includes('FROM monthly_expenses')) return { rows: [] };
    if (sql.includes('FROM petty_cash')) return { rows: [{ total: '0', total_out: '0', out_count: '0' }] };
    if (sql.includes('source_transaction LIKE')) return { rows: [{ total: '0' }] };
    if (sql.includes('COUNT(*) AS total_transactions')) {
      return {
        rows: [{
          total_transactions: '1',
          total_revenue: '860000',
          total_cash: '860000',
          total_mtn: '0',
          total_airtel: '0',
          total_card: '0',
        }],
      };
    }
    if (sql.includes('AS partially_paid')) {
      return {
        rows: [{
          total_settled: '0',
          settled_count: '0',
          total_approved: '0',
          approved_count: '0',
          total_pending: '0',
          pending_count: '0',
          total_rejected: '0',
          rejected_count: '0',
          partially_outstanding: '0',
          partially_count: '0',
          partially_paid: '0',
        }],
      };
    }
    if (sql.includes('FROM credit_settlements cs')) return { rows: [] };
    throw new Error(`Unexpected monthly manager PDF query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/export-pdf?type=monthly&month=2026-12`
    );
    const pdf = Buffer.from(await response.arrayBuffer());

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/pdf/);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    assert.match(extractPdfText(pdf), /UGX 1,150,000/);
    assert.match(financialAuditQuery, /vr\.original_price/);
    assert.match(financialAuditQuery, /vr\.original_quantity/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('daily manager report includes pending credit sales and matches staff performance totals', async () => {
  const originalQuery = pool.query;
  let ordersQuery = '';
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('AS source_id')) {
      ordersQuery = sql;
      return {
        rows: [
          {
            source_id: 1,
            type: 'order',
            table_name: 'TABLE 1',
            staff_name: 'Waiter',
            amount: '860000',
            method: 'Cash',
            timestamp: new Date('2026-12-26T10:00:00Z'),
            status: 'Paid',
            items: [{ name: 'Meal', price: 860000, quantity: 1, _rowPaid: true }],
            payment_confirmed: true,
            role: 'WAITER',
            original_order_ids: [],
          },
          {
            source_id: 2,
            type: 'order',
            table_name: 'TABLE 2',
            staff_name: 'Waiter',
            amount: '290000',
            method: 'Credit',
            timestamp: new Date('2026-12-26T11:00:00Z'),
            status: 'Credit',
            items: [{ name: 'Meal', price: 290000, quantity: 1, creditRequested: true, payment_method: 'Credit' }],
            payment_confirmed: false,
            role: 'WAITER',
            original_order_ids: [],
          },
        ],
      };
    }
    if (sql.includes('FROM credit_settlements cs')) return { rows: [] };
    if (sql.includes('COUNT(*) AS total_transactions')) {
      return {
        rows: [{
          total_transactions: '1',
          total_revenue: '860000',
          total_cash: '860000',
          total_mtn: '0',
          total_airtel: '0',
          total_card: '0',
        }],
      };
    }
    if (sql.includes('FROM credits c') && sql.includes('partially_paid')) {
      return {
        rows: [{
          total_settled: '0',
          settled_count: '0',
          total_approved: '0',
          approved_count: '0',
          total_pending: '290000',
          pending_count: '1',
          total_rejected: '0',
          rejected_count: '0',
          partially_outstanding: '0',
          partially_count: '0',
          partially_paid: '0',
        }],
      };
    }
    if (sql.includes('FROM petty_cash WHERE')) return { rows: [{ total_out: '0', out_count: '0' }] };
    throw new Error(`Unexpected manager PDF query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/export-pdf?type=daily&date=2026-12-26`
    );
    const pdf = Buffer.from(await response.arrayBuffer());

    assert.equal(response.status, 200);
    assert.match(ordersQuery, /COALESCE\(o\.original_order_ids, '\[\]'::jsonb\) = '\[\]'::jsonb/);
    assert.match(ordersQuery, /COALESCE\(s\.role, 'WAITER'\) IN \('WAITER', 'MANAGER', 'SUPERVISOR'\)/);
    assert.doesNotMatch(ordersQuery, /AND o\.payment_confirmed = true/);
    assert.doesNotMatch(ordersQuery, /NOT LIKE '%CREDIT%'/);
    const pdfText = extractPdfText(pdf);
    assert.match(pdfText, /UGX 1,150,000/);
    assert.match(pdfText, /UGX 290,000/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('daily manager report PDF buffers pages when the order details span multiple pages', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('FROM orders o') && sql.includes('AS source_id')) {
      return {
        rows: Array.from({ length: 80 }, (_, index) => ({
          source_id: index + 1,
          type: 'order',
          table_name: `TABLE ${index + 1}`,
          staff_name: 'Cashier',
          amount: '1000',
          method: 'Cash',
          timestamp: new Date('2026-12-26T10:00:00Z'),
          status: 'Paid',
          items: [],
          original_order_ids: null,
        })),
      };
    }
    if (sql.includes('FROM credit_settlements cs')) return { rows: [] };
    if (sql.includes('COUNT(*) AS total_transactions')) {
      return {
        rows: [{
          total_transactions: '80',
          total_revenue: '80000',
          total_cash: '80000',
          total_mtn: '0',
          total_airtel: '0',
          total_card: '0',
        }],
      };
    }
    if (sql.includes('FROM credits c') && sql.includes('partially_paid')) {
      return {
        rows: [{
          total_settled: '0',
          settled_count: '0',
          total_approved: '0',
          approved_count: '0',
          total_pending: '0',
          pending_count: '0',
          total_rejected: '0',
          rejected_count: '0',
          partially_outstanding: '0',
          partially_count: '0',
          partially_paid: '0',
        }],
      };
    }
    if (sql.includes('FROM petty_cash WHERE')) return { rows: [{ total_out: '0', out_count: '0' }] };
    throw new Error(`Unexpected daily manager PDF query: ${sql}`);
  };

  const app = express();
  app.use('/api/manager', managerRoutes);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/manager/export-pdf?type=daily&date=2026-12-26`
    );
    const pdf = Buffer.from(await response.arrayBuffer());

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/pdf/);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    const pageCount = Number(pdf.toString('latin1').match(/\/Count (\d+)/)?.[1]);
    assert.ok(pageCount > 1, `Expected a multi-page PDF, received ${pageCount} page(s).`);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
