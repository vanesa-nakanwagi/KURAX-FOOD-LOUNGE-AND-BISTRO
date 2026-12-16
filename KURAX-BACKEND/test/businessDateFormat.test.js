import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getBusinessDateMode,
  getLiveBusinessDate,
  getNextBusinessDate,
  isValidBusinessDate,
} from '../helpers/businessDateFormat.js';

test('formats live business dates in Kampala time', () => {
  assert.equal(getLiveBusinessDate(new Date('2025-01-01T22:30:00.000Z')), '2025-01-02');
});

test('accepts only real ISO calendar dates', () => {
  assert.equal(isValidBusinessDate('2024-02-29'), true);
  assert.equal(isValidBusinessDate('2025-02-29'), false);
  assert.equal(isValidBusinessDate('2025-13-01'), false);
  assert.equal(isValidBusinessDate('0000-01-01'), false);
  assert.equal(isValidBusinessDate('2025-1-01'), false);
});

test('advances a closed business date by one calendar day', () => {
  assert.equal(getNextBusinessDate('2024-02-28'), '2024-02-29');
  assert.equal(getNextBusinessDate('2024-02-29'), '2024-03-01');
  assert.throws(() => getNextBusinessDate('2025-02-29'), TypeError);
});

test('only explicit past-date overrides are treated as historical', () => {
  assert.equal(getBusinessDateMode('2025-01-01', '2025-01-02'), 'LIVE');
  assert.equal(getBusinessDateMode('2025-01-01', '2025-01-02', true), 'HISTORICAL');
  assert.equal(getBusinessDateMode('2025-01-02', '2025-01-02', true), 'LIVE');
});
