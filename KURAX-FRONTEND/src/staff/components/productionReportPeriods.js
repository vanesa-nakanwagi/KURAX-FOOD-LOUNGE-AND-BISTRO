export function getProductionReportPeriodDates(period, from, to, businessDate) {
  const date = new Date(`${businessDate}T12:00:00Z`);

  if (period === 'yesterday') {
    date.setUTCDate(date.getUTCDate() - 1);
    const value = date.toISOString().slice(0, 10);
    return [value, value];
  }
  if (period === 'week') {
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return [date.toISOString().slice(0, 10), businessDate];
  }
  if (period === 'month') return [`${businessDate.slice(0, 7)}-01`, businessDate];
  if (period === 'custom') return [from, to];
  return [businessDate, businessDate];
}
