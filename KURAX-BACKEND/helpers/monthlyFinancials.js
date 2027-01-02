import {
  orderItemCollectedAmountSql,
  orderItemDiscountAmountSql,
  orderItemGrossAmountSql,
  orderItemNetAmountSql,
  orderItemNetSalesAmountSql,
  orderItemPayableAmountSql,
  orderItemSalesRecognizedSql,
} from './orderItemSalesAmounts.js';
import { getCashAndBankBalance } from './pettyCash.js';

export function recognizedFinancialItemSql(item = 'item', order = 'o') {
  return `(
    ${orderItemSalesRecognizedSql(item)}
    OR (
      ${order}.public_order_ref IS NOT NULL
      AND ${order}.payment_confirmed = true
      AND COALESCE(${item}->>'creditRequested', 'false') <> 'true'
      AND COALESCE(${item}->>'creditApproved', 'false') <> 'true'
      AND UPPER(COALESCE(${item}->>'payment_method', '')) NOT LIKE '%CREDIT%'
    )
  )`;
}

export function collectedFinancialItemSql(item = 'item', order = 'o') {
  const payable = orderItemPayableAmountSql(item);
  return `CASE
    WHEN ${order}.public_order_ref IS NOT NULL AND ${order}.payment_confirmed = true
      AND COALESCE(${item}->>'creditRequested', 'false') <> 'true'
      AND COALESCE(${item}->>'creditApproved', 'false') <> 'true'
      AND UPPER(COALESCE(${item}->>'payment_method', '')) NOT LIKE '%CREDIT%'
    THEN ${payable}
    ELSE ${orderItemCollectedAmountSql(item)}
  END`;
}

export function hasNoPopulatedPaymentMirror(order = 'o') {
  return `NOT EXISTS (
    SELECT 1 FROM orders mirror
    WHERE mirror.original_order_ids @> jsonb_build_array(${order}.id)
      AND CASE
        WHEN jsonb_typeof(mirror.items) = 'array' THEN jsonb_array_length(mirror.items) > 0
        ELSE false
      END
  )`;
}

export function monthlyOrderDateSql(order = 'o', monthParameter = '$1') {
  const monthStart = `(${monthParameter} || '-01')::date`;
  const nextMonthStart = `(${monthStart} + INTERVAL '1 month')::date`;
  const localCreatedAt = `(COALESCE(${order}.timestamp, ${order}.created_at) AT TIME ZONE 'Africa/Nairobi')`;
  return `(
    (${order}.business_date >= ${monthStart} AND ${order}.business_date < ${nextMonthStart})
    OR (
      ${order}.business_date IS NULL
      AND ${localCreatedAt} >= (${monthStart})::timestamp
      AND ${localCreatedAt} < (${nextMonthStart})::timestamp
    )
  )`;
}

