import express from 'express';
import pool from '../db.js';
import { readSessionToken } from '../middleware/sessionTokens.js';
import {
  allocateDepartmentCreditAmounts,
  normalizeDepartmentSalesSummary,
  roundDepartmentSalesRows,
  summarizeDepartmentCredits,
} from '../helpers/departmentCreditSummary.js';
import {
  stationSenderNameSql,
  syncRoutableStationTickets,
} from '../helpers/stationOrderTickets.js';
import {
  orderItemCashierAdjustedUnitPriceSql,
  orderItemDiscountAmountSql,
  orderItemGrossAmountSql,
  orderItemNetAmountSql,
  orderItemNetSalesAmountSql,
  orderItemPayableAmountSql,
  orderItemSalesRecognizedSql,
  orderItemUnitPriceSql,
} from '../helpers/orderItemSalesAmounts.js';
import {
  collectedFinancialItemSql,
  recognizedFinancialItemSql,
} from '../helpers/monthlyFinancials.js';
import { hashStaffPin } from '../helpers/staffPin.js';
import { assertPinIsAvailable } from '../helpers/pinUniqueness.js';
import { ensureTicketWork } from './productionRoutes.js';
import { departmentTicketDateFilterSql } from '../helpers/departmentTicketFilters.js';

const router = express.Router();
const MANAGEMENT_ROLES = ['DIRECTOR', 'MANAGER', 'ACCOUNTANT'];
export const DEPARTMENTS = {
  kitchen: { label: 'Kitchen', station: 'KITCHEN', hodRole: 'KITCHEN_HOD', staffRole: 'CHEF', table: 'kitchen_tickets', assignments: 'chef_assignments', paidItemFilter: "LOWER(COALESCE(item->>'station','kitchen')) NOT IN ('barman','bar','barista','shisha')" },
  bar: { label: 'Bar', station: 'BARMAN', hodRole: 'BAR_HOD', staffRole: 'BARMAN', table: 'barman_tickets', assignments: 'barman_assignments', paidItemFilter: "LOWER(COALESCE(item->>'station','')) IN ('barman','bar')" },
  barista: { label: 'Barista', station: 'BARISTA', hodRole: 'BARISTA_HOD', staffRole: 'BARISTA', table: 'barista_tickets', assignments: 'barista_assignments', paidItemFilter: "LOWER(COALESCE(item->>'station',''))='barista'" },
};

function fail(res, status, message) {
  return res.status(status).json({ error: message });
}

async function authenticate(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  if (!token) return fail(res, 401, 'Sign in to access department management.');

  try {
    const session = readSessionToken(token);
    if (session.scope !== 'restaurant' || !session.id) return fail(res, 401, 'Invalid staff session.');
    const result = await pool.query(
      'SELECT id, name, email, role, is_active FROM public.staff WHERE id=$1',
      [session.id]
    );
    const staff = result.rows[0];
    if (!staff || staff.is_active === false || staff.role !== session.role) {
      return fail(res, 401, 'Staff account is inactive or has changed.');
    }
    req.actor = staff;
    return next();
  } catch {
    return fail(res, 401, 'Session expired. Sign in again.');
  }
}

router.use(authenticate);

function departmentFor(value) {
  return DEPARTMENTS[String(value || '').toLowerCase()];
}

function excludesPaymentMirror(orderAlias) {
  return `COALESCE(jsonb_array_length(${orderAlias}.original_order_ids), 0) = 0`;
}

async function inventoryReport(station, from, to) {
  const consumptionStationFilter = station === 'KITCHEN'
    ? "UPPER(COALESCE(NULLIF(ic.station,''), NULLIF(ii.station,''), 'KITCHEN')) NOT IN ('BARMAN','BAR','BARISTA','SHISHA')"
    : station === 'BARMAN'
      ? "UPPER(COALESCE(NULLIF(ic.station,''), NULLIF(ii.station,''), '')) IN ('BARMAN','BAR')"
      : "UPPER(COALESCE(NULLIF(ic.station,''), NULLIF(ii.station,''), '')) = 'BARISTA'";
  const wasteStationFilter = station === 'KITCHEN'
    ? "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), 'KITCHEN')) NOT IN ('BARMAN','BAR','BARISTA','SHISHA')"
    : station === 'BARMAN'
      ? "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), '')) IN ('BARMAN','BAR')"
      : "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), '')) = 'BARISTA'";
  const result = await pool.query(
    `WITH department_usage AS (
       SELECT 'CONSUMPTION' AS transaction_type, ii.item_name, ic.unit,
              SUM(ic.quantity) AS quantity, SUM(ic.quantity * ii.unit_cost) AS value
       FROM public.inventory_consumptions ic
       JOIN public.inventory_items ii ON ii.id = ic.item_id
       WHERE ic.business_date BETWEEN $1::date AND $2::date
         AND ${consumptionStationFilter}
         AND UPPER(COALESCE(ii.station, '')) <> 'SHISHA'
       GROUP BY ii.item_name, ic.unit
       UNION ALL
       SELECT 'WASTE' AS transaction_type, ii.item_name, it.unit,
              SUM(it.quantity) AS quantity, SUM(it.total_value) AS value
       FROM public.inventory_transactions it
       JOIN public.inventory_items ii ON ii.id = it.item_id
       WHERE it.transaction_type = 'WASTE'
         AND it.business_date BETWEEN $1::date AND $2::date
         AND ${wasteStationFilter}
         AND UPPER(COALESCE(ii.station, '')) <> 'SHISHA'
       GROUP BY ii.item_name, it.unit
     )
     SELECT transaction_type, item_name, unit, SUM(quantity) AS quantity, SUM(value) AS value
     FROM department_usage
     GROUP BY transaction_type, item_name, unit
     ORDER BY item_name, transaction_type`,
    [from, to]
  );
  const consumption = result.rows.filter((row) => row.transaction_type === 'CONSUMPTION');
  const waste = result.rows.filter((row) => row.transaction_type === 'WASTE');
  const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  return {
    cogs: sum(consumption, 'value'),
    consumption_value: sum(consumption, 'value'),
    consumption_quantity: sum(consumption, 'quantity'),
    waste: sum(waste, 'value'),
    waste_quantity: sum(waste, 'quantity'),
    inventory_usage: consumption.map((row) => ({ item_name: row.item_name, unit: row.unit, quantity: Number(row.quantity || 0), value: Number(row.value || 0) })),
  };
}

function departmentOrderItemsSource(department) {
  const item = 'order_items.item';
  return {
    item,
    recognizedItem: recognizedFinancialItemSql(item, 'o'),
    fromWhere: `FROM public.orders o
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items,'[]'::jsonb)) AS order_items(item)
      WHERE EXISTS (
          SELECT 1
          FROM public.${department.table} report_ticket
          WHERE report_ticket.order_id = o.id
            AND report_ticket.ticket_date BETWEEN $1::date AND $2::date
        )
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided','cancelled')
        AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
        AND LOWER(COALESCE(${item}->>'station','')) <> 'shisha'
        AND COALESCE(${item}->>'voidProcessed','false') <> 'true'
        AND UPPER(COALESCE(${item}->>'status','')) <> 'VOIDED'
        AND ${department.paidItemFilter.replaceAll('item->>', `${item}->>`)}`,
  };
}

export async function departmentOrderSalesSummary(department, from, to) {
  const source = departmentOrderItemsSource(department);
  const grossAmount = orderItemGrossAmountSql(source.item);
  const netSalesAmount = orderItemNetSalesAmountSql(source.item);
  const discountAmount = orderItemDiscountAmountSql(source.item);
  const collectedAmount = collectedFinancialItemSql(source.item, 'o');
  const result = await pool.query(
    `SELECT
       COUNT(DISTINCT o.id)::int AS total_orders,
       COALESCE(SUM(${grossAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS total_sales,
       COALESCE(SUM(${grossAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS total_order_value,
       COALESCE(SUM(${netSalesAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS payable_amount,
       COALESCE(SUM(${discountAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS discount_amount,
       COALESCE(SUM(GREATEST(COALESCE(NULLIF(${source.item}->>'complimentaryWaivedAmount','')::numeric,0),0))
         FILTER (WHERE ${source.recognizedItem}),0) AS complimentary_waived_amount,
       COALESCE(SUM(GREATEST(COALESCE(NULLIF(${source.item}->>'specialBillDiscountAmount','')::numeric,0),0))
         FILTER (WHERE ${source.recognizedItem}),0) AS special_bill_discount_amount,
       COALESCE(SUM(${collectedAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS amount_collected,
       COALESCE(SUM(${collectedAmount}) FILTER (WHERE ${source.recognizedItem}),0) AS actual_revenue_collected
     ${source.fromWhere}`,
    [from, to]
  );
  return result.rows[0] || {};
}

