import test from 'node:test';
import assert from 'node:assert/strict';
import { departmentTicketDateFilterSql } from '../helpers/departmentTicketFilters.js';

test('department ticket history includes all tickets for the requested business date, including cleared tickets', () => {
  const sql = departmentTicketDateFilterSql('t');

  assert.match(sql, /t\.ticket_date = \$1::date/);
  assert.match(sql, /OR \(/);
  assert.match(sql, /t\.status IN \('Pending', 'Preparing', 'Ready'\)/);
  assert.match(sql, /COALESCE\(t\.cleared_by_kitchen, false\) = false/);
  assert.match(sql, /t\.cleared_at IS NULL/);
  assert.doesNotMatch(sql.slice(0, sql.indexOf('OR')), /cleared_by_kitchen|cleared_at/);
});
