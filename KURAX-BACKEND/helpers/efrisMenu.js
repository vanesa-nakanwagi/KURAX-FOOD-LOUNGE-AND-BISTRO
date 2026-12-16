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
  return category.includes('drink') || ['bar', 'barman', 'barista'].includes(station);
}

function defaultCommodityCategory(menu) {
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
  const isBaristaService = String(menu.station || '').trim().toLowerCase() === 'barista';
  const goodsTypeCode = isBaristaService ? '102' : '101';
  const savedGoodsCode = String(
    menu.efris_goods_code || menu.sku || menu.item_sku || menu.item_code || '',
  ).trim();
  const legacyAutoGoodsCode = menu.id ? `KURAX-ITEM-${menu.id}` : '';
  const goodsCode = isBaristaService && (!savedGoodsCode || savedGoodsCode === legacyAutoGoodsCode)
    ? (menu.id ? `KURAX-SVC-${menu.id}` : '')
    : savedGoodsCode || legacyAutoGoodsCode;
  const configuredCommodityCategoryCode = String(
    menu.efris_commodity_category_code || menu.efris_goods_category_id || '',
  ).trim();
  const commodityCategoryCode = configuredCommodityCategoryCode === '50202300'
    ? defaultCommodityCategory(menu)
    : configuredCommodityCategoryCode || defaultCommodityCategory(menu);
  const measureUnit = isBaristaService
    ? '102'
    : String(menu.efris_measure_unit || menu.efris_unit_of_measure || '101').trim();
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
