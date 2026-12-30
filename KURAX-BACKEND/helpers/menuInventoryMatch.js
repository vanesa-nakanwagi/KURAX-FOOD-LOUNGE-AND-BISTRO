export function extractVolumeMl(value) {
  const match = String(value || '').match(/(\d+(?:[.,]\d+)?)\s*(millilit(?:er|re)s?|ml|lit(?:er|re)s?|l)\b/i);
  if (!match) return 0;
  const amount = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * (/^(?:ml|millilit)/i.test(match[2]) ? 1 : 1000));
}

export function resolveMenuInventoryItemId(menu = {}) {
  const configuredIds = [
    menu.inventory_item_id,
    menu.shot_inventory_item_id,
    menu.wine_inventory_item_id,
  ]
    .filter((value) => value !== null && value !== undefined && String(value).trim() !== '')
    .map(Number);
  if (configuredIds.some((id) => !Number.isInteger(id) || id <= 0)) return { status: 'INVALID_MAPPING', id: null };
  const uniqueIds = [...new Set(configuredIds)];
  if (uniqueIds.length > 1) return { status: 'INVALID_MAPPING', id: null };
  return { status: uniqueIds.length ? 'MAPPED' : 'MISSING', id: uniqueIds[0] ?? null };
}

export function getMenuInventoryMatchFields(menu, inventoryItems) {
  const mapping = resolveMenuInventoryItemId(menu);
  if (mapping.status === 'INVALID_MAPPING') {
    return {
      linked_inventory_item_id: null,
      linked_inventory_item_name: null,
      linked_inventory_bottle_volume_ml: null,
      linked_inventory_unit: null,
      inventory_match_status: 'INVALID_MAPPING',
      inventory_match_count: 0,
      stock_available: false,
    };
  }
  if (!mapping.id) {
    return {
      linked_inventory_item_id: null,
      linked_inventory_item_name: null,
      linked_inventory_bottle_volume_ml: null,
      linked_inventory_unit: null,
      inventory_match_status: 'MISSING',
      inventory_match_count: 0,
      stock_available: false,
    };
  }
  const inventoryItem = (Array.isArray(inventoryItems) ? inventoryItems : []).find((item) => (
    Number(item.id) === mapping.id && (item.is_active === true || item.is_active === 'true')
  ));
  if (!inventoryItem) {
    return {
      linked_inventory_item_id: mapping.id,
      linked_inventory_item_name: null,
      linked_inventory_bottle_volume_ml: null,
      linked_inventory_unit: null,
      inventory_match_status: 'MISSING',
      inventory_match_count: 0,
      stock_available: false,
    };
  }
  const configuredVolume = Number(menu.bottle_volume_ml);
  const bottleVolumeMl = Number.isFinite(configuredVolume) && configuredVolume > 0
    ? configuredVolume
    : extractVolumeMl(inventoryItem.item_name);
  return {
    linked_inventory_item_id: mapping.id,
    linked_inventory_item_name: inventoryItem.item_name,
    linked_inventory_bottle_volume_ml: bottleVolumeMl || null,
    linked_inventory_unit: inventoryItem.unit || null,
    inventory_match_status: 'MATCHED',
    inventory_match_count: 1,
    stock_available: Number(inventoryItem.current_quantity) > 0,
  };
}
