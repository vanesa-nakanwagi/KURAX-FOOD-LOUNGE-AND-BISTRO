export function orderHasNonblockingBalanceSql(orderAlias) {
  const orderItems = `${orderAlias}.items`;
  return `(
    EXISTS (
      SELECT 1 FROM public.credits c
      WHERE c.order_id = ${orderAlias}.id
        AND LOWER(COALESCE(c.status, '')) NOT IN ('fullysettled', 'rejected')
    )
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(${orderItems}) = 'array' THEN ${orderItems} ELSE '[]'::jsonb END
      ) AS closure_credit_items(item)
      WHERE (
        (
          COALESCE(closure_credit_items.item->>'creditRequested', 'false') = 'true'
          OR (
            COALESCE(closure_credit_items.item->>'is_partially_paid', 'false') = 'true'
            AND COALESCE(
              NULLIF(COALESCE(
                closure_credit_items.item->>'remaining_balance',
                closure_credit_items.item->>'creditBalance'
              ), '')::numeric,
              0
            ) > 0
          )
        )
        AND COALESCE(closure_credit_items.item->>'creditRejected', 'false') <> 'true'
        AND UPPER(COALESCE(closure_credit_items.item->>'creditStatus', '')) <> 'REJECTED'
      )
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(closure_credit_items.item->'unitStates') = 'array'
              THEN closure_credit_items.item->'unitStates'
            ELSE '[]'::jsonb
          END
        ) AS closure_credit_units(unit_state)
        WHERE (
          (
            COALESCE(closure_credit_units.unit_state->>'creditRequested', 'false') = 'true'
            OR (
              COALESCE(closure_credit_units.unit_state->>'is_partially_paid', 'false') = 'true'
              AND COALESCE(
                NULLIF(COALESCE(
                  closure_credit_units.unit_state->>'remaining_balance',
                  closure_credit_units.unit_state->>'creditBalance'
                ), '')::numeric,
                0
              ) > 0
            )
          )
          AND COALESCE(closure_credit_units.unit_state->>'creditRejected', 'false') <> 'true'
          AND UPPER(COALESCE(closure_credit_units.unit_state->>'creditStatus', '')) <> 'REJECTED'
        )
      )
    )
  )`;
}

export function stationTicketOrderIsActiveSql(orderAlias) {
  return `(
    COALESCE(jsonb_array_length(${orderAlias}.original_order_ids), 0) = 0
    AND LOWER(COALESCE(${orderAlias}.status, '')) NOT IN ('cancelled', 'voided', 'closed', 'served')
    AND NOT ${orderHasNonblockingBalanceSql(orderAlias)}
  )`;
}

export function openShishaTableCountSql() {
  return `(
    SELECT COUNT(DISTINCT UPPER(BTRIM(o.table_id)))
    FROM public.shisha_orders o
    WHERE o.business_date = $1::date
      AND COALESCE(o.day_cleared, false) = false
      AND NULLIF(BTRIM(o.table_id), '') IS NOT NULL
      AND UPPER(COALESCE(o.payment_status, 'UNPAID')) <> 'FULLY_PAID'
      AND UPPER(COALESCE(o.order_status, '')) NOT IN ('CANCELLED', 'CANCELED', 'VOIDED', 'CLOSED', 'FULLY_PAID', 'OUTSTANDING')
      AND UPPER(COALESCE(o.payment_status, '')) <> 'OUTSTANDING'
      AND NOT EXISTS (
        SELECT 1
        FROM public.shisha_payment_requests pr
        WHERE pr.order_id = o.id
          AND UPPER(COALESCE(pr.payment_method, '')) = 'CREDIT'
          AND UPPER(COALESCE(pr.status, '')) = 'OUTSTANDING'
      )
  )`;
}
