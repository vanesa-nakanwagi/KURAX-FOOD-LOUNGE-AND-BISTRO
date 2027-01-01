function normalizeTaxRate(value, label) {
  const parsed = Number(value);
  const rate = parsed > 1 ? parsed / 100 : parsed;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error(`${label} must be a percentage from 0 to 100.`);
  }
  return rate;
}

function isDrink(menu) {
  const category = String(menu.category || '').trim().toLowerCase();
  const station = String(menu.station || '').trim().toLowerCase();
  const product = `${menu.name || ''} ${menu.description || ''}`.toLowerCase();
  return category.includes('drink')
    || ['bar', 'barman', 'barista'].includes(station)
    || /\bminute\s+maid\b/.test(product);
}

function isBaristaItem(menu) {
  const category = String(menu.category || '').trim().toLowerCase();
  const station = String(menu.station || '').trim().toLowerCase();
  return category === 'barista' || station === 'barista';
}

function isPrepackagedDrink(menu) {
  if (isBaristaItem(menu)) return false;
  const isPouredServing = Boolean(menu.shot_inventory_item_id || menu.wine_inventory_item_id)
    || Number(menu.shot_volume_ml) > 0
    || Number(menu.wine_glass_volume_ml) > 0;
  if (isPouredServing) return false;

  const name = String(menu.name || '').trim().toLowerCase();
  const description = String(menu.description || '').trim().toLowerCase();
  const product = `${name} ${description}`;
  if (/\bminute\s+maid\b/.test(product)) return true;
  if (!isDrink(menu)) return false;

  const bottleVolume = Number(menu.bottle_volume_ml);
  if (Number.isFinite(bottleVolume) && bottleVolume > 0) return true;
  if (/\b(?:bottled?|canned?|can|pack|carton)\b|\b\d+(?:\.\d+)?\s?(?:ml|cl|l)\b/.test(product)) {
    return true;
  }
  if (/\b(?:cocktail|mojito|margarita|martini|mai tai|daiquiri|sour|spritz|bloody mary|long island|sunrise|drop|old fashioned|cosmopolitan|russian|fresh|smoothie|juice|coffee|tea)\b/.test(product)) {
    return false;
  }
  return /\b(?:beer|lager|ale|stout|cider|champagne|wine|whisk(?:e)?y|vodka|rum|gin|tequila|brandy|spirit|liqueur)\b/.test(product);
}

function defaultCommodityCategory(menu, prepackagedDrink) {
  if (!prepackagedDrink) return '90101501';

  if (!isDrink(menu)) return '90101501';

  const name = String(menu.name || '').trim().toLowerCase();
  const category = String(menu.category || '').trim().toLowerCase();
  if (/champagne|sparkling wine/.test(name)) return '50202205';
  if (/wine|four cousins/.test(name) || category === 'wine') return '50202203';
  if (category === 'drinks & cocktails') return '50202207';
  if (/cocktail|mojito|margarita|martini|mai tai|daiquiri|aperol|sunrise|sider|russian/.test(name)) {
    return '50202207';
  }
  if (/whisk(e)y|vodka|rum|gin|tequila|brandy|spirit|liqueur/.test(name)) return '50202206';
  return '50202306';
}

export function getEfrisMenuMappings(menu, env = process.env) {
  const prepackagedDrink = isPrepackagedDrink(menu);
  const goodsTypeCode = prepackagedDrink ? '101' : '102';
  const savedGoodsCode = String(
    menu.efris_goods_code || menu.sku || menu.item_sku || menu.item_code || '',
  ).trim();
  const legacyAutoGoodsCode = menu.id ? `KURAX-ITEM-${menu.id}` : '';
  const hospitalityGoodsCode = menu.id ? `KURAX-HOSP-${menu.id}` : '';
  const savedCommodityCategoryCode = String(
    menu.efris_commodity_category_code || menu.efris_goods_category_id || '',
  ).trim();
  const alreadyHospitalityRecord = savedGoodsCode
    && String(menu.efris_goods_type_code || '') === '102'
    && savedCommodityCategoryCode === '90101501';
  const goodsCode = !prepackagedDrink
    ? (alreadyHospitalityRecord ? savedGoodsCode : hospitalityGoodsCode)
    : savedGoodsCode || legacyAutoGoodsCode;
  const configuredCommodityCategoryCode = String(
    menu.efris_commodity_category_code || menu.efris_goods_category_id || '',
  ).trim();
  const commodityCategoryCode = !prepackagedDrink
    ? '90101501'
    : configuredCommodityCategoryCode === '50202300'
      ? defaultCommodityCategory(menu, prepackagedDrink)
      : configuredCommodityCategoryCode || defaultCommodityCategory(menu, prepackagedDrink);
  const measureUnit = prepackagedDrink
    ? String(menu.efris_measure_unit || menu.efris_unit_of_measure || '101').trim()
    : '102';
  const taxCategory = String(
    menu.efris_tax_category
      || menu.efris_tax_category_code
      || env.EFRIS_DEFAULT_CATEGORY_CODE
      || '01',
  ).trim();
  const defaultTaxRate = env.EFRIS_DEFAULT_TAX_RATE ?? '0.18';
  const configuredTaxRate = menu.efris_tax_rate == null || String(menu.efris_tax_rate).trim() === ''
    ? defaultTaxRate
    : menu.efris_tax_rate;
  const taxRate = normalizeTaxRate(
    configuredTaxRate,
    configuredTaxRate === defaultTaxRate ? 'EFRIS_DEFAULT_TAX_RATE' : 'EFRIS tax rate',
  );

  if (!goodsCode || goodsCode.length > 50) {
    throw new Error(`Menu item "${menu.name || menu.id || ''}" needs a valid EFRIS goods code (1-50 characters).`);
  }
  if (!/^\d{8}$/.test(commodityCategoryCode)) {
    throw new Error(`Menu item "${menu.name || menu.id || ''}" needs an 8-digit EFRIS commodity category code.`);
  }
  if (!/^\d{3}$/.test(measureUnit)) {
    throw new Error(`Menu item "${menu.name || menu.id || ''}" needs a 3-digit EFRIS measure unit code.`);
  }
  if (!/^\d{2}$/.test(taxCategory)) {
    throw new Error(`Menu item "${menu.name || menu.id || ''}" needs a 2-digit EFRIS tax category code.`);
  }

  return {
    efris_goods_code: goodsCode,
    efris_commodity_category_code: commodityCategoryCode,
    efris_measure_unit: measureUnit,
    efris_tax_category: taxCategory,
    efris_tax_rate: taxRate,
    efris_goods_type_code: goodsTypeCode,
    efris_goods_category_id: commodityCategoryCode,
    efris_unit_of_measure: measureUnit,
    efris_tax_category_code: taxCategory,
  };
}

export function getEfrisComboMappings(combo, env = process.env) {
  const comboId = Number(combo.id);
  if (!Number.isInteger(comboId) || comboId <= 0) {
    throw new Error('Combo needs a valid ID before EFRIS goods sync.');
  }

  return getEfrisMenuMappings({
    ...combo,
    id: comboId,
    category: 'Combos',
    station: 'Kitchen',
    efris_goods_code: combo.efris_goods_code || `KURAX-COMBO-${comboId}`,
    efris_commodity_category_code: combo.efris_commodity_category_code || '90101501',
    efris_measure_unit: combo.efris_measure_unit || '102',
    efris_goods_type_code: '102',
  }, env);
}
