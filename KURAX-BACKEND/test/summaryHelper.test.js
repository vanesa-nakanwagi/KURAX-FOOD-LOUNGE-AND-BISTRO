import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../db.js';
import { updateDailySummary } from '../helpers/summaryHelper.js';

test('credit settlements update only the dedicated settlement total', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [] };
  };

  try {
    await updateDailySummary({
      amount: 25000,
      method: 'Cash',
      orderCount: 0,
      date: '2026-12-29',
      is_credit_settlement: true,
    });
  } finally {
    pool.query = originalQuery;
  }

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ['2026-12-29', 25000]);
  assert.match(calls[0].sql, /total_settled_credits = daily_summary\.total_settled_credits \+ EXCLUDED\.total_settled_credits/);
  assert.doesNotMatch(calls[0].sql, /total_(?:gross|cash|card|mtn|airtel)\s*=/);
});
