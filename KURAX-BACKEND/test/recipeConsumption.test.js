import test from 'node:test';
import assert from 'node:assert/strict';

import {
  convertRecipeQuantity,
  consumeSoldOrderItems,
  directStockQuantity,
  getOrderItemInventoryDisposition,
  getPreparedVoidInventoryTreatment,
  getPreparedVoidQuantity,
  getUnpreparedQuantityRatio,
  isSoldOrderItem,
} from '../helpers/recipeConsumption.js';
import { resolveDirectInventoryItemId } from '../helpers/menuInventoryMapping.js';

test('recipe quantities convert within compatible mass and volume units', () => {
  assert.equal(convertRecipeQuantity(150, 'g', 'kg'), 0.15);
  assert.equal(convertRecipeQuantity(0.6, 'kg', 'g'), 600);
  assert.equal(convertRecipeQuantity(1.5, 'litre', 'ml'), 1500);
  assert.throws(() => convertRecipeQuantity(1, 'kg', 'ml'), /Incompatible recipe and inventory units/);
});

test('recipes can use item-configured packaging units without cross-dimension conversions', () => {
  const coffee = { unit: 'kg', purchase_unit: 'bag', purchase_conversion_factor: '25' };
  assert.equal(convertRecipeQuantity(18, 'g', 'kg', coffee), 0.018);
  assert.equal(convertRecipeQuantity(1, 'bag', 'kg', coffee), 25);
  assert.throws(() => convertRecipeQuantity(1, 'L', 'kg', coffee), /Incompatible recipe and inventory units/);
});

test('direct sale quantities use the configured stock unit unless an explicit sale unit is supplied', () => {
  assert.equal(directStockQuantity(2, { name: 'Four Cousins Sweet Red/White 1.5L' }, { unit: 'L' }), 2);
  assert.equal(directStockQuantity(2, { name: 'Bottled Water' }, { unit: 'btl' }), 2);
  assert.equal(directStockQuantity(2, { inventory_unit: 'ml' }, { unit: 'L' }), 0.002);
  assert.equal(directStockQuantity(2, { serving_volume_ml: 50, bottle_volume_ml: 1000 }, { unit: 'ml' }), 100);
  assert.equal(directStockQuantity(2, { serving_volume_ml: 100, bottle_volume_ml: 1000 }, { unit: 'L' }), 0.2);
  assert.equal(directStockQuantity(1, { serving_volume_ml: 1000, bottle_volume_ml: 1000 }, { unit: 'btl' }), 1);
  assert.equal(directStockQuantity(1, { serving_volume_ml: 100, bottle_volume_ml: 1500 }, { unit: 'btl' }), 100 / 1500);
  assert.throws(() => directStockQuantity(1, { serving_volume_ml: 50 }, { unit: 'btl' }), /cannot be converted/);
});

test('only paid or approved-credit non-voided items are consumable', () => {
  assert.equal(isSoldOrderItem({ _rowPaid: true, payment_method: 'Cash' }), true);
  assert.equal(isSoldOrderItem({ creditRequested: true, payment_method: 'Credit' }), false);
  assert.equal(isSoldOrderItem({ _approvedCreditSale: true, payment_method: 'Credit' }), true);
  assert.equal(isSoldOrderItem({ _rowPaid: true, status: 'VOIDED' }), false);
  assert.equal(isSoldOrderItem({ _rowPaid: false, payment_method: 'Cash' }), false);
});

test('a measured bar pour is deducted in its entered volume only after cashier payment', () => {
  const pouredItem = {
    station: 'bar',
    serving_volume_ml: 50,
    bottle_volume_ml: 1000,
    payment_method: 'Cash',
  };

  assert.equal(isSoldOrderItem({ ...pouredItem, _rowPaid: false }), false);
  assert.equal(directStockQuantity(1, pouredItem, { unit: 'ml' }), 50);
  assert.equal(directStockQuantity(1, pouredItem, { unit: 'L' }), 0.05);
  assert.equal(directStockQuantity(1, pouredItem, { unit: 'btl' }), 0.05);
  assert.equal(isSoldOrderItem({ ...pouredItem, _rowPaid: true }), true);
});

test('bottle, glass, and shot portions convert to the same linked bottle inventory ID', () => {
  const inventoryId = resolveDirectInventoryItemId({
    inventory_item_id: 21,
    name: 'Renamed Bottle (Shot)',
  });
  assert.equal(inventoryId, 21);
  assert.equal(directStockQuantity(1, {
    inventory_item_id: inventoryId,
    serving_volume_ml: 1000,
    bottle_volume_ml: 1000,
  }, { unit: 'btl' }), 1);
  assert.equal(directStockQuantity(1, {
    inventory_item_id: inventoryId,
    serving_volume_ml: 150,
    bottle_volume_ml: 1000,
  }, { unit: 'btl' }), 0.15);
  assert.equal(directStockQuantity(1, {
    inventory_item_id: inventoryId,
    serving_volume_ml: 25,
    bottle_volume_ml: 1000,
  }, { unit: 'btl' }), 0.025);
  assert.equal(directStockQuantity(2, {
    inventory_item_id: inventoryId,
    serving_volume_ml: 150,
    bottle_volume_ml: 1000,
  }, { unit: 'ml' }), 300);
  assert.equal(directStockQuantity(1, {
    inventory_item_id: inventoryId,
    serving_volume_ml: 150,
    bottle_volume_ml: 1000,
  }, { unit: 'L' }), 0.15);
});

