/**
 * kitchenRoutes.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Mount in server.js:
 * import kitchenRoutes from './routes/kitchenRoutes.js';
 * app.use('/api/kitchen', kitchenRoutes);
 */

import express from 'express';
import pool    from '../db.js';
import logActivity from '../utils/logsActivity.js';
import notificationService from '../helpers/notificationService.js';
import { resolveNotificationUser } from '../middleware/notificationAuth.js';
import { notifyCashierOfReadyPublicOrder, refreshPublicOrderPreparationStatus } from '../helpers/publicOrderWorkflow.js';
import { getRoutableStationItems, getStationItemsTotal } from '../helpers/confirmedStationItems.js';
import { syncRoutableStationTickets } from '../helpers/stationOrderTickets.js';

const router = express.Router();

// ── Kampala / EAT date helper (UTC+3) ────────────────────────────────────────
function kampalaDate(date = new Date()) {
  return new Date(date.toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }))
    .toISOString().split('T')[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// 1.  POST /api/kitchen/tickets
//     Upsert a ticket. Logs the "Sent to Kitchen" event.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/tickets', async (req, res) => {
  const { order_id, table_name, staff_name, staff_role, items = [], total = 0, status = 'Pending' } = req.body;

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
      .filter(item => !['bar', 'barman', 'barista', 'shisha'].includes(String(item.station || '').toLowerCase()));
    if (!stationItems.length) {
      return res.status(409).json({ error: 'This order has no items routed to the kitchen.' });
    }
    const ticketTotal = getStationItemsTotal(stationItems);
    const result = await pool.query(
      `INSERT INTO kitchen_tickets (order_id, table_name, staff_name, staff_role, items, total, status, ticket_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (order_id) DO UPDATE SET
        items = EXCLUDED.items,
        staff_name = EXCLUDED.staff_name,
        ticket_date = EXCLUDED.ticket_date,
        updated_at = NOW()
       RETURNING *`,
      [order_id, table_name, staff_name || 'System', staff_role || 'WAITER', JSON.stringify(stationItems), ticketTotal || Number(total), status, req.businessDate || kampalaDate()]
    );
    const actor = await resolveNotificationUser(req);
    if (actor?.scope === 'restaurant' && ['WAITER', 'SUPERVISOR', 'MANAGER', 'DIRECTOR', 'KITCHEN_HOD'].includes(actor.role)) {
      void notificationService.sendToRoles(['KITCHEN_HOD', 'CHEF'], {
        type: 'KITCHEN_ORDER',
        title: 'New Kitchen Order',
        body: `Order #${order_id} requires preparation.`,
        department: 'Kitchen',
        referenceId: order_id,
        link: `/kitchen?order=${order_id}`,
      });
    }

    await logActivity(pool, {
      type: 'ORDER',
      actor: staff_name,
      role: staff_role,
      message: `New order sent to kitchen — ${table_name}`,
      meta: { table_name, staff_name, order_id },
    });

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Kitchen upsert error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2a. GET /api/kitchen/tickets/summary  (Must stay BEFORE /tickets/:id)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/tickets/summary', async (req, res) => {
  const date = req.query.date || req.businessDate || kampalaDate();
  try {
    const totalsRes = await pool.query(
      `SELECT
         COUNT(*)                                                    AS ticket_count,
         COALESCE(SUM(t.total), 0)                                   AS total_value,
         COALESCE(SUM(jsonb_array_length(t.items)), 0)               AS total_items,
         COUNT(*) FILTER (WHERE t.status IN ('Ready','Served','Paid')) AS completed_count,
         COUNT(*) FILTER (WHERE t.status = 'Preparing')              AS preparing_count,
         COUNT(*) FILTER (WHERE t.status = 'Pending')                 AS pending_count
       FROM kitchen_tickets t
       JOIN public.orders o ON o.id=t.order_id
       WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0`, [date]
    );

    const chefRes = await pool.query(
      `SELECT ca.assigned_to AS chef, COUNT(*) AS items_handled, MIN(ca.assigned_at) AS first_at, MAX(ca.assigned_at) AS last_at
       FROM chef_assignments ca JOIN kitchen_tickets kt ON ca.ticket_id = kt.id
       JOIN public.orders o ON o.id=kt.order_id
       WHERE kt.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
       GROUP BY ca.assigned_to ORDER BY items_handled DESC`, [date]
    );

    const ticketsRes = await pool.query(
      `SELECT t.id, t.order_id, t.table_name, t.staff_name, t.items, t.total, t.status, t.ready_at, t.cleared_by_kitchen, t.cleared_by, t.cleared_at, t.created_at
       FROM kitchen_tickets t JOIN public.orders o ON o.id=t.order_id
       WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
       ORDER BY t.created_at ASC`, [date]
    );

    res.json({ date, totals: totalsRes.rows[0], chefs: chefRes.rows, tickets: ticketsRes.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2b. GET /api/kitchen/tickets
// ─────────────────────────────────────────────────────────────────────────────
router.get('/tickets', async (req, res) => {
  const date = req.query.date || req.businessDate || kampalaDate();
  try {
    const rawOrderId = req.query.order_id;
    const orderId = rawOrderId === undefined ? null : Number(rawOrderId);
    if (rawOrderId !== undefined && (!Number.isInteger(orderId) || orderId < 1)) {
      return res.status(400).json({ error: 'order_id must be a positive integer.' });
    }
    await syncRoutableStationTickets(pool, 'kitchen', orderId);
    const pastryTicketItemCondition = `(
      LOWER(BTRIM(COALESCE(pastry_ticket_items.item->>'category', ''))) IN ('pastry', 'pastries')
      OR NULLIF(BTRIM(COALESCE(pastry_ticket_items.item->>'needed_by', '')), '') IS NOT NULL
    )`;
    const pastryTicketCondition = `EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(t.items) = 'array' THEN t.items ELSE '[]'::jsonb END
      ) AS pastry_ticket_items(item)
      WHERE ${pastryTicketItemCondition}
    )`;
    const result = req.query.active === 'true'
      ? await pool.query(
        `SELECT t.* FROM kitchen_tickets t
         JOIN public.orders o ON o.id = t.order_id
         WHERE t.status IN ('Pending', 'Preparing', 'Ready')
           AND COALESCE(t.cleared_by_kitchen, false) = false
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
        `SELECT t.* FROM kitchen_tickets t JOIN public.orders o ON o.id=t.order_id
         WHERE t.ticket_date = $1 AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
         ORDER BY t.created_at ASC`, [date]
      );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3.  PATCH /api/kitchen/tickets/:id/status
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/tickets/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status, chef_name } = req.body;

  try {
    const actor = await resolveNotificationUser(req);
    if (!actor) return res.status(401).json({ error: 'Staff sign-in is required.' });
    if (!['KITCHEN_HOD', 'MANAGER', 'DIRECTOR'].includes(actor.role)) {
      return res.status(403).json({ error: 'Claim this item with your PIN and update it in My Production.' });
    }
    if (!['Pending', 'Preparing', 'Ready', 'Served', 'Paid', 'Closed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid kitchen ticket status.' });
    }
    const result = await pool.query(
      `UPDATE kitchen_tickets
       SET status = $1,
           ready_at = CASE WHEN $1 = 'Ready' THEN NOW() ELSE ready_at END,
           updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [status, id]
    );
    const ticket = result.rows[0];
    if (!ticket) return res.status(404).json({ error: 'Kitchen ticket not found.' });
    const publicOrderStatus = await refreshPublicOrderPreparationStatus(ticket.order_id, pool);
    if (publicOrderStatus === 'Ready') await notifyCashierOfReadyPublicOrder(notificationService, ticket.order_id);

    if (status === 'Ready' && actor?.scope === 'restaurant' && ['CHEF', 'KITCHEN_HOD'].includes(actor.role)) {
      try {
        const orderResult = await pool.query('SELECT staff_id FROM public.orders WHERE id = $1', [ticket.order_id]);
        if (orderResult.rows[0]?.staff_id) {
          void notificationService.sendToUser(orderResult.rows[0].staff_id, {
            type: 'ORDER_READY',
            title: 'Kitchen Order Ready',
            body: `Order #${ticket.order_id} is ready for service.`,
            department: 'Kitchen',
            referenceId: ticket.order_id,
            link: `/staff/waiter?order=${ticket.order_id}`,
          });
        }
      } catch (notificationError) {
        console.error('Kitchen ready notification lookup failed:', notificationError.message);
      }
      await logActivity(pool, {
        type: 'ORDER',
        actor: chef_name || 'Kitchen',
        role: 'CHEF',
        message: `KITCHEN READY: ${ticket.table_name} (Order #${ticket.order_id})`,
        meta: { table_name: ticket.table_name },
      });
    }

    res.json(ticket);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4.  PATCH /api/kitchen/tickets/:id/assign-chef
//     Logs which chef is handling specific items.
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/tickets/:id/assign-chef', async (req, res) => {
  res.status(410).json({ error: 'Manual assignments are retired. Claim the item using its station PIN.' });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5.  GET /api/kitchen/chef-assignments
//     Returns all chef assignments with ticket info (table_name, order_id).
//     Used by LiveOrderStatus to show which chef was assigned to each voided item.
//
//     Response shape:
//     [{ id, order_id, item_name, assigned_to, assigned_by, assigned_at, table_name }]
//
//     Frontend lookup key: `${order_id}::${item_name}`
// ─────────────────────────────────────────────────────────────────────────────
router.get('/chef-assignments', async (req, res) => {
  try {
    const actor = await resolveNotificationUser(req);
    if (!actor || actor.scope !== 'restaurant') {
      return res.status(401).json({ error: 'Restaurant staff sign-in is required.' });
    }
    if (!['MANAGER', 'SUPERVISOR', 'DIRECTOR', 'ACCOUNTANT', 'KITCHEN_HOD'].includes(actor.role)) {
      return res.status(403).json({ error: 'You are not authorized to view kitchen production ownership.' });
    }
    const result = await pool.query(`
      SELECT assignment.id, assignment.order_id, assignment.item_name,
             assignment.assigned_to, assignment.assigned_by, assignment.assigned_at,
             COALESCE(ticket.table_name, 'Unknown') AS table_name
      FROM public.chef_assignments assignment
      LEFT JOIN public.kitchen_tickets ticket ON assignment.ticket_id = ticket.id
      WHERE NOT EXISTS (
        SELECT 1 FROM public.restaurant_production_work work
        WHERE work.station='kitchen' AND work.order_id=assignment.order_id
          AND LOWER(work.item_name)=LOWER(assignment.item_name)
      )
      UNION ALL
      SELECT work.id, work.order_id, work.item_name,
             COALESCE(staff.name, work.staff_name) AS assigned_to,
             'PIN claim' AS assigned_by, work.claimed_at AS assigned_at,
             COALESCE(ticket.table_name, work.table_name, 'Unknown') AS table_name
      FROM public.restaurant_production_work work
      LEFT JOIN public.staff staff ON staff.id=work.staff_id
      LEFT JOIN public.kitchen_tickets ticket ON ticket.id=work.ticket_id
      WHERE work.station='kitchen' AND work.staff_id IS NOT NULL
      ORDER BY assigned_at DESC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('Chef assignments fetch error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6.  PATCH /api/kitchen/clear-shift
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/clear-shift', async (req, res) => {
  const { cleared_by = 'Head Chef' } = req.body;
  const date = req.body.date || req.businessDate || kampalaDate();
  const isHistoricalDate = req.businessDateMode === 'HISTORICAL' || date < (req.businessDate || kampalaDate());

  try {
    const result = await pool.query(
      `UPDATE kitchen_tickets
       SET cleared_by_kitchen = TRUE, cleared_at = NOW(), cleared_by = $1, updated_at = NOW()
       WHERE ticket_date = $2
         AND COALESCE(cleared_by_kitchen, false) = false
         AND ($3::boolean = false OR LOWER(COALESCE(status, '')) NOT IN ('pending', 'preparing', 'ready'))
       RETURNING id`,
      [cleared_by, date, isHistoricalDate]
    );

    await logActivity(pool, {
      type: 'SHIFT',
      actor: cleared_by,
      role: 'CHEF',
      message: `Kitchen shift cleared — ${result.rowCount} tickets archived`,
      meta: { cleared_count: result.rowCount, date },
    });

    res.json({ cleared: result.rowCount, cleared_by, date });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;