async function menuItemReport(department, from, to) {
  const reportItem = 'COALESCE(source_item.item, ticket_items.item)';
  const recognizedItem = orderItemSalesRecognizedSql(reportItem);
  const menuItemAmount = `(${orderItemNetAmountSql(reportItem)}
    + COALESCE(NULLIF((${reportItem})->>'complimentaryWaivedAmount','')::numeric,0))`;
  const complimentaryOriginalAmount = orderItemGrossAmountSql(reportItem);
  const orderItemsSource = departmentOrderItemsSource(department);
  const orderItemGrossAmount = orderItemGrossAmountSql(orderItemsSource.item);
  const [salesResult, voidedResult, complimentaryResult] = await Promise.all([pool.query(
    `SELECT ${orderItemsSource.item}->>'name' AS menu_item,
           COALESCE(SUM(${orderItemGrossAmount}),0) AS sales,
            COALESCE(SUM(COALESCE(NULLIF(${orderItemsSource.item}->>'quantity','')::numeric,1)),0) AS quantity
     ${orderItemsSource.fromWhere}
      AND ${orderItemsSource.recognizedItem}
     GROUP BY ${orderItemsSource.item}->>'name'
     ORDER BY sales DESC, menu_item`,
    [from, to]
  ), pool.query(
    `SELECT vr.item_name AS menu_item,
            COALESCE(SUM(COALESCE(vr.original_price,0) * COALESCE(vr.original_quantity,1)),0) AS voided_total,
            COALESCE(SUM(COALESCE(vr.original_quantity,1)),0) AS voided_quantity
     FROM public.void_requests vr
     JOIN public.orders report_order ON report_order.id = vr.order_id
     WHERE vr.status = 'Approved'
       AND COALESCE(
         report_order.business_date,
         (COALESCE(report_order.timestamp, report_order.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
       ) BETWEEN $1::date AND $2::date
       AND EXISTS (
         SELECT 1
         FROM public.${department.table} t
         JOIN public.orders o ON o.id=t.order_id
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb)) AS ticket_items(item)
         WHERE t.order_id = vr.order_id
           AND ${excludesPaymentMirror('o')}
           AND LOWER(BTRIM(COALESCE(item->>'name',''))) = LOWER(BTRIM(vr.item_name))
           AND ${department.paidItemFilter}
       )
     GROUP BY vr.item_name`,
    [from, to]
  ), pool.query(
   `SELECT ticket_items.item->>'name' AS menu_item,
           COALESCE(SUM(COALESCE(NULLIF(ticket_items.item->>'quantity','')::numeric,1)) FILTER (
              WHERE COALESCE(source_item.item->>'complimentary','false') = 'true'
            ),0) AS complimentary_quantity,
           COALESCE(SUM(COALESCE(NULLIF(ticket_items.item->>'quantity','')::numeric,1)) FILTER (
              WHERE COALESCE(source_item.item->>'complimentary','false') = 'true'
                AND COALESCE(NULLIF(source_item.item->>'complimentaryWaivedAmount','')::numeric,0)
                  >= ${complimentaryOriginalAmount}
            ),0) AS fully_waived_quantity,
           COALESCE(SUM(COALESCE(NULLIF(ticket_items.item->>'quantity','')::numeric,1)) FILTER (
              WHERE COALESCE(source_item.item->>'complimentary','false') = 'true'
                AND COALESCE(NULLIF(source_item.item->>'complimentaryWaivedAmount','')::numeric,0)
                  < ${complimentaryOriginalAmount}
            ),0) AS partially_waived_quantity,
            COALESCE(SUM(COALESCE(NULLIF(source_item.item->>'complimentaryWaivedAmount','')::numeric,0))
              FILTER (WHERE COALESCE(source_item.item->>'complimentary','false') = 'true'),0) AS waived_amount
     FROM public.${department.table} t
     LEFT JOIN public.orders o ON o.id=t.order_id
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
       WITH ORDINALITY AS ticket_items(item, ordinality)
     LEFT JOIN LATERAL (
       SELECT order_items.item
       FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
         WITH ORDINALITY AS order_items(item, ordinality)
       WHERE order_items.ordinality - 1 = COALESCE(
         NULLIF(ticket_items.item->>'_orderItemIndex','')::int,
         ticket_items.ordinality - 1
       )
       LIMIT 1
     ) source_item ON true
     WHERE t.ticket_date BETWEEN $1::date AND $2::date
       AND ${excludesPaymentMirror('o')}
       AND COALESCE(ticket_items.item->>'voidProcessed','false') <> 'true'
       AND UPPER(COALESCE(ticket_items.item->>'status','')) <> 'VOIDED'
       AND ${approvedVoidExclusion('t.order_id', 'ticket_items.item')}
       AND ${recognizedItem}
       AND ${department.paidItemFilter.replaceAll('item->>', `(${reportItem})->>`)}
       AND COALESCE(source_item.item->>'complimentary','false') = 'true'
     GROUP BY ticket_items.item->>'name'`,
    [from, to]
  )]);
  const rows = new Map();
  for (const row of salesResult.rows) {
    rows.set(row.menu_item, {
      menu_item: row.menu_item,
      sales: Number(row.sales || 0),
      quantity: Number(row.quantity || 0),
      voided_total: 0,
      voided_quantity: 0,
      complimentary_quantity: 0,
      fully_waived_quantity: 0,
      partially_waived_quantity: 0,
      complimentary_waived_amount: 0,
    });
  }
  for (const row of voidedResult.rows) {
    const menuItem = rows.get(row.menu_item) || {
      menu_item: row.menu_item,
      sales: 0,
      quantity: 0,
      voided_total: 0,
      voided_quantity: 0,
      complimentary_quantity: 0,
      fully_waived_quantity: 0,
      partially_waived_quantity: 0,
      complimentary_waived_amount: 0,
    };
    menuItem.voided_total = Number(row.voided_total || 0);
    menuItem.voided_quantity = Number(row.voided_quantity || 0);
    rows.set(row.menu_item, menuItem);
  }
  for (const row of complimentaryResult.rows) {
    const menuItem = rows.get(row.menu_item) || {
      menu_item: row.menu_item,
      sales: 0,
      quantity: 0,
      voided_total: 0,
      voided_quantity: 0,
    };
    menuItem.complimentary_quantity = Number(row.complimentary_quantity || 0);
    menuItem.fully_waived_quantity = Number(row.fully_waived_quantity || 0);
    menuItem.partially_waived_quantity = Number(row.partially_waived_quantity || 0);
    menuItem.complimentary_waived_amount = Number(row.waived_amount || 0);
    rows.set(row.menu_item, menuItem);
  }
  return [...rows.values()].sort((a, b) => b.sales - a.sales || a.menu_item.localeCompare(b.menu_item));
}

async function departmentVoidedTotals(department, from, to) {
  const voidItemUnitPrice = orderItemCashierAdjustedUnitPriceSql('void_item.item');
  const isUnitVoidRequest = `vr.item_name ~* (' ' || CHR(183) || ' Unit [0-9]+$')`;
  const voidQuantity = `COALESCE(
    NULLIF(vr.original_quantity, 0),
    CASE WHEN ${isUnitVoidRequest} THEN 1
      ELSE NULLIF(void_item.item->>'quantity', '')::numeric
    END,
    1
  )`;
  const result = await pool.query(
    `SELECT COALESCE(SUM(
              COALESCE(NULLIF(vr.original_price, 0), ${voidItemUnitPrice}, 0) * (${voidQuantity})
            ),0) AS voided_total,
            COALESCE(SUM(${voidQuantity}),0) AS voided_quantity
     FROM public.void_requests vr
     JOIN public.orders report_order ON report_order.id = vr.order_id
     CROSS JOIN LATERAL (
       SELECT ticket_items.item
       FROM public.${department.table} t
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
         WITH ORDINALITY AS ticket_items(item, ordinality)
       WHERE t.order_id = vr.order_id
         AND (
           ticket_items.item->>'voidRequestId' = vr.id::text
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(CASE
               WHEN jsonb_typeof(ticket_items.item->'unitStates') = 'array'
                 THEN ticket_items.item->'unitStates'
               ELSE '[]'::jsonb
             END) AS unit_state(value)
             WHERE unit_state.value->>'voidRequestId' = vr.id::text
           )
           OR LOWER(BTRIM(COALESCE(ticket_items.item->>'name',''))) = LOWER(BTRIM(
             REGEXP_REPLACE(vr.item_name, ' ' || CHR(183) || ' Unit [0-9]+$', '', 'i')
           ))
         )
       ORDER BY CASE
         WHEN ticket_items.item->>'voidRequestId' = vr.id::text THEN 0
         WHEN EXISTS (
           SELECT 1
           FROM jsonb_array_elements(CASE
             WHEN jsonb_typeof(ticket_items.item->'unitStates') = 'array'
               THEN ticket_items.item->'unitStates'
             ELSE '[]'::jsonb
           END) AS unit_state(value)
           WHERE unit_state.value->>'voidRequestId' = vr.id::text
         ) THEN 0
         ELSE 1
       END, ticket_items.ordinality
       LIMIT 1
     ) void_item
     WHERE vr.status = 'Approved'
       AND COALESCE(
         report_order.business_date,
         (COALESCE(report_order.timestamp, report_order.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
       ) BETWEEN $1::date AND $2::date
     `,
    [from, to]
  );
  return {
    voided_total: Number(result.rows[0]?.voided_total || 0),
    voided_quantity: Number(result.rows[0]?.voided_quantity || 0),
  };
}