test('direct sale mapping never falls back to matching the menu name', () => {
  assert.equal(resolveDirectInventoryItemId({ name: 'Triple Sec' }), null);
  assert.equal(resolveDirectInventoryItemId({ inventory_item_id: 'invalid', name: 'Triple Sec' }), null);
  assert.equal(resolveDirectInventoryItemId({ drink_serving: { inventory_item_id: '21' } }), 21);
});

test('reprocessing a paid direct sale does not deduct stock twice', async () => {
  let currentQuantity = 100;
  const consumptions = [];
  const queryable = {
    async query(sql, params = []) {
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT id FROM public.inventory_consumptions')) {
        return {
          rows: consumptions.some(row => row.orderId === params[0] && row.itemKey === params[1])
            ? [{ id: 1 }]
            : [],
        };
      }
      if (sql.includes('FROM public.inventory_items') && sql.includes('FOR UPDATE')) {
        return {
          rows: [{
            id: 21,
            item_name: 'Triple Sec',
            unit: 'ml',
            current_quantity: currentQuantity,
            unit_cost: 0,
            location_id: null,
            station: 'BAR',
          }],
        };
      }
      if (sql.includes('AS quantity')) {
        return { rows: [{ quantity: Number(params[0]).toFixed(3) }] };
      }
      if (sql.includes('AS is_short')) return { rows: [{ is_short: false, shortage: '0' }] };
      if (sql.includes('AS cost')) return { rows: [{ cost: '0' }] };
      if (sql.includes('UPDATE public.inventory_items')) {
        currentQuantity -= Number(params[0]);
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO public.inventory_consumptions')) {
        consumptions.push({ orderId: params[0], itemKey: params[1] });
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO public.inventory_transactions')) return { rows: [] };
      throw new Error(`Unexpected inventory query: ${sql}`);
    },
  };
  const items = [{
    name: 'Triple Sec (Shot)',
    station: 'BAR',
    quantity: 1,
    _rowPaid: true,
    serving_volume_ml: 25,
    bottle_volume_ml: 1000,
    inventory_item_id: 21,
  }];

  const first = await consumeSoldOrderItems({ orderId: 7, items, queryable });
  const second = await consumeSoldOrderItems({ orderId: 7, items, queryable });

  assert.equal(first[0].status, 'CONSUMED_COST_REVIEW');
  assert.equal(second[0].status, 'ALREADY_CONSUMED');
  assert.equal(currentQuantity, 75);
  assert.equal(consumptions.length, 1);
});

test('served complimentary items consume recipes, while unserved or voided items do not', () => {
  assert.equal(isSoldOrderItem({ complimentary: true, served: true }), true);
  assert.equal(isSoldOrderItem({ complimentary: true, served: false }), false);
  assert.equal(isSoldOrderItem({ complimentary: true, served: true, status: 'VOIDED' }), false);
});

test('served complimentary inventory items are eligible for stock consumption', () => {
  assert.equal(isSoldOrderItem({ complimentary: true, served: true, name: 'Four Cousins 1.5L' }), true);
});

test('prepared voids are recorded as waste only for prepared quantities', () => {
  assert.equal(getPreparedVoidQuantity({ quantity: 2, served: true }), 2);
  assert.equal(getPreparedVoidQuantity({ quantity: 2, readyForService: true }), 2);
  assert.equal(getPreparedVoidQuantity({ quantity: 2 }, 0.5), 0.5);
  assert.equal(getPreparedVoidQuantity({ quantity: 2 }, 3), 2);
  assert.equal(getPreparedVoidQuantity({ quantity: 2 }, 0), 0);
  assert.equal(getUnpreparedQuantityRatio(2, 0), 1);
  assert.equal(getUnpreparedQuantityRatio(2, 0.5), 0.75);
  assert.equal(getUnpreparedQuantityRatio(2, 2), 0);
  assert.equal(getOrderItemInventoryDisposition({
    status: 'VOIDED',
    voidProcessed: true,
    _approvedPreparedVoid: true,
    _wasteQuantity: 1,
  }), 'WASTE');
  assert.equal(getOrderItemInventoryDisposition({
    status: 'VOIDED',
    voidProcessed: true,
    _approvedPreparedVoid: false,
  }), 'SKIP');
});

test('prepared void approval can proceed without a recipe or usable inventory', () => {
  assert.equal(getPreparedVoidInventoryTreatment({ status: 'WASTED' }), 'WASTED');
  assert.equal(getPreparedVoidInventoryTreatment({ status: 'WASTED_COST_REVIEW' }), 'WASTED_COST_REVIEW');
  assert.equal(getPreparedVoidInventoryTreatment({ status: 'NO_ACTIVE_RECIPE' }), 'NO_RECIPE_NO_STOCK_DEDUCTION');
  assert.equal(getPreparedVoidInventoryTreatment({ status: 'MISSING_INVENTORY_ITEM' }), 'NO_STOCK_DEDUCTION');
  assert.equal(getPreparedVoidInventoryTreatment({ status: 'INSUFFICIENT_STOCK' }), 'NO_STOCK_DEDUCTION');
});