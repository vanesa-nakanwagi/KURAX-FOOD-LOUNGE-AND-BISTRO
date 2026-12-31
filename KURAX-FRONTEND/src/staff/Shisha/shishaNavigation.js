const SHISHA_TAB_PATHS = new Set([
  'station',
  'production',
  'voids',
  'packages',
  'payments',
  'credit-ledger',
  'closed-orders',
  'view-tables',
  'team',
  'reports',
  'setup',
  'take-order',
  'my-orders',
  'performance-hub',
]);

export function getShishaBasePath(role) {
  const normalizedRole = String(role || '').toUpperCase();
  if (normalizedRole === 'SHISHA_WAITER') return '/shisha/waiter';
  if (normalizedRole === 'SHISHA_CHEF') return '/shisha/mixer';
  return '/shisha';
}

export function getShishaHomeUrl(role) {
  const normalizedRole = String(role || '').toUpperCase();
  const defaultTab = normalizedRole === 'SHISHA_WAITER'
    ? 'take-order'
    : normalizedRole === 'SHISHA_CHEF'
      ? 'production'
      : normalizedRole === 'SHISHA_HOD'
        ? 'station'
        : 'production';
  return getShishaTabUrl(role, defaultTab);
}

export function getShishaTabUrl(role, tab) {
  if (!SHISHA_TAB_PATHS.has(tab)) {
    throw new Error(`Unknown Shisha tab: ${tab}`);
  }
  return `${getShishaBasePath(role)}/${tab}`;
}

export function getShishaTabFromPath(pathname, role) {
  const basePath = getShishaBasePath(role);
  if (!pathname.startsWith(`${basePath}/`)) return null;
  return pathname.slice(basePath.length + 1).split('/').filter(Boolean)[0] || null;
}
