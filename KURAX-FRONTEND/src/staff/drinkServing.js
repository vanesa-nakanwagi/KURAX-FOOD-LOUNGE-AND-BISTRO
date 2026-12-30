const SERVING_CONFIGURATIONS = [
  {
    type: 'shot',
    suffix: 'Shot',
    inventoryField: 'shot_inventory_item_id',
    volumeField: 'shot_volume_ml',
    priceField: 'shot_price',
  },
  {
    type: 'wine_glass',
    suffix: 'Wine Glass',
    inventoryField: 'wine_inventory_item_id',
    volumeField: 'wine_glass_volume_ml',
    priceField: 'wine_glass_price',
  },
];

export function parseBottleVolumeMl(item = {}) {
  const configuredVolume = Number(item.bottle_volume_ml);
  if (Number.isFinite(configuredVolume) && configuredVolume > 0) return configuredVolume;
  const text = String(item.item_name || item.name || '');
  const match = text.match(/(\d+(?:[.,]\d+)?)\s*(millilit(?:er|re)s?|ml|lit(?:er|re)s?|l)\b/i);
  if (!match) return 0;
  const amount = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * (/^(?:ml|millilit)/i.test(match[2]) ? 1 : 1000));
}

export function expandMenuServingOptions(items = []) {
  return items.flatMap((menu) => {
    if (!menu || typeof menu !== 'object') return [];
    const sharedInventoryItemId = menu.inventory_item_id
      ?? menu.shot_inventory_item_id
      ?? menu.wine_inventory_item_id
      ?? null;
    const options = [{
      ...menu,
      inventory_item_id: sharedInventoryItemId,
    }];
    SERVING_CONFIGURATIONS.forEach((config) => {
      const inventoryItemId = Number(sharedInventoryItemId ?? menu[config.inventoryField]);
      const volumeMl = Number(menu[config.volumeField]);
      const price = Number(menu[config.priceField]);
      if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0
        || !Number.isFinite(volumeMl) || volumeMl <= 0
        || !Number.isFinite(price) || price <= 0) return;
      options.push({
        ...menu,
        id: `${menu.id}:${config.type}`,
        menu_item_id: Number(menu.id),
        menu_name: menu.name,
        name: `${menu.name} (${config.suffix})`,
        list_price: price,
        price,
        promotion_active: false,
        serving_type: config.type,
        serving_volume_ml: volumeMl,
        inventory_item_id: inventoryItemId,
      });
    });
    return options;
  });
}
