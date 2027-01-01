// routes/dayClosureRoutes.js
import express from 'express';
import pool from '../db.js';
import { getCounterCash } from '../helpers/pettyCash.js';
import logActivity from '../utils/logsActivity.js';
import { hasValidRetrospectiveCounts } from '../helpers/dayClosureValidation.js';
import {
  openShishaTableCountSql,
  orderHasNonblockingBalanceSql,
  stationTicketOrderIsActiveSql,
} from '../helpers/dayClosureBlockers.js';
import { getLiveBusinessDate, getNextBusinessDate } from '../helpers/businessDateFormat.js';
import { summarizePostedCashbookTransactions } from '../helpers/dayClosureAccountability.js';
import { invalidateCacheGroups } from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';
import { readSessionToken } from '../middleware/sessionTokens.js';

const router = express.Router();

// ── Kampala date helper ───────────────────────────────────────────────────────
function kampalaDate() {
  return getLiveBusinessDate();
}

async function requireAccountant(req, res, next) {
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Sign in as an accountant to close a business date.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }

  if (session.scope !== 'restaurant' || !session.id) {
    return res.status(401).json({ error: 'A valid staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    const actorRole = String(actor?.role || '').trim().toUpperCase();
    const sessionRole = String(session.role || '').trim().toUpperCase();
    if (!actor || actor.is_active === false || actorRole !== sessionRole) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    if (actorRole !== 'ACCOUNTANT') {
      return res.status(403).json({ error: 'Only an accountant can close a business date.' });
    }
    req.accountant = actor;
    return next();
  } catch (error) {
    console.error('Business-date closure authorization failed:', error.message);
    return res.status(500).json({ error: 'Could not verify accountant access.' });
  }
}

router.get('/accountability', requireAccountant, async (req, res) => {
  const businessDate = String(req.query.date || req.businessDate || kampalaDate());
  const parsedDate = new Date(`${businessDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)
    || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== businessDate) {
    return res.status(400).json({ error: 'A valid business date is required.' });
  }

  try {
    const result = await pool.query(
      `SELECT cb.id, cb.transaction_date::text AS transaction_date,
              cb.transaction_type, cb.category, cb.description, cb.amount,
              cb.payment_method, cb.reference_number, cb.status,
              coa.code AS cash_account_code, coa.name AS cash_account_name,
              coa.account_type AS cash_account_type
       FROM public.cashbook_transactions cb
       JOIN public.journal_entries je ON je.id = cb.journal_entry_id
       JOIN public.chart_of_accounts coa ON coa.code = cb.cash_account_code
       WHERE cb.transaction_date = $1::date
         AND cb.status IN ('Posted', 'Approved')
         AND je.system_type = 'MAIN'
         AND je.status = 'Posted'
         AND je.reversal_of IS NULL
       ORDER BY cb.transaction_date, cb.id`,
      [businessDate]
    );
    const transactions = result.rows.map((transaction) => ({
      ...transaction,
      amount: Number(transaction.amount) || 0,
    }));

    res.json({
      business_date: businessDate,
      posted_cashbook_transactions: transactions,
      cashbook_accountability: summarizePostedCashbookTransactions(transactions),
    });
  } catch (error) {
    console.error('Day-close accountability fetch failed:', error.message);
    res.status(500).json({ error: 'Could not load day-close transaction accountability.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. CLOSE DAY - Archive all data and reset for fresh start
// ─────────────────────────────────────────────────────────────────────────────
router.post('/close-day', requireAccountant, async (req, res) => {
  const { closing_date, final_cash, final_card, final_mtn, final_airtel, final_gross, notes } = req.body;
  const liveDate = kampalaDate();
  const closingDate = req.businessDate || liveDate;
  if (closing_date && closing_date !== closingDate) {
    return res.status(409).json({ error: 'The system business date changed. Refresh before closing a business date.' });
  }
  const isHistoricalClose = req.businessDateMode === 'HISTORICAL';
  if (closingDate > liveDate) {
    return res.status(400).json({ error: 'A future business date cannot be closed.' });
  }
  if (isHistoricalClose && !hasValidRetrospectiveCounts({ final_cash, final_card, final_mtn, final_airtel, notes })) {
    return res.status(400).json({
      error: 'Historical closure requires cash, card, MTN, Airtel retrospective counts and an explanatory note.',
    });
  }
  const actor = req.accountant.name || 'Accountant';

  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    await client.query(
      'LOCK TABLE public.orders, public.tables, public.kitchen_tickets, public.barman_tickets, public.barista_tickets, public.cashier_queue, public.shisha_orders, public.shisha_payment_requests, public.daily_summary IN SHARE ROW EXCLUSIVE MODE'
    );

    const contextResult = await client.query(
      'SELECT business_date::text AS business_date FROM public.system_business_context WHERE id = 1 FOR UPDATE'
    );
    if (contextResult.rows[0]?.business_date !== closingDate) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'The system business date changed. Refresh before closing a business date.' });
    }

    const alreadyClosedResult = await client.query(
      'SELECT day_closed FROM public.daily_summary WHERE summary_date = $1 FOR UPDATE',
      [closingDate]
    );
    if (alreadyClosedResult.rows[0]?.day_closed) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Business date ${closingDate} is already closed.` });
    }

    const orderBusinessDate = alias => `COALESCE(${alias}.business_date, (${alias}.date AT TIME ZONE 'Africa/Kampala')::date, (COALESCE(${alias}.created_at, ${alias}.timestamp) AT TIME ZONE 'Africa/Kampala')::date)`;
    const orderHasNonblockingBalance = alias => `(
      ${orderHasNonblockingBalanceSql(alias)}
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(${alias}.items) = 'array' THEN ${alias}.items ELSE '[]'::jsonb END
        ) AS closure_complimentary_items(item)
        WHERE COALESCE(closure_complimentary_items.item->>'complimentary', 'false') = 'true'
          OR COALESCE(NULLIF(closure_complimentary_items.item->>'complimentaryWaivedAmount', '')::numeric, 0) > 0
      )
    )`;
    const tableHasNonblockingOrder = alias => `(
      ${orderHasNonblockingBalance(alias)}
      OR (
        ${alias}.table_name IS NOT NULL
        AND UPPER(TRIM(${alias}.table_name)) <> 'WALK-IN'
        AND EXISTS (
          SELECT 1
          FROM public.orders closure_table_order
          WHERE ${orderBusinessDate('closure_table_order')} = $1::date
            AND UPPER(TRIM(closure_table_order.table_name)) = UPPER(TRIM(${alias}.table_name))
            AND ${orderHasNonblockingBalance('closure_table_order')}
        )
      )
    )`;
    const pastryItemCondition = item => `(
      LOWER(BTRIM(COALESCE(${item}->>'category', ''))) IN ('pastry', 'pastries')
      OR NULLIF(BTRIM(COALESCE(${item}->>'needed_by', '')), '') IS NOT NULL
    )`;
    const pastryItemsExist = (items, alias) => `EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(${items}) = 'array' THEN ${items} ELSE '[]'::jsonb END
      ) AS ${alias}(item)
      WHERE ${pastryItemCondition(`${alias}.item`)}
    )`;
    const openOrderCondition = `(
      LOWER(COALESCE(o.status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
      AND NOT ${tableHasNonblockingOrder('o')}
      AND NOT ${pastryItemsExist('o.items', 'closure_order_pastry_items')}
    )`;
    const activeTableOrderCondition = `
      LOWER(COALESCE(o.status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
      AND COALESCE(o.shift_cleared, false) = false
      AND (o.payment_method IS NULL OR o.payment_method = '')
      AND NOT ${tableHasNonblockingOrder('o')}
      AND NOT ${pastryItemsExist('o.items', 'closure_table_pastry_items')}
    `;
    const pastryRequestCondition = `EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items ELSE '[]'::jsonb END
        ) AS pastry_items(item)
        WHERE ${pastryItemCondition('pastry_items.item')}
      )`;
    const openWorkResult = await client.query(`
      SELECT
        (
          SELECT COUNT(DISTINCT UPPER(TRIM(o.table_name)))
          FROM public.orders o
          WHERE ${orderBusinessDate('o')} = $1::date
            AND o.table_name IS NOT NULL
            AND UPPER(TRIM(o.table_name)) <> 'WALK-IN'
            AND COALESCE(o.day_cleared, false) = false
            AND COALESCE(o.is_archived, false) = false
            AND ${activeTableOrderCondition}
            AND NOT EXISTS (
              SELECT 1 FROM public.public_payment_requests p
              WHERE p.order_id = o.id AND ${pastryRequestCondition}
            )
        ) AS open_table_count,
        ${openShishaTableCountSql()} AS open_shisha_table_count,
        (
          SELECT COUNT(*)
          FROM public.orders o
          WHERE ${orderBusinessDate('o')} = $1::date
            AND COALESCE(o.day_cleared, false) = false
            AND COALESCE(o.is_archived, false) = false
            AND ${openOrderCondition}
            AND NOT EXISTS (
              SELECT 1 FROM public.public_payment_requests p
              WHERE p.order_id = o.id AND ${pastryRequestCondition}
            )
        ) AS open_order_count,
        (
          SELECT COUNT(*)
          FROM (
            SELECT t.id FROM public.kitchen_tickets t
            JOIN public.orders o ON o.id = t.order_id
            WHERE t.status IN ('Pending', 'Preparing', 'Ready')
              AND COALESCE(t.cleared_by_kitchen, false) = false
              AND t.cleared_at IS NULL
              AND t.ticket_date = $1::date
              AND COALESCE(o.day_cleared, false) = false
              AND COALESCE(o.shift_cleared, false) = false
              AND COALESCE(o.is_archived, false) = false
              AND ${stationTicketOrderIsActiveSql('o')}
              AND (
                NOT ${pastryItemsExist('t.items', 'ticket_pastry_items')}
                OR EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END
                  ) AS ticket_nonpastry_items(item)
                  WHERE NOT ${pastryItemCondition('ticket_nonpastry_items.item')}
                )
              )
            UNION ALL
            SELECT t.id FROM public.barman_tickets t
            JOIN public.orders o ON o.id = t.order_id
            WHERE t.status IN ('Pending', 'Preparing', 'Ready')
              AND t.cleared_at IS NULL
              AND t.ticket_date = $1::date
              AND COALESCE(o.day_cleared, false) = false
              AND COALESCE(o.shift_cleared, false) = false
              AND COALESCE(o.is_archived, false) = false
              AND ${stationTicketOrderIsActiveSql('o')}
              AND (
                NOT ${pastryItemsExist('t.items', 'barman_pastry_items')}
                OR EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END
                  ) AS barman_nonpastry_items(item)
                  WHERE NOT ${pastryItemCondition('barman_nonpastry_items.item')}
                )
              )
            UNION ALL
            SELECT t.id FROM public.barista_tickets t
            JOIN public.orders o ON o.id = t.order_id
            WHERE t.status IN ('Pending', 'Preparing', 'Ready')
              AND t.cleared_at IS NULL
              AND t.ticket_date = $1::date
              AND COALESCE(o.day_cleared, false) = false
              AND COALESCE(o.shift_cleared, false) = false
              AND COALESCE(o.is_archived, false) = false
              AND ${stationTicketOrderIsActiveSql('o')}
              AND (
                NOT ${pastryItemsExist('t.items', 'barista_pastry_items')}
                OR EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END
                  ) AS barista_nonpastry_items(item)
                  WHERE NOT ${pastryItemCondition('barista_nonpastry_items.item')}
                )
              )
          ) AS station_tickets
        ) AS open_station_ticket_count,
        (
          SELECT COUNT(*)
          FROM public.cashier_queue cq
          WHERE COALESCE(cq.business_date, (cq.created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
            AND (
              cq.status IN ('Pending', 'PendingManagerApproval')
              OR EXISTS (
                SELECT 1 FROM public.public_payment_requests p
                WHERE p.cashier_queue_id = cq.id AND p.status = 'Rejected'
              )
            )
            AND COALESCE(cq.method, '') <> 'Credit'
            AND NOT EXISTS (
              SELECT 1
              FROM public.credits cashier_credit
              WHERE cashier_credit.cashier_queue_id = cq.id
                AND LOWER(COALESCE(cashier_credit.status, '')) NOT IN ('fullysettled', 'rejected')
            )
            AND NOT (
              (cq.is_item IS TRUE AND (
                COALESCE(cq.item->>'complimentary', 'false') = 'true'
                OR COALESCE(NULLIF(cq.item->>'complimentaryWaivedAmount', '')::numeric, 0) > 0
              ))
              OR EXISTS (
                SELECT 1
                FROM public.orders cashier_order
                WHERE cq.order_ids::jsonb @> jsonb_build_array(cashier_order.id)
                  AND ${tableHasNonblockingOrder('cashier_order')}
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM public.public_payment_requests p
              WHERE p.cashier_queue_id = cq.id AND ${pastryRequestCondition}
            )
        ) AS open_cashier_count
    `, [closingDate]);
    const openTableCount = Number(openWorkResult.rows[0].open_table_count) || 0;
    const openShishaTableCount = Number(openWorkResult.rows[0].open_shisha_table_count) || 0;
    const openOrderCount = Number(openWorkResult.rows[0].open_order_count) || 0;
    const openStationTicketCount = Number(openWorkResult.rows[0].open_station_ticket_count) || 0;
    const openCashierCount = Number(openWorkResult.rows[0].open_cashier_count) || 0;
    if (openTableCount > 0 || openShishaTableCount > 0 || openOrderCount > 0 || openStationTicketCount > 0 || openCashierCount > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Day cannot be closed while there are ${openTableCount} open restaurant table(s), ${openShishaTableCount} open Shisha table(s), ${openOrderCount} open order(s), ${openCashierCount} pending cashier item(s), and ${openStationTicketCount} active kitchen/bar/barista ticket(s). Finish or cancel all other work for this business date first; outstanding credit, complimentary orders, and pastry orders do not block closure.`,
        open_tables: openTableCount,
        open_shisha_tables: openShishaTableCount,
        open_orders: openOrderCount,
        open_station_tickets: openStationTicketCount,
        open_cashier_items: openCashierCount,
      });
    }

    const { cashOnCounterToday } = await getCounterCash(client, closingDate);

    // Archive daily summary and the day's counter cash separately.
    const archiveResult = await client.query(`
      INSERT INTO day_closings (
        closing_date, recorded_by, gross, cash, cash_on_counter, mtn, airtel, card, credit, order_count,
        final_cash, final_card, final_mtn, final_airtel, final_gross, notes, closed_at
      )
      VALUES (
        $1, $2,
        COALESCE((SELECT total_gross FROM daily_summary WHERE summary_date = $1), 0),
        COALESCE((SELECT total_cash FROM daily_summary WHERE summary_date = $1), 0),
        $3,
        COALESCE((SELECT total_mtn FROM daily_summary WHERE summary_date = $1), 0),
        COALESCE((SELECT total_airtel FROM daily_summary WHERE summary_date = $1), 0),
        COALESCE((SELECT total_card FROM daily_summary WHERE summary_date = $1), 0),
        COALESCE((SELECT total_credit FROM daily_summary WHERE summary_date = $1), 0),
        COALESCE((SELECT order_count FROM daily_summary WHERE summary_date = $1), 0),
        $4, $5, $6, $7, $8, $9, NOW()
      )
      ON CONFLICT (closing_date) DO UPDATE SET
        recorded_by = EXCLUDED.recorded_by,
        gross = EXCLUDED.gross,
        cash = EXCLUDED.cash,
        cash_on_counter = EXCLUDED.cash_on_counter,
        mtn = EXCLUDED.mtn,
        airtel = EXCLUDED.airtel,
        card = EXCLUDED.card,
        credit = EXCLUDED.credit,
        order_count = EXCLUDED.order_count,
        final_cash = EXCLUDED.final_cash,
        final_card = EXCLUDED.final_card,
        final_mtn = EXCLUDED.final_mtn,
        final_airtel = EXCLUDED.final_airtel,
        final_gross = EXCLUDED.final_gross,
        notes = EXCLUDED.notes,
        closed_at = NOW()
      RETURNING *
    `, [closingDate, actor, cashOnCounterToday, final_cash ?? 0, final_card ?? 0, final_mtn ?? 0, final_airtel ?? 0, final_gross ?? 0, notes || '']);

    if (isHistoricalClose) {
      await client.query(`
        INSERT INTO daily_summary (summary_date, day_closed, closed_by, closed_at, created_at, updated_at)
        VALUES ($1, true, $2, NOW(), NOW(), NOW())
        ON CONFLICT (summary_date) DO UPDATE SET
          day_closed = true,
          closed_by = $2,
          closed_at = NOW(),
          updated_at = NOW()
      `, [closingDate, actor]);
    } else {
      await client.query(`
        INSERT INTO daily_summary (summary_date, total_gross, total_cash, total_card, total_mtn, total_airtel, total_credit, total_mixed, order_count, day_closed, closed_by, closed_at, created_at, updated_at)
        VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, true, $2, NOW(), NOW(), NOW())
        ON CONFLICT (summary_date) DO UPDATE SET
          total_gross = 0,
          total_cash = 0,
          total_card = 0,
          total_mtn = 0,
          total_airtel = 0,
          total_credit = 0,
          total_mixed = 0,
          order_count = 0,
          day_closed = true,
          closed_by = $2,
          closed_at = NOW(),
          updated_at = NOW()
      `, [closingDate, actor]);
    }

    // Archive orders: set both day_cleared AND is_archived = true
    const ordersResult = await client.query(`
      UPDATE public.orders AS o
      SET day_cleared = true,
          is_archived = true,
          updated_at = NOW()
      WHERE COALESCE(o.day_cleared, false) = false
        AND ${orderBusinessDate('o')} = $1::date
        AND LOWER(COALESCE(o.status, '')) IN ('paid', 'closed', 'voided', 'cancelled')
        AND NOT EXISTS (
          SELECT 1
          FROM public.credits c
          WHERE c.order_id = o.id
            AND c.status <> 'FullySettled'
        )
      RETURNING o.id
    `, [closingDate]);
    const clearedOrdersCount = ordersResult.rowCount;

    const ticketsResult = await client.query(`
      UPDATE public.kitchen_tickets AS t
      SET cleared_by_kitchen = true,
          cleared_by = $1,
          cleared_at = NOW(),
          updated_at = NOW()
      WHERE COALESCE(cleared_by_kitchen, false) = false
        AND ticket_date = $2::date
        AND NOT (
          LOWER(COALESCE(t.status, '')) NOT IN ('ready', 'served', 'paid', 'closed')
          AND ${pastryItemsExist('t.items', 'closure_pastry_items')}
        )
      RETURNING id
    `, [actor, closingDate]);

    const baristaTicketsResult = await client.query(`
      UPDATE public.barista_tickets AS t
      SET cleared_by_kitchen = true,
          cleared_by = $1,
          cleared_at = NOW(),
          updated_at = NOW()
      WHERE COALESCE(t.cleared_by_kitchen, false) = false
        AND t.ticket_date = $2::date
        AND NOT (
          LOWER(COALESCE(t.status, '')) NOT IN ('ready', 'served', 'paid', 'closed')
          AND ${pastryItemsExist('t.items', 'closure_barista_pastry_items')}
        )
      RETURNING id
    `, [actor, closingDate]);

    const barmanTicketsResult = await client.query(`
      UPDATE public.barman_tickets AS t
      SET cleared_by_kitchen = true,
          cleared_by = $1,
          cleared_at = NOW(),
          updated_at = NOW()
      WHERE COALESCE(t.cleared_by_kitchen, false) = false
        AND t.ticket_date = $2::date
        AND NOT (
          LOWER(COALESCE(t.status, '')) NOT IN ('ready', 'served', 'paid', 'closed')
          AND ${pastryItemsExist('t.items', 'closure_barman_pastry_items')}
        )
      RETURNING id
    `, [actor, closingDate]);
    const clearedTicketsCount = ticketsResult.rowCount
      + baristaTicketsResult.rowCount
      + barmanTicketsResult.rowCount;

    const shishaOrdersResult = await client.query(`
      UPDATE public.shisha_orders
      SET day_cleared = true,
          updated_at = NOW()
      WHERE day_cleared = false
        AND business_date = $1::date
      RETURNING id
    `, [closingDate]);
    const clearedShishaOrdersCount = shishaOrdersResult.rowCount;

    // Clear cashier queue (shift cleared)
    await client.query(`
      UPDATE cashier_queue
      SET shift_cleared = true,
          updated_at = NOW()
      WHERE shift_cleared = false
        AND COALESCE(business_date, (created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
    `, [closingDate]);

    if (!isHistoricalClose) {
      await client.query(`
        UPDATE void_requests AS vr
        SET status = 'Expired',
            resolved_by = $1,
            resolved_at = NOW()
        WHERE vr.status = 'Pending'
          AND (
            EXISTS (
              SELECT 1
              FROM public.orders o
              WHERE o.id = vr.order_id
                AND COALESCE(
                  o.business_date,
                  (o.date AT TIME ZONE 'Africa/Kampala')::date,
                  (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date
                ) = $2::date
            )
            OR (
              NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.id = vr.order_id)
              AND (vr.created_at AT TIME ZONE 'Africa/Kampala')::date <= $2::date
            )
          )
      `, [actor, closingDate]);

      // Only a live close may reset the live table state.
      await client.query(`
        UPDATE public.tables AS t
        SET status = 'Available',
            last_order_id = NULL,
            assigned_staff_id = NULL,
            assigned_at = NULL,
            updated_at = NOW()
        WHERE status = 'Occupied'
          AND NOT EXISTS (
            SELECT 1
            FROM public.orders open_nonblocking_order
            WHERE ${orderBusinessDate('open_nonblocking_order')} = $1::date
              AND UPPER(TRIM(open_nonblocking_order.table_name)) = UPPER(TRIM(t.name))
              AND LOWER(COALESCE(open_nonblocking_order.status, '')) NOT IN ('paid', 'closed', 'voided', 'cancelled')
              AND ${tableHasNonblockingOrder('open_nonblocking_order')}
          )
      `, [closingDate]);

      await client.query(`DELETE FROM physical_counts WHERE count_date = $1`, [closingDate]);
      await client.query(`DELETE FROM daily_reconciliations WHERE recon_date = $1`, [closingDate]);
      await client.query(`
        UPDATE daily_summaries
        SET total_gross = 0,
            total_cash = 0,
            total_card = 0,
            total_mtn = 0,
            total_airtel = 0,
            total_credit = 0,
            total_mixed = 0,
            order_count = 0,
            updated_at = NOW()
        WHERE summary_date = $1
      `, [closingDate]);
    }

    await logActivity(pool, {
      type: 'DAY_CLOSED',
      actor: actor,
      role: 'ACCOUNTANT',
      message: `Day closed for ${closingDate}. Orders archived: ${clearedOrdersCount}, Tickets cleared: ${clearedTicketsCount}, Shisha orders cleared: ${clearedShishaOrdersCount}`,
      meta: {
        closing_date: closingDate,
        cleared_orders: clearedOrdersCount,
        cleared_tickets: clearedTicketsCount,
        cleared_shisha_orders: clearedShishaOrdersCount,
        historical_close: isHistoricalClose,
        retrospective_count: isHistoricalClose,
        final_cash: final_cash || 0,
        final_card: final_card || 0,
        final_mtn: final_mtn || 0,
        final_airtel: final_airtel || 0,
        final_gross: final_gross || 0
      }
    });

    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['day-status', 'daily-summary', 'accountant-today', 'cashier-queue', 'credits', 'orders', 'monthly-profit', 'accounting-reports', 'historical-summary'],
      payload: { source: 'day-close', businessDate: closingDate },
      eventKey: `day-close:${closingDate}`,
    });
    let nextBusinessDate = contextResult.rows[0].business_date;
    if (!isHistoricalClose) {
      nextBusinessDate = getNextBusinessDate(closingDate);
      while (nextBusinessDate <= liveDate) {
        const nextClosure = await client.query(
          'SELECT COALESCE(day_closed, false) AS day_closed FROM public.daily_summary WHERE summary_date = $1',
          [nextBusinessDate]
        );
        if (!nextClosure.rows[0]?.day_closed) break;
        nextBusinessDate = getNextBusinessDate(nextBusinessDate);
      }
      const businessDateResult = await client.query(
        `UPDATE public.system_business_context
         SET business_date = $1, is_manual_override = false, updated_by = $2, updated_at = NOW()
         WHERE id = 1 AND business_date = $3
         RETURNING business_date::text AS business_date`,
        [nextBusinessDate, actor, closingDate]
      );
      if (!businessDateResult.rows[0]) {
        throw new Error('Could not advance the system business date after closure.');
      }
    }
    await client.query('COMMIT');
    await invalidateCacheGroups([
      'day-status',
      'daily-summary',
      'accountant-today',
      'cashier-queue',
      'credits',
      'orders',
      'monthly-profit',
      'accounting-reports',
      'historical-summary',
    ]);

    res.json({
      success: true,
      message: `Day closed successfully for ${closingDate}`,
      closing_date: closingDate,
      business_date: nextBusinessDate,
      cleared_orders: clearedOrdersCount,
      cleared_tickets: clearedTicketsCount,
      cleared_shisha_orders: clearedShishaOrdersCount,
      historical_close: isHistoricalClose,
      archived_summary: archiveResult.rows[0] || null
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Day closure error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. GET DAY CLOSING HISTORY (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/closing-history', async (req, res) => {
  const { limit = 90, from, to } = req.query;
  
  try {
    let query = `
      SELECT 
        dc.id, dc.closing_date, dc.recorded_by,
        dc.gross, dc.cash, dc.cash_on_counter, dc.mtn, dc.airtel, dc.card, dc.credit, dc.order_count,
        dc.final_cash, dc.final_card, dc.final_mtn, dc.final_airtel, dc.final_gross,
        COALESCE(settlements.cash, 0) AS credit_paid_cash,
        COALESCE(settlements.card, 0) AS credit_paid_card,
        COALESCE(settlements.mtn, 0) AS credit_paid_mtn,
        COALESCE(settlements.airtel, 0) AS credit_paid_airtel,
        dc.notes, dc.closed_at
      FROM day_closings dc
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(SUM(cs.amount_paid) FILTER (WHERE LOWER(TRIM(cs.method)) = 'cash'), 0) AS cash,
          COALESCE(SUM(cs.amount_paid) FILTER (WHERE LOWER(TRIM(cs.method)) IN ('card', 'visa', 'pos')), 0) AS card,
          COALESCE(SUM(cs.amount_paid) FILTER (WHERE LOWER(TRIM(cs.method)) IN ('mtn', 'momo', 'momo-mtn')), 0) AS mtn,
          COALESCE(SUM(cs.amount_paid) FILTER (WHERE LOWER(TRIM(cs.method)) IN ('airtel', 'momo-airtel')), 0) AS airtel
        FROM public.credit_settlements cs
        WHERE COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date) = dc.closing_date
      ) settlements ON TRUE
      WHERE 1=1
    `;
    const params = [];
    let paramIndex = 1;
    
    if (from) {
      query += ` AND closing_date >= $${paramIndex}`;
      params.push(from);
      paramIndex++;
    }
    
    if (to) {
      query += ` AND closing_date <= $${paramIndex}`;
      params.push(to);
      paramIndex++;
    }
    
    query += ` ORDER BY closing_date DESC LIMIT $${paramIndex}`;
    params.push(limit);
    
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Closing history error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. GET DAY STATUS (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/day-status', async (req, res) => {
  const date = req.query.date || kampalaDate();
  
  try {
    const result = await pool.query(`
      SELECT 
        day_closed, closed_by, closed_at,
        total_gross, total_cash, total_card, total_mtn, total_airtel, order_count
      FROM daily_summary
      WHERE summary_date = $1
    `, [date]);
    
    if (result.rows.length === 0) {
      res.json({ 
        date, 
        is_closed: false, 
        has_data: false,
        message: "No data for this date"
      });
    } else {
      res.json({
        date,
        is_closed: result.rows[0].day_closed || false,
        closed_by: result.rows[0].closed_by,
        closed_at: result.rows[0].closed_at,
        totals: {
          gross: result.rows[0].total_gross || 0,
          cash: result.rows[0].total_cash || 0,
          card: result.rows[0].total_card || 0,
          mtn: result.rows[0].total_mtn || 0,
          airtel: result.rows[0].total_airtel || 0,
          orders: result.rows[0].order_count || 0
        },
        has_data: true
      });
    }
  } catch (err) {
    console.error('Day status error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. GET CURRENT DAY TOTALS (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/current-day-totals', async (req, res) => {
  const today = req.businessDate || kampalaDate();
  
  try {
    const result = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN method = 'Cash' THEN amount ELSE 0 END), 0) AS total_cash,
        COALESCE(SUM(CASE WHEN method = 'Card' THEN amount ELSE 0 END), 0) AS total_card,
        COALESCE(SUM(CASE WHEN method = 'Momo-MTN' THEN amount ELSE 0 END), 0) AS total_mtn,
        COALESCE(SUM(CASE WHEN method = 'Momo-Airtel' THEN amount ELSE 0 END), 0) AS total_airtel,
        COALESCE(SUM(CASE WHEN method != 'Credit' THEN amount ELSE 0 END), 0) AS total_gross,
        COUNT(*) AS order_count
      FROM cashier_queue
      WHERE status = 'Confirmed'
        AND COALESCE(business_date, (confirmed_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
        AND shift_cleared = false
    `, [today]);
    
    const { pettyExpenses, cashOnCounter } = await getCounterCash(pool, today);
    
    res.json({
      date: today,
      sales: result.rows[0],
      petty: { total_out: pettyExpenses },
      cash_on_counter: cashOnCounter
    });
  } catch (err) {
    console.error('Current day totals error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. REOPEN DAY - Restore a previously closed day (also restore is_archived = false)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/reopen-day', async (req, res) => {
  const { date, reopened_by, reason } = req.body;
  const actor = reopened_by || 'Accountant';
  const targetDate = date || kampalaDate();
  
  try {
    const closingCheck = await pool.query(
      `SELECT * FROM day_closings WHERE closing_date = $1`,
      [targetDate]
    );
    
    if (closingCheck.rows.length === 0) {
      return res.status(404).json({ 
        error: 'No closing record found for this date. The day may not have been closed.',
        hint: 'Only previously closed days can be reopened.'
      });
    }
    
    const closedDay = closingCheck.rows[0];
    
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      
      await client.query(`
        INSERT INTO daily_summary (summary_date, total_gross, total_cash, total_card, total_mtn, total_airtel, total_credit, order_count, day_closed, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, NOW(), NOW())
        ON CONFLICT (summary_date) DO UPDATE SET
          total_gross = EXCLUDED.total_gross,
          total_cash = EXCLUDED.total_cash,
          total_card = EXCLUDED.total_card,
          total_mtn = EXCLUDED.total_mtn,
          total_airtel = EXCLUDED.total_airtel,
          total_credit = EXCLUDED.total_credit,
          order_count = EXCLUDED.order_count,
          day_closed = false,
          closed_by = NULL,
          closed_at = NULL,
          updated_at = NOW()
      `, [
        targetDate,
        closedDay.gross,
        closedDay.cash,
        closedDay.card,
        closedDay.mtn,
        closedDay.airtel,
        closedDay.credit || 0,
        closedDay.order_count
      ]);
      
      // Restore orders: set day_cleared = false AND is_archived = false
      await client.query(`
        UPDATE orders
        SET day_cleared = false,
            is_archived = false,
            updated_at = NOW()
        WHERE COALESCE(business_date, (date AT TIME ZONE 'Africa/Kampala')::date,
                       (timestamp AT TIME ZONE 'Africa/Kampala')::date) = $1::date
          AND day_cleared = true
      `, [targetDate]);
      
      await client.query(`
        UPDATE kitchen_tickets
        SET cleared_by_kitchen = false,
            cleared_by = NULL,
            cleared_at = NULL,
            updated_at = NOW()
        WHERE ticket_date = $1
          AND cleared_by_kitchen = true
      `, [targetDate]);

      await client.query(`
        UPDATE barista_tickets
        SET cleared_by_kitchen = false,
            cleared_by = NULL,
            cleared_at = NULL,
            updated_at = NOW()
        WHERE ticket_date = $1
          AND cleared_by_kitchen = true
      `, [targetDate]);

      await client.query(`
        UPDATE barman_tickets
        SET cleared_by_kitchen = false,
            cleared_by = NULL,
            cleared_at = NULL,
            updated_at = NOW()
        WHERE ticket_date = $1
          AND cleared_by_kitchen = true
      `, [targetDate]);

      await client.query(`
        UPDATE public.shisha_orders
        SET day_cleared = false,
            updated_at = NOW()
        WHERE business_date = $1::date
          AND day_cleared = true
      `, [targetDate]);
      
      await client.query(`
        UPDATE cashier_queue
        SET shift_cleared = false,
            updated_at = NOW()
        WHERE COALESCE(business_date, (created_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
          AND shift_cleared = true
      `, [targetDate]);
      
      await logActivity(pool, {
        type: 'DAY_REOPENED',
        actor: actor,
        role: 'ACCOUNTANT',
        message: `Day reopened for ${targetDate} by ${actor}. Reason: ${reason || 'Correction needed'}`,
        meta: { date: targetDate, reason, restored_from: closedDay }
      });
      
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['day-status', 'daily-summary', 'accountant-today', 'cashier-queue', 'credits', 'orders', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'day-reopen', businessDate: targetDate },
        eventKey: `day-reopen:${targetDate}`,
      });
      await client.query('COMMIT');

      await invalidateCacheGroups([
        'day-status',
        'daily-summary',
        'accountant-today',
        'cashier-queue',
        'credits',
        'orders',
        'monthly-profit',
        'accounting-reports',
        'historical-summary',
      ]);

      res.json({
        success: true,
        message: `Day ${targetDate} has been successfully reopened. Staff can now resume work.`,
        date: targetDate,
        reopened_by: actor,
        restored_totals: {
          gross: closedDay.gross,
          cash: closedDay.cash,
          card: closedDay.card,
          mtn: closedDay.mtn,
          airtel: closedDay.airtel,
          order_count: closedDay.order_count
        }
      });
      
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    
  } catch (err) {
    console.error('Reopen day error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GET CLOSED DAYS LIST (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/closed-days', async (req, res) => {
  const { limit = 30 } = req.query;
  
  try {
    const result = await pool.query(`
      SELECT 
        closing_date,
        recorded_by,
        gross,
        cash,
        card,
        mtn,
        airtel,
        order_count,
        closed_at
      FROM day_closings
      ORDER BY closing_date DESC
      LIMIT $1
    `, [limit]);
    
    res.json({
      closed_days: result.rows,
      count: result.rows.length,
      message: result.rows.length === 0 ? 'No closed days found' : null
    });
  } catch (err) {
    console.error('Get closed days error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. START BRAND NEW DAY (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/start-new-day', async (req, res) => {
  const { date, started_by, notes } = req.body;
  const targetDate = date || kampalaDate();
  const actor = started_by || 'Accountant';
  
  try {
    const existingSummary = await pool.query(
      `SELECT * FROM daily_summary WHERE summary_date = $1`,
      [targetDate]
    );
    
    const existingClosure = await pool.query(
      `SELECT * FROM day_closings WHERE closing_date = $1`,
      [targetDate]
    );
    
    if (existingSummary.rows.length > 0 && !existingSummary.rows[0].day_closed) {
      return res.status(400).json({ 
        error: `Day ${targetDate} is already open and active.`,
        hint: 'If you want to reset this day, please close it first, then start a new one.'
      });
    }
    
    if (existingClosure.rows.length > 0) {
      return res.status(400).json({ 
        error: `Day ${targetDate} has already been closed and archived.`,
        hint: 'Use "Reopen Day" to restore it, or choose a different date for a new day.'
      });
    }
    
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      
      await client.query(`
        INSERT INTO daily_summary (
          summary_date, total_gross, total_cash, total_card, 
          total_mtn, total_airtel, total_credit, total_mixed, 
          order_count, day_closed, created_at, updated_at
        ) VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, false, NOW(), NOW())
        ON CONFLICT (summary_date) DO UPDATE SET
          total_gross = 0,
          total_cash = 0,
          total_card = 0,
          total_mtn = 0,
          total_airtel = 0,
          total_credit = 0,
          total_mixed = 0,
          order_count = 0,
          day_closed = false,
          closed_by = NULL,
          closed_at = NULL,
          updated_at = NOW()
      `, [targetDate]);
      
      await client.query(`
        UPDATE orders
        SET day_cleared = false,
            is_archived = false,
            updated_at = NOW()
        WHERE COALESCE(business_date, (date AT TIME ZONE 'Africa/Kampala')::date,
                       (timestamp AT TIME ZONE 'Africa/Kampala')::date) = $1::date
      `, [targetDate]);
      
      await client.query(`
        UPDATE kitchen_tickets
        SET cleared_by_kitchen = false,
            cleared_by = NULL,
            cleared_at = NULL,
            updated_at = NOW()
        WHERE ticket_date = $1
      `, [targetDate]);
      
      await logActivity(pool, {
        type: 'NEW_DAY_STARTED',
        actor: actor,
        role: 'ACCOUNTANT',
        message: `Brand new day started for ${targetDate} by ${actor}. All totals initialized to zero.`,
        meta: { date: targetDate, notes }
      });
      
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['day-status', 'daily-summary', 'accountant-today', 'cashier-queue', 'credits', 'orders', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'day-start', businessDate: targetDate },
        eventKey: `day-start:${targetDate}`,
      });
      await client.query('COMMIT');

      await invalidateCacheGroups([
        'day-status',
        'daily-summary',
        'accountant-today',
        'cashier-queue',
        'credits',
        'orders',
        'monthly-profit',
        'accounting-reports',
        'historical-summary',
      ]);

      res.json({
        success: true,
        message: `Brand new day ${targetDate} has been started. All totals are zero.`,
        date: targetDate,
        started_by: actor,
        is_new_day: true
      });
      
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    
  } catch (err) {
    console.error('Start new day error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. 24-HOUR AUTO-RESET CHECK (unchanged)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/auto-reset', async (req, res) => {
  const today = req.businessDate || kampalaDate();
  
  try {
    const todaySummary = await pool.query(
      `SELECT * FROM daily_summary WHERE summary_date = $1`,
      [today]
    );
    
    if (todaySummary.rows.length === 0) {
      await pool.query(`
        INSERT INTO daily_summary (
          summary_date, total_gross, total_cash, total_card, 
          total_mtn, total_airtel, total_credit, total_mixed, 
          order_count, day_closed, created_at, updated_at
        ) VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, false, NOW(), NOW())
      `, [today]);
      
      res.json({
        success: true,
        message: `Auto-reset: New day ${today} initialized`,
        date: today,
        is_new_day: true
      });
    } else {
      res.json({
        success: true,
        message: `Day ${today} already exists`,
        date: today,
        is_new_day: false
      });
    }
  } catch (err) {
    console.error('Auto-reset error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;