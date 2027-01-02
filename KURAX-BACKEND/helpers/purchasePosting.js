function validDate(value) {
  const date = String(value || '').trim();
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error('Enter a valid transaction date.'), { statusCode: 400 });
  }
  return date;
}

export function normalizePurchaseTransactionDate(value) {
  return validDate(value);
}

export async function lockAndGetPurchaseDayClosure(queryable, transactionDate) {
  const date = validDate(transactionDate);
  await queryable.query(
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    [`purchase-day-close:${date}`]
  );
  const result = await queryable.query(
    `SELECT (
       EXISTS (SELECT 1 FROM public.day_closings WHERE closing_date = $1::date)
       OR EXISTS (
         SELECT 1 FROM public.daily_summary
         WHERE summary_date = $1::date AND COALESCE(day_closed, false) = true
       )
     ) AS is_closed,
     (SELECT to_jsonb(closing)
      FROM public.day_closings closing
      WHERE closing.closing_date = $1::date) AS closing_snapshot`,
    [date]
  );
  return result.rows[0] || { is_closed: false, closing_snapshot: null };
}

export function normalizePurchaseLateEntry({
  transactionDate,
  today,
  dayClosed = false,
  reason,
  actor,
  approved = false,
}) {
  const date = validDate(transactionDate);
  const currentDate = validDate(today);
  const normalizedReason = String(reason || '').trim();
  const role = String(actor?.role || '').toUpperCase();
  const isLateEntry = date < currentDate || dayClosed;

  if (normalizedReason.length > 1000) {
    throw Object.assign(new Error('The late-entry reason must be 1000 characters or fewer.'), { statusCode: 400 });
  }
  if (dayClosed && !normalizedReason) {
    throw Object.assign(new Error('A reason is required to record a transaction in a closed accounting day.'), { statusCode: 400 });
  }
  if (dayClosed && !['MANAGER', 'DIRECTOR'].includes(role)) {
    throw Object.assign(new Error('A manager or director must approve transactions entered into a closed accounting day.'), { statusCode: 403 });
  }
  if (dayClosed && approved !== true) {
    throw Object.assign(new Error('Explicit manager or director approval is required for a closed-day transaction.'), { statusCode: 400 });
  }

  return {
    late_entry: isLateEntry,
    late_entry_reason: normalizedReason || null,
    approval_required: Boolean(dayClosed),
    approved_by_staff_id: dayClosed ? Number(actor.id) : null,
    approved_by: dayClosed ? String(actor.name || role) : null,
    approved_at: dayClosed ? new Date() : null,
  };
}

export async function assertPurchaseAccountingPeriodOpen(queryable, transactionDate) {
  const date = validDate(transactionDate);
  const result = await queryable.query(
    `SELECT period_name, status
     FROM public.accounting_periods
     WHERE $1::date BETWEEN start_date AND end_date
     ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
    [date]
  );
  if (!result.rows.length) {
    throw Object.assign(new Error('No accounting period is configured for this transaction date.'), { statusCode: 409 });
  }
  if (result.rows[0].status !== 'Open') {
    throw Object.assign(new Error(`${result.rows[0].period_name} is a closed accounting period. Transactions cannot be posted into it.`), { statusCode: 409 });
  }
}

export async function recordPurchaseLateEntryAudit(queryable, {
  purchaseId,
  purchaseType,
  transactionDate,
  totalAmount,
  paymentMethod,
  metadata,
  actor,
  closingSnapshot,
  journalReference,
  recordedAt,
}) {
  if (!metadata?.late_entry) return;

  const auditDetails = {
    purchase_type: purchaseType,
    transaction_date: transactionDate,
    recorded_at: recordedAt ? new Date(recordedAt).toISOString() : new Date().toISOString(),
    recorded_by: actor.name,
    recorded_by_staff_id: actor.id,
    late_entry_reason: metadata.late_entry_reason,
    approval_required: metadata.approval_required,
    approved_by: metadata.approved_by,
    approved_by_staff_id: metadata.approved_by_staff_id,
    approved_at: metadata.approved_at?.toISOString() || null,
    closing_snapshot_id: closingSnapshot?.id || null,
    closing_snapshot: closingSnapshot || null,
    total_amount: Number(totalAmount),
    payment_method: paymentMethod,
    journal_reference: journalReference,
  };

  await queryable.query(
    `INSERT INTO public.purchase_late_entry_audit (
       purchase_receipt_id, purchase_type, transaction_date, recorded_by_staff_id, recorded_by,
       reason, approval_required, approved_by_staff_id, approved_by, approved_at,
       closing_snapshot_id, closing_snapshot, journal_reference, details
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      purchaseId,
      purchaseType,
      transactionDate,
      actor.id,
      actor.name,
      metadata.late_entry_reason,
      metadata.approval_required,
      metadata.approved_by_staff_id,
      metadata.approved_by,
      metadata.approved_at,
      closingSnapshot?.id || null,
      closingSnapshot,
      journalReference,
      JSON.stringify(auditDetails),
    ]
  );
  await queryable.query(
    `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
     VALUES ('purchase_receipt', $1, $2, $3, $4)`,
    [
      purchaseId,
      closingSnapshot ? 'closed_day_purchase_adjustment_posted' : 'late_purchase_recorded',
      actor.name,
      JSON.stringify(auditDetails),
    ]
  );
}
