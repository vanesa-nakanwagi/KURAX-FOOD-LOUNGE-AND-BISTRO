import { getOrderItemOutstandingAmount } from './complimentaryItems.js';

function parseOrderItems(value) {
  const items = typeof value === 'string' ? JSON.parse(value || '[]') : value;
  return Array.isArray(items) ? items : [];
}

function hasOutstandingNonCreditItems(items) {
  return items.some((item) => {
    if (item.voidProcessed === true || String(item.status || '').toUpperCase() === 'VOIDED') return false;
    if (item.creditRequested === true && item.creditRejected !== true) return false;
    if (String(item.payment_method || '').toUpperCase().includes('CREDIT')) return false;
    if (!Array.isArray(item.unitStates) && (item._rowPaid === true || item.payment_confirmed === true)) return false;
    return getOrderItemOutstandingAmount(item) > 0.005;
  });
}

export async function lockTableForStaff(queryable, { tableName, staffId }) {
  const normalizedTableName = String(tableName || '').trim().toUpperCase();
  if (!normalizedTableName || normalizedTableName === 'WALK-IN') {
    throw new Error('A named dining table is required to acquire staff ownership.');
  }

  await queryable.query(
    `INSERT INTO public.tables (name, status, updated_at)
     VALUES ($1, 'Occupied', NOW())
     ON CONFLICT (name) DO NOTHING`,
    [normalizedTableName]
  );
  await releaseTableOwnershipIfSettled(queryable, normalizedTableName);
  const tableResult = await queryable.query(
    `SELECT t.id, t.assigned_staff_id, s.name AS assigned_staff_name
     FROM public.tables t
     LEFT JOIN public.staff s ON s.id = t.assigned_staff_id
     WHERE UPPER(TRIM(t.name)) = UPPER(TRIM($1))
     FOR UPDATE OF t`,
    [normalizedTableName]
  );
  const table = tableResult.rows[0];
  if (!table) throw new Error(`Could not lock table ${normalizedTableName}.`);

  const activeOrdersResult = await queryable.query(
    `SELECT EXISTS (
       SELECT 1
       FROM public.orders
       WHERE UPPER(TRIM(COALESCE(table_name, ''))) = UPPER(TRIM($1))
         AND LOWER(COALESCE(status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
         AND COALESCE(shift_cleared, false) = false
         AND COALESCE(day_cleared, false) = false
         AND COALESCE(is_archived, false) = false
     ) OR EXISTS (
       SELECT 1
       FROM public.credits c
       WHERE UPPER(TRIM(COALESCE(c.table_name, ''))) = UPPER(TRIM($1))
         AND LOWER(COALESCE(c.status, '')) NOT IN ('fullysettled', 'rejected')
         AND GREATEST(
           COALESCE(c.balance, 0),
           COALESCE(c.amount, 0) - COALESCE(c.amount_paid, 0)
         ) > 0
     ) OR EXISTS (
       SELECT 1
       FROM public.cashier_queue q
       WHERE UPPER(TRIM(COALESCE(q.table_name, ''))) = UPPER(TRIM($1))
         AND LOWER(COALESCE(q.status, '')) NOT IN ('confirmed', 'cancelled', 'rejected')
     ) AS has_active_orders`,
    [normalizedTableName]
  );
  const hasActiveOrders = activeOrdersResult.rows[0]?.has_active_orders === true;

  let ownerId = table.assigned_staff_id == null ? null : Number(table.assigned_staff_id);
  let ownerName = table.assigned_staff_name || null;
  if (!hasActiveOrders || ownerId == null) {
    const activeWaiterResult = await queryable.query(
      `SELECT o.staff_id,
              COALESCE(NULLIF(o.staff_name, ''), s.name, 'Another waiter') AS staff_name
       FROM public.orders o
       LEFT JOIN public.staff s ON s.id = o.staff_id
       WHERE UPPER(TRIM(COALESCE(o.table_name, ''))) = UPPER(TRIM($1))
         AND LOWER(COALESCE(o.status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
         AND COALESCE(o.shift_cleared, false) = false
         AND COALESCE(o.day_cleared, false) = false
         AND COALESCE(o.is_archived, false) = false
         AND o.staff_id IS NOT NULL
       ORDER BY COALESCE(o.created_at, o.timestamp) ASC, o.id ASC
       LIMIT 1`,
      [normalizedTableName]
    );
    ownerId = activeWaiterResult.rows[0]?.staff_id == null
      ? null
      : Number(activeWaiterResult.rows[0].staff_id);
    ownerName = activeWaiterResult.rows[0]?.staff_name || null;
  }

  if (hasActiveOrders && ownerId !== Number(staffId)) {
    return { allowed: false, ownerName: ownerName || 'another staff member' };
  }

  const nextOwnerId = hasActiveOrders && ownerId != null ? ownerId : Number(staffId);
  await queryable.query(
    `UPDATE public.tables
     SET assigned_staff_id = $2,
         assigned_at = CASE
           WHEN assigned_staff_id IS DISTINCT FROM $2 THEN NOW()
           ELSE COALESCE(assigned_at, NOW())
         END,
         status = 'Occupied',
         updated_at = NOW()
     WHERE id = $1`,
    [table.id, nextOwnerId]
  );
  return {
    allowed: true,
    ownerName: nextOwnerId === Number(staffId) ? null : ownerName,
  };
}

