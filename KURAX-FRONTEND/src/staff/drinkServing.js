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

export function expandMenuServingOptions(items = []) {
  return items.flatMap((menu) => {
    if (!menu || typeof menu !== 'object') return [];
    const options = [menu];
    SERVING_CONFIGURATIONS.forEach((config) => {
      const inventoryItemId = Number(menu[config.inventoryField]);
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
