export function orderItemUnitPriceSql(item = 'item') {
  return `COALESCE(
    NULLIF(NULLIF(${item}->'drink_serving'->>'unit_selling_price', '')::numeric, 0),
    NULLIF(NULLIF(${item}->>'price', '')::numeric, 0),
    NULLIF(NULLIF(${item}->>'unit_price', '')::numeric, 0),
    NULLIF(NULLIF(${item}->>'originalUnitPrice', '')::numeric, 0),
    NULLIF(NULLIF(${item}->>'original_unit_price', '')::numeric, 0),
    NULLIF(NULLIF(${item}->>'originalLineAmount', '')::numeric, 0)
      / NULLIF(COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1), 0),
    0
  )`;
}

function hasMeasuredServingSql(item) {
  return `(LOWER(COALESCE(${item}->>'serving_type', '')) NOT IN ('shot', 'wine_glass')
    AND COALESCE(
    NULLIF(${item}->>'serving_volume_ml', '')::numeric,
    NULLIF(${item}->'drink_serving'->>'volume_ml', '')::numeric,
    0
  ) > 0)`;
}

export function orderItemCashierAdjustedUnitPriceSql(item = 'item') {
  const baseUnitPrice = orderItemUnitPriceSql(item);
  const isMeasuredServing = hasMeasuredServingSql(item);
  const lineUnitPrice = `CASE
    WHEN ${isMeasuredServing}
      AND COALESCE(${item}->>'cashierPriceOverride', 'false') <> 'true'
      AND COALESCE(${baseUnitPrice}, 0) <= 0
    THEN 0
    ELSE ${baseUnitPrice}
  END`;
  return `CASE
    WHEN jsonb_typeof(${item}->'unitStates') = 'array'
      AND jsonb_array_length(${item}->'unitStates') > 0
    THEN COALESCE((
      SELECT AVG(CASE
        WHEN ${isMeasuredServing}
        THEN COALESCE(
          NULLIF(NULLIF(priced_unit.value->>'cashierPricePerPour', '')::numeric, 0),
          ${baseUnitPrice},
          0
        )
        ELSE COALESCE(
          NULLIF(priced_unit.value->>'cashierPricePerPour', '')::numeric,
          ${baseUnitPrice}
        )
      END)
      FROM jsonb_array_elements(${item}->'unitStates') AS priced_unit(value)
    ), ${lineUnitPrice})
    ELSE ${lineUnitPrice}
  END`;
}

function comboCatalogIdSql(item) {
  return `(CASE
    WHEN COALESCE(${item}->>'combo_id', '') ~ '^[0-9]+$'
    THEN (${item}->>'combo_id')::int
    WHEN COALESCE(${item}->>'id', '') ~ '^[0-9]+$'
    THEN (${item}->>'id')::int
  END)`;
}

function comboOriginalAmountSql(item) {
  return `CASE
    WHEN LOWER(COALESCE(${item}->>'type', '')) = 'combo' OR ${item}->>'combo_id' IS NOT NULL
    THEN (
      SELECT (
        COALESCE(NULLIF(combo.regular_total, 0), combo.price)
          + GREATEST(0, ${orderItemUnitPriceSql(item)} - combo.price)
      ) * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1)
      FROM public.combos combo
      WHERE combo.id = ${comboCatalogIdSql(item)}
    )
  END`;
}

function comboDiscountAmountSql(item) {
  return `COALESCE((
    SELECT GREATEST(0, COALESCE(NULLIF(combo.regular_total, 0), combo.price) - combo.price)
      * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1)
    FROM public.combos combo
    WHERE combo.id = ${comboCatalogIdSql(item)}
  ), 0)`;
}

export function orderItemMenuDiscountAmountSql(item = 'item') {
  return `GREATEST(
    COALESCE(NULLIF(${item}->>'menuDiscountAmount', '')::numeric, 0),
    CASE WHEN NULLIF(${item}->>'originalLineAmount', '') IS NULL
      THEN ${comboDiscountAmountSql(item)}
      ELSE 0
    END
  )`;
}

