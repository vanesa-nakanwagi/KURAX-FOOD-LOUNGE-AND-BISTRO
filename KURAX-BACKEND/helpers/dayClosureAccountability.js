export function summarizePostedCashbookTransactions(transactions = []) {
  const summary = {
    total_receipts: 0,
    total_payments: 0,
    by_account: [],
  };
  const accounts = new Map();

  for (const transaction of transactions) {
    const type = String(transaction.transaction_type || '').toLowerCase();
    if (type !== 'receipt' && type !== 'payment') continue;

    const amount = Number(transaction.amount) || 0;
    const key = transaction.cash_account_code || transaction.cash_account_name || 'other';
    if (!accounts.has(key)) {
      accounts.set(key, {
        cash_account_code: transaction.cash_account_code || null,
        cash_account_name: transaction.cash_account_name || transaction.cash_account_type || 'Cash account',
        cash_account_type: transaction.cash_account_type || '',
        receipts: 0,
        payments: 0,
      });
    }

    if (type === 'receipt') {
      summary.total_receipts += amount;
      accounts.get(key).receipts += amount;
    } else {
      summary.total_payments += amount;
      accounts.get(key).payments += amount;
    }
  }

  summary.by_account = [...accounts.values()];
  return summary;
}