async function departmentVoidedCostReport(department, from, to) {
  const ticketItemFilter = department.paidItemFilter.replaceAll('item->>', 'ticket_items.item->>');
  const transactionStationFilter = department.station === 'KITCHEN'
    ? "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), 'KITCHEN')) NOT IN ('BARMAN','BAR','BARISTA','SHISHA')"
    : department.station === 'BARMAN'
      ? "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), '')) IN ('BARMAN','BAR')"
      : "UPPER(COALESCE(NULLIF(it.station,''), NULLIF(ii.station,''), '')) = 'BARISTA'";
  const result = await pool.query(
    `WITH report_void_orders AS (
      SELECT DISTINCT request.order_id
      FROM public.void_requests request
      JOIN public.orders source_order ON source_order.id = request.order_id
      WHERE request.status = 'Approved'
        AND COALESCE(
          source_order.business_date,
          (COALESCE(source_order.timestamp, source_order.created_at, request.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
        ) BETWEEN $1::date AND $2::date
     ),
     approved_voids AS (
       SELECT request.id, request.order_id, request.item_name, request.resolved_at,
              ROW_NUMBER() OVER (
                PARTITION BY request.order_id, LOWER(BTRIM(request.item_name))
                ORDER BY request.resolved_at, request.id
              ) AS void_sequence
       FROM public.void_requests request
       JOIN report_void_orders report_order ON report_order.order_id = request.order_id
       WHERE request.status = 'Approved'
     ),
     voided_order_items AS (
       SELECT o.id AS order_id,
              (order_items.ordinality - 1)::int AS item_index,
              order_items.item,
              NULL::jsonb AS unit_state,
              order_items.item->>'name' AS menu_item,
              ROW_NUMBER() OVER (
                PARTITION BY o.id, LOWER(BTRIM(COALESCE(order_items.item->>'name','')))
                ORDER BY order_items.ordinality
              ) AS item_sequence
       FROM report_void_orders report_order
       JOIN public.orders o ON o.id = report_order.order_id
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
         WITH ORDINALITY AS order_items(item, ordinality)
       WHERE COALESCE(jsonb_typeof(order_items.item->'unitStates'),'') <> 'array'
         AND (COALESCE(order_items.item->>'voidProcessed','false') = 'true'
          OR UPPER(COALESCE(order_items.item->>'status','')) = 'VOIDED')
       UNION ALL
       SELECT o.id AS order_id,
              (order_items.ordinality - 1)::int AS item_index,
              order_items.item,
              unit_state.value AS unit_state,
              order_items.item->>'name' AS menu_item,
              unit_state.ordinality::int AS item_sequence
       FROM report_void_orders report_order
       JOIN public.orders o ON o.id = report_order.order_id
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
         WITH ORDINALITY AS order_items(item, ordinality)
       CROSS JOIN LATERAL jsonb_array_elements(order_items.item->'unitStates')
         WITH ORDINALITY AS unit_state(value, ordinality)
       WHERE jsonb_typeof(order_items.item->'unitStates') = 'array'
         AND COALESCE(unit_state.value->>'voidProcessed','false') = 'true'
     ),
     matched_voids AS (
       SELECT item.order_id, item.item_index, item.menu_item, request.id AS void_request_id
       FROM voided_order_items item
       JOIN approved_voids request
         ON request.order_id = item.order_id
        AND LOWER(BTRIM(REGEXP_REPLACE(request.item_name, ' *· Unit [0-9]+$', '')))
          = LOWER(BTRIM(item.menu_item))
        AND (
          CASE
            WHEN COALESCE(COALESCE(item.unit_state->>'voidRequestId', item.item->>'voidRequestId'),'') ~ '^[0-9]+$'
              THEN COALESCE(item.unit_state->>'voidRequestId', item.item->>'voidRequestId')::int
            ELSE NULL
          END = request.id
          OR (
            COALESCE(COALESCE(item.unit_state->>'voidRequestId', item.item->>'voidRequestId'),'') !~ '^[0-9]+$'
            AND item.item_sequence = request.void_sequence
          )
        )
       WHERE EXISTS (
           SELECT 1
           FROM public.${department.table} t
           JOIN public.orders o ON o.id = t.order_id
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
             WITH ORDINALITY AS ticket_items(item, ordinality)
           WHERE t.order_id = item.order_id
             AND ${excludesPaymentMirror('o')}
             AND LOWER(BTRIM(COALESCE(ticket_items.item->>'name',''))) = LOWER(BTRIM(item.menu_item))
             AND (
               CASE
                 WHEN COALESCE(ticket_items.item->>'_orderItemIndex','') ~ '^[0-9]+$'
                   THEN (ticket_items.item->>'_orderItemIndex')::int
                 ELSE NULL
               END = item.item_index
               OR COALESCE(ticket_items.item->>'_orderItemIndex','') !~ '^[0-9]+$'
             )
             AND ${ticketItemFilter}
         )
     )
     SELECT matched.menu_item,
            COALESCE(SUM(cost.net_cost),0) AS voided_cogs,
            COUNT(*) FILTER (
              WHERE cost.transaction_count = 0 OR cost.has_missing_cost
            )::int AS voided_cogs_review_count
     FROM matched_voids matched
     CROSS JOIN LATERAL (
       SELECT GREATEST(COALESCE(SUM(
                CASE WHEN it.transaction_type = 'REVERSAL'
                  THEN -COALESCE(it.total_value,0)
                  ELSE COALESCE(it.total_value,0)
                END
              ),0),0) AS net_cost,
              COUNT(*) AS transaction_count,
              COALESCE(BOOL_OR(COALESCE(it.unit_cost,0) <= 0),false) AS has_missing_cost
       FROM public.inventory_transactions it
       JOIN public.inventory_items ii ON ii.id = it.item_id
       WHERE it.order_id = matched.order_id
         AND ${transactionStationFilter}
         AND (
           (it.transaction_type = 'CONSUMPTION'
             AND it.reference_number LIKE 'ORDER-' || matched.order_id::text || '-ITEM-' || matched.item_index::text || '-%')
           OR (it.transaction_type = 'REVERSAL'
             AND it.reference_number LIKE 'REV-ORDER-' || matched.order_id::text || '-ITEM-' || matched.item_index::text || '-%')
           OR (it.transaction_type = 'WASTE'
             AND it.reference_number LIKE 'WASTE-ORDER-' || matched.order_id::text || '-VOID-' || matched.void_request_id::text || '-ITEM-' || matched.item_index::text || '-%')
         )
     ) cost
     GROUP BY matched.menu_item`,
    [from, to]
  );
  return result.rows.map((row) => ({
    menu_item: row.menu_item,
    voided_cogs: Number(row.voided_cogs || 0),
    voided_cogs_review_count: Number(row.voided_cogs_review_count || 0),
  }));
}

function addVoidedCogs(menuItems, voidedCostRows) {
  const costsByItem = new Map(
    voidedCostRows.map((row) => [String(row.menu_item || '').trim().toLowerCase(), Number(row.voided_cogs || 0)])
  );
  const reviewsByItem = new Map(
    voidedCostRows.map((row) => [String(row.menu_item || '').trim().toLowerCase(), Number(row.voided_cogs_review_count || 0)])
  );
  return menuItems.map((item) => ({
    ...item,
    voided_cogs: costsByItem.get(String(item.menu_item || '').trim().toLowerCase()) || 0,
    voided_cogs_review_count: reviewsByItem.get(String(item.menu_item || '').trim().toLowerCase()) || 0,
  }));
}

async function productionStaffReport(department, from, to) {
  const station = {
    kitchen_tickets: 'kitchen',
    barman_tickets: 'bar',
    barista_tickets: 'barista',
  }[department.table];
  const unitPrice = orderItemCashierAdjustedUnitPriceSql('source_item.value');
  await ensureTicketWork(pool, station);
  const result = await pool.query(
    `SELECT COALESCE(staff.name, work.staff_name, 'Unclaimed') AS claimed_by,
            COUNT(*) FILTER (WHERE work.staff_id IS NOT NULL)::int AS items_claimed,
            COUNT(*) FILTER (WHERE work.status='Completed')::int AS completed_items,
            COALESCE(SUM(approved_voids.voided_items),0)::int AS voided_items,
            COALESCE(SUM(approved_voids.voided_quantity),0) AS voided_quantity,
            COALESCE(SUM(approved_voids.voided_total),0) AS voided_total,
            COALESCE(SUM(item.unit_price * work.quantity) FILTER (WHERE work.staff_id IS NOT NULL),0) AS production_value
     FROM public.restaurant_production_work work
     JOIN public.${department.table} ticket ON ticket.id=work.ticket_id
     JOIN public.orders source_order ON source_order.id=work.order_id
     LEFT JOIN public.staff staff ON staff.id=work.staff_id
     LEFT JOIN LATERAL (
       SELECT source_item.value AS order_item, ${unitPrice} AS unit_price
       FROM jsonb_array_elements(COALESCE(source_order.items, ticket.items, '[]'::jsonb))
         WITH ORDINALITY AS source_item(value, ordinality)
       WHERE COALESCE(NULLIF(source_item.value->>'_orderItemIndex','')::integer, source_item.ordinality - 1) = work.item_index
       LIMIT 1
     ) item ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(vr.id)::int AS voided_items,
              COALESCE(SUM(COALESCE(NULLIF(vr.original_quantity, 0), 1)),0) AS voided_quantity,
              COALESCE(SUM(
                COALESCE(NULLIF(vr.original_price, 0), item.unit_price, 0)
                * COALESCE(NULLIF(vr.original_quantity, 0), 1)
              ),0) AS voided_total
       FROM public.void_requests vr
       WHERE vr.order_id = work.order_id
         AND UPPER(COALESCE(vr.status,'')) = 'APPROVED'
         AND (
           item.order_item->>'voidRequestId' = vr.id::text
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(CASE
               WHEN jsonb_typeof(item.order_item->'unitStates') = 'array'
                 THEN item.order_item->'unitStates'
               ELSE '[]'::jsonb
             END) AS unit_state(value)
             WHERE unit_state.value->>'voidRequestId' = vr.id::text
           )
           OR (
             LOWER(BTRIM(COALESCE(item.order_item->>'name',''))) = LOWER(BTRIM(
               REGEXP_REPLACE(vr.item_name, ' ' || CHR(183) || ' Unit [0-9]+$', '', 'i')
             ))
             AND NOT EXISTS (
               SELECT 1
               FROM jsonb_array_elements(COALESCE(source_order.items, '[]'::jsonb)) AS candidate(item)
               WHERE candidate.item->>'voidRequestId' = vr.id::text
                  OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements(CASE
                      WHEN jsonb_typeof(candidate.item->'unitStates') = 'array'
                        THEN candidate.item->'unitStates'
                      ELSE '[]'::jsonb
                    END) AS candidate_unit(value)
                    WHERE candidate_unit.value->>'voidRequestId' = vr.id::text
                  )
             )
           )
         )
     ) approved_voids ON true
     WHERE work.station=$3
       AND ${excludesPaymentMirror('source_order')}
       AND COALESCE(
         source_order.business_date,
         ticket.ticket_date,
         (COALESCE(source_order.timestamp, source_order.created_at, work.order_created_at, work.created_at) AT TIME ZONE 'Africa/Kampala')::date
       ) BETWEEN $1::date AND $2::date
       AND (work.staff_id IS NOT NULL OR approved_voids.voided_items > 0)
     GROUP BY COALESCE(staff.name, work.staff_name, 'Unclaimed')
     ORDER BY items_claimed DESC, claimed_by`,
    [from, to, station]
  );
  return result.rows.map((row) => ({
    ...row,
    items_claimed: Number(row.items_claimed || 0),
    completed_items: Number(row.completed_items || 0),
    voided_items: Number(row.voided_items || 0),
    voided_quantity: Number(row.voided_quantity || 0),
    voided_total: Number(row.voided_total || 0),
    production_value: Number(row.production_value || 0),
  }));
}

