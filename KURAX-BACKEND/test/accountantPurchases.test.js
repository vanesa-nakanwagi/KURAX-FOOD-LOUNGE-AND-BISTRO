import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountantPurchasePaymentStatus,
  buildAccountantPurchaseJournalLines,
  normalizeAccountantPurchaseInput,
} from '../helpers/accountantPurchases.js';
import {
  normalizePurchaseLateEntry,
  normalizePurchaseTransactionDate,
} from '../helpers/purchasePosting.js';

function purchaseInput(overrides = {}) {
  return {
    request_id: 'purchase-request-0001',
    purchase_date: '2026-03-10',
    supplier: 'Sample Supplier',
    description: 'Kitchen supplies',
    accounting_category_code: '5009',
    total_amount: 100000,
    payments: [],
    ...overrides,
  };
}

test('normalizes split payments and computes a fully paid purchase', () => {
  const purchase = normalizeAccountantPurchaseInput(purchaseInput({
    payments: [
      { payment_method: 'Cash', amount: 30000 },
      { payment_method: 'MTN Mobile Money', amount: 20000 },
      { payment_method: 'Airtel Money', amount: 20000 },
      { payment_method: 'Bank Transfer', amount: 15000 },
      { payment_method: 'Card', amount: 15000 },
    ],
  }));

  assert.equal(purchase.amount_paid_cents, 10000000);
  assert.equal(purchase.outstanding_cents, 0);
  assert.deepEqual(purchase.payments.map((payment) => payment.cash_account_code), ['1001', '1006', '1007', '1002', '1002']);
  assert.equal(accountantPurchasePaymentStatus(100000, 100000), 'Paid');
});

test('allows an unpaid or partially paid purchase and calculates its balance', () => {
  const unpaid = normalizeAccountantPurchaseInput(purchaseInput());
  const partial = normalizeAccountantPurchaseInput(purchaseInput({
    request_id: 'purchase-request-0002',
    payments: [{ payment_method: 'Cash', amount: 40000 }],
  }));

  assert.equal(unpaid.outstanding_cents, 10000000);
  assert.equal(accountantPurchasePaymentStatus(100000, 0), 'Unpaid');
  assert.equal(partial.outstanding_cents, 6000000);
  assert.equal(accountantPurchasePaymentStatus(100000, 40000), 'Partially Paid');
});

test('rejects invalid payment methods, overpayment, and amounts with excess precision', () => {
  assert.throws(
    () => normalizeAccountantPurchaseInput(purchaseInput({
      payments: [{ payment_method: 'Cash', amount: 100001 }],
    })),
    /cannot exceed the purchase total/
  );
  assert.throws(
    () => normalizeAccountantPurchaseInput(purchaseInput({
      payments: [{ payment_method: 'Cheque', amount: 1 }],
    })),
    /supported payment method/
  );
  assert.throws(
    () => normalizeAccountantPurchaseInput(purchaseInput({ total_amount: 10.001 })),
    /two decimal places/
  );
  assert.throws(
    () => normalizeAccountantPurchaseInput(purchaseInput({ payments: {} })),
    /provided as a list/
  );
});

test('posts the original amount to the selected category and Accounts Payable 2001', () => {
  assert.deepEqual(
    buildAccountantPurchaseJournalLines(100000, { code: '5009', name: 'Other Operating Expenses' }, { code: '2001', name: 'Accounts Payable' }),
    [
      { accountCode: '5009', accountName: 'Other Operating Expenses', debit: 100000 },
      { accountCode: '2001', accountName: 'Accounts Payable', credit: 100000 },
    ]
  );
});

test('separates purchase transaction date from recording metadata', () => {
  const purchase = normalizeAccountantPurchaseInput(purchaseInput({
    transaction_date: '2026-12-30',
    purchase_date: undefined,
  }));

  assert.equal(normalizePurchaseTransactionDate(purchase.transaction_date), '2026-12-30');
  assert.equal(purchase.purchase_date, '2026-12-30');
  assert.ok(purchase.request_key);
});

test('marks open-day backdates as late entries and closed-day entries require approval', () => {
  const backdated = normalizePurchaseLateEntry({
    transactionDate: '2026-12-30',
    today: '2026-12-31',
    dayClosed: false,
    reason: 'Invoice received after close',
    actor: { id: 1, name: 'Accountant', role: 'ACCOUNTANT' },
  });
  assert.equal(backdated.late_entry, true);

  assert.throws(() => normalizePurchaseLateEntry({
    transactionDate: '2026-12-30',
    today: '2026-12-31',
    dayClosed: true,
    reason: '',
    actor: { id: 1, name: 'Accountant', role: 'ACCOUNTANT' },
  }), /reason is required/);

  assert.throws(() => normalizePurchaseLateEntry({
    transactionDate: '2026-12-30',
    today: '2026-12-31',
    dayClosed: true,
    reason: 'Correcting missed invoice',
    actor: { id: 2, name: 'Manager', role: 'MANAGER' },
    approved: false,
  }), /approval is required/);

  const approved = normalizePurchaseLateEntry({
    transactionDate: '2026-12-30',
    today: '2026-12-31',
    dayClosed: true,
    reason: 'Correcting missed invoice',
    actor: { id: 2, name: 'Manager', role: 'MANAGER' },
    approved: true,
  });
  assert.equal(approved.late_entry, true);
  assert.equal(approved.approved_by_staff_id, 2);
});

test('credit purchase has no initial payment debit while paid methods retain account codes', () => {
  const credit = normalizeAccountantPurchaseInput(purchaseInput({
    payments: [],
  }));
  assert.equal(credit.amount_paid_cents, 0);
  assert.equal(credit.outstanding_cents, credit.total_amount_cents);

  const paid = normalizeAccountantPurchaseInput(purchaseInput({
    request_id: 'purchase-request-0003',
    payments: [
      { payment_method: 'Card', amount: 1000 },
      { payment_method: 'Airtel Money', amount: 1000 },
      { payment_method: 'MTN Mobile Money', amount: 1000 },
    ],
  }));
  assert.deepEqual(paid.payments.map((payment) => payment.cash_account_code), ['1002', '1007', '1006']);
});
