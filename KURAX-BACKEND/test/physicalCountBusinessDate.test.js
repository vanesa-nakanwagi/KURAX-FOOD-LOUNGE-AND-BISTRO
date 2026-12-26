import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/physical_count_business_date_test';
const { default: pool, ensureDatabaseSchema } = await import('../db.js');
const originalQuery = pool.query;
pool.query = async () => ({ rows: [] });
const { default: accountantRoutes } = await import('../routes/accountantRoutes.js');
pool.query = originalQuery;

async function withServer(app, callback) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.businessDate = '2026-12-23';
    next();
  });
  app.use('/api/accountant', accountantRoutes);
  return app;
}

test('database startup creates and migrates the physical count save columns', async () => {
  const statements = [];
  pool.query = async (sql) => {
    statements.push(sql);
    return { rows: [] };
  };

  try {
    await ensureDatabaseSchema();
  } finally {
    pool.query = originalQuery;
  }

  const createTable = statements.find(sql => sql.includes('CREATE TABLE IF NOT EXISTS public.physical_counts'));
  const migration = statements.find(sql => sql.includes('ALTER TABLE IF EXISTS public.physical_counts'));
  for (const sql of [createTable, migration]) {
    assert.match(sql, /credit_settled_today NUMERIC/);
    assert.match(sql, /credit_outstanding_today NUMERIC/);
    assert.match(sql, /saved BOOLEAN/);
  }
});

test('physical count reads only the active business date', async () => {
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [] };
  };

  try {
    await withServer(createApp(), async (url) => {
      const response = await fetch(`${url}/api/accountant/physical-count`);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).has_count, false);
    });
  } finally {
    pool.query = originalQuery;
  }

  assert.match(calls[0].sql, /WHERE count_date = \$1/);
  assert.deepEqual(calls[0].params, ['2026-12-23']);
});

test('physical count treats a saved all-zero count as present', async () => {
  pool.query = async () => ({
    rows: [{
      cash: '0',
      mtn: '0',
      airtel: '0',
      card: '0',
      notes: '',
      credit_settled_today: '0',
      credit_outstanding_today: '0',
    }],
  });

  try {
    await withServer(createApp(), async (url) => {
      const response = await fetch(`${url}/api/accountant/physical-count`);
      assert.equal(response.status, 200);
      const count = await response.json();
      assert.equal(count.has_count, true);
      assert.equal(count.cash, 0);
      assert.equal(count.mtn, 0);
      assert.equal(count.airtel, 0);
      assert.equal(count.card, 0);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('physical count saves or updates the active business date only', async () => {
  const calls = [];
  const originalConnect = pool.connect;
  pool.connect = async () => ({
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: sql.includes('UPDATE physical_counts') ? [] : sql.includes('RETURNING id') ? [{ id: 1 }] : [] };
    },
    release() {},
  });

  try {
    await withServer(createApp(), async (url) => {
      const response = await fetch(`${url}/api/accountant/physical-count`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cash: 100, mtn: 0, airtel: 0, card: 0 }),
      });
      assert.equal(response.status, 200);
    });
  } finally {
    pool.connect = originalConnect;
  }

  assert.deepEqual(calls[1].params, ['physical-count:2026-12-23']);
  assert.match(calls[2].sql, /UPDATE physical_counts/);
  assert.match(calls[2].sql, /momo_mtn/);
  assert.match(calls[2].sql, /momo_airtel/);
  assert.match(calls[2].sql, /saved/);
  assert.deepEqual(calls[2].params, ['2026-12-23', 100, 0, 0, 0, '', 0, 0]);
  assert.match(calls[3].sql, /INSERT INTO physical_counts/);
  assert.doesNotMatch(calls[3].sql, /ON CONFLICT/);
  assert.equal(calls[3].params[0], '2026-12-23');
});
