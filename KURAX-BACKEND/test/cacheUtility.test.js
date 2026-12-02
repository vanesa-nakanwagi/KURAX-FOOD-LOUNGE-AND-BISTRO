import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizationContext,
  buildCacheKey,
  getOrLoad,
} from '../utils/cache.js';

test('cache keys include business date and authorization context', () => {
  const first = buildCacheKey({
    resource: 'inventory-dashboard',
    businessDate: '2026-11-29',
    authorization: { scope: 'restaurant', role: 'ACCOUNTANT', staffId: 12, station: 'ALL' },
    filters: { locationId: 3, category: 'Food' },
  });
  const second = buildCacheKey({
    resource: 'inventory-dashboard',
    businessDate: '2026-11-29',
    authorization: { scope: 'restaurant', role: 'ACCOUNTANT', staffId: 13, station: 'ALL' },
    filters: { locationId: 3, category: 'Food' },
  });
  const otherDate = buildCacheKey({
    resource: 'inventory-dashboard',
    businessDate: '2026-11-28',
    authorization: { scope: 'restaurant', role: 'ACCOUNTANT', staffId: 12, station: 'ALL' },
    filters: { locationId: 3, category: 'Food' },
  });

  assert.notEqual(first, second);
  assert.notEqual(first, otherDate);
});

test('cache key filters are stable regardless of object property order', () => {
  const first = buildCacheKey({
    resource: 'historical-summary',
    businessDate: '2026-11-29',
    authorization: { role: 'ACCOUNTANT', staffId: 8 },
    filters: { startDate: '2026-11-01', endDate: '2026-11-29', station: 'KITCHEN' },
  });
  const second = buildCacheKey({
    resource: 'historical-summary',
    businessDate: '2026-11-29',
    authorization: { role: 'ACCOUNTANT', staffId: 8 },
    filters: { station: 'KITCHEN', endDate: '2026-11-29', startDate: '2026-11-01' },
  });

  assert.equal(first, second);
});

test('authorization context handles staff actors and station context', () => {
  const context = authorizationContext({
    inventoryActor: { scope: 'restaurant', role: 'KITCHEN_HOD', id: 31, station: 'KITCHEN' },
  });
  assert.deepEqual(context, {
    scope: 'restaurant',
    role: 'KITCHEN_HOD',
    staffId: 31,
    station: 'KITCHEN',
  });
});

test('getOrLoad falls back to PostgreSQL loader when Redis is unavailable', async () => {
  let loaderCalls = 0;
  const result = await getOrLoad({
    key: buildCacheKey({
      resource: 'redis-unavailable-test',
      businessDate: '2026-11-29',
      authorization: { role: 'ACCOUNTANT', staffId: 1 },
      filters: {},
    }),
    ttlSeconds: 30,
    groups: ['test'],
    load: async () => {
      loaderCalls += 1;
      return { source: 'postgresql', value: 42 };
    },
  });

  assert.deepEqual(result, { source: 'postgresql', value: 42 });
  assert.equal(loaderCalls, 1);
});