function servingLineAmountSql(item) {
  const unitPrice = orderItemUnitPriceSql(item);
  const isMeasuredServing = hasMeasuredServingSql(item);
  const adjustedUnitPrice = orderItemCashierAdjustedUnitPriceSql(item);
  const unitStateTotal = `COALESCE((
    SELECT SUM(CASE
      WHEN COALESCE(serving_unit.value->>'voidProcessed', 'false') = 'true' THEN 0
      WHEN ${isMeasuredServing}
      THEN COALESCE(
        NULLIF(NULLIF(serving_unit.value->>'cashierPricePerPour', '')::numeric, 0),
        ${unitPrice},
        0
      )
      ELSE COALESCE(
        NULLIF(serving_unit.value->>'cashierPricePerPour', '')::numeric,
        ${unitPrice}
      )
    END)
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
      ELSE '[]'::jsonb
    END) AS serving_unit(value)
  ), 0)`;

  return `CASE
    WHEN jsonb_typeof(${item}->'unitStates') = 'array'
      AND jsonb_array_length(${item}->'unitStates') > 0
    THEN ${unitStateTotal}
    ELSE ${adjustedUnitPrice} * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1)
  END`;
}

function originalAmountSql(item) {
  const measuredBaseFallback = `CASE
    WHEN ${hasMeasuredServingSql(item)}
      AND COALESCE(${orderItemUnitPriceSql(item)}, 0) > 0
      AND COALESCE(NULLIF(${item}->>'originalLineAmount', '')::numeric, 0) <= 0
    THEN ${servingLineAmountSql(item)}
  END`;
  const originalAmount = `COALESCE(
    ${measuredBaseFallback},
    CASE WHEN jsonb_typeof(${item}->'drink_serving') = 'object'
      THEN ${servingLineAmountSql(item)}
    END,
    NULLIF(${item}->>'originalLineAmount', '')::numeric,
    COALESCE(
      NULLIF(${item}->>'originalUnitPrice', '')::numeric,
      NULLIF(${item}->>'original_unit_price', '')::numeric
    ) * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1),
    CASE
      WHEN COALESCE(${item}->>'complimentary', 'false') = 'true'
        AND NULLIF(${item}->>'payableAmount', '') IS NOT NULL
      THEN NULLIF(${item}->>'payableAmount', '')::numeric
        + COALESCE(NULLIF(${item}->>'complimentaryWaivedAmount', '')::numeric, 0)
    END,
    ${comboOriginalAmountSql(item)},
    COALESCE(
      NULLIF(${item}->>'price', '')::numeric,
      NULLIF(${item}->>'unit_price', '')::numeric,
      0
    ) * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1)
  )`;
  const legacySpecialDiscountAmount = `CASE
    WHEN COALESCE(NULLIF(${item}->>'specialBillDiscountAmount', '')::numeric, 0) > 0
      AND NULLIF(${item}->>'originalLineAmount', '') IS NULL
      AND NULLIF(${item}->>'originalUnitPrice', '') IS NULL
      AND NULLIF(${item}->>'original_unit_price', '') IS NULL
      AND LOWER(COALESCE(${item}->>'type', '')) <> 'combo'
      AND ${item}->>'combo_id' IS NULL
      AND COALESCE(jsonb_typeof(${item}->'drink_serving'), '') <> 'object'
      AND COALESCE(jsonb_array_length(CASE
        WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
        ELSE '[]'::jsonb
      END), 0) = 0
    THEN COALESCE(NULLIF(${item}->>'specialBillDiscountAmount', '')::numeric, 0)
    ELSE 0
  END`;
  return `(${originalAmount} + ${legacySpecialDiscountAmount})`;
}

function itemDiscountAmountSql(item) {
  return `${orderItemMenuDiscountAmountSql(item)}
    + COALESCE(NULLIF(${item}->>'specialBillDiscountAmount', '')::numeric, 0)`;
}

