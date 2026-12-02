const PAYMENT_METHODS = new Set(['Cash', 'Card', 'Momo-MTN', 'Momo-Airtel']);
const MOMO_TRANSACTION_ID_LAST_FOUR = /^\d{4}$/;

export function isMomoTransactionIdLastFour(value) {
  return MOMO_TRANSACTION_ID_LAST_FOUR.test(String(value || '').trim());
}

export function normalizeCashierPaymentLines(paymentLines, amountDue) {
  const dueCents = Math.round(Number(amountDue) * 100);
  if (!Number.isSafeInteger(dueCents) || dueCents <= 0) {
    throw new Error('The amount due must be a positive valid amount.');
  }
  if (!Array.isArray(paymentLines) || paymentLines.length === 0 || paymentLines.length > PAYMENT_METHODS.size) {
    throw new Error('Select one or more valid payment methods.');
  }

  const usedMethods = new Set();
  const normalized = paymentLines.map((payment) => {
    const method = String(payment?.method || '').trim();
    if (method === 'Credit') {
      throw new Error('Credit must be sent for manager approval and cannot be part of a payment split.');
    }
    if (!PAYMENT_METHODS.has(method)) {
      throw new Error('Select a supported payment method.');
    }
    if (usedMethods.has(method)) {
      throw new Error(`Use ${method} only once in the payment split.`);
    }
    usedMethods.add(method);

    const amountCents = Math.round(Number(payment.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new Error('Each payment amount must be a positive valid amount.');
    }

    const transactionId = String(payment.transaction_id || '').trim();
    if (method.startsWith('Momo-') && !isMomoTransactionIdLastFour(transactionId)) {
      throw new Error(`Enter the last 4 digits of the transaction ID for ${method} payments.`);
    }

    return {
      method,
      amount: amountCents / 100,
      transaction_id: transactionId || null,
    };
  });

  const paidCents = normalized.reduce((total, payment) => total + Math.round(payment.amount * 100), 0);
  if (paidCents !== dueCents) {
    throw new Error(`Payment amounts must total UGX ${(dueCents / 100).toLocaleString()}.`);
  }

  return normalized;
}
