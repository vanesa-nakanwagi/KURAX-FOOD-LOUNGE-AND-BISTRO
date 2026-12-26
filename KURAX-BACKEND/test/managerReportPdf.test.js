import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/manager_report_pdf_test';
const [{ default: pool }, { default: managerRoutes }] = await Promise.all([
  import('../db.js'),
  import('../routes/managerRoutes.js'),
]);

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
