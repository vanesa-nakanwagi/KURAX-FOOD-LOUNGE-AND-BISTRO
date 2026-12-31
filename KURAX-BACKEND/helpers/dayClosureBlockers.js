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
  )`;
}
