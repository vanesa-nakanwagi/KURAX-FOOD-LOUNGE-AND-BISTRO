function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function methodKey(value) {
  const method = String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (method === 'cash') return 'cash';
  if (['card', 'visa', 'bank', 'banktransfer', 'pos'].includes(method)) return 'card';
  if (method.includes('airtel')) return 'mobileMoney';
  if (method.includes('mtn') || method.includes('momo')) return 'mobileMoney';
  return null;
}

function normalizePaymentLines(row) {
  let details = row.payment_details;
  if (typeof details === 'string') {
    try {
      details = JSON.parse(details);
    } catch (error) {
      console.error(`Invalid payment_details JSON for cashier queue item ${row.id}:`, error.message);
      details = null;
    }
  }
  if (!Array.isArray(details) || details.length === 0) {
    return [{ amount: amount(row.amount), method: row.method || 'Other', transactionId: row.transaction_id || null }];
  }
  return details.map((line) => ({
    amount: amount(line.amount),
    method: String(line.method || row.method || 'Other'),
    transactionId: line.transaction_id || null,
  }));
}

function tenderMethodFromAccountCode(code) {
  const mapping = { '1001': 'Cash', '1002': 'Card', '1006': 'Mobile Money (MTN)', '1007': 'Mobile Money (Airtel)' };
  return mapping[String(code)] || 'Other';
}

