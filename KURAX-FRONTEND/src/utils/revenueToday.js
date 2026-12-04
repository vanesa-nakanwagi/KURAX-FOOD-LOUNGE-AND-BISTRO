export function getRevenueTodayAmount(row = {}) {
  const method = String(row.method || '').trim().toLowerCase();
  if (method === 'credit') {
    let payments = row.payment_details;
    if (typeof payments === 'string') {
      try {
        payments = JSON.parse(payments);
      } catch {
        return 0;
      }
    }
    if (!Array.isArray(payments)) return 0;
    return payments.reduce((total, payment) => {
      if (String(payment?.method || '').trim().toLowerCase() === 'credit') return total;
      const amount = Number(payment?.amount);
      return Number.isFinite(amount) && amount > 0 ? total + amount : total;
    }, 0);
  }

  if (row.status !== 'Confirmed') return 0;
  const amount = Number(row.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}