function storedLineAmountSql(item) {
  const measuredBaseFallback = `CASE
    WHEN ${hasMeasuredServingSql(item)}
      AND COALESCE(${orderItemUnitPriceSql(item)}, 0) > 0
      AND COALESCE(
        NULLIF(${item}->>'line_total', '')::numeric,
        NULLIF(${item}->>'lineTotal', '')::numeric,
        0
      ) <= 0
    THEN COALESCE(
      NULLIF(NULLIF(${item}->>'payableAmount', '')::numeric, 0),
      ${servingLineAmountSql(item)}
    )
  END`;
  return `COALESCE(
    ${measuredBaseFallback},
    CASE WHEN jsonb_typeof(${item}->'drink_serving') = 'object'
      THEN CASE
        WHEN EXISTS (
          SELECT 1
          FROM jsonb_array_elements(CASE
            WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
            ELSE '[]'::jsonb
          END) AS priced_unit(value)
          WHERE NULLIF(priced_unit.value->>'cashierPricePerPour', '') IS NOT NULL
        )
        THEN ${servingLineAmountSql(item)}
        ELSE LEAST(
          ${servingLineAmountSql(item)},
          COALESCE(
            NULLIF(${item}->>'line_total', '')::numeric,
            NULLIF(${item}->>'lineTotal', '')::numeric,
            ${servingLineAmountSql(item)}
          )
        )
      END
    END,
    NULLIF(${item}->>'line_total', '')::numeric,
    NULLIF(${item}->>'lineTotal', '')::numeric,
    COALESCE(
      NULLIF(${item}->>'price', '')::numeric,
      NULLIF(${item}->>'unit_price', '')::numeric
    ) * COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1)
  )`;
}

export function orderItemGrossAmountSql(item = 'item') {
  return originalAmountSql(item);
}

export function orderItemFullComplimentarySql(item = 'item') {
  const hasPriorPayment = `(
    GREATEST(
      COALESCE(NULLIF(${item}->>'paidAmount', '')::numeric, 0),
      COALESCE(NULLIF(${item}->>'partial_amount_paid', '')::numeric, 0),
      COALESCE(NULLIF(${item}->>'amount_paid', '')::numeric, 0)
    ) > 0
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
          ELSE '[]'::jsonb
        END
      ) AS complimentary_unit(value)
      WHERE COALESCE(NULLIF(complimentary_unit.value->>'paidAmount', '')::numeric, 0) > 0
    )
  )`;
  return `(
    (
      UPPER(COALESCE(${item}->>'payment_method', '')) = 'COMPLIMENTARY'
      OR (
        COALESCE(${item}->>'complimentary', 'false') = 'true'
        AND GREATEST(
          0,
          ${originalAmountSql(item)}
            - COALESCE(NULLIF(${item}->>'complimentaryWaivedAmount', '')::numeric, 0)
        ) <= 0
      )
    )
    AND NOT ${hasPriorPayment}
  )`;
}

export function orderItemGrossSalesAmountSql(item = 'item') {
  return originalAmountSql(item);
}

export function orderItemNetSalesAmountSql(item = 'item') {
  return `CASE
    WHEN ${orderItemFullComplimentarySql(item)} THEN 0
    ELSE ${orderItemNetAmountSql(item)}
  END`;
}

export function orderItemNetAmountSql(item = 'item') {
  return `GREATEST(
    0,
    ${originalAmountSql(item)}
      - ${itemDiscountAmountSql(item)}
      - COALESCE(NULLIF(${item}->>'complimentaryWaivedAmount', '')::numeric, 0)
  )`;
}

export function orderItemDiscountAmountSql(item = 'item') {
  return itemDiscountAmountSql(item);
}

export function orderItemPayableAmountSql(item = 'item') {
  return `CASE WHEN COALESCE(${item}->>'complimentary', 'false') = 'true'
    THEN LEAST(
      COALESCE(
        NULLIF(${item}->>'payableAmount', '')::numeric,
        GREATEST(
          0,
          ${originalAmountSql(item)} - COALESCE(NULLIF(${item}->>'complimentaryWaivedAmount', '')::numeric, 0)
        )
      ),
      GREATEST(
        0,
        ${originalAmountSql(item)} - COALESCE(NULLIF(${item}->>'complimentaryWaivedAmount', '')::numeric, 0)
      )
    )
    ELSE ${storedLineAmountSql(item)}
  END`;
}

export function orderItemSalesRecognizedSql(item = 'item') {
  return `(
    COALESCE(${item}->>'payment_confirmed', 'false') = 'true'
    OR COALESCE(${item}->>'_rowPaid', 'false') = 'true'
    OR COALESCE(NULLIF(${item}->>'paidAmount', '')::numeric, 0) > 0
    OR COALESCE(NULLIF(${item}->>'partial_amount_paid', '')::numeric, 0) > 0
    OR COALESCE(NULLIF(${item}->>'amount_paid', '')::numeric, 0) > 0
    OR COALESCE(${item}->>'creditApproved', 'false') = 'true'
    OR COALESCE(${item}->>'_approvedCreditSale', 'false') = 'true'
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
        ELSE '[]'::jsonb
      END) AS recognized_unit(value)
      WHERE (
        COALESCE(recognized_unit.value->>'paid', 'false') = 'true'
        OR COALESCE(recognized_unit.value->>'creditApproved', 'false') = 'true'
        OR COALESCE(NULLIF(recognized_unit.value->>'paidAmount', '')::numeric, 0) > 0
      )
        AND COALESCE(recognized_unit.value->>'voidProcessed', 'false') <> 'true'
    )
  )`;
}

