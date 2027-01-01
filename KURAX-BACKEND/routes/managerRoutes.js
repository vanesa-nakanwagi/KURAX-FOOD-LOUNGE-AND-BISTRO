import express from 'express';
import pool from '../db.js';
import { buildSalesRevenueBreakdown, createSalesJournalEntry } from '../helpers/accounting.js';
import PDFDocument from 'pdfkit';
import { getCounterCash } from '../helpers/pettyCash.js';
import {
  calculateMonthlyFinancials,
  collectedFinancialItemSql,
  getDailyFinancials,
  getMonthlyFinancials,
  recognizedFinancialItemSql,
} from '../helpers/monthlyFinancials.js';
import {
  getOrderItemOriginalAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitCount,
  getOrderItemUnitPayableAmount,
  getOrderItemUnitStates,
} from '../helpers/complimentaryItems.js';
import { applyApprovedCreditToItems } from '../helpers/approvedCreditItems.js';
import { getStaffPerformanceOrderSummary } from '../helpers/staffSalesPerformance.js';
import { consumeSoldOrderItems } from '../helpers/recipeConsumption.js';
import notificationService from '../helpers/notificationService.js';

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// STATUS CALCULATOR
// ─────────────────────────────────────────────────────────────────────────────
function calculateOrderStatusFromItems(items, currentStatus) {
  if (!items || !Array.isArray(items) || items.length === 0) {
    return currentStatus;
  }

  let paidItemsCount    = 0;
  let creditItemsCount  = 0;
  let pendingItemsCount = 0;
  let voidedCount       = 0;

  items.forEach(item => {
    const itemCredit = item.creditRequested === true
      || (item.payment_method || '').toUpperCase().includes('CREDIT');
    if (Array.isArray(item.unitStates)) {
      item.unitStates.forEach(state => {
        if (state?.voidProcessed === true) voidedCount++;
        else if (state?.creditRequested === true || itemCredit) creditItemsCount++;
        else if (state?.paid === true) paidItemsCount++;
        else pendingItemsCount++;
      });
      return;
    }

    const isVoided = item.status === 'VOIDED' || item.voidProcessed === true;
    if (isVoided) voidedCount++;
    else if (itemCredit) creditItemsCount++;
    else if (item._rowPaid === true) paidItemsCount++;
    else pendingItemsCount++;
  });

  const totalActiveItems = items.length - voidedCount;
  if (totalActiveItems === 0)                                                   return 'Voided';
  if (paidItemsCount === totalActiveItems)                                      return 'Paid';
  if (paidItemsCount > 0 && (creditItemsCount > 0 || pendingItemsCount > 0))   return 'Partially Paid';
  if (creditItemsCount > 0 && paidItemsCount === 0)                             return 'Credit Pending';
  if (voidedCount > 0 && paidItemsCount === 0 && creditItemsCount === 0)        return 'Voided';
  return 'Pending';
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const PAID_ORDER_FILTER = `
  AND (
    o.public_order_ref IS NOT NULL
    OR o.is_archived = true
    OR LOWER(o.status) IN ('paid', 'closed', 'confirmed', 'credit', 'served')
  )
  AND o.payment_confirmed = true
  AND UPPER(COALESCE(o.payment_method,'')) NOT LIKE '%CREDIT%'
`;

const STAFF_NAME_EXPR = `COALESCE(s.name, o.staff_name, 'Unknown')`;

function orderDateCondition(type, { date, month, startDate, endDate }, businessDate) {
  const col = `COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi'))`;
  if (type === 'daily')   return { cond: `${col} = $1::date`, params: [date] };
  if (type === 'weekly')  return { cond: `${col} BETWEEN $1::date AND $2::date`, params: [startDate, endDate] };
  if (type === 'monthly') return { cond: `TO_CHAR(${col}::timestamp, 'YYYY-MM') = $1`, params: [month] };
  return { cond: `${col} = $1::date`, params: [businessDate] };
}

function creditDateCondition(type, { date, month, startDate, endDate }, businessDate) {
  const col = `COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))`;
  if (type === 'daily')   return { cond: `${col} = $1::date`, params: [date] };
  if (type === 'weekly')  return { cond: `${col} BETWEEN $1::date AND $2::date`, params: [startDate, endDate] };
  if (type === 'monthly') return { cond: `TO_CHAR(${col}::timestamp, 'YYYY-MM') = $1`, params: [month] };
  return { cond: `${col} = $1::date`, params: [businessDate] };
}

// Helper to add time filter (HH:MI) to a timestamp column
function applyTimeFilter(columnAlias, startTime, endTime) {
  if (!startTime && !endTime) return '';
  const conditions = [];
  if (startTime) conditions.push(`TO_CHAR(${columnAlias} AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') >= '${startTime}'`);
  if (endTime)   conditions.push(`TO_CHAR(${columnAlias} AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') <= '${endTime}'`);
  return conditions.length ? `AND ${conditions.join(' AND ')}` : '';
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. GET TARGET PROGRESS
// ─────────────────────────────────────────────────────────────────────────────
router.get('/target-progress', async (req, res) => {
  try {
    const dayKey = String(req.query.day || '').trim();
    if (dayKey) {
      const parsedDay = new Date(`${dayKey}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)
        || Number.isNaN(parsedDay.getTime())
        || parsedDay.toISOString().slice(0, 10) !== dayKey) {
        return res.status(400).json({ error: 'A valid day in YYYY-MM-DD format is required.' });
      }
    }

    const monthKey = dayKey ? dayKey.slice(0, 7) : req.query.month || req.businessDate.slice(0, 7);
    const summaryDate = dayKey || req.businessDate;

    const financials = dayKey
      ? await getDailyFinancials(pool, dayKey)
      : await getMonthlyFinancials(pool, monthKey);

    const targetResult = await pool.query(
      `SELECT revenue_goal FROM business_targets WHERE month_key = $1`, [monthKey]
    );
    const targetGoal = parseFloat(targetResult.rows[0]?.revenue_goal || 7000000);
    const percentage = targetGoal > 0
      ? Math.min(parseFloat(((financials.grossSales / targetGoal) * 100).toFixed(2)), 100)
      : 0;
    const remaining = Math.max(targetGoal - financials.grossSales, 0);

    const todayResult = await pool.query(`
      SELECT COALESCE(SUM(today_items.collected_total),0) AS cash_revenue
      FROM orders o
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(${collectedFinancialItemSql('item', 'o')})
          FILTER (WHERE ${recognizedFinancialItemSql('item', 'o')}),0) AS collected_total
        FROM jsonb_array_elements(COALESCE(o.items,'[]'::jsonb)) AS order_items(item)
        WHERE LOWER(COALESCE(item->>'station','')) <> 'shisha'
          AND COALESCE(item->>'voidProcessed','false') <> 'true'
          AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
      ) today_items
      WHERE COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')) = $1::date
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided','cancelled')
        AND NOT EXISTS (
          SELECT 1 FROM orders mirror
          WHERE mirror.original_order_ids IS NOT NULL
            AND mirror.original_order_ids::text LIKE '%' || o.id::text || '%'
        )
    `, [summaryDate]);

    const todayCreditResult = await pool.query(`
      SELECT COALESCE(SUM(cs.amount_paid), 0) AS credit_settled
      FROM credit_settlements cs
      JOIN credits c ON cs.credit_id = c.id
      WHERE COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) = $1::date
        AND c.status IN ('FullySettled', 'PartiallySettled')
    `, [summaryDate]);

    const todayRevenue =
      parseFloat(todayResult.rows[0].cash_revenue || 0) +
      parseFloat(todayCreditResult.rows[0].credit_settled || 0);
    const { cashOnCounter } = await getCounterCash(pool, summaryDate);

    res.json({
      target: targetGoal,
      ...financials,
      total_collected: financials.totalCollected,
      remaining,
      percentage,
      todayRevenue,
      cash_on_counter: cashOnCounter,
    });
  } catch (err) {
    console.error("Target Progress Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. GET DAILY ANALYTICS
// ─────────────────────────────────────────────────────────────────────────────
router.get('/analytics/daily', async (req, res) => {
  try {
    const targetDate = req.query.date || req.businessDate;

    const ordersResult = await pool.query(`
      SELECT id, table_name, total, payment_method, status, public_order_ref,
             payment_confirmed, items, timestamp
      FROM orders 
      WHERE COALESCE(business_date, DATE(COALESCE(timestamp, created_at) AT TIME ZONE 'Africa/Nairobi')) = $1
        AND (
          public_order_ref IS NOT NULL
          OR is_archived = true
          OR LOWER(status) IN ('paid', 'closed', 'confirmed', 'credit', 'served')
        )
        AND payment_confirmed = true
        AND NOT EXISTS (
          SELECT 1 FROM orders o2
          WHERE o2.original_order_ids IS NOT NULL
            AND o2.original_order_ids::text LIKE '%' || orders.id::text || '%'
        )
    `, [targetDate]);

    let cashTotal = 0, mtnTotal = 0, airtelTotal = 0, cardTotal = 0, creditTotal = 0, totalGross = 0;
    const uniqueOrderIds = new Set();

    for (const order of ordersResult.rows) {
      let items = order.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (!Array.isArray(items)) items = [];

      let orderConfirmedTotal = 0;
      let orderHasConfirmedPayment = false;

      for (const item of items) {
        const isItemPaid = item._rowPaid === true || Boolean(order.public_order_ref);
        if (!isItemPaid) continue;

        const itemGross = getOrderItemOriginalAmount(item);
        const itemTotal = order.public_order_ref
          ? getOrderItemPayableAmount(item)
          : getOrderItemPaidAmount(item);
        orderConfirmedTotal += itemGross;
        orderHasConfirmedPayment = true;

        const method = ((item.payment_method || order.payment_method || 'Cash')).toUpperCase();
        if      (method.includes('CASH'))                                         cashTotal   += itemTotal;
        else if (method.includes('MTN'))                                          mtnTotal    += itemTotal;
        else if (method.includes('AIRTEL'))                                       airtelTotal += itemTotal;
        else if (method.includes('CARD') || method.includes('VISA') || method.includes('POS')) cardTotal += itemTotal;
        else if (method.includes('CREDIT')) {
          if (item.credit_approved === true || item.credit_status === 'Approved') creditTotal += itemTotal;
        } else                                                                    cashTotal   += itemTotal;
      }

      if (orderHasConfirmedPayment) {
        uniqueOrderIds.add(order.id);
        totalGross += orderConfirmedTotal;
      }
    }

    const csResult = await pool.query(`
      SELECT 
        COALESCE(SUM(cs.amount_paid), 0) AS total_settled,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash'                                    THEN cs.amount_paid ELSE 0 END), 0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card','visa','pos')                    THEN cs.amount_paid ELSE 0 END), 0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'momo-mtn'                                THEN cs.amount_paid ELSE 0 END), 0) AS mtn,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'momo-airtel'                             THEN cs.amount_paid ELSE 0 END), 0) AS airtel,
        COUNT(*) AS credit_settlement_count
      FROM credit_settlements cs
      JOIN credits c ON cs.credit_id = c.id
      WHERE COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) = $1
        AND c.status IN ('FullySettled', 'PartiallySettled')
    `, [targetDate]);
    const cs = csResult.rows[0];

    const pendingCreditResult = await pool.query(`
      SELECT COALESCE(SUM(amount), 0) AS pending_credit_total, COUNT(*) AS pending_credit_count
      FROM credits
      WHERE COALESCE(business_date, DATE(created_at AT TIME ZONE 'Africa/Nairobi')) = $1 AND status = 'Approved'
    `, [targetDate]);

    res.json({
      total_gross:             totalGross + Number(cs.total_settled),
      total_orders:            uniqueOrderIds.size,
      cash_total:              cashTotal   + Number(cs.cash),
      mtn_total:               mtnTotal    + Number(cs.mtn),
      airtel_total:            airtelTotal + Number(cs.airtel),
      card_total:              cardTotal   + Number(cs.card),
      credit_total:            Number(pendingCreditResult.rows[0].pending_credit_total),
      credit_settled:          Number(cs.total_settled),
      credit_pending_count:    pendingCreditResult.rows[0].pending_credit_count,
      credit_settlement_count: cs.credit_settlement_count
    });
  } catch (err) {
    console.error("Daily Analytics Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. GET DETAILED REPORT
// ─────────────────────────────────────────────────────────────────────────────
router.get('/report', async (req, res) => {
  try {
    const { type, startDate, endDate, month, start_time, end_time } = req.query;
    const date = req.query.date || startDate || req.businessDate;
    const { cond, params } = orderDateCondition(type, { date, month, startDate, endDate }, req.businessDate);
    const timeFilter = applyTimeFilter('COALESCE(o.timestamp, o.created_at)', start_time, end_time);

    const ordersResult = await pool.query(`
      SELECT 
        o.id, o.table_name,
        ${STAFF_NAME_EXPR} AS staff_name,
        o.total, o.payment_method,
        COALESCE(o.timestamp, o.created_at) AS timestamp,
        o.status, o.items, o.is_archived, o.payment_confirmed
      FROM orders o
      LEFT JOIN staff s ON o.staff_id = s.id
      WHERE ${cond} ${PAID_ORDER_FILTER}
        ${timeFilter}
      ORDER BY COALESCE(o.timestamp, o.created_at) DESC
    `, params);

    const plainCond = cond.replace(/o\./g, '');
    const plainFilter = `
      AND (
        public_order_ref IS NOT NULL
        OR is_archived = true
        OR LOWER(status) IN ('paid', 'closed', 'confirmed', 'credit', 'served')
      )
      AND payment_confirmed = true
      AND UPPER(COALESCE(payment_method,'')) NOT LIKE '%CREDIT%'
    `;
    const plainTimeFilter = applyTimeFilter('created_at', start_time, end_time).replace(/AT TIME ZONE 'Africa\/Nairobi'/g, '');
    const summaryResult = await pool.query(`
      SELECT 
        COUNT(*) AS total_transactions,
        COALESCE(SUM(total), 0) AS total_revenue,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CASH%'   THEN total ELSE 0 END), 0) AS total_cash,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%MTN%'    THEN total ELSE 0 END), 0) AS total_mtn,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%AIRTEL%' THEN total ELSE 0 END), 0) AS total_airtel,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CARD%'
                       OR UPPER(payment_method) LIKE '%VISA%'
                       OR UPPER(payment_method) LIKE '%POS%'         THEN total ELSE 0 END), 0) AS total_card
      FROM orders 
      WHERE ${plainCond} ${plainFilter}
        ${plainTimeFilter}
    `, params);

    const { cond: creditCond, params: creditParams } = creditDateCondition(type, { date, month, startDate, endDate }, req.businessDate);
    const creditTimeFilter = applyTimeFilter('cs.created_at', start_time, end_time);
    const creditSummaryResult = await pool.query(`
      SELECT COALESCE(SUM(cs.amount_paid), 0) AS credit_settled
      FROM credit_settlements cs
      JOIN credits c ON cs.credit_id = c.id
      WHERE ${creditCond} AND c.status IN ('FullySettled', 'PartiallySettled')
        ${creditTimeFilter}
    `, creditParams);

    const staffResult = await pool.query(`
      SELECT 
        ${STAFF_NAME_EXPR} AS staff_name,
        COUNT(*) AS orders_count,
        COALESCE(SUM(o.total), 0) AS total_revenue,
        MAX(COALESCE(s.role, 'WAITER')) AS role
      FROM orders o
      LEFT JOIN staff s ON o.staff_id = s.id
      WHERE ${cond} ${PAID_ORDER_FILTER}
        ${timeFilter}
      GROUP BY ${STAFF_NAME_EXPR}
      ORDER BY total_revenue DESC
    `, params);

    let kitchenCount = 0, baristaCount = 0, barmanCount = 0;
    ordersResult.rows.forEach(order => {
      let items = order.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (Array.isArray(items)) {
        items.forEach(item => {
          const station  = (item.station  || "").toLowerCase();
          const category = (item.category || "").toLowerCase();
          const qty = Number(item.quantity) || 1;
          if (station === "barista" || category.includes("barista") || category.includes("coffee") || category.includes("tea")) baristaCount += qty;
          else if (station === "barman" || category.includes("bar") || category.includes("cocktail") || category.includes("drink") || category.includes("beer")) barmanCount += qty;
          else kitchenCount += qty;
        });
      }
    });

    res.json({
      orders:           ordersResult.rows,
      summary: {
        ...summaryResult.rows[0],
        total_revenue:  Number(summaryResult.rows[0].total_revenue) + Number(creditSummaryResult.rows[0].credit_settled),
        credit_settled: Number(creditSummaryResult.rows[0].credit_settled)
      },
      staffPerformance:  staffResult.rows,
      stationBreakdown:  { kitchen: kitchenCount, barista: baristaCount, barman: barmanCount }
    });
  } catch (err) {
    console.error("Report Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. GET PERFORMANCE LIST
// ─────────────────────────────────────────────────────────────────────────────
router.get("/performance-list", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        id, name, email, role, is_permitted, is_requesting,
        monthly_income_target, daily_order_target
      FROM staff 
      WHERE role IN ('WAITER', 'MANAGER', 'SUPERVISOR', 'CHEF', 'BARISTA', 'BARMAN')
      ORDER BY 
        CASE role 
          WHEN 'MANAGER'    THEN 1 
          WHEN 'SUPERVISOR' THEN 2 
          WHEN 'WAITER'     THEN 3 
          WHEN 'BARISTA'    THEN 4
          WHEN 'BARMAN'     THEN 5
          WHEN 'CHEF'       THEN 6
          ELSE 7 
        END, name ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Performance List Error:", err.message);
    res.status(500).json({ error: "Failed to load staff performance directory" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. STAFF SALES PERFORMANCE / INSIGHTS
// ─────────────────────────────────────────────────────────────────────────────
router.get("/staff-sales-performance", async (req, res) => {
  try {
    const {
      startDate,
      endDate,
      startTime,
      endTime,
      staffId,
      role,
      paymentStatus = "all"
    } = req.query;

    const params = [];
    const addParam = value => {
      params.push(value);
      return `$${params.length}`;
    };
    const orderConditions = [
      `COALESCE(o.timestamp, o.created_at) IS NOT NULL`,
      `COALESCE(o.original_order_ids, '[]'::jsonb) = '[]'::jsonb`,
      `LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided')`,
      `COALESCE(s.role, 'WAITER') IN ('WAITER', 'MANAGER', 'SUPERVISOR')`
    ];

    if (startDate) {
      orderConditions.push(`COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) >= ${addParam(startDate)}`);
    }
    if (endDate) {
      orderConditions.push(`COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) <= ${addParam(endDate)}`);
    }
    if (startTime) {
      orderConditions.push(`(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')::time >= ${addParam(startTime)}::time`);
    }
    if (endTime) {
      orderConditions.push(`(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')::time <= ${addParam(endTime)}::time`);
    }
    if (staffId) orderConditions.push(`s.id = ${addParam(staffId)}`);
    if (role && ['WAITER', 'MANAGER', 'SUPERVISOR'].includes(role.toUpperCase())) {
      orderConditions.push(`s.role = ${addParam(role.toUpperCase())}`);
    }

    const whereClause = orderConditions.join(' AND ');
    const orderRows = await pool.query(`
      SELECT
        o.id,
        s.id AS staff_id,
        ${STAFF_NAME_EXPR} AS staff_name,
        COALESCE(s.role, 'WAITER') AS role,
        o.items,
        o.total,
        o.status,
        o.payment_method,
        o.payment_confirmed,
        COALESCE(o.timestamp, o.created_at) AS order_date
      FROM orders o
      LEFT JOIN staff s ON s.id = o.staff_id
      WHERE ${whereClause}
      ORDER BY order_date DESC
    `, params);

    const staffParams = [];
    const staffFilters = [`s.role IN ('WAITER', 'MANAGER', 'SUPERVISOR')`];
    if (staffId) {
      staffParams.push(staffId);
      staffFilters.push(`s.id = $${staffParams.length}`);
    }
    if (role && ['WAITER', 'MANAGER', 'SUPERVISOR'].includes(role.toUpperCase())) {
      staffParams.push(role.toUpperCase());
      staffFilters.push(`s.role = $${staffParams.length}`);
    }
    const staffResult = await pool.query(`
      SELECT
        s.id AS staff_id,
        s.name AS staff_name,
        s.role,
        COALESCE(s.monthly_income_target, 0) AS monthly_target,
        COALESCE(s.daily_order_target, 0) AS daily_order_goal
      FROM staff s
      WHERE ${staffFilters.join(' AND ')}
      ORDER BY s.name ASC
    `, staffParams);

    const staffMap = new Map(staffResult.rows.map(staff => [String(staff.staff_id), {
      ...staff,
      orders_count: 0,
      items_count: 0,
      total_sales: 0,
      settled_credits: 0,
      payment_breakdown: {}
    }]));
    const dailyMap = new Map();
    const paymentTotals = {};

    orderRows.rows.forEach(order => {
      const key = String(order.staff_id || order.staff_name);
      if (!staffMap.has(key)) {
        staffMap.set(key, {
          staff_id: order.staff_id,
          staff_name: order.staff_name,
          role: order.role,
          orders_count: 0,
          items_count: 0,
          total_sales: 0,
          settled_credits: 0,
          monthly_target: 0,
          daily_order_goal: 0,
          payment_breakdown: {}
        });
      }
      const staff = staffMap.get(key);

      const day = new Date(order.order_date).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
      const dayRow = dailyMap.get(day) || { date: day, orders_count: 0, items_count: 0, total_sales: 0, staff: {} };
      const orderSummary = getStaffPerformanceOrderSummary(order, paymentStatus);
      if (orderSummary.orders_count > 0) {
        staff.orders_count += orderSummary.orders_count;
        dayRow.orders_count += orderSummary.orders_count;
      }
      staff.items_count += orderSummary.items_count;
      dayRow.items_count += orderSummary.items_count;
      if (!orderSummary.total_sales) {
        dailyMap.set(day, dayRow);
        return;
      }

      staff.total_sales += orderSummary.total_sales;
      Object.entries(orderSummary.payment_breakdown).forEach(([payment, count]) => {
        staff.payment_breakdown[payment] = (staff.payment_breakdown[payment] || 0) + count;
        paymentTotals[payment] = (paymentTotals[payment] || 0) + count;
      });

      dayRow.total_sales += orderSummary.total_sales;
      dayRow.staff[staff.staff_name] = (dayRow.staff[staff.staff_name] || 0) + orderSummary.total_sales;
      dailyMap.set(day, dayRow);
    });

    const creditParams = [];
    const addCreditParam = value => {
      creditParams.push(value);
      return `$${creditParams.length}`;
    };
    const creditConditions = ["c.status IN ('FullySettled', 'PartiallySettled')"];
    const creditBusinessDate = "COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))";
    if (startDate) creditConditions.push(`${creditBusinessDate} >= ${addCreditParam(startDate)}`);
    if (endDate) creditConditions.push(`${creditBusinessDate} <= ${addCreditParam(endDate)}`);
    if (startTime) {
      creditConditions.push(`(cs.created_at AT TIME ZONE 'Africa/Nairobi')::time >= ${addCreditParam(startTime)}::time`);
    }
    if (endTime) {
      creditConditions.push(`(cs.created_at AT TIME ZONE 'Africa/Nairobi')::time <= ${addCreditParam(endTime)}::time`);
    }
    const creditRows = await pool.query(`
      SELECT
        COALESCE(c.waiter_name, c.forwarded_by, 'Unknown') AS staff_name,
        COALESCE(SUM(cs.amount_paid), 0) AS settled_credits
      FROM credits c
      JOIN credit_settlements cs ON cs.credit_id = c.id
      WHERE ${creditConditions.join(' AND ')}
      GROUP BY COALESCE(c.waiter_name, c.forwarded_by, 'Unknown')
    `, creditParams);

    const normalizeStaffName = name => String(name || '').trim().toLowerCase();
    creditRows.rows.forEach(credit => {
      const matchingStaff = Array.from(staffMap.values()).find(
        row => normalizeStaffName(row.staff_name) === normalizeStaffName(credit.staff_name)
      );
      if (matchingStaff) {
        matchingStaff.settled_credits += Number(credit.settled_credits) || 0;
      } else if (!staffId && (!role || role.toUpperCase() === 'WAITER')) {
        const key = `credit:${normalizeStaffName(credit.staff_name)}`;
        staffMap.set(key, {
          staff_id: null,
          staff_name: credit.staff_name,
          role: 'WAITER',
          orders_count: 0,
          items_count: 0,
          total_sales: 0,
          settled_credits: Number(credit.settled_credits) || 0,
          monthly_target: 0,
          daily_order_goal: 0,
          payment_breakdown: {}
        });
      }
    });

    const staff = Array.from(staffMap.values()).map(row => ({
      ...row,
      total_sales: Number(row.total_sales.toFixed(2)),
      gross_revenue: Number(row.total_sales.toFixed(2)),
      settled_credits: Number(row.settled_credits.toFixed(2)),
      total_collected: Number((row.total_sales + row.settled_credits).toFixed(2)),
      monthly_target: Number(row.monthly_target) || 0,
      daily_order_goal: Number(row.daily_order_goal) || 0,
      progress: Number(row.monthly_target) > 0
        ? Number(((row.total_sales / Number(row.monthly_target)) * 100).toFixed(1))
        : 0,
      average_sales_per_day: startDate && endDate
        ? Number((row.total_sales / Math.max(1, Math.ceil((new Date(endDate) - new Date(startDate)) / 86400000) + 1)).toFixed(2))
        : Number(row.total_sales.toFixed(2))
    })).sort((a, b) => b.total_sales - a.total_sales);
    const daily = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const totalOrders = staff.reduce((sum, row) => sum + row.orders_count, 0);
    const totalItems = staff.reduce((sum, row) => sum + row.items_count, 0);
    const totalSales = staff.reduce((sum, row) => sum + row.total_sales, 0);
    const totalSettledCredits = staff.reduce((sum, row) => sum + row.settled_credits, 0);
    const totalMonthlyTarget = staff.reduce((sum, row) => sum + row.monthly_target, 0);
    const totalDailyOrderGoal = staff.reduce((sum, row) => sum + row.daily_order_goal, 0);
    const totalRevenue = totalSales + totalSettledCredits;

    res.json({
      staff,
      daily,
      paymentTotals,
      summary: {
        total_orders: totalOrders,
        total_items: totalItems,
        total_sales: Number(totalSales.toFixed(2)),
        total_gross: Number(totalSales.toFixed(2)),
        total_credit_settled: Number(totalSettledCredits.toFixed(2)),
        total_revenue: Number(totalRevenue.toFixed(2)),
        total_collected: Number(totalRevenue.toFixed(2)),
        monthly_target: Number(totalMonthlyTarget.toFixed(2)),
        daily_order_goal: Number(totalDailyOrderGoal.toFixed(2)),
        progress: totalMonthlyTarget > 0 ? Number(((totalSales / totalMonthlyTarget) * 100).toFixed(1)) : 0,
        active_staff: staff.filter(row => row.orders_count > 0).length
      },
      filters: { startDate: startDate || null, endDate: endDate || null, staffId: staffId || null, role: role || null, paymentStatus }
    });
  } catch (err) {
    console.error("Staff Sales Performance Error:", err.message);
    res.status(500).json({ error: "Failed to load staff sales performance" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. STAFF PERFORMANCE MONTHLY
// ─────────────────────────────────────────────────────────────────────────────
router.get('/staff-performance/monthly', async (req, res) => {
  try {
    const targetMonth = req.query.month || req.businessDate.slice(0, 7);

    const grossResult = await pool.query(`
      SELECT 
        s.id AS staff_id,
        COALESCE(s.name, o.staff_name, 'Unknown') AS staff_name,
        COALESCE(s.role, 'WAITER') AS role,
        COUNT(DISTINCT o.id) AS orders_count,
        COALESCE(SUM(o.total), 0) AS gross_revenue
      FROM orders o
      LEFT JOIN staff s ON o.staff_id = s.id
      WHERE TO_CHAR(COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1
        AND LOWER(o.status) IN ('paid', 'closed', 'confirmed', 'served', 'credit')
        AND UPPER(COALESCE(o.payment_method,'')) NOT LIKE '%CREDIT%'
      GROUP BY s.id, COALESCE(s.name, o.staff_name, 'Unknown'), COALESCE(s.role, 'WAITER')
    `, [targetMonth]);

    const creditsResult = await pool.query(`
      SELECT 
        COALESCE(c.waiter_name, c.forwarded_by, 'Unknown') AS staff_name,
        COALESCE(SUM(cs.amount_paid), 0) AS settled_credits
      FROM credits c
      JOIN credit_settlements cs ON cs.credit_id = c.id
      WHERE TO_CHAR(COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1
        AND c.status IN ('FullySettled', 'PartiallySettled')
      GROUP BY COALESCE(c.waiter_name, c.forwarded_by, 'Unknown')
    `, [targetMonth]);

    const targetsResult = await pool.query(`
      SELECT 
        s.id AS staff_id,
        COALESCE(s.name, 'Unknown') AS staff_name,
        COALESCE(s.monthly_income_target, 0) AS target_amount
      FROM staff s
      WHERE s.role IN ('WAITER', 'MANAGER', 'SUPERVISOR', 'CHEF', 'BARISTA', 'BARMAN')
    `);

    const staffMap = new Map();
    grossResult.rows.forEach(row => {
      staffMap.set(row.staff_id || row.staff_name, {
        staff_id: row.staff_id,
        staff_name: row.staff_name,
        role: row.role,
        orders_count: parseInt(row.orders_count),
        gross_revenue: parseFloat(row.gross_revenue),
        settled_credits: 0,
        individual_target: 0
      });
    });
    creditsResult.rows.forEach(row => {
      let key = row.staff_name;
      if (staffMap.has(key)) {
        staffMap.get(key).settled_credits = parseFloat(row.settled_credits);
      } else {
        staffMap.set(key, {
          staff_id: null,
          staff_name: row.staff_name,
          role: 'WAITER',
          orders_count: 0,
          gross_revenue: 0,
          settled_credits: parseFloat(row.settled_credits),
          individual_target: 0
        });
      }
    });
    targetsResult.rows.forEach(row => {
      const key = row.staff_id || row.staff_name;
      if (staffMap.has(key)) {
        staffMap.get(key).individual_target = parseFloat(row.target_amount || 0);
      } else {
        staffMap.set(key, {
          staff_id: row.staff_id,
          staff_name: row.staff_name,
          role: 'WAITER',
          orders_count: 0,
          gross_revenue: 0,
          settled_credits: 0,
          individual_target: parseFloat(row.target_amount || 0)
        });
      }
    });

    const staffData = Array.from(staffMap.values()).map(staff => {
      const total_collected = staff.gross_revenue + staff.settled_credits;
      return {
        ...staff,
        total_revenue: total_collected,
        total_collected,
        progress: staff.individual_target > 0 ? (staff.gross_revenue / staff.individual_target) * 100 : 0
      };
    });
    staffData.sort((a, b) => b.gross_revenue - a.gross_revenue);

    let totalGross = 0, totalSettledCredits = 0;
    staffData.forEach(s => {
      totalGross += s.gross_revenue;
      totalSettledCredits += s.settled_credits;
    });
    const totalRevenue = totalGross + totalSettledCredits;

    const targetResult = await pool.query(
      `SELECT revenue_goal FROM business_targets WHERE month_key = $1`, [targetMonth]
    );
    const monthlyTarget = parseFloat(targetResult.rows[0]?.revenue_goal || 7000000);

    res.json({
      staff: staffData,
      summary: {
        total_revenue: totalRevenue,
        total_collected: totalRevenue,
        total_gross: totalGross,
        total_credit_settled: totalSettledCredits,
        total_orders: staffData.reduce((sum, s) => sum + s.orders_count, 0),
        active_staff: staffData.length,
        monthly_target: monthlyTarget,
        progress_percentage: monthlyTarget > 0 ? (totalGross / monthlyTarget) * 100 : 0
      },
      month: targetMonth
    });
  } catch (err) {
    console.error("Staff Performance Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. PETTY CASH SUMMARY
// ─────────────────────────────────────────────────────────────────────────────
router.get('/petty-cash-summary', async (req, res) => {
  try {
    const { period, date, startDate, endDate, month, start_time, end_time } = req.query;
    let dateCondition, params;

    if      (period === "daily"   && date)                { dateCondition = "entry_date = $1::date";                     params = [date]; }
    else if (["weekly", "custom"].includes(period) && startDate && endDate) { dateCondition = "entry_date BETWEEN $1::date AND $2::date"; params = [startDate, endDate]; }
    else if (period === "monthly" && month)                { dateCondition = "TO_CHAR(entry_date::timestamp, 'YYYY-MM') = $1";      params = [month]; }
    else                                                   { dateCondition = "entry_date = $1::date";          params = [req.businessDate]; }

    const timeFilter = applyTimeFilter('created_at', start_time, end_time);
    const query = `
      SELECT 
        COALESCE(SUM(CASE WHEN UPPER(direction) = 'OUT' THEN amount ELSE 0 END), 0) AS total_out,
        COUNT(CASE WHEN UPPER(direction) = 'OUT' THEN 1 END) AS out_count
      FROM petty_cash WHERE ${dateCondition} ${timeFilter}
    `;
    const result = params.length > 0 ? await pool.query(query, params) : await pool.query(query);
    const row = result.rows[0];
    res.json({
      total_out: parseFloat(row.total_out || 0),
      out_count: parseInt(row.out_count || 0)
    });
  } catch (err) {
    console.error("Petty Cash Summary Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/petty-cash', async (req, res) => {
  try {
    const targetDate = req.query.date || req.businessDate;
    const result = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN UPPER(direction) = 'OUT' THEN amount ELSE 0 END), 0) AS total_out
      FROM petty_cash WHERE entry_date = $1::date
    `, [targetDate]);
    const row = result.rows[0];
    res.json({
      total_petty_cash: parseFloat(row.total_out || 0),
      total_out:        parseFloat(row.total_out || 0)
    });
  } catch (err) {
    console.error("Petty Cash Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. SET/UPDATE MONTHLY TARGET
// ─────────────────────────────────────────────────────────────────────────────
router.post('/targets', async (req, res) => {
  const { month_key, revenue_goal, waiter_quota = 0 } = req.body;
  if (!month_key || revenue_goal === undefined) {
    return res.status(400).json({ error: "month_key and revenue_goal are required" });
  }
  try {
    const checkColumn = await pool.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'business_targets' AND column_name = 'updated_at'
    `);
    const hasUpdatedAt = checkColumn.rows.length > 0;
    const query = hasUpdatedAt
      ? `INSERT INTO business_targets (month_key, revenue_goal, waiter_quota, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (month_key) DO UPDATE SET 
           revenue_goal = EXCLUDED.revenue_goal,
           waiter_quota = COALESCE(EXCLUDED.waiter_quota, business_targets.waiter_quota),
           updated_at   = NOW()
         RETURNING *`
      : `INSERT INTO business_targets (month_key, revenue_goal, waiter_quota)
         VALUES ($1, $2, $3)
         ON CONFLICT (month_key) DO UPDATE SET 
           revenue_goal = EXCLUDED.revenue_goal,
           waiter_quota = COALESCE(EXCLUDED.waiter_quota, business_targets.waiter_quota)
         RETURNING *`;
    const result = await pool.query(query, [month_key, revenue_goal, waiter_quota]);
    res.json(result.rows[0]);
  } catch (err) {
    console.error("Set Target Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. GET ALL TARGETS
// ─────────────────────────────────────────────────────────────────────────────
router.get('/targets/all', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT month_key, revenue_goal, waiter_quota, created_at, updated_at
       FROM business_targets ORDER BY month_key DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Get Targets Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. GET FLOOR MONITORING
// ─────────────────────────────────────────────────────────────────────────────
router.get('/floor-monitor', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        o.table_name, 
        ${STAFF_NAME_EXPR} AS waiter_name,
        o.total,
        COALESCE(o.timestamp, o.created_at) AS start_time,
        o.is_archived, o.status, o.payment_confirmed,
        (EXTRACT(EPOCH FROM (NOW() - COALESCE(o.timestamp, o.created_at))) / 60)::INTEGER AS minutes_active
      FROM orders o
      LEFT JOIN staff s ON o.staff_id = s.id
      WHERE o.is_archived = false 
        OR (o.is_archived = true AND COALESCE(o.timestamp, o.created_at) > NOW() - INTERVAL '1 hour')
      ORDER BY o.is_archived ASC, COALESCE(o.timestamp, o.created_at) DESC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error("Floor Monitor Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. GET STATION BREAKDOWN
// ─────────────────────────────────────────────────────────────────────────────
router.get('/station-breakdown', async (req, res) => {
  try {
    const targetDate = req.query.date || req.businessDate;
    const result = await pool.query(`
      SELECT items FROM orders 
      WHERE COALESCE(business_date, DATE(COALESCE(timestamp, created_at) AT TIME ZONE 'Africa/Nairobi')) = $1
        AND (
          public_order_ref IS NOT NULL
          OR is_archived = true
          OR LOWER(status) IN ('paid', 'closed', 'confirmed', 'credit', 'served')
        )
        AND payment_confirmed = true
    `, [targetDate]);

    let kitchenCount = 0, baristaCount = 0, barmanCount = 0;
    result.rows.forEach(row => {
      let items = row.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (Array.isArray(items)) {
        items.forEach(item => {
          const station  = (item.station  || "").toLowerCase();
          const category = (item.category || "").toLowerCase();
          const qty = Number(item.quantity) || 1;
          if (station === "barista" || category.includes("barista") || category.includes("coffee") || category.includes("tea")) baristaCount += qty;
          else if (station === "barman" || category.includes("bar") || category.includes("cocktail") || category.includes("drink") || category.includes("beer")) barmanCount += qty;
          else kitchenCount += qty;
        });
      }
    });
    res.json({ kitchen: kitchenCount, barista: baristaCount, barman: barmanCount, date: targetDate });
  } catch (err) {
    console.error("Station Breakdown Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 11. GET PERIOD SUMMARY
// ─────────────────────────────────────────────────────────────────────────────
router.get('/period-summary', async (req, res) => {
  try {
    const { type, startDate, endDate, month, start_time, end_time } = req.query;
    let dateCondition, params;
    const businessDateExpression = "COALESCE(business_date, DATE(COALESCE(timestamp, created_at) AT TIME ZONE 'Africa/Nairobi'))";

    if      (type === "weekly"  && startDate && endDate) { dateCondition = `${businessDateExpression} BETWEEN $1::date AND $2::date`; params = [startDate, endDate]; }
    else if (type === "monthly" && month)                 { dateCondition = `TO_CHAR(${businessDateExpression}::timestamp, 'YYYY-MM') = $1`; params = [month]; }
    else                                                  { dateCondition = `${businessDateExpression} = $1::date`; params = [req.businessDate]; }

    const timeFilter = applyTimeFilter('created_at', start_time, end_time);
    const query = `
      SELECT 
        ${businessDateExpression} AS date,
        COUNT(*) AS daily_orders,
        COALESCE(SUM(total), 0) AS daily_revenue,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CASH%'   THEN total ELSE 0 END), 0) AS daily_cash,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%MTN%'    THEN total ELSE 0 END), 0) AS daily_mtn,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%AIRTEL%' THEN total ELSE 0 END), 0) AS daily_airtel,
        COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CARD%' OR UPPER(payment_method) LIKE '%VISA%' OR UPPER(payment_method) LIKE '%POS%' THEN total ELSE 0 END), 0) AS daily_card
      FROM orders 
      WHERE ${dateCondition}
        AND (
          public_order_ref IS NOT NULL
          OR is_archived = true
          OR LOWER(status) IN ('paid', 'closed', 'confirmed', 'credit', 'served')
        )
        AND payment_confirmed = true
        AND UPPER(COALESCE(payment_method,'')) NOT LIKE '%CREDIT%'
        ${timeFilter}
      GROUP BY ${businessDateExpression}
      ORDER BY ${businessDateExpression} ASC
    `;
    const result = params.length > 0 ? await pool.query(query, params) : await pool.query(query);
    res.json(result.rows);
  } catch (err) {
    console.error("Period Summary Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 12 & 13. STAFF ORDER GOALS (legacy, kept for compatibility)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/staff-goals', async (req, res) => {
  const { order_count_goal } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO staff_order_goals (target_date, order_count_goal)
       VALUES ($1::date, $2)
       ON CONFLICT (target_date) DO UPDATE SET order_count_goal = EXCLUDED.order_count_goal
       RETURNING *`,
      [req.businessDate, order_count_goal]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error("Save Staff Goal Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/staff-goals/today', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT order_count_goal FROM staff_order_goals WHERE target_date = $1::date`,
      [req.businessDate]
    );
    res.json(result.rows[0] || { order_count_goal: 20 });
  } catch (err) {
    console.error("Get Staff Goal Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 14. GET CREDITS SUMMARY
// ─────────────────────────────────────────────────────────────────────────────
router.get('/credits-summary', async (req, res) => {
  try {
    const { period, date, startDate, endDate, month, start_time, end_time } = req.query;
    let dateCondition, params;

    if      (period === "daily"   && date)                { dateCondition = "COALESCE(business_date, DATE(created_at AT TIME ZONE 'Africa/Nairobi')) = $1::date";                     params = [date]; }
    else if (["weekly", "custom"].includes(period) && startDate && endDate) { dateCondition = "COALESCE(business_date, DATE(created_at AT TIME ZONE 'Africa/Nairobi')) BETWEEN $1::date AND $2::date"; params = [startDate, endDate]; }
    else if (period === "monthly" && month)                { dateCondition = "TO_CHAR(COALESCE(business_date, DATE(created_at AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1";      params = [month]; }
    else                                                   { dateCondition = "COALESCE(business_date, DATE(created_at AT TIME ZONE 'Africa/Nairobi')) = $1::date";          params = [req.businessDate]; }

    const timeFilter = applyTimeFilter('created_at', start_time, end_time);
    const query = `
      SELECT 
        COUNT(*) AS total_credits,
        COALESCE(SUM(CASE WHEN status = 'Approved'                           THEN amount                                   ELSE 0 END), 0) AS approved_amount,
        COUNT(CASE    WHEN status = 'Approved'                               THEN 1 END)                                               AS approved_count,
        COALESCE(SUM(CASE WHEN status = 'FullySettled'                       THEN COALESCE(c.amount_paid, c.amount)         ELSE 0 END), 0) AS settled_amount,
        COUNT(CASE    WHEN status = 'FullySettled'                           THEN 1 END)                                               AS settled_count,
        COALESCE(SUM(CASE WHEN status IN ('PendingCashier','PendingManager') THEN amount                                   ELSE 0 END), 0) AS pending_amount,
        COUNT(CASE    WHEN status IN ('PendingCashier','PendingManager')     THEN 1 END)                                               AS pending_count,
        COALESCE(SUM(CASE WHEN status = 'Rejected'                          THEN amount                                   ELSE 0 END), 0) AS rejected_amount,
        COUNT(CASE    WHEN status = 'Rejected'                               THEN 1 END)                                               AS rejected_count,
        COALESCE(SUM(CASE WHEN status = 'PartiallySettled'                  THEN (c.amount - COALESCE(c.amount_paid, 0))  ELSE 0 END), 0) AS partially_settled_outstanding,
        COUNT(CASE    WHEN status = 'PartiallySettled'                       THEN 1 END)                                               AS partially_settled_count,
        COALESCE(SUM(CASE WHEN status = 'PartiallySettled'                  THEN COALESCE(c.amount_paid, 0)               ELSE 0 END), 0) AS partially_settled_paid
      FROM credits c
      WHERE ${dateCondition} ${timeFilter}
    `;
    const result = params.length > 0 ? await pool.query(query, params) : await pool.query(query);
    const row = result.rows[0];

    const approvedAmount              = Number(row.approved_amount) || 0;
    const pendingAmount               = Number(row.pending_amount) || 0;
    const partiallySettledOutstanding = Number(row.partially_settled_outstanding) || 0;
    const totalOutstanding            = approvedAmount + pendingAmount + partiallySettledOutstanding;
    const settledAmount               = Number(row.settled_amount) || 0;
    const partiallySettledPaid        = Number(row.partially_settled_paid) || 0;
    const totalSettled                = settledAmount + partiallySettledPaid;

    res.json({
      total_credits:                Number(row.total_credits) || 0,
      approved_amount:              approvedAmount,
      settled_amount:               totalSettled,
      pending_amount:               pendingAmount,
      rejected_amount:              Number(row.rejected_amount) || 0,
      outstanding_amount:           totalOutstanding,
      partially_settled_outstanding: partiallySettledOutstanding,
      partially_settled_paid:       partiallySettledPaid,
      approved_count:               Number(row.approved_count) || 0,
      settled_count:                Number(row.settled_count) || 0,
      pending_count:                Number(row.pending_count) || 0,
      rejected_count:               Number(row.rejected_count) || 0,
      partially_settled_count:      Number(row.partially_settled_count) || 0
    });
  } catch (err) {
    console.error("Credits Summary Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 15. GET PENDING CREDITS
// ─────────────────────────────────────────────────────────────────────────────
router.get('/credits/pending', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT cq.id, cq.table_name, cq.amount, cq.requested_by AS waiter_name,
             cq.credit_name AS client_name, cq.credit_phone AS client_phone,
             cq.credit_pay_by AS pay_by_date, cq.created_at, cq.status, cq.item_name,
             o.id AS order_id,
             EXTRACT(EPOCH FROM (NOW() - cq.created_at)) / 60 AS waiting_minutes
      FROM cashier_queue cq
      LEFT JOIN orders o ON o.id = cq.order_id
      WHERE cq.method = 'Credit' AND cq.status = 'PendingManagerApproval'
      ORDER BY cq.created_at ASC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('Get pending credits error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 16. GET CREDIT SUMMARY FOR MANAGER DASHBOARD
// ─────────────────────────────────────────────────────────────────────────────
router.get('/credits/manager-summary', async (req, res) => {
  try {
    const [pendingQ, approvedQ, settledQ, rejectedQ] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS a FROM cashier_queue WHERE method='Credit' AND status='PendingManagerApproval'`),
      pool.query(`SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS a FROM credits WHERE status='Approved'`),
      pool.query(`SELECT COUNT(*) AS c, COALESCE(SUM(amount_paid),0) AS a FROM credits WHERE status='FullySettled'`),
      pool.query(`SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS a FROM credits WHERE status='Rejected'`),
    ]);
    res.json({
      pending:  { count: parseInt(pendingQ.rows[0].c  || 0), amount: parseFloat(pendingQ.rows[0].a  || 0) },
      approved: { count: parseInt(approvedQ.rows[0].c || 0), amount: parseFloat(approvedQ.rows[0].a || 0) },
      settled:  { count: parseInt(settledQ.rows[0].c  || 0), amount: parseFloat(settledQ.rows[0].a  || 0) },
      rejected: { count: parseInt(rejectedQ.rows[0].c || 0), amount: parseFloat(rejectedQ.rows[0].a || 0) },
    });
  } catch (err) {
    console.error('Manager credit summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 17. CONFIRM CASH PAYMENT
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/confirm-payment/:orderId', async (req, res) => {
  const { orderId } = req.params;
  const { confirmed_by, item_name, payment_method } = req.body;
  if (!item_name) return res.status(400).json({ error: 'item_name is required' });
  try {
    const orderResult = await pool.query(
      `SELECT id, items, table_name, staff_name, status, payment_method FROM orders WHERE id = $1 AND is_archived = false`, [orderId]
    );
    if (orderResult.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    const order = orderResult.rows[0];
    let items = order.items;
    if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
    if (!Array.isArray(items)) items = [];
    let itemFound = false;
    const updatedItems = items.map(item => {
      if (item.name === item_name && !item._rowPaid) {
        itemFound = true;
        const updatedItem = { ...item, _rowPaid: true, paid_at: new Date().toISOString(), payment_confirmed: true, payment_confirmed_by: confirmed_by, payment_confirmed_at: new Date().toISOString(), status: 'Paid' };
        if (payment_method) updatedItem.payment_method = payment_method;
        return updatedItem;
      }
      return item;
    });
    if (!itemFound) return res.status(404).json({ error: `Item "${item_name}" not found or already paid` });
    let newTotal = 0;
    updatedItems.forEach(item => {
      if (item._rowPaid === true) newTotal += (Number(item.price) || 0) * (Number(item.quantity) || 1);
    });
    const newStatus = calculateOrderStatusFromItems(updatedItems, order.status);
    let orderPaymentMethod = order.payment_method;
    if (!orderPaymentMethod && payment_method) orderPaymentMethod = payment_method;
    else if (!orderPaymentMethod && !payment_method) {
      const anyItemMethod = updatedItems.find(i => i.payment_method);
      if (anyItemMethod) orderPaymentMethod = anyItemMethod.payment_method;
    }
    const updateResult = await pool.query(
      `UPDATE orders SET items = $1, status = $2, total = $3, payment_method = COALESCE($4, payment_method), updated_at = NOW() WHERE id = $5 RETURNING *`,
      [JSON.stringify(updatedItems), newStatus, newTotal, orderPaymentMethod, orderId]
    );
    if (updateResult.rows.length === 0) return res.status(404).json({ error: 'Failed to update order' });
    res.json({ success: true, message: `Payment confirmed for ${item_name}`, order: updateResult.rows[0] });
  } catch (err) {
    console.error('Payment confirmation error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/export-pdf', async (req, res) => {
  const { type, date, month, start_time, end_time } = req.query;
  const reportType = type || 'daily';

  try {
    let dateCondition = "", params = [], title = "", periodText = "", filename = "";
    let creditsCondition = "", creditsParams = [], pettyCondition = "", pettyParams = [];

    // ── Date condition setup (unchanged) ──
    if (reportType === "daily" && date) {
      dateCondition    = "COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) = $1::date";
      params           = [date];
      creditsCondition = "COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) = $1::date";
      creditsParams    = [date];
      pettyCondition   = "entry_date = $1::date";
      pettyParams      = [date];
      title      = "DAILY TRANSACTION REPORT";
      periodText = new Date(date + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      filename   = `Kurax_Daily_Report_${date}${start_time ? `_${start_time.replace(':', '-')}` : ''}${end_time ? `_to_${end_time.replace(':', '-')}` : ''}.pdf`;
    } else if (reportType === "weekly" && date) {
      const sel  = new Date(date);
      const diff = sel.getDay() === 0 ? 6 : sel.getDay() - 1;
      const ws   = new Date(sel); ws.setDate(sel.getDate() - diff);
      const we   = new Date(ws);  we.setDate(ws.getDate() + 6);
      const wss  = ws.toISOString().split('T')[0];
      const wse  = we.toISOString().split('T')[0];
      dateCondition    = "COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) BETWEEN $1::date AND $2::date";
      params           = [wss, wse];
      creditsCondition = "COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) BETWEEN $1::date AND $2::date";
      creditsParams    = [wss, wse];
      pettyCondition   = "entry_date BETWEEN $1::date AND $2::date";
      pettyParams      = [wss, wse];
      title      = "WEEKLY TRANSACTION REPORT";
      periodText = `${new Date(wss + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })} - ${new Date(wse + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
      filename   = `Kurax_Weekly_Report_${date}${start_time ? `_${start_time.replace(':', '-')}` : ''}${end_time ? `_to_${end_time.replace(':', '-')}` : ''}.pdf`;
    } else if (reportType === "monthly" && month) {
      dateCondition    = "TO_CHAR(COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1";
      params           = [month];
      creditsCondition = "TO_CHAR(COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1";
      creditsParams    = [month];
      pettyCondition   = "TO_CHAR(entry_date::timestamp, 'YYYY-MM') = $1";
      pettyParams      = [month];
      const [y, m] = month.split("-");
      title      = "MONTHLY TRANSACTION REPORT";
      periodText = new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
      filename   = `Kurax_Monthly_Report_${month}${start_time ? `_${start_time.replace(':', '-')}` : ''}${end_time ? `_to_${end_time.replace(':', '-')}` : ''}.pdf`;
    } else if (reportType === "custom" && req.query.startDate && req.query.endDate) {
      const { startDate, endDate } = req.query;
      dateCondition    = "COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) BETWEEN $1::date AND $2::date";
      params           = [startDate, endDate];
      creditsCondition = "COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) BETWEEN $1::date AND $2::date";
      creditsParams    = [startDate, endDate];
      pettyCondition   = "entry_date BETWEEN $1::date AND $2::date";
      pettyParams      = [startDate, endDate];
      title      = "CUSTOM TRANSACTION REPORT";
      periodText = `${new Date(`${startDate}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} - ${new Date(`${endDate}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
      filename   = `Kurax_Custom_Report_${startDate}_to_${endDate}${start_time ? `_${start_time.replace(':', '-')}` : ''}${end_time ? `_to_${end_time.replace(':', '-')}` : ''}.pdf`;
    } else {
      return res.status(400).json({ error: "Invalid parameters." });
    }

    const orderTimeFilter = applyTimeFilter('COALESCE(o.timestamp, o.created_at)', start_time, end_time);
    const ordersResult = await pool.query(`
  SELECT 
    o.id AS source_id,
    'order' AS type,
    o.table_name,
    COALESCE(s.name, o.staff_name, 'Unknown') AS staff_name,
    o.total AS amount,
    o.payment_method AS method,
    COALESCE(o.timestamp, o.created_at) AS timestamp,
    o.status,
    o.items,
    o.payment_confirmed,
    COALESCE(s.role, 'WAITER') AS role,
    o.original_order_ids
  FROM orders o
  LEFT JOIN staff s ON o.staff_id = s.id
  WHERE ${dateCondition}
    AND COALESCE(o.timestamp, o.created_at) IS NOT NULL
    AND COALESCE(o.original_order_ids, '[]'::jsonb) = '[]'::jsonb
    AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided')
    AND COALESCE(s.role, 'WAITER') IN ('WAITER', 'MANAGER', 'SUPERVISOR')
    ${orderTimeFilter}
  ORDER BY COALESCE(o.timestamp, o.created_at) DESC
`, params);

    // ─── RESOLVE ITEMS: use source order items if current order has empty items ───
    const resolvedOrders = [];
    for (const order of ordersResult.rows) {
      let resolvedItems = order.items;
      const isEmpty = !resolvedItems || resolvedItems === '[]' || (Array.isArray(resolvedItems) && resolvedItems.length === 0);
      if (isEmpty && order.original_order_ids) {
        let sourceIds = order.original_order_ids;
        if (typeof sourceIds === 'string') {
          try { sourceIds = JSON.parse(sourceIds); } catch { sourceIds = []; }
        }
        if (Array.isArray(sourceIds) && sourceIds.length > 0) {
          const sourceRes = await pool.query(`SELECT items FROM orders WHERE id = ANY($1::int[])`, [sourceIds]);
          if (sourceRes.rows.length > 0) {
            resolvedItems = sourceRes.rows[0].items;
          }
        }
      }
      const performanceSummary = getStaffPerformanceOrderSummary({
        ...order,
        items: resolvedItems,
      });
      resolvedOrders.push({
        ...order,
        amount: performanceSummary.total_sales,
        performanceSummary,
        resolved_items: resolvedItems,
      });
    }

    // ─── Credit settlements (unchanged) ─────────────────────────────────────
    const settlementTimeFilter = applyTimeFilter('cs.created_at', start_time, end_time);
    const settlementsResult = await pool.query(`
      WITH credit_balance AS (
        SELECT 
          c.id AS credit_id,
          c.amount AS original_amount,
          COALESCE(SUM(cs2.amount_paid), 0) AS total_settled
        FROM credits c
        LEFT JOIN credit_settlements cs2 ON cs2.credit_id = c.id
        GROUP BY c.id, c.amount
      )
      SELECT
        cs.id AS source_id,
        'credit_settlement' AS type,
        c.table_name,
        COALESCE(s.name, o.staff_name, c.waiter_name, c.forwarded_by, 'Unknown') AS staff_name,
        COALESCE(s.role, 'WAITER') AS role,
        cs.amount_paid AS amount,
        CONCAT('credit/', LOWER(cs.method)) AS method,
        cs.created_at AS timestamp,
        CASE 
          WHEN cb.total_settled >= cb.original_amount THEN 'Fully Settled'
          ELSE 'Partially Settled'
        END AS status,
        c.order_id AS original_order_id
      FROM credit_settlements cs
      JOIN credits c ON cs.credit_id = c.id
      LEFT JOIN orders o ON o.id = c.order_id
      LEFT JOIN staff s ON s.id = o.staff_id
      LEFT JOIN credit_balance cb ON cb.credit_id = c.id
      WHERE ${creditsCondition}
        ${settlementTimeFilter}
      ORDER BY cs.created_at DESC
    `, creditsParams);

    // ─── STATION BREAKDOWN (count only once) ────────────────────────────────
    let kitchenCount = 0, baristaCount = 0, barmanCount = 0;
    const countItemsFromOrder = (itemsJson, isPaidOrder = false) => {
      let items = itemsJson;
      if (typeof items === 'string') {
        try { items = JSON.parse(items); } catch { items = []; }
      }
      if (!Array.isArray(items)) return;
      items.forEach(item => {
        if (item.status === 'VOIDED') return;
        let include = false;
        if (isPaidOrder) {
          include = true; // paid order – count all non‑voided items
        } else {
          const isCredit = (item.creditRequested === true || item.credit_status === 'Approved');
          const isPaid   = item._rowPaid === true;
          include = isPaid || isCredit;
        }
        if (!include) return;
        const qty = Number(item.quantity) || 1;
        const station  = (item.station  || "").toLowerCase();
        const category = (item.category || "").toLowerCase();
        if (station === "barista" || category.includes("barista") || category.includes("coffee") || category.includes("tea")) {
          baristaCount += qty;
        } else if (station === "barman" || category.includes("bar") || category.includes("cocktail") || category.includes("drink") || category.includes("beer")) {
          barmanCount += qty;
        } else {
          kitchenCount += qty;
        }
      });
    };

    // Count from resolved paid orders (only the paid records, not the archived sources)
    resolvedOrders.forEach(order => {
      if (order.performanceSummary.items_count > 0) {
        countItemsFromOrder(order.resolved_items, true);
      }
    });

    // Count from original credit orders (via settlements) – these are separate
    const includedOrderIds = new Set(resolvedOrders.map(order => String(order.source_id)));
    const origOrderIds = settlementsResult.rows
      .map(s => s.original_order_id)
      .filter(id => id && !includedOrderIds.has(String(id)));
    if (origOrderIds.length) {
      const origOrdersRes = await pool.query(`SELECT items FROM orders WHERE id = ANY($1::int[])`, [origOrderIds]);
      origOrdersRes.rows.forEach(o => countItemsFromOrder(o.items, false));
    }

    // Merge for ORDER DETAILS table
    let allDetails = [
      ...resolvedOrders.map(order => ({ ...order, amount: order.amount, method: order.method, items: order.resolved_items })),
      ...settlementsResult.rows
    ];
    allDetails.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    // ─── Summary queries (also exclude archived for daily) ──────────────────
    const plainDateCond   = dateCondition.replace(/o\./g, '');
   const plainStatusFilter = `
  AND (public_order_ref IS NOT NULL OR LOWER(status) IN ('paid', 'closed', 'confirmed', 'served'))
`;
    const plainTimeFilter = applyTimeFilter('COALESCE(timestamp, created_at)', start_time, end_time);

   const summaryResult = await pool.query(`
  SELECT 
    COUNT(*) AS total_transactions,
    COALESCE(SUM(total), 0) AS total_revenue,
    COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CASH%'   THEN total ELSE 0 END), 0) AS total_cash,
    COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%MTN%'    THEN total ELSE 0 END), 0) AS total_mtn,
    COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%AIRTEL%' THEN total ELSE 0 END), 0) AS total_airtel,
    COALESCE(SUM(CASE WHEN UPPER(payment_method) LIKE '%CARD%' OR UPPER(payment_method) LIKE '%VISA%' OR UPPER(payment_method) LIKE '%POS%' THEN total ELSE 0 END), 0) AS total_card
  FROM orders 
  WHERE ${plainDateCond} ${plainStatusFilter}
    AND UPPER(payment_method) NOT LIKE '%CREDIT%'
    ${plainTimeFilter}
    AND NOT EXISTS (
      SELECT 1 FROM orders o2 
      WHERE o2.original_order_ids IS NOT NULL 
        AND o2.original_order_ids::text LIKE '%' || orders.id::text || '%'
    )
`, params);

    const creditTimeFilter = applyTimeFilter('c.created_at', start_time, end_time);
    const creditsResult = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN c.status = 'FullySettled'                      THEN COALESCE(c.amount_paid, c.amount) ELSE 0 END), 0) AS total_settled,
        COUNT(CASE WHEN c.status = 'FullySettled'                              THEN 1 END) AS settled_count,
        COALESCE(SUM(CASE WHEN c.status = 'Approved'                           THEN c.amount ELSE 0 END), 0) AS total_approved,
        COUNT(CASE WHEN c.status = 'Approved'                                  THEN 1 END) AS approved_count,
        COALESCE(SUM(CASE WHEN c.status IN ('PendingCashier','PendingManager') THEN c.amount ELSE 0 END), 0) AS total_pending,
        COUNT(CASE WHEN c.status IN ('PendingCashier','PendingManager')        THEN 1 END) AS pending_count,
        COALESCE(SUM(CASE WHEN c.status = 'Rejected'                           THEN c.amount ELSE 0 END), 0) AS total_rejected,
        COUNT(CASE WHEN c.status = 'Rejected'                                  THEN 1 END) AS rejected_count,
        COALESCE(SUM(CASE WHEN c.status = 'PartiallySettled'                   THEN (c.amount - COALESCE(c.amount_paid, 0)) ELSE 0 END), 0) AS partially_outstanding,
        COUNT(CASE WHEN c.status = 'PartiallySettled'                          THEN 1 END) AS partially_count,
        COALESCE(SUM(CASE WHEN c.status = 'PartiallySettled'                   THEN COALESCE(c.amount_paid, 0) ELSE 0 END), 0) AS partially_paid
      FROM credits c
      WHERE ${creditsCondition.replace(/cs\./g, 'c.')}
        ${creditTimeFilter}
    `, creditsParams);
    const credits = creditsResult.rows[0];
    const totalSettled   = Number(credits.total_settled) + Number(credits.partially_paid);
    const totalOutstanding = Number(credits.total_approved) + Number(credits.total_pending) + Number(credits.partially_outstanding);

    const pettyTimeFilter = applyTimeFilter('created_at', start_time, end_time);
    const pettyResult = await pool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN UPPER(direction) = 'OUT' THEN amount ELSE 0 END), 0) AS total_out,
        COUNT(CASE WHEN UPPER(direction) = 'OUT' THEN 1 END) AS out_count
      FROM petty_cash WHERE ${pettyCondition}
        ${pettyTimeFilter}
    `, pettyParams);
    const petty = pettyResult.rows[0];
    const monthlyFinancials = reportType === 'monthly' && !start_time && !end_time
      ? await getMonthlyFinancials(pool, month)
      : null;
    const transactionSummary = summaryResult.rows[0];
    const staffSalesTotal = resolvedOrders.reduce(
      (total, order) => total + order.performanceSummary.total_sales,
      0
    );
    const summary = {
      ...transactionSummary,
      total_transactions: String(resolvedOrders.length),
      total_revenue: String(Math.round((staffSalesTotal + Number.EPSILON) * 100) / 100),
    };
    const financials = monthlyFinancials || calculateMonthlyFinancials({
      grossSales: summary.total_revenue,
      collectedSales: Number(summary.total_cash) + Number(summary.total_mtn)
        + Number(summary.total_airtel) + Number(summary.total_card),
      creditSettlements: totalSettled,
      expenses: petty.total_out,
    });

    // PDF generation (same as before – uses kitchenCount, baristaCount, barmanCount, allDetails)
    const doc = new PDFDocument({ margin: 50, size: 'A4', autoFirstPage: true, bufferPages: true });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    doc.pipe(res);

    const pageW        = doc.page.width;
    const margin       = 50;
    const contentWidth = pageW - 2 * margin;

    doc.rect(0, 0, pageW, 5).fill('#000000');
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#000000').text('KURAX FOOD LOUNGE & BISTRO', pageW / 2, 45, { align: 'center' });
    doc.font('Helvetica').fontSize(9).fillColor('#444444').text('Luxury Dining & Rooftop Vibes', pageW / 2, 68, { align: 'center' });
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#000000').text(title, pageW / 2, 95, { align: 'center' });
    doc.strokeColor('#BFBFBF').lineWidth(1).moveTo(margin, 115).lineTo(pageW - margin, 115).stroke();
    doc.font('Helvetica').fontSize(9).fillColor('#444444')
      .text(`Period: ${periodText}${start_time ? ` | Time: ${start_time} - ${end_time || '23:59'}` : ''}`, pageW / 2, 130, { align: 'center' })
      .text(`Generated: ${new Date().toLocaleString()}`, pageW / 2, 143, { align: 'center' });

    let currentY = 170;
    const grossSales = Number(summary.total_revenue);
    const creditSettlements = monthlyFinancials?.creditSettlements ?? totalSettled;
    const totalExpenses = monthlyFinancials?.expenses ?? Number(petty.total_out);
    const cashSummaryLabel = monthlyFinancials ? 'Current Cash' : 'Net Cash After Petty Expenses';

    // Executive Summary (unchanged)
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('EXECUTIVE SUMMARY', margin, currentY);
    currentY += 20;
    const summaryHeaders = ['Metric', 'Value'];
    const summaryData = [
      ['Total Orders',   summary.total_transactions.toString()],
      ['Gross Sales', `UGX ${grossSales.toLocaleString()}`],
      ['Credit Settlements', `UGX ${creditSettlements.toLocaleString()}`],
      ['Expenses', `UGX ${totalExpenses.toLocaleString()}`],
      [cashSummaryLabel, `UGX ${financials.currentCash.toLocaleString()}`],
      ['Cash',           `UGX ${Number(summary.total_cash).toLocaleString()}`],
      ['MTN Momo',       `UGX ${Number(summary.total_mtn).toLocaleString()}`],
      ['Airtel',         `UGX ${Number(summary.total_airtel).toLocaleString()}`],
      ['Card/POS',       `UGX ${Number(summary.total_card).toLocaleString()}`],
    ];
    const colWidthsSum = [contentWidth * 0.3, contentWidth * 0.7];
    let tableY = currentY;
    doc.rect(margin, tableY, contentWidth, 20).fill('#E5E5E5').stroke('#808080');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
    let hx = margin;
    summaryHeaders.forEach((h, i) => { doc.text(h, hx + 5, tableY + 5); hx += colWidthsSum[i]; });
    tableY += 20;
    summaryData.forEach((row, idx) => {
      if (idx % 2 === 0) doc.rect(margin, tableY, contentWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
      else doc.rect(margin, tableY, contentWidth, 16).stroke('#BFBFBF');
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      let dx = margin;
      row.forEach((cell, i) => { doc.text(cell, dx + 5, tableY + 4); dx += colWidthsSum[i]; });
      tableY += 16;
    });
    currentY = tableY + 15;

    // Credits Summary (unchanged)
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('CREDITS SUMMARY', margin, currentY);
    currentY += 20;
    const creditHeaders = ['Status', 'Amount', 'Count'];
    const creditData = [
      ['Credits Settled', `UGX ${creditSettlements.toLocaleString()}`, String(monthlyFinancials?.settlementCount ?? (Number(credits.settled_count) + Number(credits.partially_count)))],
      ['Outstanding',      `UGX ${totalOutstanding.toLocaleString()}`, String(Number(credits.approved_count)+Number(credits.pending_count)+Number(credits.partially_count))],
      ['Approved',         `UGX ${Number(credits.total_approved).toLocaleString()}`, String(credits.approved_count)],
      ['Pending Approval', `UGX ${Number(credits.total_pending).toLocaleString()}`,  String(credits.pending_count)],
      ['Rejected',         `UGX ${Number(credits.total_rejected).toLocaleString()}`, String(credits.rejected_count)],
    ];
    const colWidthsCred = [contentWidth * 0.4, contentWidth * 0.35, contentWidth * 0.25];
    let credY = currentY;
    doc.rect(margin, credY, contentWidth, 20).fill('#E5E5E5').stroke('#808080');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
    let cx = margin;
    creditHeaders.forEach((h, i) => { doc.text(h, cx + 5, credY + 5); cx += colWidthsCred[i]; });
    credY += 20;
    creditData.forEach((row, idx) => {
      if (idx % 2 === 0) doc.rect(margin, credY, contentWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
      else doc.rect(margin, credY, contentWidth, 16).stroke('#BFBFBF');
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      let dx = margin;
      row.forEach((cell, i) => { doc.text(cell, dx + 5, credY + 4); dx += colWidthsCred[i]; });
      credY += 16;
    });
    currentY = credY + 15;

    // Expense and cash detail
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('EXPENSES AND CASH SUMMARY', margin, currentY);
    currentY += 20;
    const pettyHeaders = ['Category', 'Amount', 'Transactions'];
    const pettyData = [
      ['Petty Cash Expenses', `UGX ${Number(petty.total_out).toLocaleString()}`, `${petty.out_count || 0} transactions`],
      ...(monthlyFinancials ? [['Fixed Monthly Expenses', `UGX ${monthlyFinancials.fixedTotal.toLocaleString()}`, `${monthlyFinancials.fixedItems.length} entries`]] : []),
      [cashSummaryLabel, `UGX ${financials.currentCash.toLocaleString()}`, 'After listed expenses'],
    ];
    const colWidthsPetty = [contentWidth * 0.4, contentWidth * 0.35, contentWidth * 0.25];
    let pettyY = currentY;
    doc.rect(margin, pettyY, contentWidth, 20).fill('#E5E5E5').stroke('#808080');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
    let px = margin;
    pettyHeaders.forEach((h, i) => { doc.text(h, px + 5, pettyY + 5); px += colWidthsPetty[i]; });
    pettyY += 20;
    pettyData.forEach((row, idx) => {
      if (idx % 2 === 0) doc.rect(margin, pettyY, contentWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
      else doc.rect(margin, pettyY, contentWidth, 16).stroke('#BFBFBF');
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      let dx = margin;
      row.forEach((cell, i) => { doc.text(cell, dx + 5, pettyY + 4); dx += colWidthsPetty[i]; });
      pettyY += 16;
    });
    currentY = pettyY + 15;

    // Station Breakdown (now will show correct count)
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('STATION BREAKDOWN', margin, currentY);
    currentY += 20;
    const stationHeaders = ['Station', 'Items Count'];
    const stationData = [
      ['KITCHEN',           kitchenCount],
      ['BARISTA (COFFEE)',  baristaCount],
      ['BARMAN (BAR)',      barmanCount],
    ];
    const colWidthsStation = [contentWidth * 0.6, contentWidth * 0.4];
    let stationY = currentY;
    doc.rect(margin, stationY, contentWidth, 20).fill('#E5E5E5').stroke('#808080');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
    let sx = margin;
    stationHeaders.forEach((h, i) => { doc.text(h, sx + 5, stationY + 5); sx += colWidthsStation[i]; });
    stationY += 20;
    stationData.forEach((row, idx) => {
      if (idx % 2 === 0) doc.rect(margin, stationY, contentWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
      else doc.rect(margin, stationY, contentWidth, 16).stroke('#BFBFBF');
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      let dx = margin;
      doc.text(String(row[0]), dx + 5, stationY + 4); dx += colWidthsStation[0];
      doc.text(String(row[1]), dx + 5, stationY + 4);
      stationY += 16;
    });
    currentY = stationY + 15;

    // Order Details (using allDetails)
    if (allDetails.length > 0) {
      if (currentY > 700) { doc.addPage(); currentY = 50; }
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('ORDER DETAILS', margin, currentY);
      currentY += 20;

      const headers   = ['Order ID', 'Table', 'Staff', 'Amount', 'Method', 'Time'];
      const colWidths = [55, 70, 85, 85, 85, 65];
      const tableWidth = colWidths.reduce((a, b) => a + b, 0);
      const startX = margin;

      doc.rect(startX, currentY, tableWidth, 20).fill('#E5E5E5').stroke('#808080');
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#111111');
      let hdX = startX;
      headers.forEach((h, i) => { doc.text(h, hdX + 5, currentY + 6); hdX += colWidths[i]; });
      currentY += 20;

      allDetails.forEach((item, idx) => {
        if (currentY > 750) {
          doc.addPage();
          currentY = 50;
          doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('ORDER DETAILS (continued)', margin, currentY);
          currentY += 20;
          doc.rect(startX, currentY, tableWidth, 20).fill('#E5E5E5').stroke('#808080');
          doc.font('Helvetica-Bold').fontSize(8).fillColor('#111111');
          hdX = startX;
          headers.forEach((h, i) => { doc.text(h, hdX + 5, currentY + 6); hdX += colWidths[i]; });
          currentY += 20;
        }

        if (idx % 2 === 0) doc.rect(startX, currentY, tableWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
        else doc.rect(startX, currentY, tableWidth, 16).stroke('#BFBFBF');

        doc.font('Helvetica').fontSize(8).fillColor('#000000');
        let displayMethod = (item.method || "—");
        if      (displayMethod === 'credit/cash')   displayMethod = 'Cr/Cash';
        else if (displayMethod === 'credit/card')   displayMethod = 'Cr/Card';
        else if (displayMethod === 'credit/mtn')    displayMethod = 'Cr/MTN';
        else if (displayMethod === 'credit/airtel') displayMethod = 'Cr/Airtel';
        const row = [
          String(item.source_id || '').slice(-6),
          (item.table_name  || "—").substring(0, 12),
          (item.staff_name  || "—").substring(0, 16),
          `UGX ${Number(item.amount || 0).toLocaleString()}`,
          displayMethod.substring(0, 10),
          item.timestamp ? new Date(item.timestamp).toLocaleTimeString() : "—"
        ];
        let rx = startX;
        row.forEach((cell, i) => { doc.text(cell, rx + 5, currentY + 4); rx += colWidths[i]; });
        currentY += 16;
      });
    }

    const pageRange = doc.bufferedPageRange();
    const totalPages = pageRange.count;
    for (let i = pageRange.start; i < pageRange.start + totalPages; i++) {
      doc.switchToPage(i);
      doc.font('Helvetica').fontSize(8).fillColor('#555555')
        .text(`KURAX FOOD LOUNGE & BISTRO  ·  Page ${i - pageRange.start + 1} of ${totalPages}`, pageW / 2, doc.page.height - 30, { align: 'center' });
    }

    doc.end();
  } catch (err) {
    console.error("PDF Export Error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// 19. EXPORT STAFF PERFORMANCE PDF (with time filter)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/export-staff-pdf', async (req, res) => {
  const { month, start_time, end_time, paymentStatus = 'all' } = req.query;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: "Invalid month format. Use YYYY-MM." });
  }
  const normalizedPaymentStatus = String(paymentStatus).toLowerCase();
  if (!['all', 'paid', 'pending', 'credit'].includes(normalizedPaymentStatus)) {
    return res.status(400).json({ error: "Invalid payment status." });
  }

  try {
    const orderTimeFilter = applyTimeFilter('COALESCE(o.timestamp, o.created_at)', start_time, end_time);
    const ordersResult = await pool.query(`
      SELECT 
        o.id,
        COALESCE(s.name, o.staff_name, 'Unknown') AS staff_name,
        s.id AS staff_id,
        COALESCE(s.role, 'WAITER') AS role,
        o.items,
        o.total,
        o.status,
        o.payment_method,
        o.payment_confirmed,
        COALESCE(o.timestamp, o.created_at) AS order_date
      FROM orders o
      LEFT JOIN staff s ON o.staff_id = s.id
      WHERE TO_CHAR(COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1
        AND COALESCE(o.timestamp, o.created_at) IS NOT NULL
        AND COALESCE(o.original_order_ids, '[]'::jsonb) = '[]'::jsonb
        AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided')
        AND COALESCE(s.role, 'WAITER') IN ('WAITER', 'MANAGER', 'SUPERVISOR')
        ${orderTimeFilter}
      ORDER BY order_date DESC
    `, [month]);

    const settlementTimeFilter = applyTimeFilter('cs.created_at', start_time, end_time);
    const creditsResult = await pool.query(`
      SELECT 
        COALESCE(c.waiter_name, c.forwarded_by, 'Unknown') AS staff_name,
        COALESCE(SUM(cs.amount_paid), 0) AS settled_credits
      FROM credits c
      JOIN credit_settlements cs ON cs.credit_id = c.id
      WHERE TO_CHAR(COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1
        AND c.status IN ('FullySettled', 'PartiallySettled')
        ${settlementTimeFilter}
      GROUP BY COALESCE(c.waiter_name, c.forwarded_by, 'Unknown')
    `, [month]);

    const targetsResult = await pool.query(`
      SELECT 
        s.id AS staff_id,
        COALESCE(s.name, 'Unknown') AS staff_name,
        s.role,
        COALESCE(s.monthly_income_target, 0) AS monthly_target,
        COALESCE(s.daily_order_target, 0) AS daily_order_goal
      FROM staff s
      WHERE s.role IN ('WAITER', 'MANAGER', 'SUPERVISOR')
    `);

    const staffMap = new Map();
    const staffKey = (staffId, staffName) => staffId != null
      ? `staff:${staffId}`
      : `name:${String(staffName || 'Unknown').trim().toLowerCase()}`;
    targetsResult.rows.forEach(row => {
      staffMap.set(staffKey(row.staff_id, row.staff_name), {
        staff_name:       row.staff_name,
        staff_id:         row.staff_id,
        role:             row.role,
        orders_count:     0,
        gross_revenue:    0,
        settled_credits:  0,
        daily_order_goal: Number(row.daily_order_goal) || 0,
        monthly_target:   Number(row.monthly_target) || 0,
      });
    });
    ordersResult.rows.forEach(order => {
      const key = staffKey(order.staff_id, order.staff_name);
      if (!staffMap.has(key)) {
        staffMap.set(key, {
          staff_name: order.staff_name,
          staff_id: order.staff_id,
          role: order.role,
          orders_count: 0,
          gross_revenue: 0,
          settled_credits: 0,
          daily_order_goal: 0,
          monthly_target: 0,
        });
      }
      const staff = staffMap.get(key);
      const summary = getStaffPerformanceOrderSummary(order, normalizedPaymentStatus);
      staff.orders_count += summary.orders_count;
      staff.gross_revenue += summary.total_sales;
    });
    creditsResult.rows.forEach(row => {
      const name = row.staff_name;
      const normalizedName = String(name || '').trim().toLowerCase();
      const staff = Array.from(staffMap.values()).find(
        entry => String(entry.staff_name || '').trim().toLowerCase() === normalizedName
      );
      if (staff) {
        staff.settled_credits = Number(row.settled_credits) || 0;
      } else {
        staffMap.set(staffKey(null, name), {
          staff_name: name, staff_id: null, role: 'WAITER',
          orders_count: 0, gross_revenue: 0,
          settled_credits: Number(row.settled_credits) || 0,
          daily_order_goal: 0, monthly_target: 0,
        });
      }
    });

    let staffData = Array.from(staffMap.values()).map(staff => {
      staff.gross_revenue = Number(staff.gross_revenue.toFixed(2));
      const total_collected = staff.gross_revenue + staff.settled_credits;
      return {
        ...staff,
        total_collected,
        progress: staff.monthly_target > 0 ? (staff.gross_revenue / staff.monthly_target) * 100 : 0,
      };
    });
    staffData.sort((a, b) => b.gross_revenue - a.gross_revenue);

    let totalGross = 0, totalSettledCredits = 0;
    staffData.forEach(s => {
      totalGross          += s.gross_revenue;
      totalSettledCredits += s.settled_credits;
    });
    const totalRevenue = totalGross + totalSettledCredits;

    const targetResult = await pool.query(
      `SELECT revenue_goal FROM business_targets WHERE month_key = $1`, [month]
    );
    const monthlyTarget = parseFloat(targetResult.rows[0]?.revenue_goal || 0);

    const monthDate = new Date(month + "-01");
    const monthName = monthDate.toLocaleDateString("en-GB", { month: "long", year: "numeric" });

    // PDF generation (same as before)
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Kurax_Staff_Performance_${month}${start_time ? `_${start_time.replace(':', '-')}` : ''}${end_time ? `_to_${end_time.replace(':', '-')}` : ''}.pdf"`);
    doc.pipe(res);

    const pageW        = doc.page.width;
    const margin       = 50;
    const contentWidth = pageW - 2 * margin;

    doc.rect(0, 0, pageW, 5).fill('#000000');
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#000000').text('KURAX FOOD LOUNGE & BISTRO', pageW / 2, 45, { align: 'center' });
    doc.font('Helvetica').fontSize(9).fillColor('#444444').text('Luxury Dining & Rooftop Vibes', pageW / 2, 68, { align: 'center' });
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#000000').text('STAFF PERFORMANCE REPORT', pageW / 2, 95, { align: 'center' });
    doc.strokeColor('#BFBFBF').lineWidth(1).moveTo(margin, 115).lineTo(pageW - margin, 115).stroke();
    doc.font('Helvetica').fontSize(9).fillColor('#444444')
      .text(`Period: ${monthName}${start_time ? ` | Time: ${start_time} - ${end_time || '23:59'}` : ''}`, pageW / 2, 130, { align: 'center' })
      .text(`Generated: ${new Date().toLocaleString()}`, pageW / 2, 143, { align: 'center' });

    let currentY = 180;

    // Executive Summary
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('EXECUTIVE SUMMARY', margin, currentY);
    currentY += 20;
    const summaryHeaders = ['Metric', 'Value'];
    const summaryData = [
      ['Total Revenue Made by All Staff', `UGX ${totalRevenue.toLocaleString()}`],
      ['Gross Sales',                    `UGX ${totalGross.toLocaleString()}`],
      ['Credit Settlements',             `UGX ${totalSettledCredits.toLocaleString()}`],
    ];
    if (monthlyTarget > 0) {
      summaryData.push(['Monthly Target',    `UGX ${monthlyTarget.toLocaleString()}`]);
      summaryData.push(['Gross Sales Progress',  `${((totalGross / monthlyTarget) * 100).toFixed(1)}%`]);
    }
    summaryData.push(['Active Staff', staffData.length.toString()]);

    const colWidthsSum = [contentWidth * 0.4, contentWidth * 0.6];
    let tableY = currentY;
    doc.rect(margin, tableY, contentWidth, 20).fill('#E5E5E5').stroke('#808080');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111');
    let hx = margin;
    summaryHeaders.forEach((h, i) => { doc.text(h, hx + 5, tableY + 5); hx += colWidthsSum[i]; });
    tableY += 20;
    summaryData.forEach((row, idx) => {
      if (idx % 2 === 0) doc.rect(margin, tableY, contentWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
      else doc.rect(margin, tableY, contentWidth, 16).stroke('#BFBFBF');
      doc.font('Helvetica').fontSize(8).fillColor('#000000');
      let dx = margin;
      row.forEach((cell, i) => { doc.text(cell, dx + 5, tableY + 4); dx += colWidthsSum[i]; });
      tableY += 16;
    });
    currentY = tableY + 20;

    // Staff Breakdown Table
    if (staffData.length === 0) {
      doc.font('Helvetica').fontSize(10).fillColor('#555555').text('No staff performance data for this period.', margin, currentY);
    } else {
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('STAFF BREAKDOWN', margin, currentY);
      currentY += 20;

      const headers   = ['Staff Name', 'Role', 'Orders', 'Gross Sales', 'Credits Settled', 'Credit Collected/Paid', 'Monthly Target', 'Daily Order Goal', 'Progress'];
      const colWidths = [60, 35, 30, 55, 55, 75, 65, 45, 45];
      const tableWidth = colWidths.reduce((a, b) => a + b, 0);
      const startX = margin;

      doc.rect(startX, currentY, tableWidth, 20).fill('#E5E5E5').stroke('#808080');
      doc.font('Helvetica-Bold').fontSize(6).fillColor('#111111');
      let hdX = startX;
      headers.forEach((h, i) => { doc.text(h, hdX + 2, currentY + 6); hdX += colWidths[i]; });
      currentY += 20;

      staffData.forEach((staff, idx) => {
        if (currentY > 750) {
          doc.addPage();
          currentY = 50;
          doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('STAFF BREAKDOWN (continued)', margin, currentY);
          currentY += 20;
          doc.rect(startX, currentY, tableWidth, 20).fill('#E5E5E5').stroke('#808080');
          doc.font('Helvetica-Bold').fontSize(6).fillColor('#111111');
          hdX = startX;
          headers.forEach((h, i) => { doc.text(h, hdX + 2, currentY + 6); hdX += colWidths[i]; });
          currentY += 20;
        }

        if (idx % 2 === 0) doc.rect(startX, currentY, tableWidth, 16).fill('#F5F5F5').stroke('#BFBFBF');
        else doc.rect(startX, currentY, tableWidth, 16).stroke('#BFBFBF');

        doc.font('Helvetica').fontSize(6).fillColor('#000000');
        const monthlyTargetDisplay = staff.monthly_target > 0 ? `UGX ${staff.monthly_target.toLocaleString()}` : 'Not set';
        const dailyGoalDisplay     = staff.daily_order_goal > 0 ? staff.daily_order_goal.toString() : 'Not set';
        const row = [
          staff.staff_name.substring(0, 11),
          staff.role,
          staff.orders_count.toString(),
          `UGX ${staff.gross_revenue.toLocaleString()}`,
          `UGX ${staff.settled_credits.toLocaleString()}`,
          `UGX ${staff.total_collected.toLocaleString()}`,
          monthlyTargetDisplay,
          dailyGoalDisplay,
          `${staff.progress.toFixed(1)}%`
        ];
        let rx = startX;
        row.forEach((cell, i) => { doc.text(cell, rx + 2, currentY + 4); rx += colWidths[i]; });
        currentY += 16;
      });

      if (currentY > 750) {
        doc.addPage();
        currentY = 50;
        doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000').text('STAFF BREAKDOWN TOTALS', margin, currentY);
        currentY += 20;
      }
      const totalMonthlyTarget = staffData.reduce((sum, staff) => sum + staff.monthly_target, 0);
      const totalDailyOrderGoal = staffData.reduce((sum, staff) => sum + staff.daily_order_goal, 0);
      const totalOrders = staffData.reduce((sum, staff) => sum + staff.orders_count, 0);
      const totalProgress = totalMonthlyTarget > 0 ? (totalGross / totalMonthlyTarget) * 100 : 0;
      doc.rect(startX, currentY, tableWidth, 18).fill('#E5E5E5').stroke('#808080');
      doc.font('Helvetica-Bold').fontSize(6).fillColor('#111111');
      const totalRow = [
        'ALL STAFF TOTAL',
        '—',
        totalOrders.toString(),
        `UGX ${totalGross.toLocaleString()}`,
        `UGX ${totalSettledCredits.toLocaleString()}`,
        `UGX ${totalRevenue.toLocaleString()}`,
        `UGX ${totalMonthlyTarget.toLocaleString()}`,
        totalDailyOrderGoal.toString(),
        `${totalProgress.toFixed(1)}%`
      ];
      let totalX = startX;
      totalRow.forEach((cell, i) => { doc.text(cell, totalX + 2, currentY + 5); totalX += colWidths[i]; });
    }

    const totalPages = doc.bufferedPageRange().count;
    for (let i = 0; i < totalPages; i++) {
      doc.switchToPage(i);
      doc.font('Helvetica').fontSize(8).fillColor('#555555')
        .text(`KURAX FOOD LOUNGE & BISTRO  ·  Page ${i + 1} of ${totalPages}`, pageW / 2, doc.page.height - 30, { align: 'center' });
    }

    doc.end();
  } catch (err) {
    console.error("Staff Performance PDF Error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DEBUG: Check order payment status
// ─────────────────────────────────────────────────────────────────────────────
router.get('/debug/check-payments', async (req, res) => {
  try {
    const targetDate = req.query.date || req.businessDate;
    const result = await pool.query(`
      SELECT id, table_name, total, payment_method, status,
             payment_confirmed, credit_approved, items, timestamp, created_at
      FROM orders 
      WHERE COALESCE(business_date, DATE(COALESCE(timestamp, created_at) AT TIME ZONE 'Africa/Nairobi')) = $1
        AND is_archived = false
      ORDER BY table_name, id
    `, [targetDate]);

    const analyzedOrders = result.rows.map(order => {
      let items = order.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (!Array.isArray(items)) items = [];
      const itemsAnalysis = items.map(item => ({
        name: item.name, price: item.price, quantity: item.quantity,
        payment_method: item.payment_method || order.payment_method,
        _rowPaid: item._rowPaid, paid_at: item.paid_at,
        payment_confirmed: item.payment_confirmed, status: item.status,
        credit_approved: item.credit_approved, credit_status: item.credit_status,
        isItemPaid: item._rowPaid === true
      }));
      const paidItems   = itemsAnalysis.filter(i => i.isItemPaid);
      const unpaidItems = itemsAnalysis.filter(i => !i.isItemPaid);
      return {
        order_id: order.id, table_name: order.table_name, order_total: order.total,
        order_payment_method: order.payment_method, order_status: order.status,
        order_payment_confirmed: order.payment_confirmed, order_credit_approved: order.credit_approved,
        items_count: items.length, paid_items_count: paidItems.length, unpaid_items_count: unpaidItems.length,
        has_any_paid_item: paidItems.length > 0, all_items_paid: unpaidItems.length === 0 && items.length > 0,
        paid_items:   paidItems.map(i  => ({ name: i.name, amount: (Number(i.price)||0)*(Number(i.quantity)||1), payment_method: i.payment_method, _rowPaid: i._rowPaid, paid_at: i.paid_at })),
        unpaid_items: unpaidItems.map(i => ({ name: i.name, amount: (Number(i.price)||0)*(Number(i.quantity)||1), payment_method: i.payment_method, is_credit: (i.payment_method||'').toUpperCase().includes('CREDIT') })),
        timestamp: order.timestamp || order.created_at
      };
    });

    const tablesGrouped = {};
    analyzedOrders.forEach(order => {
      if (!tablesGrouped[order.table_name]) {
        tablesGrouped[order.table_name] = { table_name: order.table_name, orders: [], total_paid: 0, total_unpaid: 0, all_orders_fully_paid: true, has_any_paid_item: false, has_pending_credit: false };
      }
      const tg = tablesGrouped[order.table_name];
      tg.orders.push(order);
      tg.total_paid   += order.paid_items.reduce((s, i) => s + i.amount, 0);
      tg.total_unpaid += order.unpaid_items.reduce((s, i) => s + i.amount, 0);
      tg.has_any_paid_item = tg.has_any_paid_item || order.has_any_paid_item;
      if (!order.all_items_paid) tg.all_orders_fully_paid = false;
      if (order.unpaid_items.some(i => i.is_credit)) tg.has_pending_credit = true;
    });

    res.json({
      date: targetDate, total_orders: analyzedOrders.length,
      tables: Object.values(tablesGrouped), raw_orders: analyzedOrders,
      message: "isItemPaid uses _rowPaid === true only"
    });
  } catch (err) {
    console.error("Debug Check Payments Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// APPROVE CREDIT
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/credits/:id/approve', async (req, res) => {
  const { id } = req.params;
  const { approved_by } = req.body;
  try {
    const creditRes = await pool.query(`SELECT * FROM credits WHERE id = $1`, [id]);
    if (creditRes.rows.length === 0) return res.status(404).json({ error: 'Credit not found' });
    const credit = creditRes.rows[0];
    let cashierRequest = null;
    if (credit.cashier_queue_id) {
      const requestRes = await pool.query(
        `SELECT id, order_ids, is_item, item, status
         FROM public.cashier_queue WHERE id = $1`,
        [credit.cashier_queue_id]
      );
      cashierRequest = requestRes.rows[0] || null;
      if (typeof cashierRequest?.item === 'string') {
        cashierRequest.item = JSON.parse(cashierRequest.item);
      }
    }

    let saleItems = [];
    if (credit.order_id) {
      const orderRes = await pool.query('SELECT items FROM public.orders WHERE id = $1', [credit.order_id]);
      const items = orderRes.rows[0]?.items;
      if (Array.isArray(items)) saleItems = items;
      else if (typeof items === 'string') {
        try {
          const parsed = JSON.parse(items);
          if (Array.isArray(parsed)) saleItems = parsed;
        } catch (error) {
          console.error(`Could not parse items for approved credit #${id}:`, error.message);
        }
      }
    }
    await createSalesJournalEntry({
      amount: credit.amount,
      paymentMethod: 'Credit',
      revenueBreakdown: buildSalesRevenueBreakdown(saleItems, creditRes.rows[0].amount),
      description: `Approved credit sale · ${credit.client_name || credit.table_name || id}`,
      sourceTransaction: `credit:${id}`,
      postedBy: approved_by || 'Manager',
      entryDate: req.businessDate,
    });
    await pool.query(
      `UPDATE credits SET status = 'Approved', approved_by = $1, approved_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [approved_by || 'Manager', id]
    );
    if (cashierRequest) {
      await pool.query(
        `UPDATE public.cashier_queue
         SET status = 'Approved', confirmed_by = $1, confirmed_at = NOW(), business_date = $2::date
         WHERE id = $3 AND status IN ('Pending', 'PendingManagerApproval')`,
        [approved_by || 'Manager', req.businessDate, cashierRequest.id]
      );
    }
    let orderIds = cashierRequest?.order_ids || [];
    if (typeof orderIds === 'string') orderIds = JSON.parse(orderIds);
    if (!Array.isArray(orderIds)) orderIds = [];
    orderIds = [...new Set([...orderIds, credit.order_id]
      .filter(value => Number.isInteger(Number(value)) && Number(value) > 0)
      .map(Number))];

    for (const orderId of orderIds) {
      if (cashierRequest?.is_item === true
        && cashierRequest.item?._orderId != null
        && Number(cashierRequest.item._orderId) !== orderId) continue;

      const orderRes = await pool.query(
        `SELECT items, status FROM public.orders WHERE id = $1`,
        [orderId]
      );
      if (!orderRes.rows.length) continue;

      let items = orderRes.rows[0].items;
      if (typeof items === 'string') items = JSON.parse(items);
      if (!Array.isArray(items)) continue;

      const creditItems = applyApprovedCreditToItems(items, {
        targetItem: cashierRequest?.is_item === true ? cashierRequest.item : null,
        markAllUnpaid: Boolean(cashierRequest && cashierRequest.is_item !== true),
      });
      const nextStatus = calculateOrderStatusFromItems(creditItems.items, orderRes.rows[0].status);
      const pendingRequest = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM public.cashier_queue
           WHERE id <> $1
             AND status IN ('Pending', 'PendingManagerApproval')
             AND order_ids @> $2::jsonb
         ) AS pending`,
        [cashierRequest?.id || 0, JSON.stringify([orderId])]
      );
      await pool.query(
        `UPDATE public.orders
         SET items = $1, status = $2, sent_to_cashier = $3, updated_at = NOW()
         WHERE id = $4`,
        [JSON.stringify(creditItems.items), nextStatus, pendingRequest.rows[0]?.pending === true, orderId]
      );
      if (cashierRequest?.is_item === true
        && cashierRequest.item?._unitIndex !== undefined
        && cashierRequest.item?._unitIndex !== null) {
        const unitIndex = Number(cashierRequest.item._unitIndex);
        const itemIndex = Number(cashierRequest.item._orderItemIndex);
        const approvedItem = creditItems.items[itemIndex];
        const unitCount = approvedItem ? getOrderItemUnitCount(approvedItem) : 0;
        if (approvedItem?.unitStates?.[unitIndex]?.creditApproved === true && unitCount > 0) {
          const unitPrice = getOrderItemOriginalAmount(approvedItem) / unitCount;
          try {
            await consumeSoldOrderItems({
              orderId,
              items: [{
                ...approvedItem,
                quantity: 1,
                price: unitPrice,
                originalUnitPrice: unitPrice,
                originalLineAmount: unitPrice,
                payableAmount: getOrderItemUnitPayableAmount(approvedItem, unitIndex),
                unitStates: undefined,
                _unitIndex: unitIndex,
                _unitCount: unitCount,
                _orderItemIndex: itemIndex,
                _approvedCreditSale: true,
              }],
              businessDate: req.businessDate,
              createdBy: approved_by || 'Manager',
            });
          } catch (error) {
            console.error(`Recipe consumption failed for approved credit unit on order #${orderId}:`, error.message);
          }
        }
      }
    }

    const cashierNotification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CREDIT_APPROVED',
      title: 'Credit request approved',
      body: `${credit.client_name || 'Client'}'s credit for ${credit.table_name || 'the table'} (UGX ${Number(credit.amount).toLocaleString()}) was approved by ${approved_by || 'Manager'}.`,
      referenceId: credit.cashier_queue_id || id,
      referenceType: credit.cashier_queue_id ? 'cashier_queue' : 'credit',
      link: '/cashier',
    });
    console.log(
      `[CREDIT APPROVED NOTIFICATION] Credit ID: ${id}; cashier notifications sent: ` +
      `${cashierNotification.sent || 0}, failed: ${cashierNotification.failed || 0}`
    );
    res.json({ success: true, message: 'Credit approved' });
  } catch (err) {
    console.error('Credit approval error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// REJECT CREDIT
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/credits/:id/reject', async (req, res) => {
  const { id } = req.params;
  const { rejected_by, reason } = req.body;
  const decidedBy = rejected_by || 'Manager';
  const rejectionReason = reason || 'Rejected by manager';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let queue;
    let credit;
    const requestedCreditId = Number(req.body?.credit_id);

    if (Number.isInteger(requestedCreditId) && requestedCreditId > 0) {
      const creditResult = await client.query(
        `SELECT * FROM public.credits
         WHERE id = $1 AND status = 'PendingManagerApproval'
         FOR UPDATE`,
        [requestedCreditId]
      );
      credit = creditResult.rows[0];
      if (credit?.cashier_queue_id) {
        const queueResult = await client.query(
          `SELECT * FROM public.cashier_queue
           WHERE id = $1 AND method = 'Credit' AND status = 'PendingManagerApproval'
           FOR UPDATE`,
          [credit.cashier_queue_id]
        );
        queue = queueResult.rows[0];
      }
    } else {
      const queueResult = await client.query(
        `SELECT * FROM public.cashier_queue
         WHERE id = $1 AND method = 'Credit' AND status = 'PendingManagerApproval'
         FOR UPDATE`,
        [id]
      );
      queue = queueResult.rows[0];
      if (queue) {
        const creditResult = await client.query(
          `SELECT * FROM public.credits WHERE cashier_queue_id = $1 FOR UPDATE`,
          [queue.id]
        );
        credit = creditResult.rows[0];
      } else {
        const creditResult = await client.query(
          `SELECT * FROM public.credits
           WHERE id = $1 AND status = 'PendingManagerApproval'
           FOR UPDATE`,
          [id]
        );
        credit = creditResult.rows[0];
        if (credit?.cashier_queue_id) {
          const linkedQueueResult = await client.query(
            `SELECT * FROM public.cashier_queue
             WHERE id = $1 AND method = 'Credit' AND status = 'PendingManagerApproval'
             FOR UPDATE`,
            [credit.cashier_queue_id]
          );
          queue = linkedQueueResult.rows[0];
        }
      }
    }

    if (!queue) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Credit request not found or no longer awaiting manager approval.' });
    }
    if (!credit) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'The credit ledger record for this request was not found.' });
    }

    await client.query(
      `UPDATE public.credits
       SET status = 'Rejected', rejected_by = $1, reject_reason = $2,
           rejected_at = NOW(), updated_at = NOW()
       WHERE id = $3`,
      [decidedBy, rejectionReason, credit.id]
    );
    await client.query(
      `UPDATE public.cashier_queue
       SET status = 'Rejected', confirmed_by = $1, confirmed_at = NOW()
       WHERE id = $2`,
      [decidedBy, queue.id]
    );

    let orderIds = queue.order_ids || [];
    if (typeof orderIds === 'string') {
      try {
        orderIds = JSON.parse(orderIds);
      } catch (error) {
        throw new Error(`Could not parse order IDs for rejected credit queue item ${queue.id}: ${error.message}`);
      }
    }
    if (!Array.isArray(orderIds)) orderIds = [];

    let queueItem = queue.item;
    if (typeof queueItem === 'string') {
      try {
        queueItem = JSON.parse(queueItem);
      } catch (error) {
        throw new Error(`Could not parse item for rejected credit queue item ${queue.id}: ${error.message}`);
      }
    }
    const itemIndex = Number(queueItem?._orderItemIndex);
    let waiterId = Number(queue.staff_id) || null;
    for (const orderId of orderIds) {
      if (queueItem?._orderId && Number(queueItem._orderId) !== Number(orderId)) continue;
      const orderResult = await client.query(
        `SELECT id, staff_id, items FROM public.orders WHERE id = $1 FOR UPDATE`,
        [orderId]
      );
      const order = orderResult.rows[0];
      if (!order) continue;
      if (!waiterId && order.staff_id) waiterId = Number(order.staff_id);

      let items = order.items;
      if (typeof items === 'string') {
        try {
          items = JSON.parse(items);
        } catch (error) {
          throw new Error(`Could not parse items for order ${order.id}: ${error.message}`);
        }
      }
      if (!Array.isArray(items)) continue;

      const targetUnitIndex = queue.is_item === true
        && queueItem?._unitIndex !== undefined
        && queueItem?._unitIndex !== null
        ? Number(queueItem._unitIndex)
        : null;
      const updatedItems = items.map((item, index) => {
        if (targetUnitIndex !== null
          && index === itemIndex
          && item.name === queueItem?.name) {
          const unitStates = getOrderItemUnitStates(item);
          const state = unitStates[targetUnitIndex];
          if (!state || (Number(state.cashierQueueId) !== Number(queue.id)
            && state.creditRequested !== true)) return item;
          unitStates[targetUnitIndex] = {
            ...state,
            creditRequested: false,
            creditApproved: false,
            creditRejected: true,
            creditStatus: 'Rejected',
            creditRejectionReason: rejectionReason,
            cashierQueueId: null,
          };
          return { ...item, unitStates };
        }
        const matchesRequestedItem = queue.is_item
          ? Boolean(queueItem?.name)
            ? item.name === queueItem.name
            : Number.isInteger(itemIndex) && itemIndex >= 0 && index === itemIndex
          : item.creditRequested === true
            || String(item.payment_method || '').toUpperCase().includes('CREDIT');
        if (!matchesRequestedItem) return item;
        return {
          ...item,
          creditRequested: false,
          creditApproved: false,
          creditRejected: true,
          creditStatus: 'Rejected',
          creditRejectionReason: rejectionReason,
          cashierQueueId: null,
          payment_method: String(item.payment_method || '').toUpperCase().includes('CREDIT')
            ? null
            : item.payment_method,
        };
      });
      if (updatedItems.some((item, index) => item !== items[index])) {
        await client.query(
          `UPDATE public.orders SET items = $1, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(updatedItems), order.id]
        );
      }
    }
    await client.query('COMMIT');

    if (!waiterId && queue.requested_by) {
      const waiterResult = await pool.query(
        `SELECT id FROM public.staff
         WHERE UPPER(role) = 'WAITER' AND COALESCE(is_active, TRUE) = TRUE
           AND LOWER(TRIM(name)) = LOWER(TRIM($1))`,
        [queue.requested_by]
      );
      waiterId = waiterResult.rows[0]?.id || null;
    }
    if (waiterId) {
      const waiterNotification = await notificationService.sendToUser(waiterId, {
        type: 'CREDIT_REJECTED',
        title: 'Credit request rejected — payment required',
        body: `${credit.client_name || 'Client'}'s credit for ${credit.table_name || queue.table_name || 'the table'} was rejected. Collect payment from the client.`,
        referenceId: queue.id,
        referenceType: 'cashier_queue',
        link: '/staff/waiter',
      });
      console.log(
        `[CREDIT REJECTED WAITER NOTIFICATION] Queue ID: ${queue.id}; ` +
        `sent: ${waiterNotification.sent || 0}, failed: ${waiterNotification.failed || 0}`
      );
    } else {
      console.warn(`[CREDIT REJECTED WAITER NOTIFICATION] No waiter found for queue item ${queue.id}.`);
    }

    const cashierNotification = await notificationService.sendToRoles(['CASHIER'], {
      type: 'CREDIT_REJECTED',
      title: 'Credit request rejected',
      body: `${credit.client_name || 'Client'}'s credit for ${credit.table_name || queue.table_name || 'the table'} (UGX ${Number(credit.amount).toLocaleString()}) was rejected by ${decidedBy}. Collect payment from the client.`,
      referenceId: queue.id,
      referenceType: 'cashier_queue',
      link: '/cashier',
    });
    console.log(
      `[CREDIT REJECTED NOTIFICATION] Queue ID: ${queue.id}; cashier notifications sent: ` +
      `${cashierNotification.sent || 0}, failed: ${cashierNotification.failed || 0}`
    );

    res.json({ success: true, message: 'Credit rejected; payment is due from the client.' });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Credit rejection error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

export default router;