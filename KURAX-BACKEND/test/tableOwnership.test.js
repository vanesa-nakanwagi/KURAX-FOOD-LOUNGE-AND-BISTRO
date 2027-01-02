import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lockTableForStaff,
  releaseTableOwnershipIfSettled,
} from '../helpers/tableOwnership.js';

function createQueryable({ assignedOwner = null, hasActiveOrders = false, legacyOwner = null } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('FROM public.tables t')) return { rows: [{ id: 21, ...assignedOwner }] };
      if (sql.includes('FROM public.tables') && sql.includes('FOR UPDATE')) return { rows: [{ id: 21 }] };
      if (sql.includes('AS has_active_orders')) return { rows: [{ has_active_orders: hasActiveOrders }] };
      if (sql.includes('FROM public.orders o')) return { rows: legacyOwner ? [legacyOwner] : [] };
      return { rows: [] };
    },
  };
}

test('a staff member can acquire a table that has no active order', async () => {
  const queryable = createQueryable();

  const result = await lockTableForStaff(queryable, { tableName: ' table 5 ', staffId: 7 });

  assert.deepEqual(result, { allowed: true, ownerName: null });
  assert.match(queryable.calls[0].sql, /INSERT INTO public\.tables/);
  assert.match(queryable.calls.at(-1).sql, /assigned_staff_id = \$2/);
});

test('the current owner can add another order to their active table', async () => {
  const queryable = createQueryable({
    assignedOwner: { assigned_staff_id: 7, assigned_staff_name: 'Tahia' },
    hasActiveOrders: true,
  });

  const result = await lockTableForStaff(queryable, { tableName: 'TABLE 5', staffId: 7 });

  assert.deepEqual(result, { allowed: true, ownerName: null });
});

test('another staff member cannot take a table with an active order', async () => {
  const queryable = createQueryable({
    assignedOwner: { assigned_staff_id: 7, assigned_staff_name: 'Tahia' },
    hasActiveOrders: true,
  });

  const result = await lockTableForStaff(queryable, { tableName: 'TABLE 5', staffId: 8 });

  assert.deepEqual(result, { allowed: false, ownerName: 'Tahia' });
});

test('legacy active orders establish ownership regardless of staff role', async () => {
  const queryable = createQueryable({
    hasActiveOrders: true,
    legacyOwner: { staff_id: 7, staff_name: 'Tahia' },
  });

  const result = await lockTableForStaff(queryable, { tableName: 'TABLE 5', staffId: 8 });

  assert.deepEqual(result, { allowed: false, ownerName: 'Tahia' });
  assert.equal(queryable.calls.some(call => call.sql.includes('UPDATE public.tables')), false);
});

test('an active table with no resolved owner is not reassigned', async () => {
  const queryable = createQueryable({ hasActiveOrders: true });

  const result = await lockTableForStaff(queryable, { tableName: 'TABLE 5', staffId: 8 });

  assert.deepEqual(result, { allowed: false, ownerName: 'another staff member' });
  assert.equal(queryable.calls.some(call => call.sql.includes('UPDATE public.tables')), false);
});

test('table ownership blocks staff members who do not own the active table', async () => {
  const queryable = createQueryable({
    assignedOwner: { assigned_staff_id: 7, assigned_staff_name: 'Tahia' },
    hasActiveOrders: true,
  });

  const result = await lockTableForStaff(queryable, { tableName: 'TABLE 5', staffId: 8 });

  assert.equal(result.allowed, false);
  assert.equal(queryable.calls.some(call => call.sql.includes('UPDATE public.tables')), false);
});

test('table ownership is released only when no orders remain active', async () => {
  const queryable = createQueryable();

  const result = await releaseTableOwnershipIfSettled(queryable, 'TABLE 5');

  assert.equal(result, true);
  const releaseCall = queryable.calls.find(call => call.sql.includes('assigned_staff_id = NULL'));
  assert.ok(releaseCall);
  assert.match(releaseCall.sql, /status = 'Available'/);
});

test('table ownership is retained while an order remains active', async () => {
  const queryable = createQueryable({ hasActiveOrders: true });

  const result = await releaseTableOwnershipIfSettled(queryable, 'TABLE 5');

  assert.equal(result, false);
  assert.equal(queryable.calls.length, 3);
  assert.equal(queryable.calls.some(call => call.sql.includes('assigned_staff_id = NULL')), false);
});

test('table ownership is released when special discounts settle every remaining item', async () => {
  const calls = [];
  const queryable = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('SELECT id, items')) {
        return {
          rows: [{
            id: 290,
            items: [{
              price: 0,
              quantity: 1,
              originalLineAmount: 10000,
              payableAmount: 0,
              specialBillDiscountAmount: 10000,
            }],
          }],
        };
      }
      if (sql.includes('FROM public.tables') && sql.includes('FOR UPDATE')) return { rows: [{ id: 21 }] };
      if (sql.includes('AS has_active_orders')) return { rows: [{ has_active_orders: false }] };
      return { rows: [] };
    },
  };

  const result = await releaseTableOwnershipIfSettled(queryable, 'TABLE 5');

  assert.equal(result, true);
  assert.equal(calls.some(call => call.sql.includes('SET is_archived = true, sent_to_cashier = true')), true);
  assert.equal(calls.some(call => call.sql.includes('assigned_staff_id = NULL')), true);
});
