const PAYMENT_METHODS = new Set([
  'CASH',
  'CARD',
  'MTN_MOBILE_MONEY',
  'AIRTEL_MONEY',
  'CREDIT',
]);
const MAX_PAYMENT_LINES = 4;

function normalizeMethod(method) {
  const normalized = String(method || '').trim().toUpperCase().replace(/[ -]+/g, '_');
  const aliases = {
    MTN: 'MTN_MOBILE_MONEY',
    AIRTEL: 'AIRTEL_MONEY',
    MOMO_MTN: 'MTN_MOBILE_MONEY',
    MOMO_AIRTEL: 'AIRTEL_MONEY',
  };
  return aliases[normalized] || normalized;
}

export function normalizeShishaPaymentLines(paymentLines, amountDue, { allowPartialSplit = false } = {}) {
  const dueCents = Math.round(Number(amountDue) * 100);
  if (!Number.isSafeInteger(dueCents) || dueCents <= 0) {
    throw new Error('The amount due must be a positive valid amount.');
  }
  if (!Array.isArray(paymentLines) || paymentLines.length === 0 || paymentLines.length > MAX_PAYMENT_LINES) {
    throw new Error('Enter between one and four Shisha payment methods.');
  }

  const usedMethods = new Set();
  const normalized = paymentLines.map((payment) => {
    const method = normalizeMethod(payment?.method || payment?.payment_method);
    if (!PAYMENT_METHODS.has(method)) {
      throw new Error('Select a supported Shisha payment method.');
    }
    if (usedMethods.has(method)) {
      throw new Error(`Use ${method.replaceAll('_', ' ')} only once in the payment split.`);
    }
    usedMethods.add(method);

    const amountCents = Math.round(Number(payment.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new Error('Each Shisha payment amount must be positive.');
    }

    const requiresLastFour = ['MTN_MOBILE_MONEY', 'AIRTEL_MONEY'].includes(method);
    const transactionId = requiresLastFour ? String(payment.transaction_id || '').trim() : '';
    if (requiresLastFour && !/^\d{4}$/.test(transactionId)) {
      throw new Error(`Enter the last 4 digits of the transaction ID for ${method.replaceAll('_', ' ')}.`);
    }

    return {
      method,
      amount: amountCents / 100,
      transaction_id: transactionId || null,
    };
  });

  const totalCents = normalized.reduce((total, payment) => (
    total + Math.round(payment.amount * 100)
  ), 0);
  const hasCredit = normalized.some((payment) => payment.method === 'CREDIT');
  if (totalCents > dueCents) {
    throw new Error('Payment amounts cannot exceed the outstanding balance.');
  }
  if (!allowPartialSplit && (normalized.length > 1 || hasCredit) && totalCents !== dueCents) {
    throw new Error(`Payment amounts must total UGX ${(dueCents / 100).toLocaleString()}.`);
  }

  return normalized;
}
