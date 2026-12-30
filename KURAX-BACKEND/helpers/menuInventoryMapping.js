export function resolveMenuInventoryMapping(values = {}) {
  const rawIds = [
    values.inventory_item_id,
    values.shot_inventory_item_id,
    values.wine_inventory_item_id,
  ].filter((value) => value !== null && value !== undefined && String(value).trim() !== '');
  const ids = rawIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    return { error: 'Select a valid inventory item.' };
  }
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length > 1) {
    return { error: 'The bottle, shot, and glass must use the same inventory item.' };
  }
  return { inventoryItemId: uniqueIds[0] ?? null };
}

export function resolveDirectInventoryItemId(item = {}) {
  const rawId = item.inventory_item_id ?? item.drink_serving?.inventory_item_id;
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function resolveBottleVolumeMl(value, inventoryItem = {}) {
  const text = String(value ?? '').trim();
  const configuredVolume = text === '' ? 0 : Number(text);
  if (text !== '' && (!Number.isFinite(configuredVolume) || configuredVolume <= 0)) {
    return { error: 'Bottle capacity must be a positive number of millilitres.' };
  }
  const inferredVolume = extractVolumeMl(inventoryItem.item_name || inventoryItem.name);
  return { bottleVolumeMl: configuredVolume || inferredVolume || null };
}
import { extractVolumeMl } from './menuInventoryMatch.js';

