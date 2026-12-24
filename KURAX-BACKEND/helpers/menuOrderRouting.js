export function getMenuOrderStation(category, station) {
  const normalizedCategory = String(category ?? '').trim().toLowerCase();
  if (normalizedCategory === 'pastry' || normalizedCategory === 'pastries') {
    return 'Kitchen';
  }

  return String(station ?? '').trim() || 'Kitchen';
}
