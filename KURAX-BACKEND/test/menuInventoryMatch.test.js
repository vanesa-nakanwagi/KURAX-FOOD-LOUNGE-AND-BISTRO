import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractVolumeMl,
  getMenuInventoryMatchFields,
  resolveMenuInventoryItemId,
} from '../helpers/menuInventoryMatch.js';
import {
  resolveBottleVolumeMl,
  resolveMenuInventoryMapping,
} from '../helpers/menuInventoryMapping.js';

const inventoryItem = (id, item_name, current_quantity = 1, unit = 'btl') => ({
  id,
  item_name,
  current_quantity,
  unit,
  is_active: true,
});

test('bottle capacity parsing supports litre and millilitre labels', () => {
  assert.equal(extractVolumeMl('Triple Sec 1 Litre'), 1000);
  assert.equal(extractVolumeMl('Triple Sec 750ml'), 750);
  assert.equal(extractVolumeMl('Triple Sec 500 ml'), 500);
});

test('menu mapping uses the saved inventory ID regardless of display names', () => {
  const fields = getMenuInventoryMatchFields(
    { name: 'House Triple Sec Bottle', inventory_item_id: 21, bottle_volume_ml: 1000 },
    [inventoryItem(21, 'Triple Sec')],
  );

  assert.equal(fields.inventory_match_status, 'MATCHED');
  assert.equal(fields.linked_inventory_item_id, 21);
  assert.equal(fields.linked_inventory_item_name, 'Triple Sec');
  assert.equal(fields.linked_inventory_bottle_volume_ml, 1000);
});

test('renaming a menu or inventory item does not affect its ID mapping', () => {
  const menu = { name: 'Renamed House Bottle', inventory_item_id: 21 };
  const fields = getMenuInventoryMatchFields(menu, [inventoryItem(21, 'New Inventory Label 1.5L')]);

  assert.equal(fields.inventory_match_status, 'MATCHED');
  assert.equal(fields.linked_inventory_item_id, 21);
  assert.equal(fields.linked_inventory_bottle_volume_ml, 1500);
});

test('unmapped and invalid menu mappings are surfaced instead of guessed by name', () => {
  const inventory = [inventoryItem(21, 'House Bottle')];
  assert.equal(getMenuInventoryMatchFields({ name: 'House Bottle' }, inventory).inventory_match_status, 'MISSING');
  assert.equal(getMenuInventoryMatchFields({ inventory_item_id: 22 }, inventory).inventory_match_status, 'MISSING');
  assert.equal(resolveMenuInventoryItemId({
    inventory_item_id: 21,
    shot_inventory_item_id: 22,
  }).status, 'INVALID_MAPPING');
});

test('one inventory item can be shared by bottle, shot, and glass menu options', () => {
  assert.deepEqual(resolveMenuInventoryMapping({
    inventory_item_id: '21',
    shot_inventory_item_id: '21',
    wine_inventory_item_id: '21',
  }), { inventoryItemId: 21 });
});

test('different IDs or invalid values cannot be saved as one product mapping', () => {
  assert.match(resolveMenuInventoryMapping({
    inventory_item_id: '21',
    shot_inventory_item_id: '22',
  }).error, /same inventory item/i);
  assert.match(resolveMenuInventoryMapping({ inventory_item_id: 'nope' }).error, /valid inventory item/i);
});

test('bottle capacity can be entered explicitly or inherited from a legacy item label', () => {
  assert.deepEqual(resolveBottleVolumeMl('1000', inventoryItem(21, 'Triple Sec')), { bottleVolumeMl: 1000 });
  assert.deepEqual(resolveBottleVolumeMl('', inventoryItem(21, 'Triple Sec 750ml')), { bottleVolumeMl: 750 });
  assert.match(resolveBottleVolumeMl('0', inventoryItem(21, 'Triple Sec')).error, /positive number/i);
});
