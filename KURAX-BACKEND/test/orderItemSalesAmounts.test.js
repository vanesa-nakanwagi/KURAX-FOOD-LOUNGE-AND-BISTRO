import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderItemGrossAmountSql,
  orderItemGrossSalesAmountSql,
  orderItemDiscountAmountSql,
  orderItemNetSalesAmountSql,
  orderItemNetAmountSql,
  orderItemPayableAmountSql,
  orderItemCollectedAmountSql,
  orderItemSalesRecognizedSql,
  orderItemCashierAdjustedUnitPriceSql,
  orderItemUnitPriceSql,
  orderItemMenuDiscountAmountSql,
} from '../helpers/orderItemSalesAmounts.js';

test('gross sales SQL uses the original price snapshot before any discount', () => {
  const expression = orderItemGrossAmountSql('order_items.item');

  assert.match(expression, /order_items\.item->>'originalLineAmount'/);
  assert.match(expression, /order_items\.item->>'originalUnitPrice'/);
  assert.match(expression, /order_items\.item->>'price'/);
});

test('legacy special discounts restore the pre-discount gross amount when no price snapshot exists', () => {
  const gross = orderItemGrossAmountSql('order_items.item');
  const net = orderItemNetSalesAmountSql('order_items.item');

  assert.match(gross, /specialBillDiscountAmount/);
  assert.match(gross, /originalLineAmount/);
  assert.match(gross, /originalUnitPrice/);
  assert.match(net, /specialBillDiscountAmount/);
});

test('combo sales SQL uses the combo regular total and package price for bundle discount', () => {
  const gross = orderItemGrossAmountSql('order_items.item');
  const discounts = orderItemDiscountAmountSql('order_items.item');

  assert.match(gross, /FROM public\.combos combo/);
  assert.match(gross, /combo\.regular_total/);
  assert.match(discounts, /combo\.regular_total/);
  assert.match(discounts, /combo\.price/);
  assert.match(discounts, /order_items\.item->>'combo_id'/);
});

test('gross sales SQL includes fully complimentary items while net sales SQL excludes them', () => {
  const gross = orderItemGrossSalesAmountSql('order_items.item');
  const net = orderItemNetSalesAmountSql('order_items.item');

  assert.match(gross, /order_items\.item->>'originalLineAmount'/);
  assert.doesNotMatch(gross, /payment_method/);
  assert.match(net, /UPPER\(COALESCE\(order_items\.item->>'payment_method', ''\)\) = 'COMPLIMENTARY'/);
  assert.match(net, /order_items\.item->>'complimentaryWaivedAmount'/);
});

test('a complimentary payment label does not erase previously collected item value', () => {
  const net = orderItemNetSalesAmountSql('order_items.item');

  assert.match(net, /order_items\.item->>'paidAmount'/);
  assert.match(net, /order_items\.item->>'partial_amount_paid'/);
  assert.match(net, /order_items\.item->>'amount_paid'/);
  assert.match(net, /complimentary_unit\.value->>'paidAmount'/);
  assert.match(net, /AND NOT/);
});