async function departmentCreditPortions(department, from, to) {
  const itemFilter = department.paidItemFilter.replaceAll('item->>', 'source_items.item->>');
  const payableItemAmount = orderItemPayableAmountSql('source_items.item');
  const selectedCreditItem = `(
    (NULLIF(q.item->>'_orderItemIndex','') IS NOT NULL
      AND source_items.ordinality - 1 = NULLIF(q.item->>'_orderItemIndex','')::int)
    OR (NULLIF(q.item->>'_orderItemIndex','') IS NULL
      AND LOWER(TRIM(COALESCE(source_items.item->>'name',''))) =
          LOWER(TRIM(COALESCE(q.item->>'name',''))))
  )`;
  const creditCoveredItem = `(
    (q.is_item IS TRUE AND (
      ${selectedCreditItem}
      OR LOWER(TRIM(COALESCE(source_items.item->>'name',''))) =
         LOWER(TRIM(COALESCE(c.label,'')))
      OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'
    ))
    OR (q.id IS NOT NULL AND q.is_item IS NOT TRUE)
    OR (q.id IS NULL
      AND (source_items.item->>'creditRequested'='true'
        OR source_items.item->>'creditApproved'='true'
        OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'))
  )`;
  const result = await pool.query(
    `SELECT DISTINCT c.id, c.amount,
            COALESCE((
              SELECT SUM(credit_settlement.amount_paid)
              FROM public.credit_settlements credit_settlement
              WHERE credit_settlement.credit_id = c.id
            ), c.amount_paid, 0) AS amount_paid,
            c.status, c.paid, c.label AS credit_label,
            q.item->>'name' AS credit_item_name, q.is_item AS is_item_credit,
            allocation.department_item_amount, allocation.total_item_amount,
            (q.id IS NULL) AS legacy_credit
     FROM public.${department.table} t
     JOIN public.orders o ON o.id = t.order_id
     JOIN public.credits c ON
       c.order_id = t.order_id
       OR EXISTS (
         SELECT 1
         FROM public.cashier_queue cq
         WHERE cq.id = c.cashier_queue_id
           AND cq.order_ids::jsonb @> jsonb_build_array(o.id)
       )
     LEFT JOIN public.cashier_queue q ON q.id = c.cashier_queue_id
     CROSS JOIN LATERAL (
       SELECT
         COALESCE(SUM(${payableItemAmount}) FILTER (
           WHERE ${creditCoveredItem} AND ${itemFilter}
         ),0) AS department_item_amount,
         COALESCE(SUM(${payableItemAmount}) FILTER (WHERE ${creditCoveredItem}),0) AS total_item_amount
       FROM jsonb_array_elements(COALESCE(o.items, '[]'::jsonb))
         WITH ORDINALITY AS source_items(item, ordinality)
       WHERE COALESCE(source_items.item->>'voidProcessed','false') <> 'true'
         AND UPPER(COALESCE(source_items.item->>'status','')) <> 'VOIDED'
     ) allocation
     WHERE t.ticket_date BETWEEN $1::date AND $2::date
       AND (
         (q.id IS NOT NULL AND allocation.department_item_amount > 0)
         OR (q.id IS NULL AND EXISTS (
         SELECT 1
         FROM jsonb_array_elements(COALESCE(t.items, '[]'::jsonb)) AS ticket_items(item)
         WHERE LOWER(TRIM(COALESCE(ticket_items.item->>'name', ''))) = LOWER(TRIM(COALESCE(c.label, '')))
           AND ${department.paidItemFilter.replaceAll('item->>', 'ticket_items.item->>')}
         ))
       )`,
    [from, to]
  );
  const allocatedCredits = result.rows.map((credit) => (
    credit.legacy_credit
      ? credit
      : allocateDepartmentCreditAmounts(credit, credit.department_item_amount, credit.total_item_amount)
  ));
  const outstandingCreditBalance = summarizeDepartmentCredits(allocatedCredits).outstanding_credit_balance;
  const creditPortionAmount = allocatedCredits.reduce(
    (total, credit) => total + Math.max(0, Number(credit.amount) || 0),
    0
  );
  return {
    credit_portion_amount: creditPortionAmount,
    outstanding_credit_balance: outstandingCreditBalance,
  };
}