export async function buildCashierReport(queryable, { cashierId, startDate, endDate, cashierName }) {
  const queueResult = await queryable.query(
    `SELECT id, amount, method, payment_details, transaction_id, status,
            COALESCE(business_date, (confirmed_at AT TIME ZONE 'Africa/Kampala')::date,
                     (created_at AT TIME ZONE 'Africa/Kampala')::date)::text AS report_date,
            confirmed_at, created_at, reject_reason, public_order_ref
     FROM public.cashier_queue
     WHERE confirmed_by_staff_id = $1
       AND COALESCE(business_date, (confirmed_at AT TIME ZONE 'Africa/Kampala')::date,
                    (created_at AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $2::date AND $3::date
       AND status IN ('Confirmed', 'Rejected', 'Cancelled')
     ORDER BY COALESCE(confirmed_at, created_at) DESC, id DESC`,
    [cashierId, startDate, endDate]
  );
  const complimentaryResult = await queryable.query(
    `SELECT order_row.id AS order_id, order_row.public_order_ref, order_row.table_name,
            (order_item.item_ordinal - 1)::integer AS item_index,
            COALESCE(order_item.item->>'name', 'Order item') AS item_name,
            COALESCE(NULLIF(order_item.item->>'complimentaryWaivedAmount', '')::numeric, 0) AS waived_amount,
            COALESCE(order_item.item->>'complimentaryReason', '') AS reason,
            approval.approved_at AS timestamp,
            (approval.approved_at AT TIME ZONE 'Africa/Kampala')::date::text AS report_date
     FROM public.orders order_row
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(order_row.items, '[]'::jsonb))
       WITH ORDINALITY AS order_item(item, item_ordinal)
     CROSS JOIN LATERAL (
       SELECT COALESCE(
         NULLIF(order_item.item->>'complimentaryApprovedAt', '')::timestamptz,
         order_row.updated_at,
         order_row.created_at
       ) AS approved_at
     ) approval
     WHERE order_item.item->>'complimentaryApprovedBy' = $1::text
       AND COALESCE(NULLIF(order_item.item->>'complimentary', '')::boolean, false)
       AND COALESCE(NULLIF(order_item.item->>'complimentaryWaivedAmount', '')::numeric, 0) > 0
       AND COALESCE(order_row.original_order_ids, '[]'::jsonb) = '[]'::jsonb
       AND COALESCE(NULLIF(order_item.item->>'voidProcessed', '')::boolean, false) = false
       AND UPPER(COALESCE(order_item.item->>'status', '')) <> 'VOIDED'
       AND (approval.approved_at AT TIME ZONE 'Africa/Kampala')::date BETWEEN $2::date AND $3::date
     ORDER BY approval.approved_at DESC, order_row.id DESC, item_index`,
    [cashierId, startDate, endDate]
  );
  const settlementResult = await queryable.query(
    `SELECT cs.id, cs.credit_id, cs.amount_paid, cs.method, cs.transaction_id,
            cs.business_date::text AS report_date, cs.created_at, cs.notes,
            c.client_name
     FROM public.credit_settlements cs
     LEFT JOIN public.credits c ON c.id = cs.credit_id
     WHERE cs.settled_by_staff_id = $1
       AND COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Kampala')::date)
           BETWEEN $2::date AND $3::date
     ORDER BY cs.created_at DESC, cs.id DESC`,
    [cashierId, startDate, endDate]
  );
  const expenseResult = await queryable.query(
    `SELECT expense.id, expense.reference, expense.source_transaction,
            expense.entry_date::text AS report_date,
            expense.posted_at, expense.description, expense.status,
            expense.posted_by_staff_id,
            COALESCE(SUM(gl.debit), 0)::numeric AS amount,
            COALESCE(
              jsonb_agg(jsonb_build_object('account_code', gl.account_code, 'amount', gl.credit))
                FILTER (WHERE gl.account_code IN ('1001', '1002', '1006', '1007') AND gl.credit > 0),
              '[]'::jsonb
            ) AS tenders,
            reversal.id AS reversal_id, reversal.reference AS reversal_reference,
            reversal.entry_date::text AS reversal_date, reversal.posted_at AS reversal_at,
            reversal.reversal_reason, reversal.posted_by_staff_id AS reversal_staff_id
     FROM public.journal_entries expense
     JOIN public.general_ledger gl ON gl.journal_entry_id = expense.id
     LEFT JOIN public.journal_entries reversal
       ON reversal.reversal_of = expense.id AND reversal.status = 'Posted'
     WHERE (
         expense.source_transaction LIKE 'cashier_expense:%'
         OR expense.source_transaction LIKE 'cashier_petty_cash:%'
       )
       AND (
         (expense.posted_by_staff_id = $1 AND expense.entry_date BETWEEN $2::date AND $3::date)
         OR (reversal.posted_by_staff_id = $1 AND reversal.entry_date BETWEEN $2::date AND $3::date)
       )
     GROUP BY expense.id, reversal.id
     ORDER BY expense.posted_at DESC, expense.id DESC`,
    [cashierId, startDate, endDate]
  );
  const reversalResult = await queryable.query(
    `SELECT reversal.id, reversal.reference, reversal.entry_date::text AS report_date,
            reversal.posted_at, reversal.description,
            COALESCE(SUM(gl.credit) FILTER (WHERE gl.account_code IN ('1001', '1002', '1006', '1007')), 0)::numeric AS amount,
            COALESCE(
              jsonb_agg(jsonb_build_object('account_code', gl.account_code, 'amount', gl.credit))
                FILTER (WHERE gl.account_code IN ('1001', '1002', '1006', '1007')),
              '[]'::jsonb
            ) AS tenders
     FROM public.journal_entries reversal
     JOIN public.journal_entries original ON original.id = reversal.reversal_of
     JOIN public.general_ledger gl ON gl.journal_entry_id = reversal.id
     WHERE original.posted_by_staff_id = $1
       AND (original.source_transaction LIKE 'cashier_queue:%'
         OR original.source_transaction LIKE 'public_payment_request:%'
         OR original.source_transaction LIKE 'credit_settlement:%')
       AND reversal.status = 'Posted'
       AND reversal.entry_date BETWEEN $2::date AND $3::date
     GROUP BY reversal.id
     ORDER BY reversal.posted_at DESC, reversal.id DESC`,
    [cashierId, startDate, endDate]
  );

  const summary = {
    transactionCount: 0,
    totalCollected: 0,
    cash: 0,
    mobileMoney: 0,
    card: 0,
    splitPayments: 0,
    creditSettlements: 0,
    cashierExpenses: 0,
    pettyCashExpenses: 0,
    expenseReversals: 0,
    pettyCashExpenseReversals: 0,
    refunds: 0,
    complimentaryItems: 0,
    complimentaryWaived: 0,
    netCollected: 0,
  };
  const transactions = [];

  for (const row of queueResult.rows) {
    const isConfirmed = row.status === 'Confirmed';
    const payments = normalizePaymentLines(row);
    if (isConfirmed) {
      summary.transactionCount += 1;
      if (payments.length > 1) summary.splitPayments += 1;
      for (const payment of payments) {
        const paid = amount(payment.amount);
        summary.totalCollected += paid;
        const key = methodKey(payment.method);
        if (key) summary[key] += paid;
      }
    }
    transactions.push({
      id: `queue-${row.id}`,
      date: row.report_date,
      timestamp: row.confirmed_at || row.created_at,
      reference: row.public_order_ref || row.transaction_id || `CASHIER-${row.id}`,
      type: payments.length > 1 ? 'Split payment' : 'Payment',
      amount: amount(row.amount),
      method: payments.map((payment) => payment.method).join(' + '),
      status: row.status,
      note: row.reject_reason || null,
    });
  }

  for (const row of complimentaryResult.rows) {
    const waivedAmount = amount(row.waived_amount);
    summary.complimentaryItems += 1;
    summary.complimentaryWaived += waivedAmount;
    transactions.push({
      id: `complimentary-${row.order_id}-${row.item_index}-${new Date(row.timestamp).getTime()}`,
      date: row.report_date,
      timestamp: row.timestamp,
      reference: row.public_order_ref || `ORDER-${row.order_id}`,
      type: 'Complimentary item',
      amount: waivedAmount,
      method: 'Waived',
      status: 'Approved',
      note: `${row.item_name}${row.table_name ? ` · ${row.table_name}` : ''}${row.reason ? ` · ${row.reason}` : ''}`,
    });
  }

  for (const row of settlementResult.rows) {
    const paid = amount(row.amount_paid);
    summary.transactionCount += 1;
    summary.totalCollected += paid;
    summary.creditSettlements += paid;
    const key = methodKey(row.method);
    if (key) summary[key] += paid;
    transactions.push({
      id: `settlement-${row.id}`,
      date: row.report_date || String(row.created_at).slice(0, 10),
      timestamp: row.created_at,
      reference: row.transaction_id || `CREDIT-${row.credit_id}-${row.id}`,
      type: 'Credit settlement',
      amount: paid,
      method: row.method || 'Other',
      status: 'Confirmed',
      note: row.client_name ? `Credit: ${row.client_name}` : row.notes || null,
    });
  }

  for (const row of expenseResult.rows) {
    const tenders = Array.isArray(row.tenders) ? row.tenders : [];
    const method = tenders.map((tender) => tenderMethodFromAccountCode(tender.account_code)).join(' + ') || 'See expense entry';
    const expenseAmount = amount(row.amount);
    const isPettyCash = String(row.source_transaction || '').startsWith('cashier_petty_cash:');
    if (Number(row.posted_by_staff_id) === Number(cashierId)) {
      if (isPettyCash) summary.pettyCashExpenses += expenseAmount;
      else summary.cashierExpenses += expenseAmount;
      transactions.push({
        id: `expense-${row.id}`,
        date: row.report_date,
        timestamp: row.posted_at,
        reference: row.reference,
        type: isPettyCash ? 'Petty cash expense' : 'Cashier expense',
        amount: expenseAmount,
        method,
        status: row.reversal_id ? 'Reversed' : row.status,
        note: row.description,
      });
    }
    if (row.reversal_id && Number(row.reversal_staff_id) === Number(cashierId)) {
      if (isPettyCash) summary.pettyCashExpenseReversals += expenseAmount;
      else summary.expenseReversals += expenseAmount;
      transactions.push({
        id: `expense-reversal-${row.reversal_id}`,
        date: row.reversal_date,
        timestamp: row.reversal_at,
        reference: row.reversal_reference,
        type: isPettyCash ? 'Petty cash reversal' : 'Expense reversal',
        amount: expenseAmount,
        method,
        status: 'Reversed',
        note: row.reversal_reason || row.description,
      });
    }
  }

  for (const row of reversalResult.rows) {
    const tenders = Array.isArray(row.tenders) ? row.tenders : [];
    for (const tender of tenders) {
      const key = methodKey(tenderMethodFromAccountCode(tender.account_code));
      if (key) summary[key] -= amount(tender.amount);
    }
    const refund = amount(row.amount);
    summary.refunds += refund;
    transactions.push({
      id: `reversal-${row.id}`,
      date: row.report_date,
      timestamp: row.posted_at,
      reference: row.reference,
      type: 'Refund / reversal',
      amount: refund,
      method: tenders.map((tender) => tenderMethodFromAccountCode(tender.account_code)).join(' + ') || 'See reversal entry',
      status: 'Reversed',
      note: row.description,
    });
  }

  summary.totalCollected = amount(summary.totalCollected);
  summary.cash = amount(summary.cash);
  summary.mobileMoney = amount(summary.mobileMoney);
  summary.card = amount(summary.card);
  summary.creditSettlements = amount(summary.creditSettlements);
  summary.cashierExpenses = amount(summary.cashierExpenses);
  summary.pettyCashExpenses = amount(summary.pettyCashExpenses);
  summary.expenseReversals = amount(summary.expenseReversals);
  summary.pettyCashExpenseReversals = amount(summary.pettyCashExpenseReversals);
  summary.refunds = amount(summary.refunds);
  summary.complimentaryWaived = amount(summary.complimentaryWaived);
  summary.netCollected = amount(summary.totalCollected - summary.refunds);
  transactions.sort((left, right) => new Date(right.timestamp || right.date) - new Date(left.timestamp || left.date));

  return { cashierName, startDate, endDate, summary, transactions };
}