function financialAuditTotalsSql(period) {
  const isMonth = period === 'month';
  const isUnitVoidRequest = `vr.item_name ~* (' ' || CHR(183) || ' Unit [0-9]+$')`;
  const voidDateFilter = isMonth
    ? `TO_CHAR(COALESCE(
        voided_order.business_date,
        (COALESCE(voided_order.timestamp, voided_order.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
      )::timestamp, 'YYYY-MM') = $1`
    : `COALESCE(
        voided_order.business_date,
        (COALESCE(voided_order.timestamp, voided_order.created_at, vr.resolved_at) AT TIME ZONE 'Africa/Kampala')::date
      ) = $1::date`;
  const inventoryDateFilter = isMonth
    ? `TO_CHAR(it.business_date::timestamp, 'YYYY-MM') = $1`
    : `it.business_date = $1::date`;
  const discountDateFilter = isMonth
    ? `TO_CHAR(COALESCE(
        cq.business_date,
        (COALESCE(cq.confirmed_at, cq.created_at, audit.applied_at) AT TIME ZONE 'Africa/Kampala')::date
      )::timestamp, 'YYYY-MM') = $1`
    : `COALESCE(
        cq.business_date,
        (COALESCE(cq.confirmed_at, cq.created_at, audit.applied_at) AT TIME ZONE 'Africa/Kampala')::date
      ) = $1::date`;
  const originalLineAmount = `NULLIF(NULLIF(voided_order_item.item->>'originalLineAmount', '')::numeric, 0)`;
  const itemQuantity = `GREATEST(COALESCE(NULLIF(voided_order_item.item->>'quantity', '')::numeric, 1), 1)`;
  const itemUnitPrice = `COALESCE(
    NULLIF(voided_order_item.item->'drink_serving'->>'unit_selling_price', '')::numeric,
    NULLIF(voided_order_item.item->>'originalUnitPrice', '')::numeric,
    NULLIF(voided_order_item.item->>'original_unit_price', '')::numeric,
    NULLIF(voided_order_item.item->>'price', '')::numeric,
    NULLIF(voided_order_item.item->>'unit_price', '')::numeric,
    0
  )`;
  const fallbackVoidAmount = `CASE
    WHEN ${originalLineAmount} IS NOT NULL THEN
      CASE WHEN ${isUnitVoidRequest} THEN ${originalLineAmount} / ${itemQuantity}
        ELSE ${originalLineAmount}
      END
    ELSE ${itemUnitPrice} * COALESCE(
      NULLIF(vr.original_quantity, 0),
      CASE WHEN ${isUnitVoidRequest} THEN 1
        ELSE NULLIF(voided_order_item.item->>'quantity', '')::numeric
      END,
      1
    )
  END`;
  return `SELECT
    COALESCE((
      SELECT SUM(GREATEST(COALESCE(
        NULLIF(vr.original_price, 0) * COALESCE(
          NULLIF(vr.original_quantity, 0),
          CASE WHEN ${isUnitVoidRequest} THEN 1
            ELSE NULLIF(voided_order_item.item->>'quantity', '')::numeric
          END,
          1
        ),
        ${fallbackVoidAmount},
        0
      ), 0))
      FROM public.void_requests vr
      LEFT JOIN public.orders voided_order ON voided_order.id = vr.order_id
      LEFT JOIN LATERAL (
        SELECT order_items.item
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(voided_order.items) = 'array' THEN voided_order.items ELSE '[]'::jsonb END
        ) AS order_items(item)
        WHERE order_items.item->>'voidRequestId' = vr.id::text
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(order_items.item->'unitStates') = 'array'
                THEN order_items.item->'unitStates' ELSE '[]'::jsonb END
            ) AS unit_states(state)
            WHERE unit_states.state->>'voidRequestId' = vr.id::text
          )
          OR LOWER(BTRIM(COALESCE(order_items.item->>'name', ''))) = LOWER(BTRIM(
            REGEXP_REPLACE(vr.item_name, ' ' || CHR(183) || ' Unit [0-9]+$', '', 'i')
          ))
        ORDER BY CASE
          WHEN order_items.item->>'voidRequestId' = vr.id::text THEN 0
          WHEN EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(order_items.item->'unitStates') = 'array'
                THEN order_items.item->'unitStates' ELSE '[]'::jsonb END
            ) AS unit_states(state)
            WHERE unit_states.state->>'voidRequestId' = vr.id::text
          ) THEN 0
          ELSE 1
        END
        LIMIT 1
      ) voided_order_item ON true
      WHERE UPPER(COALESCE(vr.status,'')) = 'APPROVED' AND ${voidDateFilter}
    ),0) AS voided_sales,
    COALESCE((
      SELECT SUM(audit.discount_amount)
      FROM public.special_bill_discount_audit audit
      JOIN public.cashier_queue cq
        ON cq.id = audit.queue_id AND LOWER(COALESCE(cq.status, '')) = 'confirmed'
      WHERE ${discountDateFilter}
    ), 0) AS special_bill_discounts,
    COALESCE((
      SELECT SUM(GREATEST(COALESCE(it.total_value, 0), 0))
      FROM public.inventory_transactions it
      JOIN public.void_requests vr ON vr.order_id = it.order_id
      WHERE UPPER(COALESCE(vr.status,'')) = 'APPROVED'
        AND it.transaction_type = 'WASTE'
        AND it.reference_number LIKE
          'WASTE-ORDER-' || it.order_id::text || '-VOID-' || vr.id::text || '-%'
        AND ${inventoryDateFilter}
    ),0) AS voided_cogs`;
}

