import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotConfiguredDrinkServing } from '../helpers/drinkServing.js';

const inventory = (currentQuantity) => [{
  id: 21,
  item_name: 'Selected Spirit 750ml',
  category: 'Bar',
  unit: 'ml',
  current_quantity: currentQuantity,
  is_active: true,
}];

const menu = {
  id: 4,
  name: 'House Spirit',
  station: 'Barman',
  shot_inventory_item_id: 21,
  shot_volume_ml: 50,
  shot_price: 10000,
  wine_inventory_item_id: 21,
  wine_glass_volume_ml: 150,
  wine_glass_price: 15000,
};

test('configured shots use their saved price and exact bottle volume', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:shot',
    menu_item_id: 4,
    serving_type: 'shot',
    quantity: 2,
  }, menu, inventory(1000));

  assert.equal(serving.price, 10000);
  assert.equal(serving.originalLineAmount, 20000);
  assert.equal(serving.inventory_item_id, 21);
  assert.equal(serving.serving_volume_ml, 50);
  assert.equal(serving.name, 'House Spirit (Shot)');
  assert.equal(serving._invalidDrinkServing, undefined);
});

test('configured wine glasses deduct their configured millilitres from the same bottle', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:wine_glass',
    menu_item_id: 4,
    serving_type: 'wine_glass',
    quantity: 2,
  }, menu, inventory(1000));

  assert.equal(serving.price, 15000);
  assert.equal(serving.inventory_item_id, 21);
  assert.equal(serving.serving_volume_ml, 150);
});

test('a configured serving cannot override the menu item inventory mapping', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:shot',
    menu_item_id: 4,
    serving_type: 'shot',
    quantity: 1,
  }, {
    ...menu,
    inventory_item_id: 22,
  }, inventory(1000));

  assert.match(serving._invalidDrinkServing, /does not use the menu item's linked inventory product/i);
});

test('bottle-based stock is converted from serving millilitres using the selected bottle size', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:shot',
    menu_item_id: 4,
    serving_type: 'shot',
    quantity: 2,
  }, menu, [{
    id: 21,
    item_name: 'Selected Spirit 750ml',
    category: 'Bar',
    unit: 'btl',
    current_quantity: 1,
    is_active: true,
  }]);

  assert.equal(serving._invalidDrinkServing, undefined);
  assert.equal(serving.bottle_volume_ml, 750);
});

test('configured serving volume cannot exceed the selected bottle size', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:shot',
    menu_item_id: 4,
    serving_type: 'shot',
    quantity: 1,
  }, {
    ...menu,
    shot_volume_ml: 751,
  }, [{
    id: 21,
    item_name: 'Selected Spirit 750ml',
    category: 'Bar',
    unit: 'btl',
    current_quantity: 2,
    is_active: true,
  }]);

  assert.match(serving._invalidDrinkServing, /cannot exceed the selected bottle size/i);
});

test('configured servings are rejected when their selected bottle has insufficient stock', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: '4:shot',
    menu_item_id: 4,
    serving_type: 'shot',
    quantity: 2,
  }, menu, inventory(99));

  assert.equal(serving._insufficientServingStock, true);
});

test('unconfigured client-selected measured pours are rejected', () => {
  const serving = snapshotConfiguredDrinkServing({
    id: 4,
    name: 'House Spirit',
    serving_volume_ml: 50,
  }, menu, inventory(1000));

  assert.match(serving._invalidDrinkServing, /configured shot or wine glass/i);
});
