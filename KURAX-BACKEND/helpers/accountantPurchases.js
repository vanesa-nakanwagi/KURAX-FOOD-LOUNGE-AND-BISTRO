import { createHash } from 'node:crypto';

const MONEY_LIMIT_CENTS = 999999999999;

export const ACCOUNTANT_PURCHASE_PAYMENT_METHODS = [
  { payment_method: 'Cash', cash_account_code: '1001' },
  { payment_method: 'MTN Mobile Money', cash_account_code: '1006' },
  { payment_method: 'Airtel Money', cash_account_code: '1007' },
  { payment_method: 'Bank Transfer', cash_account_code: '1002' },
  { payment_method: 'Card', cash_account_code: '1002' },
];

function requiredText(value, label, maxLength) {
  const text = String(value || '').trim();
  if (!text || text.length > maxLength) {
    throw Object.assign(new Error(`${label} is required and must be ${maxLength} characters or fewer.`), { statusCode: 400 });
  }
  return text;
}

function optionalText(value, label, maxLength) {
  const text = String(value || '').trim();
  if (text.length > maxLength) {
    throw Object.assign(new Error(`${label} must be ${maxLength} characters or fewer.`), { statusCode: 400 });
  }
  return text || null;
}

function amountInCents(value, label) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MONEY_LIMIT_CENTS / 100) {
    throw Object.assign(new Error(`Enter a valid ${label}.`), { statusCode: 400 });
  }
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 0.00001) {
    throw Object.assign(new Error(`${label} cannot have more than two decimal places.`), { statusCode: 400 });
  }
  return cents;
}

export function normalizeAccountantPurchaseInput(input = {}) {
  const purchaseDate = String(input.transaction_date || input.purchase_date || '').trim();
  const parsedDate = new Date(`${purchaseDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)
    || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== purchaseDate) {
    throw Object.assign(new Error('Enter a valid purchase date.'), { statusCode: 400 });
  }

  const requestKey = requiredText(input.request_id, 'Purchase request ID', 100);
  if (!/^[\w-]{8,100}$/.test(requestKey)) {
    throw Object.assign(new Error('A valid purchase request ID is required.'), { statusCode: 400 });
  }

  const totalCents = amountInCents(input.total_amount, 'purchase total');
  if (input.payments !== undefined && !Array.isArray(input.payments)) {
    throw Object.assign(new Error('Initial payments must be provided as a list.'), { statusCode: 400 });
  }
  const rawPayments = Array.isArray(input.payments) ? input.payments : [];
  if (rawPayments.length > 20) {
    throw Object.assign(new Error('A purchase can contain at most 20 initial payments.'), { statusCode: 400 });
  }

  const payments = rawPayments.map((payment) => {
    const method = ACCOUNTANT_PURCHASE_PAYMENT_METHODS.find(
      (option) => option.payment_method === String(payment?.payment_method || '').trim()
    );
    if (!method) {
      throw Object.assign(new Error('Choose a supported payment method for each initial payment.'), { statusCode: 400 });
    }
    return {
      payment_method: method.payment_method,
      cash_account_code: method.cash_account_code,
      amount_cents: amountInCents(payment?.amount, 'payment amount'),
      external_reference: optionalText(payment?.external_reference, 'Payment reference', 100),
    };
  });
  const paidCents = payments.reduce((sum, payment) => sum + payment.amount_cents, 0);
  if (paidCents > totalCents) {
    throw Object.assign(new Error('Initial payments cannot exceed the purchase total.'), { statusCode: 400 });
  }

  const purchase = {
    request_key: requestKey,
    purchase_date: purchaseDate,
    transaction_date: purchaseDate,
    supplier: requiredText(input.supplier, 'Supplier', 200),
    description: requiredText(input.description, 'Purchase description', 500),
    accounting_category_code: requiredText(input.accounting_category_code, 'Purchase category', 20),
    total_amount_cents: totalCents,
    invoice_number: optionalText(input.invoice_number, 'Invoice number', 100),
    notes: optionalText(input.notes, 'Notes', 2000),
    payments,
    amount_paid_cents: paidCents,
    outstanding_cents: totalCents - paidCents,
    late_entry_reason: optionalText(input.late_entry_reason, 'Late-entry reason', 1000),
    late_entry_approved: input.late_entry_approved === true,
  };
  purchase.request_payload_hash = createHash('sha256')
    .update(JSON.stringify(purchase))
    .digest('hex');
  return purchase;
}

export function accountantPurchasePaymentStatus(totalAmount, amountPaid) {
  const totalCents = Math.round(Number(totalAmount || 0) * 100);
  const paidCents = Math.round(Number(amountPaid || 0) * 100);
  if (paidCents <= 0) return 'Unpaid';
  if (paidCents >= totalCents) return 'Paid';
  return 'Partially Paid';
}

export function buildAccountantPurchaseJournalLines(amount, categoryAccount, payableAccount) {
  return [
    { accountCode: categoryAccount.code, accountName: categoryAccount.name, debit: amount },
    { accountCode: payableAccount.code, accountName: payableAccount.name, credit: amount },
  ];
}
