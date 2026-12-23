import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountantPurchasePaymentStatus,
  buildAccountantPurchaseJournalLines,
  normalizeAccountantPurchaseInput,
} from '../helpers/accountantPurchases.js';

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
