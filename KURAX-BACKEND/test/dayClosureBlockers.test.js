import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openShishaTableCountSql,
  orderHasNonblockingBalanceSql,
  stationTicketOrderIsActiveSql,
} from '../helpers/dayClosureBlockers.js';

test('day-close balance exception recognizes outstanding credit and partial-payment flags', () => {
  const sql = orderHasNonblockingBalanceSql('o');

  assert.match(sql, /o\.items/);
  assert.match(sql, /creditRequested/);
  assert.match(sql, /is_partially_paid/);
  assert.match(sql, /remaining_balance/);
  assert.match(sql, /creditBalance/);
  assert.match(sql, /unitStates/);
  assert.match(sql, /creditRejected/);
  assert.match(sql, /REJECTED/);
});

test('day-close station ticket blocker ignores payment mirrors, terminal orders, and outstanding credits', () => {
  const sql = stationTicketOrderIsActiveSql('o');

  assert.match(sql, /jsonb_array_length\(o\.original_order_ids\)/);
  assert.match(sql, /cancelled', 'voided', 'closed', 'served/);
  assert.match(sql, /public\.credits/);
  assert.match(sql, /is_partially_paid/);
});

test('day-close Shisha blocker counts active non-credit tables but skips closed and outstanding-credit tables', () => {
  const sql = openShishaTableCountSql();

  assert.match(sql, /o\.business_date = \$1::date/);
  assert.match(sql, /o\.day_cleared/);
  assert.match(sql, /COUNT\(DISTINCT UPPER\(BTRIM\(o\.table_id\)\)\)/);
  assert.match(sql, /payment_status, 'UNPAID'\)\) <> 'FULLY_PAID'/);
  assert.match(sql, /order_status, ''\)\) NOT IN .*'FULLY_PAID', 'OUTSTANDING'/);
  assert.match(sql, /payment_status, ''\)\) <> 'OUTSTANDING'/);
  assert.match(sql, /payment_method, ''\)\) = 'CREDIT'/);
  assert.match(sql, /status, ''\)\) = 'OUTSTANDING'/);
});