function inventoryPurchaseTotalsSql(period) {
    const dateFilter = period === 'month'
      ? `TO_CHAR(entry.entry_date, 'YYYY-MM') = $1`
      : `entry.entry_date = $1::date`;

    return `SELECT
      COALESCE(SUM(gl.credit - gl.debit) FILTER (WHERE gl.account_code = '1001'), 0) AS cash,
      COALESCE(SUM(gl.credit - gl.debit) FILTER (WHERE gl.account_code = '1006'), 0) AS mtn,
      COALESCE(SUM(gl.credit - gl.debit) FILTER (WHERE gl.account_code = '1007'), 0) AS airtel,
      COALESCE(SUM(gl.credit - gl.debit) FILTER (WHERE gl.account_code = '1002'), 0) AS card,
      COALESCE(SUM(gl.credit - gl.debit) FILTER (WHERE gl.account_code = '2001'), 0) AS bought_on_credit,
      COALESCE(SUM(gl.debit - gl.credit) FILTER (WHERE gl.account_code = '1201'), 0) AS total
    FROM public.journal_entries entry
    LEFT JOIN public.journal_entries original ON original.id = entry.reversal_of
    JOIN public.general_ledger gl ON gl.journal_entry_id = entry.id
    WHERE entry.system_type = 'MAIN'
      AND entry.status IN ('Posted', 'Reversed')
      AND ${dateFilter}
      AND (
        entry.source_transaction ~ '^PUR-[0-9]+$'
        OR original.source_transaction ~ '^PUR-[0-9]+$'
        OR (
          entry.source_transaction LIKE 'INV-EDIT-%'
          OR original.source_transaction LIKE 'INV-EDIT-%'
        ) AND EXISTS (
          SELECT 1 FROM public.general_ledger purchase_payment_line
          WHERE purchase_payment_line.journal_entry_id = entry.id
            AND purchase_payment_line.account_code IN ('1001', '1002', '1006', '1007')
        )
      )`;
}

export function calculateMonthlyFinancials({
  grossSales = 0,
  collectedSales = grossSales,
  creditSettlements = 0,
  expenses = 0,
  inventoryPurchases = 0,
} = {}) {
  const gross = Number(grossSales) || 0;
  const collected = Number(collectedSales) || 0;
  const settlements = Number(creditSettlements) || 0;
  const totalExpenses = Number(expenses) || 0;
  const totalInventoryPurchases = Number(inventoryPurchases) || 0;

  return {
    grossSales: gross,
    collectedSales: collected,
    creditSettlements: settlements,
    expenses: totalExpenses,
    inventoryPurchases: totalInventoryPurchases,
    currentCash: collected + settlements - totalExpenses - totalInventoryPurchases,
  };
}

export function reconcileSpecialBillDiscountTotals(sales = {}, audit = {}) {
  const itemSpecialDiscounts = Math.max(0, Number(sales.special_bill_discounts) || 0);
  const auditedSpecialDiscounts = Math.max(0, Number(audit.special_bill_discounts) || 0);
  const unreflectedSpecialDiscounts = Math.max(0, auditedSpecialDiscounts - itemSpecialDiscounts);
  return {
    totalDiscounts: Math.max(0, Number(sales.total_discounts) || 0) + unreflectedSpecialDiscounts,
    netSales: Math.max(0, (Number(sales.net_sales) || 0) - unreflectedSpecialDiscounts),
  };
}