export function orderItemCollectedAmountSql(item = 'item') {
  const payable = orderItemPayableAmountSql(item);
  const unitPayable = `${payable} / GREATEST(COALESCE(NULLIF(${item}->>'quantity', '')::numeric, 1), 1)`;
  const unitCreditPrincipal = `COALESCE(
    COALESCE(NULLIF(unit_state.value->>'creditAmountPaid', '')::numeric, 0)
      + COALESCE(NULLIF(unit_state.value->>'creditBalance', '')::numeric, 0),
    0
  )`;
  const unitInitialCreditPayment = `COALESCE(
    NULLIF(unit_state.value->>'creditInitialPaidAmount', '')::numeric,
    CASE
      WHEN COALESCE(unit_state.value->>'creditStatus', '') IN ('PartiallySettled', 'FullySettled')
        OR NULLIF(unit_state.value->>'creditAmountPaid', '') IS NOT NULL
      THEN GREATEST(0, ${unitPayable} - ${unitCreditPrincipal})
      ELSE NULLIF(unit_state.value->>'paidAmount', '')::numeric
    END,
    0
  )`;
  const unitCollected = `COALESCE((
    SELECT SUM(CASE
      WHEN COALESCE(unit_state.value->>'voidProcessed', 'false') = 'true' THEN 0
      WHEN COALESCE(unit_state.value->>'creditApproved', 'false') = 'true'
        OR COALESCE(unit_state.value->>'creditStatus', '') IN ('PartiallySettled', 'FullySettled')
        OR NULLIF(unit_state.value->>'creditInitialPaidAmount', '') IS NOT NULL
      THEN ${unitInitialCreditPayment}
      WHEN COALESCE(unit_state.value->>'paid', 'false') = 'true'
      THEN COALESCE(
        NULLIF(unit_state.value->>'paidAmount', '')::numeric,
        ${unitPayable}
      )
      ELSE COALESCE(NULLIF(unit_state.value->>'paidAmount', '')::numeric, 0)
    END)
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${item}->'unitStates'
      ELSE '[]'::jsonb
    END) AS unit_state(value)
  ), 0)`;
  const itemPaid = `CASE
    WHEN COALESCE(${item}->>'creditApproved', 'false') = 'true'
      OR COALESCE(${item}->>'creditStatus', '') IN ('PartiallySettled', 'FullySettled')
      OR NULLIF(${item}->>'creditInitialPaidAmount', '') IS NOT NULL
    THEN COALESCE(
      NULLIF(${item}->>'creditInitialPaidAmount', '')::numeric,
      CASE
        WHEN COALESCE(${item}->>'creditStatus', '') IN ('PartiallySettled', 'FullySettled')
          OR NULLIF(${item}->>'creditAmountPaid', '') IS NOT NULL
        THEN GREATEST(
          0,
          ${payable}
            - COALESCE(NULLIF(${item}->>'creditAmountPaid', '')::numeric, 0)
            - COALESCE(NULLIF(${item}->>'creditBalance', '')::numeric, 0)
        )
      END,
      NULLIF(${item}->>'paidAmount', '')::numeric,
      NULLIF(${item}->>'amount_paid', '')::numeric,
      0
    )
    ELSE COALESCE(
      NULLIF(${item}->>'paidAmount', '')::numeric,
      NULLIF(${item}->>'partial_amount_paid', '')::numeric,
      NULLIF(${item}->>'amount_paid', '')::numeric,
      CASE
        WHEN COALESCE(${item}->>'_rowPaid', 'false') = 'true'
          OR COALESCE(${item}->>'payment_confirmed', 'false') = 'true'
        THEN ${payable}
        ELSE 0
      END
    )
  END`;

  return `LEAST(${payable}, GREATEST(0, CASE
    WHEN jsonb_typeof(${item}->'unitStates') = 'array' THEN ${unitCollected}
    ELSE ${itemPaid}
  END))`;
}