export async function releaseTableOwnershipIfSettled(queryable, tableName) {
  const normalizedTableName = String(tableName || '').trim().toUpperCase();
  if (!normalizedTableName || normalizedTableName === 'WALK-IN') return false;

  const ownsTransaction = typeof queryable.connect === 'function'
    && typeof queryable.release !== 'function';
  const client = ownsTransaction ? await queryable.connect() : queryable;
  try {
    if (ownsTransaction) await client.query('BEGIN');

    const unsettledOrdersResult = await client.query(
      `SELECT id, items
       FROM public.orders
       WHERE UPPER(TRIM(COALESCE(table_name, ''))) = UPPER(TRIM($1))
         AND LOWER(COALESCE(status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
         AND COALESCE(shift_cleared, false) = false
         AND COALESCE(day_cleared, false) = false
         AND COALESCE(is_archived, false) = false`,
      [normalizedTableName]
    );
    for (const order of unsettledOrdersResult.rows) {
      const items = parseOrderItems(order.items);
      if (items.length === 0 || hasOutstandingNonCreditItems(items)) continue;
      await client.query(
        `UPDATE public.orders
         SET is_archived = true, sent_to_cashier = true, updated_at = NOW()
         WHERE id = $1 AND is_archived = false`,
        [order.id]
      );
    }

    const tableResult = await client.query(
      `SELECT id
       FROM public.tables
       WHERE UPPER(TRIM(name)) = UPPER(TRIM($1))
       FOR UPDATE`,
      [normalizedTableName]
    );
    if (!tableResult.rows.length) {
      if (ownsTransaction) await client.query('COMMIT');
      return false;
    }

    const activeOrdersResult = await client.query(
      `SELECT EXISTS (
         SELECT 1
         FROM public.orders
         WHERE UPPER(TRIM(COALESCE(table_name, ''))) = UPPER(TRIM($1))
           AND LOWER(COALESCE(status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
           AND COALESCE(shift_cleared, false) = false
           AND COALESCE(day_cleared, false) = false
           AND COALESCE(is_archived, false) = false
       ) OR EXISTS (
         SELECT 1
         FROM public.credits c
         WHERE UPPER(TRIM(COALESCE(c.table_name, ''))) = UPPER(TRIM($1))
           AND LOWER(COALESCE(c.status, '')) NOT IN ('fullysettled', 'rejected')
           AND GREATEST(
             COALESCE(c.balance, 0),
             COALESCE(c.amount, 0) - COALESCE(c.amount_paid, 0)
           ) > 0
       ) OR EXISTS (
         SELECT 1
         FROM public.cashier_queue q
         WHERE UPPER(TRIM(COALESCE(q.table_name, ''))) = UPPER(TRIM($1))
           AND LOWER(COALESCE(q.status, '')) NOT IN ('confirmed', 'cancelled', 'rejected')
       ) AS has_active_orders`,
      [normalizedTableName]
    );
    if (activeOrdersResult.rows[0]?.has_active_orders === true) {
      if (ownsTransaction) await client.query('COMMIT');
      return false;
    }

    await client.query(
      `UPDATE public.tables
       SET assigned_staff_id = NULL,
           assigned_at = NULL,
           status = 'Available',
           last_order_id = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [tableResult.rows[0].id]
    );
    if (ownsTransaction) await client.query('COMMIT');
    return true;
  } catch (error) {
    if (ownsTransaction) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Failed to roll back table ownership release:', rollbackError);
      }
    }
    throw error;
  } finally {
    if (ownsTransaction) client.release();
  }
}