export async function getMonthlyFinancials(pool, month) {
  const recognizedItem = recognizedFinancialItemSql('item', 'o');
  const collectedItem = collectedFinancialItemSql('item', 'o');
  const monthEndDate = new Date(Date.UTC(
    Number(month.slice(0, 4)),
    Number(month.slice(5, 7)),
    0
  )).toISOString().slice(0, 10);
  const [salesResult, splitTendersResult, complimentaryResult, settlementsResult, inventoryPurchasesResult, pettyResult, expensesResult, cashierExpensesResult, creditBalanceResult, auditTotalsResult, cashAndBankBalances] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(main_items.gross_total), 0) AS gross_sales,
        COALESCE(SUM(main_items.net_total), 0) AS net_sales,
        COALESCE(SUM(main_items.collected_total), 0) AS collected_sales,
        COALESCE(SUM(main_items.payable_total), 0) AS payable_sales,
        COALESCE(SUM(main_items.cash), 0) AS cash,
        COALESCE(SUM(main_items.card), 0) AS card,
        COALESCE(SUM(main_items.mtn), 0) AS mtn,
        COALESCE(SUM(main_items.airtel), 0) AS airtel,
        COALESCE(SUM(main_items.discounts), 0) AS total_discounts,
        COALESCE(SUM(main_items.special_discounts), 0) AS special_bill_discounts,
        COUNT(*) FILTER (WHERE main_items.gross_total > 0) AS order_count
      FROM orders o
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(${orderItemPayableAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS payable_total,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}), 0) AS collected_total,
          COALESCE(SUM(${orderItemGrossAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS gross_total,
          COALESCE(SUM(${orderItemNetSalesAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS net_total,
          COALESCE(SUM(${orderItemDiscountAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS discounts,
          COALESCE(SUM(GREATEST(
            COALESCE(NULLIF(item->>'specialBillDiscountAmount', '')::numeric, 0), 0
          )) FILTER (WHERE ${recognizedItem}), 0) AS special_discounts,
          COALESCE(SUM(${collectedItem}) FILTER (
            WHERE ${recognizedItem}
              AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) = 'cash'
          ), 0) AS cash,
          COALESCE(SUM(${collectedItem}) FILTER (
            WHERE ${recognizedItem}
              AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('card', 'visa', 'pos')
          ), 0) AS card,
          COALESCE(SUM(${collectedItem}) FILTER (
            WHERE ${recognizedItem}
              AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('mtn', 'momo-mtn')
          ), 0) AS mtn,
          COALESCE(SUM(${collectedItem}) FILTER (
            WHERE ${recognizedItem}
              AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('airtel', 'momo-airtel')
          ), 0) AS airtel
        FROM jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
        WHERE LOWER(COALESCE(item->>'station','')) <> 'shisha'
          AND COALESCE(item->>'voidProcessed','false') <> 'true'
          AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
      ) main_items
      WHERE ${monthlyOrderDateSql('o')}
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided', 'cancelled')
        AND main_items.gross_total > 0
        AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
    `, [month]),
    pool.query(`
      SELECT
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') = 'cash' THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('card','visa','pos') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('mtn','momo-mtn') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS mtn,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('airtel','momo-airtel') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS airtel
      FROM public.cashier_queue cq
      CROSS JOIN LATERAL jsonb_array_elements(CASE
        WHEN jsonb_typeof(cq.payment_details) = 'array' THEN cq.payment_details
        ELSE '[]'::jsonb
      END) AS payment(value)
      WHERE (
          (cq.status = 'Confirmed' AND UPPER(COALESCE(cq.method,'')) = 'SPLIT')
          OR (cq.status IN ('PendingManagerApproval', 'Approved', 'Rejected') AND UPPER(COALESCE(cq.method,'')) = 'CREDIT')
        )
        AND COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date)
          >= ($1 || '-01')::date
        AND COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date)
          < (($1 || '-01')::date + INTERVAL '1 month')
    `, [month]),
    pool.query(`
      SELECT
        COALESCE(SUM(CASE
          WHEN COALESCE(item->>'complimentary', 'false') = 'true'
            AND ${recognizedItem}
          THEN LEAST(
            ${collectedItem},
            GREATEST(COALESCE(NULLIF(item->>'complimentaryPaidAmount', '')::numeric, 0), 0)
          )
          ELSE 0
        END), 0) AS complimentary_paid,
        COALESCE(SUM(CASE
          WHEN COALESCE(item->>'complimentary', 'false') = 'true' AND ${recognizedItem}
          THEN GREATEST(COALESCE(NULLIF(item->>'complimentaryWaivedAmount', '')::numeric, 0), 0)
          ELSE 0
        END), 0) AS complimentary_waived
      FROM orders o
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
      WHERE ${monthlyOrderDateSql('o')}
        AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
        AND LOWER(COALESCE(item->>'station','')) <> 'shisha'
        AND COALESCE(item->>'voidProcessed','false') <> 'true'
        AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided', 'cancelled')
    `, [month]),
    pool.query(`
      SELECT
        COALESCE(SUM(cs.amount_paid), 0) AS credit_settlements,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash' THEN cs.amount_paid ELSE 0 END), 0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card', 'visa', 'pos') THEN cs.amount_paid ELSE 0 END), 0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('mtn', 'momo-mtn') THEN cs.amount_paid ELSE 0 END), 0) AS mtn,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('airtel', 'momo-airtel') THEN cs.amount_paid ELSE 0 END), 0) AS airtel,
        COUNT(*) AS settlement_count
      FROM credit_settlements cs
      JOIN credits c ON c.id = cs.credit_id
      WHERE TO_CHAR(COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi'))::timestamp, 'YYYY-MM') = $1
    `, [month]),
    pool.query(inventoryPurchaseTotalsSql('month'), [month]),
    pool.query(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM petty_cash
      WHERE direction = 'OUT' AND TO_CHAR(entry_date, 'YYYY-MM') = $1
    `, [month]),
    pool.query(`SELECT * FROM monthly_expenses WHERE month = $1`, [month]),
    pool.query(`
      SELECT COALESCE(SUM(line.debit - line.credit), 0) AS total
      FROM public.journal_entries entry
      JOIN public.general_ledger line ON line.journal_entry_id = entry.id
      JOIN public.chart_of_accounts account ON account.code = line.account_code
      WHERE entry.system_type = 'MAIN' AND account.category = 'Expense'
        AND entry.status IN ('Posted', 'Reversed')
        AND (
          entry.source_transaction LIKE 'cashier_expense:%'
          OR entry.reversal_of IN (
            SELECT id FROM public.journal_entries WHERE source_transaction LIKE 'cashier_expense:%'
          )
        )
        AND TO_CHAR(entry.entry_date, 'YYYY-MM') = $1
    `, [month]),
    pool.query(`
      SELECT COALESCE(SUM(GREATEST(
        COALESCE(c.amount, 0) - CASE
          WHEN EXISTS (
            SELECT 1 FROM credit_settlements any_settlement
            WHERE any_settlement.credit_id = c.id
          )
          THEN COALESCE((
            SELECT SUM(month_settlement.amount_paid)
            FROM credit_settlements month_settlement
            WHERE month_settlement.credit_id = c.id
              AND COALESCE(month_settlement.business_date, (month_settlement.created_at AT TIME ZONE 'Africa/Kampala')::date)
                < (DATE_TRUNC('month', ($1 || '-01')::date) + INTERVAL '1 month')::date
          ), 0)
          ELSE COALESCE(c.amount_paid, 0)
        END,
        0
      )), 0) AS credit_balance
      FROM credits c
      WHERE COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Kampala')::date) <= $2::date
        AND UPPER(c.status) IN ('APPROVED', 'PARTIALLYSETTLED', 'FULLYSETTLED')
    `, [month, monthEndDate]),
    pool.query(financialAuditTotalsSql('month'), [month]),
    getCashAndBankBalance(pool, monthEndDate),
  ]);

  const sales = salesResult.rows[0];
  const settlementBreakdown = settlementsResult.rows[0];
  const inventoryPurchaseTotals = inventoryPurchasesResult.rows[0];
  const inventoryPurchases = Number(inventoryPurchaseTotals.total) || 0;
  const creditBalance = Number(creditBalanceResult.rows[0].credit_balance) || 0;
  const pettyOut = Number(pettyResult.rows[0].total);
  const fixedTotal = expensesResult.rows.reduce((sum, row) => sum + Number(row.amount), 0);
  const cashierExpenseTotal = Number(cashierExpensesResult.rows[0].total) || 0;
  const financials = calculateMonthlyFinancials({
    grossSales: sales.gross_sales,
    collectedSales: sales.collected_sales ?? sales.gross_sales,
    creditSettlements: settlementBreakdown.credit_settlements,
    expenses: pettyOut + fixedTotal + cashierExpenseTotal,
    inventoryPurchases,
  });
  const discountTotals = reconcileSpecialBillDiscountTotals(
    sales,
    auditTotalsResult.rows[0] || {},
  );

  return {
    ...financials,
    cashAndBankBalance: cashAndBankBalances.total,
    cashBalance: cashAndBankBalances.cash,
    bankBalance: cashAndBankBalances.bank,
    balanceSheetAssets: cashAndBankBalances.balanceSheetAssets,
    totalCollected: financials.collectedSales + financials.creditSettlements,
    totalOrderValue: financials.grossSales,
    netSales: discountTotals.netSales,
    totalDiscounts: discountTotals.totalDiscounts,
    payableSales: Number(sales.payable_sales) || 0,
    outstandingBalance: creditBalance,
    actualRevenueCollected: financials.collectedSales + financials.creditSettlements,
    voidedSales: Number(auditTotalsResult.rows[0]?.voided_sales) || 0,
    voidedCogs: Number(auditTotalsResult.rows[0]?.voided_cogs) || 0,
    orderCount: Number(sales.order_count),
    complimentaryPaid: Number(complimentaryResult.rows[0].complimentary_paid) || 0,
    complimentaryWaived: Number(complimentaryResult.rows[0].complimentary_waived) || 0,
    creditBalance,
    settlementCount: Number(settlementBreakdown.settlement_count),
    salesBreakdown: {
      cash: Number(sales.cash) + (Number(splitTendersResult.rows[0]?.cash) || 0),
      card: Number(sales.card) + (Number(splitTendersResult.rows[0]?.card) || 0),
      mtn: Number(sales.mtn) + (Number(splitTendersResult.rows[0]?.mtn) || 0),
      airtel: Number(sales.airtel) + (Number(splitTendersResult.rows[0]?.airtel) || 0),
    },
    settlementBreakdown: {
      cash: Number(settlementBreakdown.cash),
      card: Number(settlementBreakdown.card),
      mtn: Number(settlementBreakdown.mtn),
      airtel: Number(settlementBreakdown.airtel),
    },
    inventoryPurchaseBreakdown: {
      cash: Number(inventoryPurchaseTotals.cash) || 0,
      mtn: Number(inventoryPurchaseTotals.mtn) || 0,
      airtel: Number(inventoryPurchaseTotals.airtel) || 0,
      card: Number(inventoryPurchaseTotals.card) || 0,
      boughtOnCredit: Number(inventoryPurchaseTotals.bought_on_credit) || 0,
    },
    pettyOut,
    fixedTotal,
    cashierExpenseTotal,
    fixedItems: expensesResult.rows,
  };
}

