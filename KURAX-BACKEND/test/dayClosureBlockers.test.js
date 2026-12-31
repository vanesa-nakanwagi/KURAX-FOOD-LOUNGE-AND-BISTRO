import test from 'node:test';
import assert from 'node:assert/strict';
import {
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

test('day-close station ticket blocker ignores payment mirrors and terminal orders', () => {
  const sql = stationTicketOrderIsActiveSql('o');

  assert.match(sql, /jsonb_array_length\(o\.original_order_ids\)/);
  assert.match(sql, /cancelled', 'voided', 'closed', 'served/);
});
