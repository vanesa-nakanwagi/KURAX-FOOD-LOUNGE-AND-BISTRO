import test from 'node:test';
import assert from 'node:assert/strict';
import { getEfrisComboMappings, getEfrisMenuMappings } from '../helpers/efrisMenu.js';

test('EFRIS menu defaults generate stable codes and food/beverage categories', () => {
  const food = getEfrisMenuMappings({ id: 12, name: 'Chicken Caesar Salad', category: 'Fast Foods' }, {});
  const drink = getEfrisMenuMappings({ id: 13, name: 'Soda', category: 'Beverages', station: 'Barista' }, {});
  const cocktail = getEfrisMenuMappings({ id: 14, name: 'Mojito', category: 'Drinks & Cocktails' }, {});
  const wine = getEfrisMenuMappings({ id: 15, name: 'Four Cousins Sweet Red', category: 'Drinks & Cocktails' }, {});
  const champagne = getEfrisMenuMappings({ id: 16, name: 'Champagne', category: 'Drinks & Cocktails' }, {});
  const parentCategory = getEfrisMenuMappings({
    id: 17,
    name: 'Mojito',
    category: 'Drinks & Cocktails',
    efris_commodity_category_code: '50202300',
  }, {});

  assert.equal(food.efris_goods_code, 'KURAX-ITEM-12');
  assert.equal(food.efris_commodity_category_code, '90101501');
  assert.equal(food.efris_measure_unit, '101');
  assert.equal(food.efris_tax_category, '01');
  assert.equal(food.efris_tax_rate, 0.18);
  assert.equal(drink.efris_commodity_category_code, '50202306');
  assert.equal(cocktail.efris_commodity_category_code, '50202207');
  assert.equal(wine.efris_commodity_category_code, '50202203');
  assert.equal(champagne.efris_commodity_category_code, '50202205');
  assert.equal(parentCategory.efris_commodity_category_code, '50202207');
});

test('EFRIS menu defaults preserve configured mappings and normalize tax percentages', () => {
  const mappings = getEfrisMenuMappings({
    id: 14,
    category: 'Fast Foods',
    efris_goods_code: 'SALAD-014',
    efris_commodity_category_code: '90101501',
    efris_measure_unit: '101',
    efris_tax_category: '02',
    efris_tax_rate: 0,
  }, {
    EFRIS_DEFAULT_TAX_RATE: '18',
    EFRIS_DEFAULT_CATEGORY_CODE: '01',
  });

  assert.equal(mappings.efris_goods_code, 'SALAD-014');
  assert.equal(mappings.efris_tax_category, '02');
  assert.equal(mappings.efris_tax_rate, 0);
});

test('EFRIS menu defaults reject invalid configuration and malformed commodity codes', () => {
  assert.throws(() => getEfrisMenuMappings({ id: 15 }, { EFRIS_DEFAULT_TAX_RATE: 'not-a-rate' }), /EFRIS_DEFAULT_TAX_RATE/);
  assert.throws(() => getEfrisMenuMappings({
    id: 16,
    efris_commodity_category_code: '9010',
  }, {}), /8-digit EFRIS commodity category code/);
});

test('EFRIS combo mappings register each bundle as a stable hospitality good', () => {
  const mappings = getEfrisComboMappings({
    id: 21,
    name: 'Chicken Chips Combo',
    price: 45000,
  }, {});

  assert.equal(mappings.efris_goods_code, 'KURAX-COMBO-21');
  assert.equal(mappings.efris_commodity_category_code, '90101501');
  assert.equal(mappings.efris_measure_unit, '102');
  assert.equal(mappings.efris_goods_type_code, '102');
});

test('EFRIS combo mappings preserve a saved code and tax configuration', () => {
  const mappings = getEfrisComboMappings({
    id: 22,
    name: 'Kurax Special',
    efris_goods_code: 'SPECIAL-COMBO-22',
    efris_tax_category: '02',
    efris_tax_rate: 0,
  }, {});

  assert.equal(mappings.efris_goods_code, 'SPECIAL-COMBO-22');
  assert.equal(mappings.efris_tax_category, '02');
  assert.equal(mappings.efris_tax_rate, 0);
});
