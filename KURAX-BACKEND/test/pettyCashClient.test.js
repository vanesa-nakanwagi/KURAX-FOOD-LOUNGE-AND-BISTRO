import test from 'node:test';
import assert from 'node:assert/strict';
import { createPettyExpense, updatePettyExpense } from '../helpers/pettyCash.js';

function createTransactionClient(responses) {
  const queries = [];
  return {
    queries,
    async connect() {
      throw new Error('A transaction client must not connect itself again');
    },
    release() {},
    async query(sql) {
      queries.push(sql);
      const response = responses.shift();
      assert.ok(response, `Unexpected query: ${sql}`);
      return response;
    },
  };
}

test('createPettyExpense uses the provided transaction client without committing it', async () => {
  const client = createTransactionClient([
    { rows: [] },
    { rows: [{ total_cash: '100', day_closed: false }] },
    { rows: [{ total: '0' }] },
    { rows: [{ id: 1, entry_date: '2026-03-01', amount: '10' }] },
  ]);

  const result = await createPettyExpense(client, {
    entry_date: '2026-03-01',
    amount: 10,
    category: 'General',
    description: 'Cash expense',
    logged_by: 'Cashier',
  });

  assert.equal(result.cashBefore, 100);
  assert.equal(result.cashAfter, 90);
  assert.equal(client.queries.some((sql) => /\b(BEGIN|COMMIT|ROLLBACK)\b/.test(sql)), false);
});

test('updatePettyExpense uses the provided transaction client without committing it', async () => {
  const client = createTransactionClient([
    { rows: [{ entry_date: '2026-03-01' }] },
    { rows: [] },
    { rows: [{ total_cash: '100', day_closed: false }] },
    { rows: [{ total: '20' }] },
    { rows: [{ id: 1, amount: '30' }] },
  ]);

  const result = await updatePettyExpense(client, 1, {
    amount: 30,
    category: 'General',
    description: 'Updated cash expense',
    logged_by: 'Cashier',
  });

  assert.equal(result.cashBefore, 80);
  assert.equal(result.cashAfter, 50);
  assert.equal(client.queries.some((sql) => /\b(BEGIN|COMMIT|ROLLBACK)\b/.test(sql)), false);
});