test('serving prices take precedence over stale bottle amounts in gross and payable SQL', () => {
  const gross = orderItemGrossAmountSql('order_items.item');
  const payable = orderItemPayableAmountSql('order_items.item');

  assert.match(gross, /order_items\.item->'drink_serving'->>'unit_selling_price'/);
  assert.match(gross, /jsonb_typeof\(order_items\.item->'drink_serving'\)/);
  assert.match(payable, /LEAST\(/);
  assert.match(payable, /order_items\.item->'drink_serving'->>'unit_selling_price'/);
  assert.ok(
    gross.indexOf("order_items.item->'drink_serving'->>'unit_selling_price'")
      < gross.indexOf("order_items.item->>'originalLineAmount'")
  );
});

test('unit price SQL selects the serving price before the bottle price', () => {
  const expression = orderItemUnitPriceSql('ticket_items.item');

  assert.match(expression, /ticket_items\.item->'drink_serving'->>'unit_selling_price'/);
  assert.ok(
    expression.indexOf("ticket_items.item->'drink_serving'->>'unit_selling_price'")
      < expression.indexOf("ticket_items.item->>'price'")
  );
});

test('production unit-price SQL uses cashier pour overrides and falls back for other units', () => {
  const expression = orderItemCashierAdjustedUnitPriceSql('source_item.value');

  assert.match(expression, /AVG\(/);
  assert.match(expression, /source_item\.value->'unitStates'/);
  assert.match(expression, /cashierPricePerPour/);
  assert.match(expression, /source_item\.value->'drink_serving'->>'unit_selling_price'/);
});

test('unpriced measured pours stay at zero while configured prices remain eligible', () => {
  const expression = orderItemCashierAdjustedUnitPriceSql('source_item.value');

  assert.match(expression, /serving_volume_ml/);
  assert.match(expression, /serving_type/);
  assert.match(expression, /wine_glass/);
  assert.match(expression, /cashierPriceOverride/);
  assert.match(expression, /cashierPricePerPour/);
  assert.match(expression, /<= 0\s+THEN 0/);
  assert.match(expression, /NULLIF\(NULLIF\(source_item\.value->'drink_serving'->>'unit_selling_price', ''\)::numeric, 0\)/);
});

test('serving totals use cashier-set per-pour prices and exclude voided units', () => {
  const gross = orderItemGrossAmountSql('order_items.item');
  const payable = orderItemPayableAmountSql('order_items.item');
  const collected = orderItemCollectedAmountSql('order_items.item');

  assert.match(gross, /cashierPricePerPour/);
  assert.match(gross, /serving_volume_ml/);
  assert.match(gross, /serving_unit\.value->>'voidProcessed'/);
  assert.match(payable, /cashierPricePerPour/);
  assert.match(collected, /unit_state\.value->>'voidProcessed'/);
});

test('gross sales reconstructs legacy complimentary snapshots from payable amount plus waiver', () => {
  const expression = orderItemGrossAmountSql('order_items.item');

  assert.match(expression, /order_items\.item->>'complimentary', 'false'\) = 'true'/);
  assert.match(expression, /order_items\.item->>'payableAmount'/);
  assert.match(expression, /order_items\.item->>'complimentaryWaivedAmount'/);
});

test('payable sales SQL subtracts the waived amount without inflating collected sales', () => {
  const expression = orderItemPayableAmountSql();

  assert.match(expression, /item->>'payableAmount'/);
  assert.match(expression, /item->>'line_total'/);
  assert.match(expression, /item->>'complimentaryWaivedAmount'/);
  assert.match(expression, /GREATEST\(\s*0,/);
});

test('net sales SQL applies recorded and inferred combo discounts to the original item price', () => {
  const expression = orderItemNetAmountSql('order_items.item');

  assert.match(expression, /order_items\.item->>'originalLineAmount'/);
  assert.match(expression, /order_items\.item->>'menuDiscountAmount'/);
  assert.match(expression, /order_items\.item->>'specialBillDiscountAmount'/);
  assert.match(expression, /order_items\.item->>'complimentaryWaivedAmount'/);
  assert.match(expression, /order_items\.item->>'payableAmount'/);
  assert.match(expression, /FROM public\.combos combo/);
  assert.doesNotMatch(expression, /line_total/);
});

test('menu and special-bill discounts are separated and special bill is deducted once', () => {
  const menuDiscount = orderItemMenuDiscountAmountSql('order_items.item');
  const totalDiscount = orderItemDiscountAmountSql('order_items.item');

  assert.match(menuDiscount, /menuDiscountAmount/);
  assert.match(menuDiscount, /combo\.regular_total/);
  assert.doesNotMatch(menuDiscount, /specialBillDiscountAmount/);
  assert.equal((totalDiscount.match(/specialBillDiscountAmount/g) || []).length, 1);
});

test('sales recognition requires confirmed payment or approved credit, including paid units', () => {
  const expression = orderItemSalesRecognizedSql('order_items.item');

  assert.match(expression, /order_items\.item->>'payment_confirmed'/);
  assert.match(expression, /order_items\.item->>'_rowPaid'/);
  assert.match(expression, /order_items\.item->>'creditApproved'/);
  assert.match(expression, /recognized_unit\.value->>'paid'/);
});

test('collected amount is capped at payable value and supports partial and unit payments', () => {
  const expression = orderItemCollectedAmountSql('order_items.item');

  assert.match(expression, /^LEAST\(/);
  assert.match(expression, /order_items\.item->>'paidAmount'/);
  assert.match(expression, /order_items\.item->>'partial_amount_paid'/);
  assert.match(expression, /unit_state\.value/);
});

test('credit repayment fields do not increase original-sale collections', () => {
  const expression = orderItemCollectedAmountSql('order_items.item');

  assert.match(expression, /creditInitialPaidAmount/);
  assert.match(expression, /creditStatus/);
  assert.match(expression, /creditAmountPaid/);
  assert.match(expression, /creditBalance/);
  assert.match(expression, /creditApproved/);
  assert.match(expression, /GREATEST\(\s*0,\s*.*creditAmountPaid/s);
});