export function departmentPaymentJoin(department) {
  const payableItemAmount = orderItemPayableAmountSql('source_items.item');
  const unitPaidAmount = `COALESCE((
    SELECT SUM(COALESCE(NULLIF(unit_state.value->>'paidAmount','')::numeric,0))
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(source_items.item->'unitStates') = 'array'
        THEN source_items.item->'unitStates'
      ELSE '[]'::jsonb
    END) AS unit_state(value)
  ),0)`;
  const selectedCreditItem = `(
    (NULLIF(credit_queue.item->>'_orderItemIndex','') IS NOT NULL
      AND source_items.ordinality - 1 = NULLIF(credit_queue.item->>'_orderItemIndex','')::int)
    OR (NULLIF(credit_queue.item->>'_orderItemIndex','') IS NULL
      AND LOWER(TRIM(COALESCE(source_items.item->>'name',''))) =
          LOWER(TRIM(COALESCE(credit_queue.item->>'name',''))))
  )`;
  const hasCredit = `EXISTS (
    SELECT 1
    FROM public.credits credit
    LEFT JOIN public.cashier_queue credit_queue ON credit_queue.id = credit.cashier_queue_id
    WHERE credit.order_id = o.id
      AND (
        (credit_queue.is_item IS TRUE AND (
          ${selectedCreditItem}
          OR LOWER(TRIM(COALESCE(source_items.item->>'name',''))) =
             LOWER(TRIM(COALESCE(credit.label,'')))
          OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'
        ))
        OR (credit_queue.id IS NOT NULL AND credit_queue.is_item IS NOT TRUE)
        OR (credit_queue.id IS NULL
          AND (source_items.item->>'creditRequested'='true'
            OR source_items.item->>'creditApproved'='true'
            OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'))
        OR (credit_queue.id IS NULL
          AND LOWER(TRIM(COALESCE(credit.label,''))) =
              LOWER(TRIM(COALESCE(source_items.item->>'name',''))))
      )
  )`;
  const creditSettlementPaid = `COALESCE((
    SELECT SUM(credit_settlement.amount_paid)
    FROM public.credit_settlements credit_settlement
    WHERE credit_settlement.credit_id = credit.id
  ), credit.amount_paid, 0)`;
  const creditIsSettled = `(
    COALESCE(credit.paid, false) = true
    OR LOWER(COALESCE(credit.status,'')) IN ('settled','fullysettled')
  )`;
  const creditQueuePaidNow = `COALESCE((
    SELECT SUM(COALESCE(NULLIF(payment_detail.value->>'amount','')::numeric,0))
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(credit_queue.payment_details) = 'array' THEN credit_queue.payment_details
      ELSE '[]'::jsonb
    END) AS payment_detail(value)
    WHERE UPPER(COALESCE(payment_detail.value->>'method','')) <> 'CREDIT'
  ),0)`;
  const storedItemCollected = `GREATEST(
    COALESCE(NULLIF(source_items.item->>'paidAmount','')::numeric,0),
    COALESCE(NULLIF(source_items.item->>'partial_amount_paid','')::numeric,0),
    COALESCE(NULLIF(source_items.item->>'amount_paid','')::numeric,0),
    CASE
      WHEN COALESCE(source_items.item->>'_rowPaid','false') = 'true'
        OR COALESCE(source_items.item->>'payment_confirmed','false') = 'true'
      THEN ${payableItemAmount}
      ELSE 0
    END
  )`;
  const creditCollectedForItem = `COALESCE(NULLIF(${creditQueuePaidNow},0),
    CASE WHEN ${creditIsSettled} THEN 0
      ELSE GREATEST(${storedItemCollected} - ${creditSettlementPaid},0)
    END)`;
  const creditPaid = `COALESCE((
    SELECT SUM(CASE
      WHEN credit_queue.id IS NOT NULL AND credit_queue.is_item IS NOT TRUE THEN
        CASE WHEN ${creditQueuePaidNow} > 0 THEN
          ${creditQueuePaidNow} * ${payableItemAmount} / NULLIF((
          SELECT SUM(${orderItemPayableAmountSql('credit_total_items.item')})
          FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
            AS credit_total_items(item)
          WHERE (
              credit_queue.is_item IS NOT TRUE
              OR credit_total_items.item->>'creditRequested'='true'
              OR credit_total_items.item->>'creditApproved'='true'
              OR UPPER(COALESCE(credit_total_items.item->>'payment_method','')) LIKE '%CREDIT%'
            )
            AND COALESCE(credit_total_items.item->>'voidProcessed','false') <> 'true'
            AND UPPER(COALESCE(credit_total_items.item->>'status','')) <> 'VOIDED'
          ),0)
        ELSE ${creditCollectedForItem}
        END
      ELSE ${creditCollectedForItem}
    END)
    FROM public.credits credit
    LEFT JOIN public.cashier_queue credit_queue ON credit_queue.id = credit.cashier_queue_id
    WHERE credit.order_id = o.id
      AND (
        (credit_queue.is_item IS TRUE AND (
          ${selectedCreditItem}
          OR LOWER(TRIM(COALESCE(source_items.item->>'name',''))) =
             LOWER(TRIM(COALESCE(credit.label,'')))
          OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'
        ))
        OR (credit_queue.id IS NOT NULL AND credit_queue.is_item IS NOT TRUE)
        OR (credit_queue.id IS NULL
          AND (source_items.item->>'creditRequested'='true'
            OR source_items.item->>'creditApproved'='true'
            OR UPPER(COALESCE(source_items.item->>'payment_method','')) LIKE '%CREDIT%'))
        OR (credit_queue.id IS NULL
          AND LOWER(TRIM(COALESCE(credit.label,''))) =
              LOWER(TRIM(COALESCE(source_items.item->>'name',''))))
      )
  ),0)`;
  const itemFilter = department.paidItemFilter.replaceAll('item->>', 'source_items.item->>');

  return `LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(CASE
      WHEN jsonb_typeof(source_items.item->'unitStates') = 'array' THEN ${unitPaidAmount}
      WHEN ${hasCredit} THEN LEAST(${payableItemAmount}, ${creditPaid})
      WHEN source_items.item->>'_rowPaid'='true' THEN ${payableItemAmount}
      ELSE LEAST(${payableItemAmount}, COALESCE(
        NULLIF(source_items.item->>'paidAmount','')::numeric,
        NULLIF(source_items.item->>'partial_amount_paid','')::numeric,
        0
      ))
    END),0) AS collected_amount
    FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
      WITH ORDINALITY AS source_items(item, ordinality)
    WHERE (source_items.item->>'_rowPaid'='true' OR source_items.item->>'is_partially_paid'='true'
      OR source_items.item->>'creditRequested'='true'
      OR (jsonb_typeof(source_items.item->'unitStates') = 'array' AND ${unitPaidAmount} > 0)
      OR ${hasCredit})
      AND COALESCE(source_items.item->>'voidProcessed','false') <> 'true'
      AND UPPER(COALESCE(source_items.item->>'status','')) <> 'VOIDED'
      AND ${approvedVoidExclusion('o.id', 'source_items.item')}
      AND ${itemFilter}
  ) paid ON true`;
}

export function departmentSalesJoin(department) {
  const ticketItem = 'ticket_items.item';
  const reportItem = `COALESCE(source_item.item, ${ticketItem})`;
  const recognizedItem = orderItemSalesRecognizedSql(reportItem);
  const ticketAmount = orderItemPayableAmountSql(reportItem);
  const complimentaryOriginalAmount = orderItemGrossAmountSql(reportItem);
  const complimentaryWaiver = `COALESCE(NULLIF((${reportItem})->>'complimentaryWaivedAmount','')::numeric,0)`;
  const complimentaryPayable = orderItemPayableAmountSql(reportItem);
  const totalOrderItemAmount = `(${orderItemNetAmountSql(reportItem)} + ${complimentaryWaiver})`;
  const complimentaryCollected = `LEAST(
    ${complimentaryPayable},
    GREATEST(COALESCE(NULLIF((${reportItem})->>'complimentaryPaidAmount','')::numeric,0),0)
  )`;
  const itemFilter = department.paidItemFilter.replaceAll('item->>', `(${reportItem})->>`);
  return `LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(${totalOrderItemAmount}),0) AS sales_amount,
      COALESCE(SUM(${ticketAmount}),0) AS payable_amount,
      COUNT(*) FILTER (WHERE ${recognizedItem})::int AS recognized_items,
      COALESCE(SUM(COALESCE(NULLIF(${ticketItem}->>'quantity','')::numeric,1)) FILTER (
        WHERE ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
      ),0) AS complimentary_quantity,
      COALESCE(SUM(COALESCE(NULLIF(${ticketItem}->>'quantity','')::numeric,1)) FILTER (
        WHERE ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
          AND ${complimentaryWaiver} >= ${complimentaryOriginalAmount}
      ),0) AS fully_waived_quantity,
      COALESCE(SUM(COALESCE(NULLIF(${ticketItem}->>'quantity','')::numeric,1)) FILTER (
        WHERE ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
          AND ${complimentaryWaiver} < ${complimentaryOriginalAmount}
      ),0) AS partially_waived_quantity,
      COALESCE(SUM(CASE
        WHEN ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
        THEN ${complimentaryWaiver}
        ELSE 0
      END),0) AS waived_amount,
      COALESCE(SUM(CASE
        WHEN ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
        THEN ${complimentaryPayable}
        ELSE 0
      END),0) AS complimentary_payable_amount,
      COALESCE(SUM(CASE
        WHEN ${recognizedItem} AND COALESCE((${reportItem})->>'complimentary','false') = 'true'
        THEN ${complimentaryCollected}
        ELSE 0
      END),0) AS complimentary_collected_amount
    FROM jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
      WITH ORDINALITY AS ticket_items(item, ordinality)
    LEFT JOIN LATERAL (
      SELECT order_items.item
      FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
        WITH ORDINALITY AS order_items(item, ordinality)
      WHERE order_items.ordinality - 1 = COALESCE(
        NULLIF(ticket_items.item->>'_orderItemIndex','')::int,
        ticket_items.ordinality - 1
      )
      LIMIT 1
    ) source_item ON true
    WHERE COALESCE(${ticketItem}->>'voidProcessed','false') <> 'true'
      AND ${excludesPaymentMirror('o')}
      AND UPPER(COALESCE(${ticketItem}->>'status','')) <> 'VOIDED'
      AND ${approvedVoidExclusion('t.order_id', ticketItem)}
      AND ${itemFilter}
      AND ${recognizedItem}
  ) sales ON true`;
}

function approvedVoidExclusion(orderId, item = 'item') {
  return `NOT EXISTS (
    SELECT 1 FROM public.void_requests vr
    WHERE vr.order_id = ${orderId}
      AND UPPER(COALESCE(vr.status,'')) = 'APPROVED'
      AND LOWER(BTRIM(COALESCE(vr.item_name,''))) = LOWER(BTRIM(COALESCE(${item}->>'name','')))
      AND COALESCE(${orderItemUnitPriceSql(item)},0)
        = COALESCE(vr.original_price,0)
      AND COALESCE(NULLIF(${item}->>'quantity','')::numeric,1) = COALESCE(vr.original_quantity,1)
  )`;
}

function requireDepartmentHod(req, res, next) {
  const department = departmentFor(req.params.department);
  if (!department) return fail(res, 404, 'Department not found.');
  if (req.actor.role !== department.hodRole) return fail(res, 403, 'Department HOD access is required.');
  req.department = department;
  return next();
}

function requireDepartmentDirector(req, res, next) {
  const department = departmentFor(req.params.department);
  if (!department) return fail(res, 404, 'Department not found.');
  if (req.actor.role !== 'DIRECTOR') return fail(res, 403, 'Director access is required to manage department accounts.');
  req.department = department;
  return next();
}

function dateRange(req, res) {
  const today = req.businessDate
    || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const from = req.query.from || today;
  const to = req.query.to || from;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    fail(res, 400, 'Provide a valid date range.');
    return null;
  }
  return { from, to };
}

