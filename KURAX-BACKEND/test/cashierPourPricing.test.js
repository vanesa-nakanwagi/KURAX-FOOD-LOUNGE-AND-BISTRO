import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCashierPourPrice,
  getCashierPourPriceKey,
  isManualPourItem,
  prepareCashierPourPricing,
} from '../helpers/cashierPourPricing.js';

test('configured shot and wine glass menu items are not sent for cashier repricing', () => {
  assert.equal(isManualPourItem({ serving_type: 'shot', serving_volume_ml: 50, price: 10000 }), false);
  assert.equal(isManualPourItem({ serving_type: 'wine_glass', serving_volume_ml: 150, price: 15000 }), false);
});

test('cashier price replaces the estimated pour price in the amount due', () => {
  const queue = { amount: 5000, is_item: true, item: { _orderId: 7, _orderItemIndex: 0, name: 'Wine' } };
  const sourceOrders = new Map([[7, [{
    name: 'Wine',
    quantity: 1,
    price: 5000,
    originalUnitPrice: 5000,
    drink_serving: { volume_ml: 50, unit_selling_price: 5000 },
    serving_volume_ml: 50,
    bottle_volume_ml: 1500,
  }]]]);

  const pricing = prepareCashierPourPricing({
    queue,
    sourceOrders,
    priceEntries: [{ order_id: 7, item_index: 0, unit_price: 7000 }],
    cashier: { id: 12, name: 'Cashier A' },
  });

  assert.equal(pricing.amount, 7000);
  const updated = applyCashierPourPrice(sourceOrders.get(7)[0], pricing.overrides.get(
    getCashierPourPriceKey(7, 0)
  ));
  assert.equal(updated.price, 7000);
  assert.equal(updated.drink_serving.unit_selling_price, 7000);
  assert.equal(updated.cashierPriceSetBy, 'Cashier A');
});

test('cashier price sets the charge when a measured pour has no system price', () => {
  const queue = { amount: 0, is_item: true, item: { _orderId: 7, _orderItemIndex: 0, name: 'Wine' } };
  const sourceOrders = new Map([[7, [{
    name: 'Wine',
    quantity: 1,
    price: 0,
    line_total: 0,
    payableAmount: 0,
    serving_volume_ml: 50,
    bottle_volume_ml: 1500,
    drink_serving: { volume_ml: 50, unit_selling_price: 0 },
  }]]]);

  const pricing = prepareCashierPourPricing({
    queue,
    sourceOrders,
    priceEntries: [{ order_id: 7, item_index: 0, unit_price: 7000 }],
    cashier: { id: 12, name: 'Cashier A' },
  });

  assert.equal(pricing.targets[0].dueCents, 0);
  assert.equal(pricing.amount, 7000);
  const updated = applyCashierPourPrice(sourceOrders.get(7)[0], pricing.overrides.get(
    getCashierPourPriceKey(7, 0)
  ));
  assert.equal(updated.price, 7000);
  assert.equal(updated.cashierPricePending, false);
});

test('cashier pricing preserves regular item prices and handles several pour rows', () => {
  const queue = { amount: 15000, order_ids: [7], is_item: false };
  const sourceOrders = new Map([[7, [
    { name: 'Food', quantity: 1, price: 10000 },
    { name: 'Wine', quantity: 1, price: 5000, serving_volume_ml: 50, drink_serving: { volume_ml: 50 } },
  ]]]);

  const pricing = prepareCashierPourPricing({
    queue,
    sourceOrders,
    priceEntries: [{ order_id: 7, item_index: 1, unit_price: 8000 }],
    cashier: { id: 12, name: 'Cashier A' },
  });

  assert.equal(pricing.amount, 18000);
  assert.equal(pricing.targets.length, 1);
});

test('cashier pricing rejects missing, duplicate, and non-pour price entries', () => {
  const queue = { amount: 5000, order_ids: [7], is_item: false };
  const sourceOrders = new Map([[7, [{
    name: 'Wine',
    quantity: 1,
    price: 5000,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50 },
  }]]]);

  assert.throws(() => prepareCashierPourPricing({
    queue, sourceOrders, priceEntries: [], cashier: { id: 1 },
  }), /price for every measured pour/);
  assert.throws(() => prepareCashierPourPricing({
    queue,
    sourceOrders,
    priceEntries: [
      { order_id: 7, item_index: 0, unit_price: 6000 },
      { order_id: 7, item_index: 0, unit_price: 7000 },
    ],
    cashier: { id: 1 },
  }), /more than once/);
});

test('unit-level cashier price overrides are reflected by unit payable calculations', async () => {
  const { getOrderItemUnitPayableAmount } = await import('../helpers/complimentaryItems.js');
  const item = {
    quantity: 2,
    price: 5000,
    unitStates: [
      { cashierPricePerPour: 8000 },
      {},
    ],
  };

  assert.equal(getOrderItemUnitPayableAmount(item, 0), 8000);
  assert.equal(getOrderItemUnitPayableAmount(item, 1), 5000);
});

test('unit-priced measured pours remain unpriced until each unit has cashier input', async () => {
  const {
    getOrderItemOriginalAmount,
    getOrderItemPayableAmount,
    getOrderItemUnitPayableAmount,
  } = await import('../helpers/complimentaryItems.js');
  const item = {
    quantity: 2,
    price: 0,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 0 },
    unitStates: [{ cashierPricePerPour: 8000 }, {}],
  };

  assert.equal(getOrderItemOriginalAmount(item), 8000);
  assert.equal(getOrderItemPayableAmount(item), 8000);
  assert.equal(getOrderItemUnitPayableAmount(item, 0), 8000);
  assert.equal(getOrderItemUnitPayableAmount(item, 1), 0);
});
