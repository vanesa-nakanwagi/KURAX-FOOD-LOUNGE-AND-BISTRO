import test from 'node:test';
import assert from 'node:assert/strict';
import { expandMenuServingOptions, parseBottleVolumeMl } from './drinkServing.js';

test('configured shot and wine glass become separate sellable options at configured prices', () => {
  const [bottle, shot, wineGlass] = expandMenuServingOptions([{
    id: 7,
    name: 'Renamed House Spirit',
    inventory_item_id: 12,
    bottle_volume_ml: 1000,
    price: 60000,
    shot_inventory_item_id: 12,
    shot_volume_ml: 50,
    shot_price: 10000,
    wine_inventory_item_id: 12,
    wine_glass_volume_ml: 150,
    wine_glass_price: 15000,
  }]);

  assert.equal(bottle.id, 7);
  assert.equal(bottle.inventory_item_id, 12);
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
  assert.equal(new Set([bottle.inventory_item_id, shot.inventory_item_id, wineGlass.inventory_item_id]).size, 1);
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

test('bottle capacity is read from the menu configuration or inventory label', () => {
  assert.equal(parseBottleVolumeMl({ bottle_volume_ml: 1000, item_name: 'Triple Sec' }), 1000);
  assert.equal(parseBottleVolumeMl({ item_name: 'Triple Sec 750ml' }), 750);
});
