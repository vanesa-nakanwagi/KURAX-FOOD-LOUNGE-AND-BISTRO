function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function getStaffMonthlyIncomeForId(pool, staffId, staffName, month) {
  const queuePayments = await pool.query(`
    SELECT
      COALESCE(SUM(cq.amount), 0) AS total,
      COUNT(*) AS transaction_count,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) = 'cash' THEN cq.amount ELSE 0 END), 0) AS cash_amount,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('card', 'visa', 'pos') THEN cq.amount ELSE 0 END), 0) AS card_amount,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('mtn', 'momo-mtn', 'momo') THEN cq.amount ELSE 0 END), 0) AS mtn_amount,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('airtel', 'momo-airtel') THEN cq.amount ELSE 0 END), 0) AS airtel_amount
    FROM cashier_queue cq
    WHERE cq.status = 'Confirmed'
      AND (
        cq.staff_id = $1
        OR (
          $3 <> ''
          AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($3))
        )
      )
      AND TO_CHAR(COALESCE(cq.business_date, (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
  `, [staffId, month, staffName]);

  const partialCreditPayments = await pool.query(`
    SELECT
      COALESCE(SUM((tender.value->>'amount')::numeric), 0) AS total,
      COUNT(DISTINCT cq.id) AS transaction_count,
      COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
        WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) = 'cash'
      ), 0) AS cash_amount,
      COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
        WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('card', 'visa', 'pos')
      ), 0) AS card_amount,
      COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
        WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('mtn', 'momo-mtn', 'momo')
      ), 0) AS mtn_amount,
      COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
        WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('airtel', 'momo-airtel')
      ), 0) AS airtel_amount
    FROM cashier_queue cq
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(cq.payment_details) = 'array' THEN cq.payment_details
        ELSE '[]'::jsonb
      END
    ) AS tender(value)
    WHERE cq.method = 'Credit'
      AND cq.status IN ('PendingManagerApproval', 'Approved', 'Rejected')
      AND LOWER(TRIM(COALESCE(tender.value->>'method', ''))) <> 'credit'
      AND (
        cq.staff_id = $1
        OR (
          $3 <> ''
          AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($3))
        )
      )
      AND TO_CHAR(COALESCE(cq.business_date, (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
  `, [staffId, month, staffName]);

  const creditSettlements = await pool.query(`
    SELECT
      COALESCE(SUM(cs.amount_paid), 0) AS total,
      COUNT(cs.id) AS settlement_count,
      COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash' THEN cs.amount_paid ELSE 0 END), 0) AS cash_amount,
      COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card', 'visa', 'pos') THEN cs.amount_paid ELSE 0 END), 0) AS card_amount,
      COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('mtn', 'momo', 'momo-mtn') THEN cs.amount_paid ELSE 0 END), 0) AS mtn_amount,
      COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('airtel', 'momo-airtel') THEN cs.amount_paid ELSE 0 END), 0) AS airtel_amount
    FROM credit_settlements cs
    JOIN credits c ON c.id = cs.credit_id
    LEFT JOIN cashier_queue cq ON cq.id = c.cashier_queue_id
    WHERE (
      (
        c.cashier_queue_id IS NOT NULL
        AND (
          cq.staff_id = $3
          OR (
            $4 <> ''
            AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($4))
          )
        )
      )
      OR (
        c.cashier_queue_id IS NULL
        AND UPPER(TRIM(COALESCE(c.waiter_name, c.requested_by, ''))) = UPPER(TRIM($1))
      )
    )
      AND TO_CHAR(COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
  `, [staffName, month, staffId, staffName]);

  const queueRows = [queuePayments.rows[0], partialCreditPayments.rows[0]];
  const creditRow = creditSettlements.rows[0];
  const queueTotal = queueRows.reduce((total, row) => total + amount(row.total), 0);
  const sumQueueField = field => queueRows.reduce((total, row) => total + amount(row[field]), 0);
  const creditTotal = amount(creditRow.total);

  return {
    queueTotal,
    creditTotal,
    monthlyIncome: queueTotal + creditTotal,
    queueBreakdown: {
      cash: sumQueueField('cash_amount'),
      card: sumQueueField('card_amount'),
      mtn: sumQueueField('mtn_amount'),
      airtel: sumQueueField('airtel_amount'),
      transaction_count: sumQueueField('transaction_count'),
    },
    creditBreakdown: {
      cash: amount(creditRow.cash_amount),
      card: amount(creditRow.card_amount),
      mtn: amount(creditRow.mtn_amount),
      airtel: amount(creditRow.airtel_amount),
      settlement_count: amount(creditRow.settlement_count),
    },
  };
}