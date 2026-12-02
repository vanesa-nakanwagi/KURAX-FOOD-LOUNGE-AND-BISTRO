import test from 'node:test';
import assert from 'node:assert/strict';
import { expandMenuServingOptions } from './drinkServing.js';

test('configured shot and wine glass become separate sellable options at configured prices', () => {
  const [bottle, shot, wineGlass] = expandMenuServingOptions([{
    id: 7,
    name: 'House Spirit',
    price: 60000,
    shot_inventory_item_id: 12,
    shot_volume_ml: 50,
    shot_price: 10000,
    wine_inventory_item_id: 12,
    wine_glass_volume_ml: 150,
    wine_glass_price: 15000,
  }]);

  assert.equal(bottle.id, 7);
  assert.equal(shot.id, '7:shot');
  assert.equal(shot.menu_item_id, 7);
  assert.equal(shot.serving_type, 'shot');
  assert.equal(shot.inventory_item_id, 12);
  assert.equal(shot.serving_volume_ml, 50);
  assert.equal(shot.price, 10000);
  assert.equal(wineGlass.id, '7:wine_glass');
  assert.equal(wineGlass.serving_type, 'wine_glass');
  assert.equal(wineGlass.inventory_item_id, 12);
  assert.equal(wineGlass.serving_volume_ml, 150);
  assert.equal(wineGlass.price, 15000);
});

test('unconfigured or incomplete servings are not added as order options', () => {
  const options = expandMenuServingOptions([{
    id: 1,
    name: 'Unconfigured',
    price: 9000,
    shot_inventory_item_id: 3,
    shot_volume_ml: 50,
  }]);
  assert.equal(options.length, 1);
});