export async function getDailyFinancials(pool, date) {
  const recognizedItem = recognizedFinancialItemSql('item', 'o');
  const collectedItem = collectedFinancialItemSql('item', 'o');
  const [
    salesResult,
    splitTendersResult,
    complimentaryResult,
    settlementsResult,
    inventoryPurchasesResult,
    pettyResult,
    cashierExpensesResult,
    creditBalanceResult,
    auditTotalsResult,
    cashAndBankBalances,
  ] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(main_items.gross_total), 0) AS gross_sales,
        COALESCE(SUM(main_items.net_total), 0) AS net_sales,
        COALESCE(SUM(main_items.collected_total), 0) AS collected_sales,
        COALESCE(SUM(main_items.payable_total), 0) AS payable_sales,
        COALESCE(SUM(main_items.cash), 0) AS cash,
        COALESCE(SUM(main_items.card), 0) AS card,
        COALESCE(SUM(main_items.mtn), 0) AS mtn,
        COALESCE(SUM(main_items.airtel), 0) AS airtel,
        COALESCE(SUM(main_items.discounts), 0) AS total_discounts,
        COALESCE(SUM(main_items.special_discounts), 0) AS special_bill_discounts,
        COUNT(*) FILTER (WHERE main_items.gross_total > 0) AS order_count
      FROM orders o
      CROSS JOIN LATERAL (
        SELECT
          COALESCE(SUM(${orderItemPayableAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS payable_total,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}), 0) AS collected_total,
          COALESCE(SUM(${orderItemGrossAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS gross_total,
          COALESCE(SUM(${orderItemNetSalesAmountSql('item')}) FILTER (WHERE ${recognizedItem}), 0) AS net_total,
          COALESCE(SUM(${orderItemDiscountAmountSql('item')})
            FILTER (WHERE ${recognizedItem}), 0) AS discounts,
          COALESCE(SUM(GREATEST(
            COALESCE(NULLIF(item->>'specialBillDiscountAmount', '')::numeric, 0), 0
          )) FILTER (WHERE ${recognizedItem}), 0) AS special_discounts,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) = 'cash'), 0) AS cash,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('card', 'visa', 'pos')), 0) AS card,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('mtn', 'momo-mtn')), 0) AS mtn,
          COALESCE(SUM(${collectedItem}) FILTER (WHERE ${recognizedItem}
            AND LOWER(COALESCE(item->>'payment_method', o.payment_method, '')) IN ('airtel', 'momo-airtel')), 0) AS airtel
        FROM jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
        WHERE LOWER(COALESCE(item->>'station','')) <> 'shisha'
          AND COALESCE(item->>'voidProcessed','false') <> 'true'
          AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
      ) main_items
      WHERE COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) = $1::date
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided', 'cancelled')
        AND main_items.gross_total > 0
        AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
    `, [date]),
    pool.query(`
      SELECT
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') = 'cash' THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('card','visa','pos') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('mtn','momo-mtn') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS mtn,
        COALESCE(SUM(CASE WHEN LOWER(payment.value->>'method') IN ('airtel','momo-airtel') THEN NULLIF(payment.value->>'amount','')::numeric ELSE 0 END),0) AS airtel
      FROM public.cashier_queue cq
      CROSS JOIN LATERAL jsonb_array_elements(CASE
        WHEN jsonb_typeof(cq.payment_details) = 'array' THEN cq.payment_details
        ELSE '[]'::jsonb
      END) AS payment(value)
      WHERE (
          (cq.status = 'Confirmed' AND UPPER(COALESCE(cq.method,'')) = 'SPLIT')
          OR (cq.status IN ('PendingManagerApproval', 'Approved', 'Rejected') AND UPPER(COALESCE(cq.method,'')) = 'CREDIT')
        )
        AND COALESCE(cq.business_date, (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date) = $1::date
    `, [date]),
    pool.query(`
      SELECT
        COALESCE(SUM(CASE
          WHEN COALESCE(item->>'complimentary', 'false') = 'true'
            AND ${recognizedItem}
          THEN LEAST(
            ${collectedItem},
            GREATEST(COALESCE(NULLIF(item->>'complimentaryPaidAmount', '')::numeric, 0), 0)
          )
          ELSE 0
        END), 0) AS complimentary_paid,
        COALESCE(SUM(CASE
          WHEN COALESCE(item->>'complimentary', 'false') = 'true' AND ${recognizedItem}
          THEN GREATEST(COALESCE(NULLIF(item->>'complimentaryWaivedAmount', '')::numeric, 0), 0)
          ELSE 0
        END), 0) AS complimentary_waived
      FROM orders o
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
      WHERE COALESCE(o.business_date, DATE(COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Nairobi')) = $1::date
        AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
        AND LOWER(COALESCE(item->>'station','')) <> 'shisha'
        AND COALESCE(item->>'voidProcessed','false') <> 'true'
        AND UPPER(COALESCE(item->>'status','')) <> 'VOIDED'
        AND LOWER(COALESCE(o.status,'')) NOT IN ('voided', 'cancelled')
    `, [date]),
    pool.query(`
      SELECT
        COALESCE(SUM(cs.amount_paid), 0) AS credit_settlements,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash' THEN cs.amount_paid ELSE 0 END), 0) AS cash,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card', 'visa', 'pos') THEN cs.amount_paid ELSE 0 END), 0) AS card,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('mtn', 'momo-mtn') THEN cs.amount_paid ELSE 0 END), 0) AS mtn,
        COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('airtel', 'momo-airtel') THEN cs.amount_paid ELSE 0 END), 0) AS airtel,
        COUNT(*) AS settlement_count
      FROM credit_settlements cs
      JOIN credits c ON c.id = cs.credit_id
      WHERE COALESCE(cs.business_date, DATE(cs.created_at AT TIME ZONE 'Africa/Nairobi')) = $1::date
    `, [date]),
    pool.query(inventoryPurchaseTotalsSql('day'), [date]),
    pool.query(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM petty_cash
      WHERE direction = 'OUT' AND entry_date = $1::date
    `, [date]),
    pool.query(`
      SELECT COALESCE(SUM(line.debit - line.credit), 0) AS total
      FROM public.journal_entries entry
      JOIN public.general_ledger line ON line.journal_entry_id = entry.id
      JOIN public.chart_of_accounts account ON account.code = line.account_code
      WHERE entry.system_type = 'MAIN' AND account.category = 'Expense'
        AND entry.status IN ('Posted', 'Reversed')
        AND (
          entry.source_transaction LIKE 'cashier_expense:%'
          OR entry.reversal_of IN (
            SELECT id FROM public.journal_entries WHERE source_transaction LIKE 'cashier_expense:%'
          )
        )
        AND entry.entry_date = $1::date
    `, [date]),
    pool.query(`
      SELECT COALESCE(SUM(GREATEST(
        COALESCE(c.amount, 0) - CASE
          WHEN EXISTS (
            SELECT 1 FROM credit_settlements any_settlement
            WHERE any_settlement.credit_id = c.id
          )
          THEN COALESCE((
            SELECT SUM(day_settlement.amount_paid)
            FROM credit_settlements day_settlement
            WHERE day_settlement.credit_id = c.id
              AND COALESCE(day_settlement.business_date, (day_settlement.created_at AT TIME ZONE 'Africa/Kampala')::date) <= $1::date
          ), 0)
          ELSE COALESCE(c.amount_paid, 0)
        END,
        0
      )), 0) AS credit_balance
      FROM credits c
      WHERE COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Kampala')::date) <= $1::date
        AND UPPER(c.status) IN ('APPROVED', 'PARTIALLYSETTLED', 'FULLYSETTLED')
    `, [date]),
    pool.query(financialAuditTotalsSql('day'), [date]),
    getCashAndBankBalance(pool, date),
  ]);

  const sales = salesResult.rows[0];
  const settlementBreakdown = settlementsResult.rows[0];
  const inventoryPurchaseTotals = inventoryPurchasesResult.rows[0];
  const inventoryPurchases = Number(inventoryPurchaseTotals.total) || 0;
  const creditBalance = Number(creditBalanceResult.rows[0].credit_balance) || 0;
  const pettyOut = Number(pettyResult.rows[0].total) || 0;
  const cashierExpenseTotal = Number(cashierExpensesResult.rows[0].total) || 0;
  const financials = calculateMonthlyFinancials({
    grossSales: sales.gross_sales,
    collectedSales: sales.collected_sales ?? sales.gross_sales,
    creditSettlements: settlementBreakdown.credit_settlements,
    expenses: pettyOut + cashierExpenseTotal,
    inventoryPurchases,
  });
  const discountTotals = reconcileSpecialBillDiscountTotals(
    sales,
    auditTotalsResult.rows[0] || {},
  );

  return {
    ...financials,
    cashAndBankBalance: cashAndBankBalances.total,
    cashBalance: cashAndBankBalances.cash,
    bankBalance: cashAndBankBalances.bank,
    balanceSheetAssets: cashAndBankBalances.balanceSheetAssets,
    totalCollected: financials.collectedSales + financials.creditSettlements,
    totalOrderValue: financials.grossSales,
    netSales: discountTotals.netSales,
    totalDiscounts: discountTotals.totalDiscounts,
    payableSales: Number(sales.payable_sales) || 0,
    outstandingBalance: creditBalance,
    actualRevenueCollected: financials.collectedSales + financials.creditSettlements,
    voidedSales: Number(auditTotalsResult.rows[0]?.voided_sales) || 0,
    voidedCogs: Number(auditTotalsResult.rows[0]?.voided_cogs) || 0,
    orderCount: Number(sales.order_count),
    complimentaryPaid: Number(complimentaryResult.rows[0].complimentary_paid) || 0,
    complimentaryWaived: Number(complimentaryResult.rows[0].complimentary_waived) || 0,
    creditBalance,
    settlementCount: Number(settlementBreakdown.settlement_count),
    salesBreakdown: {
      cash: Number(sales.cash) + (Number(splitTendersResult.rows[0]?.cash) || 0),
      card: Number(sales.card) + (Number(splitTendersResult.rows[0]?.card) || 0),
      mtn: Number(sales.mtn) + (Number(splitTendersResult.rows[0]?.mtn) || 0),
      airtel: Number(sales.airtel) + (Number(splitTendersResult.rows[0]?.airtel) || 0),
    },
    settlementBreakdown: {
      cash: Number(settlementBreakdown.cash),
      card: Number(settlementBreakdown.card),
      mtn: Number(settlementBreakdown.mtn),
      airtel: Number(settlementBreakdown.airtel),
    },
    inventoryPurchaseBreakdown: {
      cash: Number(inventoryPurchaseTotals.cash) || 0,
      mtn: Number(inventoryPurchaseTotals.mtn) || 0,
      airtel: Number(inventoryPurchaseTotals.airtel) || 0,
      card: Number(inventoryPurchaseTotals.card) || 0,
      boughtOnCredit: Number(inventoryPurchaseTotals.bought_on_credit) || 0,
    },
    pettyOut,
    fixedTotal: 0,
    cashierExpenseTotal,
    fixedItems: [],
  };
}
