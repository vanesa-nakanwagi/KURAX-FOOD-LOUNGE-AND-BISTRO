
import express from 'express';
import pool    from '../db.js';
import notificationService from '../helpers/notificationService.js';
import { resolveNotificationUser } from '../middleware/notificationAuth.js';
import { notifyCashierOfReadyPublicOrder, refreshPublicOrderPreparationStatus } from '../helpers/publicOrderWorkflow.js';
import { getRoutableStationItems, getStationItemsTotal } from '../helpers/confirmedStationItems.js';
import { syncRoutableStationTickets } from '../helpers/stationOrderTickets.js';

const router = express.Router();

function kampalaDate(d = new Date()) {
  return new Date(d.toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }))
    .toISOString().split('T')[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// 1.  POST /api/barista/tickets  — upsert
// ─────────────────────────────────────────────────────────────────────────────
router.post('/tickets', async (req, res) => {
  const { order_id, table_name, staff_name, items = [], total = 0, status = 'Pending' } = req.body;

  if (!order_id || !table_name) {
    return res.status(400).json({ error: 'order_id and table_name are required' });
  }

  try {
    const orderResult = await pool.query(
      'SELECT items, public_order_ref, payment_confirmed FROM public.orders WHERE id=$1',
      [order_id]
    );
    if (!orderResult.rows.length) return res.status(404).json({ error: 'Order not found.' });
    const order = orderResult.rows[0];
    if (order.public_order_ref && order.payment_confirmed !== true) {
      return res.status(409).json({ error: 'Website orders can only be sent to stations after cashier payment confirmation.' });
    }
    const orderItems = Array.isArray(order.items) ? order.items : [];
    const stationItems = getRoutableStationItems(orderItems, orderItems, {
      publicOrder: Boolean(order.public_order_ref),
    })
      .filter(item => String(item.station || '').toLowerCase() === 'barista');
    if (!stationItems.length) {
      return res.status(409).json({ error: 'This order has no items routed to the barista station.' });
    }
    const ticketTotal = getStationItemsTotal(stationItems);
    const result = await pool.query(
      `INSERT INTO barista_tickets
         (order_id, table_name, staff_name, items, total, status, ticket_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (order_id) DO UPDATE SET
         items      = EXCLUDED.items,
         staff_name = EXCLUDED.staff_name,
         ticket_date = EXCLUDED.ticket_date,
         updated_at = NOW()
       RETURNING *`,
      [order_id, table_name, staff_name || null, JSON.stringify(stationItems), ticketTotal || Number(total) || 0, status, req.businessDate || kampalaDate()]
    );
    const actor = await resolveNotificationUser(req);
    if (actor?.scope === 'restaurant' && ['WAITER', 'SUPERVISOR', 'MANAGER', 'DIRECTOR', 'BARISTA_HOD'].includes(actor.role)) {
      void notificationService.sendToRoles(['BARISTA_HOD', 'BARISTA'], {
        type: 'BARISTA_ORDER',
        title: 'New Barista Order',
        body: `Order #${order_id} requires preparation.`,
        department: 'Barista',
        referenceId: order_id,
        link: `/barista?order=${order_id}`,
      });
    }
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Barista upsert error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2a. GET /api/barista/tickets/summary  —  registered BEFORE /:id routes
// ─────────────────────────────────────────────────────────────────────────────
router.get('/tickets/summary', async (req, res) => {
  const date = req.query.date || req.businessDate || kampalaDate();
  try {
    // Check if cleared_by_barista column exists
    let clearedColumn = 'cleared_by_barista';
    try {
      const checkColumn = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'barista_tickets' AND column_name = 'cleared_by_barista'
      `);
      if (checkColumn.rows.length === 0) {
        clearedColumn = 'cleared_by';
      }
    } catch (e) {
      clearedColumn = 'cleared_by';
    }

    const totalsRes = await pool.query(
      `SELECT
         COUNT(*)                                                    AS ticket_count,
         COALESCE(SUM(t.total), 0)                                   AS total_value,
         COALESCE(SUM(jsonb_array_length(t.items)), 0)               AS total_items,
         COUNT(*) FILTER (WHERE t.status IN ('Ready','Served','Paid')) AS completed_count,
         COUNT(*) FILTER (WHERE t.status = 'Preparing')              AS preparing_count,
         COUNT(*) FILTER (WHERE t.status = 'Pending')                 AS pending_count
       FROM barista_tickets t
       JOIN public.orders o ON o.id=t.order_id
       WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0`,
      [date]
    );

    const baristaRes = await pool.query(
      `SELECT
         ba.assigned_to              AS barista,
         COUNT(*)                    AS drinks_made,
         MIN(ba.assigned_at)         AS first_at,
         MAX(ba.assigned_at)         AS last_at
       FROM barista_assignments ba
       JOIN barista_tickets bt ON ba.ticket_id = bt.id
       JOIN public.orders o ON o.id=bt.order_id
       WHERE bt.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
       GROUP BY ba.assigned_to
       ORDER BY drinks_made DESC`,
      [date]
    );

    const ticketsRes = await pool.query(
      `SELECT t.id, t.order_id, t.table_name, t.staff_name, t.items,
              t.total, t.status, t.ready_at, t.cleared_at, t.created_at
       FROM barista_tickets t
       JOIN public.orders o ON o.id=t.order_id
       WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
       ORDER BY t.created_at ASC`,
      [date]
    );

    res.json({ date, totals: totalsRes.rows[0], baristas: baristaRes.rows, tickets: ticketsRes.rows });
  } catch (err) {
    console.error('Barista summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2b. GET /api/barista/tickets?date=…
// ─────────────────────────────────────────────────────────────────────────────
router.get('/tickets', async (req, res) => {
  const date = req.query.date || req.businessDate || kampalaDate();
  try {
    const rawOrderId = req.query.order_id;
    const orderId = rawOrderId === undefined ? null : Number(rawOrderId);
    if (rawOrderId !== undefined && (!Number.isInteger(orderId) || orderId < 1)) {
      return res.status(400).json({ error: 'order_id must be a positive integer.' });
    }
    await syncRoutableStationTickets(pool, 'barista', orderId);
    const pastryTicketCondition = `EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END
      ) AS pastry_ticket_items(item)
      WHERE LOWER(BTRIM(COALESCE(pastry_ticket_items.item->>'category', ''))) IN ('pastry', 'pastries')
         OR NULLIF(BTRIM(COALESCE(pastry_ticket_items.item->>'needed_by', '')), '') IS NOT NULL
    )`;
    const result = req.query.active === 'true'
      ? await pool.query(
        `SELECT t.* FROM barista_tickets t
         JOIN public.orders o ON o.id = t.order_id
         WHERE t.status IN ('Pending', 'Preparing', 'Ready')
           AND t.cleared_at IS NULL
           AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
           AND (
             (
               t.ticket_date = $1::date
               AND COALESCE(o.day_cleared, false) = false
               AND COALESCE(o.shift_cleared, false) = false
               AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided', 'closed', 'served')
             )
             OR (
               t.status IN ('Pending', 'Preparing')
               AND ${pastryTicketCondition}
             )
           )
         ORDER BY t.created_at ASC`,
        [date]
      )
      : await pool.query(
        `SELECT t.* FROM barista_tickets t JOIN public.orders o ON o.id=t.order_id
         WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
         ORDER BY t.created_at ASC`,
        [date]
      );
    res.json(result.rows);
  } catch (err) {
    console.error('Barista fetch tickets error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3./api/barista/tickets/:id/status
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/tickets/:id/status', async (req, res) => {
  const { id }     = req.params;
  const { status } = req.body;
  const allowed    = ['Pending','Preparing','Ready','Served','Paid','Closed'];
  if (!allowed.includes(status)) return res.status(400).json({ error: `Invalid status: ${status}` });

  try {
    const actor = await resolveNotificationUser(req);
    if (!actor) return res.status(401).json({ error: 'Staff sign-in is required.' });
    if (!['BARISTA_HOD', 'MANAGER', 'DIRECTOR'].includes(actor.role)) {
      return res.status(403).json({ error: 'Claim this item with your PIN and update it in My Production.' });
    }
    //here we update the status and set ready_at if status is 'Ready'
    const result = await pool.query(
      `UPDATE barista_tickets
       SET status     = $1,
           ready_at   = CASE WHEN $1 = 'Ready' THEN NOW() ELSE ready_at END,
           updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [status, id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Ticket not found' });
    const publicOrderStatus = await refreshPublicOrderPreparationStatus(result.rows[0].order_id, pool);
    if (publicOrderStatus === 'Ready') {
      await notifyCashierOfReadyPublicOrder(notificationService, result.rows[0].order_id);
    }
    if (status === 'Ready' && actor?.scope === 'restaurant' && ['BARISTA', 'BARISTA_HOD'].includes(actor.role)) {
      try {
        const orderResult = await pool.query('SELECT staff_id FROM public.orders WHERE id = $1', [result.rows[0].order_id]);
        if (orderResult.rows[0]?.staff_id) {
          void notificationService.sendToUser(orderResult.rows[0].staff_id, {
            type: 'ORDER_READY',
            title: 'Barista Order Ready',
            body: `Order #${result.rows[0].order_id} is ready for service.`,
            department: 'Barista',
            referenceId: result.rows[0].order_id,
            link: `/staff/waiter?order=${result.rows[0].order_id}`,
          });
        }
      } catch (notificationError) {
        console.error('Barista ready notification lookup failed:', notificationError.message);
      }
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Barista status update error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. /api/barista/tickets/:id/assign-barista
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/tickets/:id/assign-barista', async (req, res) => {
  res.status(410).json({ error: 'Manual assignments are retired. Claim the item using its station PIN.' });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. /api/barista/clear-shift
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/clear-shift', async (req, res) => {
  const { cleared_by = 'Head Barista' } = req.body;
  const date = req.body.date || req.businessDate || kampalaDate();
  const isHistoricalDate = req.businessDateMode === 'HISTORICAL' || date < (req.businessDate || kampalaDate());
  try {
    const result = await pool.query(
      `UPDATE barista_tickets
       SET cleared_at    = NOW(),
           cleared_by    = $1,
           updated_at    = NOW()
       WHERE ticket_date = $2
         AND cleared_at IS NULL
         AND ($3::boolean = false OR LOWER(COALESCE(status, '')) NOT IN ('pending', 'preparing', 'ready'))
       RETURNING id`,
      [cleared_by, date, isHistoricalDate]
    );
    console.log(`Barista shift cleared by ${cleared_by} — ${result.rowCount} ticket(s) archived`);
    res.json({ cleared: result.rowCount, cleared_by, date });
  } catch (err) {
    console.error('Clear barista shift error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;