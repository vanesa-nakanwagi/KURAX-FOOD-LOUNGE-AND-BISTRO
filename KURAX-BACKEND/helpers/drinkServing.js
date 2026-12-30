import { directStockQuantity } from './recipeConsumption.js';
import { normalizeInventoryUnit } from './inventoryUnits.js';

const SERVING_CONFIGURATIONS = {
  shot: {
    label: 'Shot',
    inventoryField: 'shot_inventory_item_id',
    volumeField: 'shot_volume_ml',
    priceField: 'shot_price',
  },
  wine_glass: {
    label: 'Wine glass',
    inventoryField: 'wine_inventory_item_id',
    volumeField: 'wine_glass_volume_ml',
    priceField: 'wine_glass_price',
  },
};

export function parseBottleVolumeMl(item = {}) {
  const text = String(item.item_name || item.name || '');
  const litreMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:l|lit(?:re|er)s?)\b/i);
  if (litreMatch) return Number(litreMatch[1]) * 1000;
  const mlMatch = text.match(/(\d+(?:\.\d+)?)\s*ml\b/i);
  return mlMatch ? Number(mlMatch[1]) : 0;
}

export function snapshotConfiguredDrinkServing(item, menu, inventoryItems = []) {
  const servingType = String(item?.serving_type || '').trim().toLowerCase();
  if (!servingType) {
    if (Number(item?.serving_volume_ml ?? item?.drink_serving?.volume_ml) > 0) {
      return { ...item, _invalidDrinkServing: 'Select a configured shot or wine glass from the menu.' };
    }
    return item;
  }
  const config = SERVING_CONFIGURATIONS[servingType];
  if (!config || !menu) {
    return { ...item, _invalidDrinkServing: 'This serving option is no longer available.' };
  }
  if (!['bar', 'barman'].includes(String(menu.station || '').trim().toLowerCase())) {
    return { ...item, _invalidDrinkServing: 'Serving configurations are only available for Bar menu items.' };
  }

  const configuredInventoryItemId = Number(menu[config.inventoryField]);
  const menuInventoryItemId = menu.inventory_item_id == null ? null : Number(menu.inventory_item_id);
  if (menuInventoryItemId !== null && menuInventoryItemId !== configuredInventoryItemId) {
    return { ...item, _invalidDrinkServing: "The serving option does not use the menu item's linked inventory product." };
  }
  const inventoryItemId = menuInventoryItemId ?? configuredInventoryItemId;
  const volumeMl = Number(menu[config.volumeField]);
  const price = Number(menu[config.priceField]);
  const menuName = String(menu.name || '').trim();
  const stock = inventoryItems.find((inventoryItem) => (
    Number(inventoryItem.id) === inventoryItemId && inventoryItem.is_active === true
  ));
  const stockStation = String(stock?.station || '').trim().toLowerCase();
  const stockCategory = String(stock?.category || '').trim().toLowerCase();
  if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0
    || !Number.isFinite(volumeMl) || volumeMl <= 0
    || !Number.isFinite(price) || price <= 0 || !stock
    || !['bar', 'barman'].includes(stockStation) && !['bar', 'barman'].includes(stockCategory)) {
    return { ...item, _invalidDrinkServing: 'This configured serving is missing an active bottle, volume, or selling price.' };
  }

  const quantity = Number(item.quantity || 1);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ...item, _invalidDrinkServing: 'Enter a valid serving quantity.' };
  }
  const bottleVolumeMl = Number(menu.bottle_volume_ml) || parseBottleVolumeMl(stock);
  if (bottleVolumeMl <= 0 || volumeMl > bottleVolumeMl) {
    return {
      ...item,
      _invalidDrinkServing: 'The configured serving volume cannot exceed the selected bottle size.',
    };
  }
  const servingItem = {
    ...item,
    id: Number(menu.id),
    menu_item_id: Number(menu.id),
    menu_name: menu.name,
    name: `${menuName} (${config.label})`,
    price,
    list_price: price,
    unit_price: price,
    originalUnitPrice: price,
    original_unit_price: price,
    originalLineAmount: price * quantity,
    line_total: price * quantity,
    lineTotal: price * quantity,
    payableAmount: price * quantity,
    menuDiscountAmount: 0,
    menuPromotionApplied: false,
    serving_type: servingType,
    serving_volume_ml: volumeMl,
    bottle_volume_ml: bottleVolumeMl,
    inventory_item_id: inventoryItemId,
    cashierPricePending: false,
  };
  let requiredQuantity;
  try {
    requiredQuantity = directStockQuantity(quantity, servingItem, stock);
  } catch (error) {
    return { ...item, _invalidDrinkServing: error.message };
  }
  if (Number(stock.current_quantity || 0) < requiredQuantity) {
    return {
      ...item,
      _invalidDrinkServing: `Insufficient stock of ${stock.item_name} for ${quantity} ${config.label.toLowerCase()}${quantity === 1 ? '' : 's'}.`,
      _insufficientServingStock: true,
    };
  }
  return servingItem;
}
