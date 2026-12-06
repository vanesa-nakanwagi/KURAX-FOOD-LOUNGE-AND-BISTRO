export function isMenuItemDiscounted(item) {
  const listPrice = Number(item.website_list_price ?? item.list_price ?? item.price);
  const currentPrice = Number(item.website_price ?? item.price);
  return Number.isFinite(listPrice) && Number.isFinite(currentPrice) && listPrice > currentPrice;
}

export function getNextMenuPromotionBoundaryDelay(items, now = Date.now()) {
  let nextBoundary = Infinity;

  for (const item of Array.isArray(items) ? items : []) {
    for (const boundary of [item.promotion_starts_at, item.promotion_ends_at]) {
      if (!boundary) continue;
      const timestamp = new Date(boundary).getTime();
      if (Number.isFinite(timestamp) && timestamp > now) {
        nextBoundary = Math.min(nextBoundary, timestamp);
      }
    }
  }

  return Number.isFinite(nextBoundary)
    ? Math.min(nextBoundary - now + 50, 2147483647)
    : null;
}
