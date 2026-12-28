import test from 'node:test';
import assert from 'node:assert/strict';
import { getProductionReportPeriodDates } from './productionReportPeriods.js';

test('today and historical periods use the system business date', () => {
  const businessDate = '2026-12-25';

  assert.deepEqual(
    getProductionReportPeriodDates('today', '', '', businessDate),
    [businessDate, businessDate]
  );
  assert.deepEqual(
    getProductionReportPeriodDates('yesterday', '', '', businessDate),
    ['2026-12-24', '2026-12-24']
  );
  assert.deepEqual(
    getProductionReportPeriodDates('week', '', '', businessDate),
    ['2026-12-21', businessDate]
  );
  assert.deepEqual(
    getProductionReportPeriodDates('month', '', '', businessDate),
    ['2026-12-01', businessDate]
  );
});

test('custom report dates are preserved', () => {
  assert.deepEqual(
    getProductionReportPeriodDates('custom', '2026-11-10', '2026-11-15', '2026-12-25'),
    ['2026-11-10', '2026-11-15']
  );
});
