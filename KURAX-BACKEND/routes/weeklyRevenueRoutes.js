// routes/weeklyRevenueRoutes.js
import express from "express";
import pool from "../db.js";
import {
  calculateMonthlyFinancials,
  collectedFinancialItemSql,
  hasNoPopulatedPaymentMirror,
  monthlyOrderDateSql,
  recognizedFinancialItemSql,
} from "../helpers/monthlyFinancials.js";
import { getMonthlyCashAndBankBalances } from "../helpers/pettyCash.js";
import {
  orderItemCollectedAmountSql,
  orderItemGrossAmountSql,
  orderItemPayableAmountSql,
} from "../helpers/orderItemSalesAmounts.js";
import { cacheSuccessfulResponse } from "../utils/cache.js";

const router = express.Router();
// GET /api/overview/monthly-revenue
router.get("/monthly-revenue", cacheSuccessfulResponse({
  resource: "overview-monthly-revenue",
  ttlSeconds: 300,
  groups: ["monthly-profit", "daily-summary", "accounting-reports"],
}), async (req, res) => {
  const month = req.query.month || req.businessDate.slice(0, 7);
  
  console.log(`🔵 Fetching revenue for month: ${month}`);

  try {
    const recognizedItem = recognizedFinancialItemSql('item', 'o');
    const collectedItem = collectedFinancialItemSql('item', 'o');
    // 1. New sales (cash + card + mobile money) from orders
    const salesPromise = pool.query(`
      SELECT 
        EXTRACT(DAY FROM COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')::date)) AS day,
        COALESCE(SUM(main_items.gross_total), 0) AS gross_sales,
        COALESCE(SUM(main_items.collected_total), 0) AS collected_sales,
        COALESCE(SUM(main_items.payable_total), 0) AS payable_sales,
        COALESCE(SUM(main_items.cash), 0) AS cash,
        COALESCE(SUM(main_items.card), 0) AS card,
        COALESCE(SUM(main_items.momo), 0) AS momo
      FROM orders o
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(${orderItemPayableAmountSql('item')}) FILTER (WHERE ${recognizedItem}),0) AS payable_total,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}),0) AS collected_total,
          COALESCE(SUM(${orderItemGrossAmountSql('item')}) FILTER (WHERE ${recognizedItem}),0) AS gross_total,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) = 'cash'),0) AS cash,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('card','visa','pos')),0) AS card,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('mtn','momo-mtn','airtel','momo-airtel')),0) AS momo
        FROM jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
        WHERE LOWER(COALESCE(item->>'station','')) <> 'shisha'
          AND COALESCE(item->>'voidProcessed','false') <> 'true'
          AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
      ) main_items
      WHERE ${monthlyOrderDateSql('o')}
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided','cancelled')
        AND main_items.gross_total > 0
        AND ${hasNoPopulatedPaymentMirror('o')}
      GROUP BY EXTRACT(DAY FROM COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')::date))
    `, [month]);

    const splitTenderPromise = pool.query(`
      SELECT EXTRACT(DAY FROM COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date)) AS day,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') = 'cash' THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('card','visa','pos') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('mtn','momo-mtn','airtel','momo-airtel') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS momo
      FROM public.cashier_queue cq
      CROSS JOIN LATERAL jsonb_array_elements(CASE
        WHEN jsonb_typeof(cq.payment_details) = 'array' THEN cq.payment_details
        ELSE '[]'::jsonb
      END) AS payment(value)
      WHERE cq.status = 'Confirmed'
        AND UPPER(COALESCE(cq.method,'')) = 'SPLIT'
        AND TO_CHAR(COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date)::timestamp, 'YYYY-MM') = $1
      GROUP BY EXTRACT(DAY FROM COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date))
    `, [month]);

    // 2. Credit settlements for the month
    const creditPromise = pool.query(`
      SELECT 
        EXTRACT(DAY FROM COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)) AS day,
        COALESCE(SUM(cs.amount_paid), 0) AS credit_settled
      FROM credit_settlements cs
      JOIN credits c ON cs.credit_id = c.id
      WHERE TO_CHAR(COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $1
        AND c.status IN ('FullySettled', 'PartiallySettled')
      GROUP BY EXTRACT(DAY FROM COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date))
    `, [month]);

    const pettyPromise = pool.query(`
      SELECT
        EXTRACT(DAY FROM entry_date) AS day,
        COALESCE(SUM(amount), 0) AS expenses
      FROM petty_cash
      WHERE TO_CHAR(entry_date, 'YYYY-MM') = $1 AND direction = 'OUT'
      GROUP BY EXTRACT(DAY FROM entry_date)
    `, [month]);

    const voidAndCancellationPromise = pool.query(`
      SELECT EXTRACT(DAY FROM report_date)::int AS day, SUM(voided_sales) AS voided_sales,
        SUM(cancelled_sales) AS cancelled_sales
      FROM (
        SELECT COALESCE(
            o.business_date,
            (COALESCE(o.timestamp, o.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
          ) AS report_date,
          COALESCE(vr.original_price,0) * COALESCE(vr.original_quantity,1) AS voided_sales,
          0::numeric AS cancelled_sales
        FROM public.void_requests vr
        LEFT JOIN public.orders o ON o.id = vr.order_id
        WHERE UPPER(COALESCE(vr.status,'')) = 'APPROVED'
          AND TO_CHAR(COALESCE(
            o.business_date,
            (COALESCE(o.timestamp, o.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
          )::timestamp, 'YYYY-MM') = $1
        UNION ALL
        SELECT COALESCE(o.business_date, (COALESCE(o.timestamp,o.created_at) AT TIME ZONE 'Africa/Kampala')::date) AS report_date,
          0::numeric AS voided_sales,
          COALESCE(o.total,0) AS cancelled_sales
        FROM public.orders o
        WHERE LOWER(COALESCE(o.status,'')) = 'cancelled'
          AND TO_CHAR(COALESCE(o.business_date, (COALESCE(o.timestamp,o.created_at) AT TIME ZONE 'Africa/Kampala')::date)::timestamp, 'YYYY-MM') = $1
      ) report_events
      GROUP BY EXTRACT(DAY FROM report_date)
    `, [month]);
    const cashAndBankBalancesPromise = getMonthlyCashAndBankBalances(pool, month);

    const [
      salesResult,
      splitTenderResult,
      creditResult,
      pettyResult,
      voidAndCancellationResult,
      cashAndBankBalances,
    ] = await Promise.all([
      salesPromise,
      splitTenderPromise,
      creditPromise,
      pettyPromise,
      voidAndCancellationPromise,
      cashAndBankBalancesPromise,
    ]);

    // Create a map of sales per day
    const salesMap = new Map();
    salesResult.rows.forEach(row => {
      salesMap.set(parseInt(row.day), {
        grossSales: Number(row.gross_sales),
        collectedSales: Number(row.collected_sales),
        payableSales: Number(row.payable_sales),
        cash: Number(row.cash),
        card: Number(row.card),
        momo: Number(row.momo)
      });
    });
    splitTenderResult.rows.forEach((row) => {
      const day = parseInt(row.day);
      const sales = salesMap.get(day) || { grossSales: 0, collectedSales: 0, payableSales: 0, cash: 0, card: 0, momo: 0 };
      sales.cash += Number(row.cash) || 0;
      sales.card += Number(row.card) || 0;
      sales.momo += Number(row.momo) || 0;
      salesMap.set(day, sales);
    });

    // Create a map of credit settlements per day
    const creditMap = new Map();
    creditResult.rows.forEach(row => {
      creditMap.set(parseInt(row.day), Number(row.credit_settled));
    });

    const pettyMap = new Map();
    pettyResult.rows.forEach(row => {
      pettyMap.set(parseInt(row.day), Number(row.expenses));
    });
    const voidAndCancellationMap = new Map();
    voidAndCancellationResult.rows.forEach((row) => {
      voidAndCancellationMap.set(parseInt(row.day), {
        voidedSales: Number(row.voided_sales) || 0,
        cancelledSales: Number(row.cancelled_sales) || 0,
      });
    });
    const cashAndBankBalanceMap = new Map(
      cashAndBankBalances.map((row) => [Number(row.day), {
        cash: Number(row.cash_balance) || 0,
        bank: Number(row.bank_balance) || 0,
      }])
    );

    // Get the last day of the month
    const [year, monthNum] = month.split('-');
    const lastDay = new Date(parseInt(year), parseInt(monthNum), 0).getDate();

    // Build response for all days in the month
    const response = [];
    for (let day = 1; day <= lastDay; day++) {
      const sales = salesMap.get(day) || { grossSales: 0, collectedSales: 0, payableSales: 0, cash: 0, card: 0, momo: 0 };
      const credit = creditMap.get(day) || 0;
      const expenses = pettyMap.get(day) || 0;
      const voidAndCancellation = voidAndCancellationMap.get(day) || { voidedSales: 0, cancelledSales: 0 };
      const cashAndBankBalance = cashAndBankBalanceMap.get(day) || { cash: 0, bank: 0 };
      const dailyCash = calculateMonthlyFinancials({
        grossSales: sales.grossSales,
        collectedSales: sales.collectedSales,
        creditSettlements: credit,
        expenses,
      });
      response.push({
        date: day,
        cash: sales.cash,
        card: sales.card,
        momo: sales.momo,
        credit_settled: credit,
        gross_sales: dailyCash.grossSales,
        collected_sales: dailyCash.collectedSales,
        outstanding_balance: Math.max(0, sales.payableSales - dailyCash.collectedSales - credit),
        voided_sales: voidAndCancellation.voidedSales,
        cancelled_sales: voidAndCancellation.cancelledSales,
        expenses,
        petty: expenses,
        cash_balance: cashAndBankBalance.cash,
        bank_balance: cashAndBankBalance.bank,
        cash_and_bank_balance: cashAndBankBalance.cash + cashAndBankBalance.bank,
      });
    }

    console.log(`✅ Retrieved ${response.length} days for ${month}`);
    res.json(response);
  } catch (err) {
    console.error("Monthly revenue query failed:", err);
    res.status(500).json({ error: err.message });
  }
});
export default router;