router.get('/:department/staff', requireDepartmentHod, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, role, is_active, created_at FROM public.staff
       WHERE role=$1 ORDER BY name`,
      [req.department.staffRole]
    );
    return res.json(result.rows);
  } catch (error) {
    console.error('Department staff list error:', error.message);
    return fail(res, 500, 'Could not load department staff.');
  }
});

router.get('/:department/tickets', requireDepartmentHod, async (req, res) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const date = req.query.date || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return fail(res, 400, 'Provide a valid ticket date.');
  }

  try {
    const rawOrderId = req.query.order_id;
    const orderId = rawOrderId === undefined ? null : Number(rawOrderId);
    if (rawOrderId !== undefined && (!Number.isInteger(orderId) || orderId < 1)) {
      return fail(res, 400, 'order_id must be a positive integer.');
    }
    await syncRoutableStationTickets(pool, req.params.department, orderId);
    await ensureTicketWork(pool, req.params.department, orderId);
    const senderName = stationSenderNameSql('sender', 't', 'order_row');
    const result = await pool.query(
      `SELECT t.*,
              ${senderName} AS sender_name,
              COALESCE(
                array_agg(DISTINCT a.assigned_to ORDER BY a.assigned_to)
                  FILTER (WHERE a.assigned_to IS NOT NULL AND BTRIM(a.assigned_to) <> ''),
                ARRAY[]::text[]
              ) AS workers
       FROM public.${req.department.table} t
       JOIN public.orders order_row ON order_row.id=t.order_id
       LEFT JOIN public.staff sender ON sender.id=order_row.staff_id
       LEFT JOIN public.${req.department.assignments} a ON a.ticket_id = t.id
       WHERE ${departmentTicketDateFilterSql('t')}
         AND ${excludesPaymentMirror('order_row')}
       GROUP BY t.id, sender.name, order_row.staff_name
       ORDER BY t.created_at ASC`,
      [date]
    );
    if (!result.rows.length) return res.json([]);
    const production = await pool.query(
      `SELECT work.id AS work_id, work.ticket_id, work.item_index, work.item_name, work.status,
              work.staff_id, COALESCE(staff.name, work.staff_name) AS staff_name,
              work.claimed_at, work.started_at, work.completed_at, work.ready_at,
              work.notification_status, work.notified_at
       FROM public.restaurant_production_work work
       LEFT JOIN public.staff staff ON staff.id=work.staff_id
       WHERE work.station=$1 AND work.ticket_id=ANY($2::integer[])`,
      [req.params.department, result.rows.map((ticket) => ticket.id)]
    );
    const workByTicket = new Map();
    for (const work of production.rows) {
      const items = workByTicket.get(work.ticket_id) || new Map();
      items.set(Number(work.item_index), work);
      workByTicket.set(work.ticket_id, items);
    }
    const tickets = result.rows.map((ticket) => {
      const sourceItems = Array.isArray(ticket.items) ? ticket.items : [];
      const ticketWork = workByTicket.get(ticket.id);
      const workers = [...new Set(
        [...(ticketWork?.values() || [])].map((work) => work.staff_name).filter(Boolean)
      )].sort();
      return {
        ...ticket,
        workers,
        items: sourceItems.map((item, index) => {
          const itemIndex = Number(item?._orderItemIndex ?? index);
          const work = ticketWork?.get(itemIndex);
          return {
            ...item,
            assignedTo: work?.staff_name || null,
            assigned_to: work?.staff_name || null,
            claimed_by: work?.staff_name || null,
            production_work_id: work?.work_id || null,
            production_status: work?.status || 'Unclaimed',
            production_staff_id: work?.staff_id || null,
            production_staff_name: work?.staff_name || null,
            production_claimed_at: work?.claimed_at || null,
            production_started_at: work?.started_at || null,
            production_completed_at: work?.completed_at || null,
            production_ready_at: work?.ready_at || null,
            production_notification_status: work?.notification_status || 'Pending',
            production_notified_at: work?.notified_at || null,
          };
        }),
      };
    });
    return res.json(tickets);
  } catch (error) {
    console.error('Department tickets error:', error.message);
    return fail(res, 500, 'Could not load department tickets and worker assignments.');
  }
});

router.get('/:department/assignment-queue', requireDepartmentHod, async (req, res) => {
  return fail(res, 410, 'Station tickets are routed automatically; workers claim individual items with their PIN.');
});

router.post('/:department/orders/:orderId/assign', requireDepartmentHod, async (req, res) => {
  return fail(res, 410, 'Manual staff assignments are retired. Staff members claim station items with their PIN.');
});

router.get('/:department/workers', async (req, res) => {
  const department = departmentFor(req.params.department);
  if (!department) return fail(res, 404, 'Department not found.');
  if (![department.hodRole, department.staffRole, ...MANAGEMENT_ROLES].includes(req.actor.role)) {
    return fail(res, 403, 'Department staff access is required.');
  }
  try {
    const result = await pool.query(
      `SELECT id, name, role FROM public.staff WHERE role=$1 AND is_active=true ORDER BY name`,
      [department.staffRole]
    );
    return res.json(result.rows);
  } catch (error) {
    console.error('Department worker list error:', error.message);
    return fail(res, 500, 'Could not load department staff.');
  }
});

router.post('/:department/staff', requireDepartmentDirector, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const pin = String(req.body.pin || '').trim();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{4,8}$/.test(pin)) {
    return fail(res, 400, 'Name, valid email, and a 4-8 digit PIN are required.');
  }
  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await assertPinIsAvailable(client, pin);
    const { salt, hash } = await hashStaffPin(pin);
    const result = await client.query(
      `INSERT INTO public.staff
         (name, email, pin, pin_salt, pin_hash, role, is_active, is_permitted, monthly_income_target, daily_order_target)
       VALUES ($1, $2, NULL, $3, $4, $5, true, false, 0, 0)
       RETURNING id, name, email, role, is_active, created_at`,
      [name, email, salt, hash, req.department.staffRole]
    );
    await client.query('COMMIT');
    transactionStarted = false;
    return res.status(201).json({ staff: result.rows[0] });
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Create department staff rollback error:', rollbackError.message);
      }
    }
    if (error.code === 'PIN_ALREADY_IN_USE' || error.code === 'PIN_UNIQUENESS_CONFIG_MISSING') {
      return fail(res, error.statusCode || 409, error.message);
    }
    if (error.code === '23505') return fail(res, 409, 'That email already has a staff account.');
    console.error('Create department staff error:', error.message);
    return fail(res, 500, 'Could not create the department account.');
  } finally {
    client?.release();
  }
});

router.patch('/:department/staff/:id', requireDepartmentDirector, async (req, res) => {
  const staffId = Number(req.params.id);
  if (!Number.isInteger(staffId) || staffId <= 0) return fail(res, 400, 'A valid department staff account is required.');

  const updates = [];
  const values = [];
  const body = req.body || {};
  let pinToSet = null;
  if (Object.prototype.hasOwnProperty.call(body, 'name')) {
    const name = String(body.name || '').trim();
    if (!name) return fail(res, 400, 'Staff name is required.');
    values.push(name);
    updates.push(`name=$${values.length}`);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'email')) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'Provide a valid staff email address.');
    values.push(email);
    updates.push(`email=$${values.length}`);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'pin') && String(body.pin || '').trim()) {
    pinToSet = String(body.pin).trim();
    if (!/^\d{4,8}$/.test(pinToSet)) return fail(res, 400, 'PIN must contain 4-8 digits.');
  }
  if (Object.prototype.hasOwnProperty.call(body, 'is_active')) {
    if (typeof body.is_active !== 'boolean') return fail(res, 400, 'Account status must be active or inactive.');
    values.push(body.is_active);
    updates.push(`is_active=$${values.length}`);
  }
  if (!updates.length && !pinToSet) return fail(res, 400, 'Provide account details or status to update.');

  let client;
  let transactionStarted = false;
  try {
    let queryable = pool;
    if (pinToSet) {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      await assertPinIsAvailable(client, pinToSet, { excludeStaffId: staffId });
      const { salt, hash } = await hashStaffPin(pinToSet);
      values.push(salt);
      updates.push(`pin_salt=$${values.length}`);
      values.push(hash);
      updates.push(`pin_hash=$${values.length}`);
      updates.push('pin=NULL');
      queryable = client;
    }
    values.push(staffId, req.department.staffRole);
    const result = await queryable.query(
      `UPDATE public.staff SET ${updates.join(', ')}, updated_at=NOW()
       WHERE id=$${values.length - 1} AND role=$${values.length}
       RETURNING id, name, email, role, is_active`,
      values
    );
    if (!result.rows[0]) {
      if (transactionStarted) {
        await client.query('ROLLBACK');
        transactionStarted = false;
      }
      return fail(res, 404, 'Department staff member not found.');
    }
    if (transactionStarted) {
      await client.query('COMMIT');
      transactionStarted = false;
    }
    return res.json(result.rows[0]);
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Update department staff rollback error:', rollbackError.message);
      }
    }
    if (error.code === 'PIN_ALREADY_IN_USE' || error.code === 'PIN_UNIQUENESS_CONFIG_MISSING') {
      return fail(res, error.statusCode || 409, error.message);
    }
    if (error.code === '23505') return fail(res, 409, 'That email already has a staff account.');
    console.error('Update department staff error:', error.message);
    return fail(res, 500, 'Could not update the department account.');
  } finally {
    client?.release();
  }
});

router.get('/reports/consolidated', async (req, res) => {
  if (!MANAGEMENT_ROLES.includes(req.actor.role)) return fail(res, 403, 'Management reporting access is required.');
  const range = dateRange(req, res);
  if (!range) return undefined;
  const summaryOnly = req.query.summary_only === 'true';
  try {
    const reports = await Promise.all(Object.entries(DEPARTMENTS).map(async ([key, department]) => {
      const [result, orderSales, performance, menuItems, inventory, creditSummary, voidedTotals, voidedCostRows, productionPerformance] = await Promise.all([
        pool.query(
        `SELECT COALESCE(SUM(sales.complimentary_quantity),0) AS complimentary_quantity,
          COALESCE(SUM(sales.fully_waived_quantity),0) AS fully_waived_quantity,
          COALESCE(SUM(sales.partially_waived_quantity),0) AS partially_waived_quantity,
          COALESCE(SUM(sales.waived_amount),0) AS complimentary_waived_amount,
          COALESCE(SUM(sales.complimentary_payable_amount),0) AS complimentary_payable_amount,
          COALESCE(SUM(sales.complimentary_collected_amount),0) AS complimentary_collected_amount,
          COALESCE(SUM(GREATEST(sales.complimentary_payable_amount - sales.complimentary_collected_amount,0)),0) AS complimentary_outstanding_amount,
          COUNT(*) FILTER (WHERE t.status='Pending')::int AS pending_orders,
          COUNT(*) FILTER (WHERE t.status='Preparing')::int AS preparing_orders,
          COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status,''))) IN ('ready','served','paid','closed'))::int AS completed_orders
         FROM public.${department.table} t LEFT JOIN public.orders o ON o.id=t.order_id
         ${departmentSalesJoin(department)}
         WHERE t.ticket_date BETWEEN $1::date AND $2::date
           AND ${excludesPaymentMirror('o')}`,
        [range.from, range.to]
        ),
        departmentOrderSalesSummary(department, range.from, range.to),
        pool.query(
          `SELECT COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to','')) AS staff_name,
            COUNT(*)::int AS items_assigned,
            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status,''))) IN ('ready','served','paid','closed'))::int AS completed_items,
            COALESCE(SUM(${orderItemNetAmountSql('COALESCE(source_item.item, ticket_items.item)')}
              + COALESCE(NULLIF(COALESCE(source_item.item, ticket_items.item)->>'complimentaryWaivedAmount','')::numeric,0))
              FILTER (WHERE ${orderItemSalesRecognizedSql('COALESCE(source_item.item, ticket_items.item)')}),0) AS total_sales
           FROM public.${department.table} t
           LEFT JOIN public.orders o ON o.id=t.order_id
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
             WITH ORDINALITY AS ticket_items(item, ordinality)
           LEFT JOIN LATERAL (
             SELECT order_items.item
             FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
               WITH ORDINALITY AS order_items(item, ordinality)
             WHERE order_items.ordinality - 1 = COALESCE(
               NULLIF(ticket_items.item->>'_orderItemIndex','')::int,
               ticket_items.ordinality - 1
             )
             LIMIT 1
           ) source_item ON true
           WHERE t.ticket_date BETWEEN $1::date AND $2::date
             AND ${excludesPaymentMirror('o')}
             AND COALESCE(ticket_items.item->>'voidProcessed','false') <> 'true'
             AND UPPER(COALESCE(ticket_items.item->>'status','')) <> 'VOIDED'
             AND ${approvedVoidExclusion('t.order_id', 'ticket_items.item')}
             AND COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to','')) IS NOT NULL
             AND ${department.paidItemFilter.replaceAll('item->>', '(COALESCE(source_item.item, ticket_items.item))->>')}
           GROUP BY COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to',''))
           ORDER BY total_sales DESC, 1`,
          [range.from, range.to]
        ),
        summaryOnly ? Promise.resolve([]) : menuItemReport(department, range.from, range.to),
        summaryOnly
          ? Promise.resolve({})
          : inventoryReport(department.station, range.from, range.to),
        departmentCreditPortions(department, range.from, range.to),
        departmentVoidedTotals(department, range.from, range.to),
        departmentVoidedCostReport(department, range.from, range.to),
        productionStaffReport(department, range.from, range.to),
      ]);
      const summary = normalizeDepartmentSalesSummary(
        { ...result.rows[0], ...orderSales },
        creditSummary.credit_portion_amount
      );
      const inventoryData = inventory;
      const menuItemsWithVoidedCogs = roundDepartmentSalesRows(
        addVoidedCogs(menuItems, voidedCostRows),
        'sales'
      );
      const staffPerformance = roundDepartmentSalesRows(
        performance.rows,
        'total_sales'
      );
      const productionPerformanceWithFullSales = roundDepartmentSalesRows(
        productionPerformance,
        'production_value'
      );
      const voidedCogs = voidedCostRows.reduce((total, row) => total + Number(row.voided_cogs || 0), 0);
      const voidedCogsReviewCount = voidedCostRows.reduce((total, row) => total + Number(row.voided_cogs_review_count || 0), 0);
      const productionVoidedItems = productionPerformance.reduce((total, person) => total + person.voided_items, 0);
      const productionVoidedQuantity = productionPerformance.reduce((total, person) => total + person.voided_quantity, 0);
      const productionVoidedTotal = productionPerformance.reduce((total, person) => total + person.voided_total, 0);
      return {
        department: key,
        label: department.label,
        ...summary,
        total_sales: Number(summary.total_sales || 0),
        confirmed_orders: Number(orderSales.total_orders || 0),
        total_order_value: Number(summary.total_order_value || 0),
        payable_amount: Number(summary.payable_amount || 0),
        actual_revenue_collected: Number(summary.actual_revenue_collected || summary.amount_collected || 0),
        complimentary_quantity: Number(summary.complimentary_quantity || 0),
        fully_waived_quantity: Number(summary.fully_waived_quantity || 0),
        partially_waived_quantity: Number(summary.partially_waived_quantity || 0),
        complimentary_waived_amount: Number(summary.complimentary_waived_amount || 0),
        complimentary_payable_amount: Number(summary.complimentary_payable_amount || 0),
        complimentary_collected_amount: Number(summary.complimentary_collected_amount || 0),
        complimentary_outstanding_amount: Number(summary.complimentary_outstanding_amount || 0),
        ...inventoryData,
        ...voidedTotals,
        voided_cogs: voidedCogs,
        voided_cogs_review_count: voidedCogsReviewCount,
        production_voided_items: productionVoidedItems,
        production_voided_quantity: productionVoidedQuantity,
        production_voided_total: productionVoidedTotal,
        outstanding_credit_balance: creditSummary.outstanding_credit_balance,
        gross_profit: summaryOnly ? null : Number(summary.payable_amount || 0) - inventoryData.cogs,
        menu_items: menuItemsWithVoidedCogs,
        staff_performance: staffPerformance.map(person => ({ ...person, worker_role: department.staffRole })),
        production_performance: productionPerformanceWithFullSales.map(person => ({ ...person, worker_role: department.staffRole })),
      };
    }));
    const [shisha, shishaPerformance] = summaryOnly
      ? [
          { rows: [{ total_orders: 0, total_sales: 0, amount_collected: 0, outstanding_balance: 0 }] },
          { rows: [] },
        ]
      : await Promise.all([
          pool.query(
            `SELECT COUNT(*)::int AS total_orders, COALESCE(SUM(total_amount),0) AS total_sales,
              COALESCE(SUM(amount_paid),0) AS amount_collected, COALESCE(SUM(outstanding_amount),0) AS outstanding_balance
             FROM public.shisha_orders
              WHERE business_date BETWEEN $1::date AND $2::date`,
            [range.from, range.to]
          ),
          pool.query(
            `SELECT s.name AS staff_name,
              CASE WHEN s.role='SHISHA_CHEF' THEN 'MIXER' ELSE 'SHISHA_WAITER' END AS worker_role,
              COUNT(o.id)::int AS items_assigned,
              COUNT(o.id) FILTER (WHERE o.order_status IN ('READY','SERVED','FULLY_PAID','PARTIALLY_PAID'))::int AS completed_items,
              COALESCE(SUM(o.total_amount),0) AS total_sales
             FROM public.shisha_staff s
             LEFT JOIN public.shisha_orders o ON
               ((s.role='SHISHA_WAITER' AND o.shisha_waiter_id=s.id) OR
                (s.role='SHISHA_CHEF' AND o.assigned_chef_id=s.id))
               AND o.business_date BETWEEN $1::date AND $2::date
             WHERE s.role IN ('SHISHA_WAITER','SHISHA_CHEF')
             GROUP BY s.id, s.name ORDER BY items_assigned DESC, s.name`,
            [range.from, range.to]
          ),
        ]);
    const totals = reports.reduce((total, row) => ({
      total_orders: total.total_orders + Number(row.total_orders || 0),
      completed_orders: total.completed_orders + Number(row.completed_orders || 0),
      total_sales: total.total_sales + Number(row.total_sales || 0),
      total_order_value: total.total_order_value + Number(row.total_order_value || 0),
      payable_amount: total.payable_amount + Number(row.payable_amount || 0),
      complimentary_quantity: total.complimentary_quantity + Number(row.complimentary_quantity || 0),
      fully_waived_quantity: total.fully_waived_quantity + Number(row.fully_waived_quantity || 0),
      partially_waived_quantity: total.partially_waived_quantity + Number(row.partially_waived_quantity || 0),
      complimentary_waived_amount: total.complimentary_waived_amount + Number(row.complimentary_waived_amount || 0),
      complimentary_payable_amount: total.complimentary_payable_amount + Number(row.complimentary_payable_amount || 0),
      complimentary_collected_amount: total.complimentary_collected_amount + Number(row.complimentary_collected_amount || 0),
      complimentary_outstanding_amount: total.complimentary_outstanding_amount + Number(row.complimentary_outstanding_amount || 0),
      voided_total: total.voided_total + Number(row.voided_total || 0),
      voided_quantity: total.voided_quantity + Number(row.voided_quantity || 0),
      voided_cogs: total.voided_cogs + Number(row.voided_cogs || 0),
      voided_cogs_review_count: total.voided_cogs_review_count + Number(row.voided_cogs_review_count || 0),
      production_voided_items: total.production_voided_items + Number(row.production_voided_items || 0),
      production_voided_quantity: total.production_voided_quantity + Number(row.production_voided_quantity || 0),
      production_voided_total: total.production_voided_total + Number(row.production_voided_total || 0),
      cogs: total.cogs + Number(row.cogs || 0),
      gross_profit: total.gross_profit + Number(row.gross_profit || 0),
      consumption_value: total.consumption_value + Number(row.consumption_value || 0),
      waste: total.waste + Number(row.waste || 0),
      amount_collected: total.amount_collected + Number(row.amount_collected || 0),
      actual_revenue_collected: total.actual_revenue_collected + Number(row.actual_revenue_collected || 0),
      outstanding_balance: total.outstanding_balance + Number(row.outstanding_balance || 0),
      outstanding_credit_balance: total.outstanding_credit_balance + Number(row.outstanding_credit_balance || 0),
    }), { total_orders: 0, completed_orders: 0, total_sales: 0, total_order_value: 0, payable_amount: 0, complimentary_quantity: 0, fully_waived_quantity: 0, partially_waived_quantity: 0, complimentary_waived_amount: 0, complimentary_payable_amount: 0, complimentary_collected_amount: 0, complimentary_outstanding_amount: 0, voided_total: 0, voided_quantity: 0, voided_cogs: 0, voided_cogs_review_count: 0, production_voided_items: 0, production_voided_quantity: 0, production_voided_total: 0, cogs: 0, gross_profit: 0, consumption_value: 0, waste: 0, amount_collected: 0, actual_revenue_collected: 0, outstanding_balance: 0, outstanding_credit_balance: 0 });
    totals.outstanding_credit_balance = Math.round(totals.outstanding_credit_balance);
    const response = {
      ...range,
      departments: reports.map(({ outstanding_credit_balance, ...department }) => department),
      main_departments: reports.map(({ outstanding_credit_balance, ...department }) => department),
      outstanding_credit_balance: totals.outstanding_credit_balance,
      summary_only: summaryOnly,
    };
    if (!summaryOnly) {
      response.main_totals = totals;
      response.shisha_subsystem = { ...shisha.rows[0], staff_performance: shishaPerformance.rows };
    }
    return res.json(response);
  } catch (error) {
    console.error('Consolidated department report error:', error.message, error.detail || '', error.where || '');
    return fail(res, 500, 'Could not load consolidated department reports.');
  }
});

router.get('/:department/reports', async (req, res) => {
  const department = departmentFor(req.params.department);
  if (!department) return fail(res, 404, 'Department not found.');
  if (req.actor.role !== department.hodRole && !MANAGEMENT_ROLES.includes(req.actor.role)) {
    return fail(res, 403, 'Department reporting access is required.');
  }
  const range = dateRange(req, res);
  if (!range) return undefined;

  try {
    const [summary, orderSales, performance, menuItems, inventory, creditSummary, voidedTotals, voidedCostRows, productionPerformance] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(sales.complimentary_quantity),0) AS complimentary_quantity,
          COALESCE(SUM(sales.fully_waived_quantity),0) AS fully_waived_quantity,
          COALESCE(SUM(sales.partially_waived_quantity),0) AS partially_waived_quantity,
          COALESCE(SUM(sales.waived_amount),0) AS complimentary_waived_amount,
          COALESCE(SUM(sales.complimentary_payable_amount),0) AS complimentary_payable_amount,
          COALESCE(SUM(sales.complimentary_collected_amount),0) AS complimentary_collected_amount,
          COALESCE(SUM(GREATEST(sales.complimentary_payable_amount - sales.complimentary_collected_amount,0)),0) AS complimentary_outstanding_amount,
          COALESCE(SUM(sales.recognized_items),0)::int AS recognized_items,
          COUNT(*) FILTER (WHERE t.status='Pending')::int AS pending_orders,
          COUNT(*) FILTER (WHERE t.status='Preparing')::int AS preparing_orders,
          COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status,''))) IN ('ready','served','paid','closed'))::int AS completed_orders
         FROM public.${department.table} t
         LEFT JOIN public.orders o ON o.id=t.order_id
         ${departmentSalesJoin(department)}
         WHERE t.ticket_date BETWEEN $1::date AND $2::date
           AND ${excludesPaymentMirror('o')}`,
        [range.from, range.to]
      ),
      departmentOrderSalesSummary(department, range.from, range.to),
      pool.query(
        `SELECT COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to','')) AS staff_name,
          COUNT(*)::int AS items_assigned,
          COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(t.status,''))) IN ('ready','served','paid','closed'))::int AS completed_items,
            COALESCE(SUM(${orderItemNetAmountSql('COALESCE(source_item.item, ticket_items.item)')}
              + COALESCE(NULLIF(COALESCE(source_item.item, ticket_items.item)->>'complimentaryWaivedAmount','')::numeric,0))
              FILTER (WHERE ${orderItemSalesRecognizedSql('COALESCE(source_item.item, ticket_items.item)')}),0) AS total_sales
         FROM public.${department.table} t
         LEFT JOIN public.orders o ON o.id=t.order_id
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.items,'[]'::jsonb))
             WITH ORDINALITY AS ticket_items(item, ordinality)
           LEFT JOIN LATERAL (
             SELECT order_items.item
             FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb))
               WITH ORDINALITY AS order_items(item, ordinality)
             WHERE order_items.ordinality - 1 = COALESCE(
               NULLIF(ticket_items.item->>'_orderItemIndex','')::int,
               ticket_items.ordinality - 1
             )
             LIMIT 1
           ) source_item ON true
         WHERE t.ticket_date BETWEEN $1::date AND $2::date
           AND ${excludesPaymentMirror('o')}
           AND COALESCE(ticket_items.item->>'voidProcessed','false') <> 'true'
           AND UPPER(COALESCE(ticket_items.item->>'status','')) <> 'VOIDED'
           AND ${approvedVoidExclusion('t.order_id', 'ticket_items.item')}
           AND COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to','')) IS NOT NULL
           AND ${department.paidItemFilter.replaceAll('item->>', '(COALESCE(source_item.item, ticket_items.item))->>')}
         GROUP BY COALESCE(NULLIF(ticket_items.item->>'assignedTo',''), NULLIF(ticket_items.item->>'assigned_to',''))
         ORDER BY total_sales DESC, 1`,
        [range.from, range.to]
      ),
      menuItemReport(department, range.from, range.to),
      inventoryReport(department.station, range.from, range.to),
      departmentCreditPortions(department, range.from, range.to),
      departmentVoidedTotals(department, range.from, range.to),
      departmentVoidedCostReport(department, range.from, range.to),
      productionStaffReport(department, range.from, range.to),
    ]);
    const departmentSummary = normalizeDepartmentSalesSummary(
      { ...summary.rows[0], ...orderSales },
      creditSummary.credit_portion_amount
    );
    const inventoryData = inventory;
    const menuItemsWithVoidedCogs = roundDepartmentSalesRows(
      addVoidedCogs(menuItems, voidedCostRows),
      'sales'
    );
    const staffPerformance = roundDepartmentSalesRows(
      performance.rows,
      'total_sales'
    );
    const productionPerformanceWithFullSales = roundDepartmentSalesRows(
      productionPerformance,
      'production_value'
    );
    const voidedCogs = voidedCostRows.reduce((total, row) => total + Number(row.voided_cogs || 0), 0);
    const voidedCogsReviewCount = voidedCostRows.reduce((total, row) => total + Number(row.voided_cogs_review_count || 0), 0);
    const productionVoidedItems = productionPerformance.reduce((total, person) => total + person.voided_items, 0);
    const productionVoidedQuantity = productionPerformance.reduce((total, person) => total + person.voided_quantity, 0);
    const productionVoidedTotal = productionPerformance.reduce((total, person) => total + person.voided_total, 0);
    return res.json({
      department: req.params.department,
      ...range,
      summary: {
        ...departmentSummary,
        total_sales: Number(departmentSummary.total_sales || 0),
        total_order_value: Number(departmentSummary.total_order_value || 0),
        payable_amount: Number(departmentSummary.payable_amount || 0),
        actual_revenue_collected: Number(departmentSummary.actual_revenue_collected || departmentSummary.amount_collected || 0),
        complimentary_quantity: Number(departmentSummary.complimentary_quantity || 0),
        fully_waived_quantity: Number(departmentSummary.fully_waived_quantity || 0),
        partially_waived_quantity: Number(departmentSummary.partially_waived_quantity || 0),
        complimentary_waived_amount: Number(departmentSummary.complimentary_waived_amount || 0),
        complimentary_payable_amount: Number(departmentSummary.complimentary_payable_amount || 0),
        complimentary_collected_amount: Number(departmentSummary.complimentary_collected_amount || 0),
        complimentary_outstanding_amount: Number(departmentSummary.complimentary_outstanding_amount || 0),
        ...inventoryData,
        ...voidedTotals,
        voided_cogs: voidedCogs,
        voided_cogs_review_count: voidedCogsReviewCount,
        production_voided_items: productionVoidedItems,
        production_voided_quantity: productionVoidedQuantity,
        production_voided_total: productionVoidedTotal,
        gross_profit: Number(departmentSummary.payable_amount || 0) - inventoryData.cogs,
      },
      menu_items: menuItemsWithVoidedCogs,
      inventory_usage: inventoryData.inventory_usage,
      staff_performance: staffPerformance,
      production_performance: productionPerformanceWithFullSales,
    });
  } catch (error) {
    console.error('Department report error:', error.message);
    return fail(res, 500, 'Could not load department reports.');
  }
});

export default router;