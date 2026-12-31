function amountOrFallback(value, fallback) {
  if (value !== null && value !== undefined && value !== '') {
    const amount = Number(value);
    if (Number.isFinite(amount)) return amount;
  }
  const fallbackAmount = Number(fallback);
  return Number.isFinite(fallbackAmount) ? fallbackAmount : 0;
}

function firstAvailableValue(source, keys) {
  return keys
    .map((key) => source?.[key])
    .find((value) => value !== null && value !== undefined && value !== '');
}

export function getExpectedClosingBalances(summary = {}, fallbacks = {}) {
  return {
    cash: amountOrFallback(
      firstAvailableValue(summary, ['cash_on_counter', 'cash_closing_balance']),
      fallbacks.cash
    ),
    card: amountOrFallback(
      firstAvailableValue(summary, [
        'bank_card_closing_balance',
        'bank_card_available_balance',
        'card_reconciliation_expected',
      ]),
      fallbacks.card
    ),
    mtn: amountOrFallback(
      firstAvailableValue(summary, ['mtn_closing_balance', 'mtn_available_balance', 'mtn_reconciliation_expected']),
      fallbacks.mtn
    ),
    airtel: amountOrFallback(
      firstAvailableValue(summary, ['airtel_closing_balance', 'airtel_available_balance', 'airtel_reconciliation_expected']),
      fallbacks.airtel
    ),
  };
}
