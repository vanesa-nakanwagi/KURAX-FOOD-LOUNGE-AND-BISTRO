import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCashbookInventoryPurchaseNarration,
  buildDailyCashbookOpeningBalances,
  buildCashbookJournalLines,
  getCashbookActorCapabilities,
  isCashbookCashAccount,
  isCashbookCashOrBankAccount,
  normalizeCashbookDate,
  normalizeCashbookTransaction,
  validateCashbookCounterpart,
} from '../helpers/cashbook.js';

const receipt = {
  request_id: 'cashbook-test-request-001',
  transaction_date: '2026-11-15',
  transaction_type: 'Receipt',
  category: 'Customer Payment',
  description: 'Customer account settlement',
  cash_account_code: '1006',
  counterpart_account_code: '1101',
  payment_method: 'MTN Mobile Money',
  amount: '15000.25',
  external_reference: 'PAY-001',
};

test('cashbook transaction validation preserves valid mobile-money purchase payments', () => {
  assert.deepEqual(normalizeCashbookTransaction(receipt), {
    ...receipt,
    amount: 15000.25,
    external_reference: 'PAY-001',
  });
});

test('cashbook shows cash and bank accounts but excludes mobile-money and clearing accounts', () => {
  const account = (accountType) => ({
    category: 'Asset',
    account_type: accountType,
    is_active: true,
    is_postable: true,
  });

  assert.equal(isCashbookCashAccount(account('Cash')), true);
  assert.equal(isCashbookCashAccount(account('Mobile Money')), true);
  assert.equal(isCashbookCashOrBankAccount(account('Cash')), true);
  assert.equal(isCashbookCashOrBankAccount(account('Bank')), true);
  assert.equal(isCashbookCashOrBankAccount(account('Mobile Money')), false);
  assert.equal(isCashbookCashOrBankAccount(account('Clearing')), false);
});

test('cashbook daily opening balances carry forward the prior day closing balance', () => {
  const balances = [
    { code: '1001', account_type: 'Cash', opening_balance: 0 },
    { code: '1002', account_type: 'Bank', opening_balance: 0 },
  ];
  const movements = [
    { transaction_date: '2026-12-22', account_code: '1001', net_change: '10000' },
    { transaction_date: '2026-12-22', account_code: '1002', net_change: '15000' },
  ];

  assert.deepEqual(
    buildDailyCashbookOpeningBalances(balances, movements, '2026-12-22', '2026-12-23'),
    [
      { date: '2026-12-22', bank: 0, cash: 0 },
      { date: '2026-12-23', bank: 15000, cash: 10000 },
    ]
  );
});

test('cashbook inventory purchase narration includes the recorded item names', () => {
  assert.equal(
    buildCashbookInventoryPurchaseNarration({
      itemNames: 'Four Cousins 1.5L, Mineral Water',
      supplierName: 'KURAX PRIMARY SUPPLIER',
    }),
    'Inventory purchase from KURAX PRIMARY SUPPLIER: Four Cousins 1.5L, Mineral Water'
  );
  assert.equal(
    buildCashbookInventoryPurchaseNarration({ itemNames: 'Four Cousins 1.5L' }),
    'Inventory purchase: Four Cousins 1.5L'
  );
  assert.equal(buildCashbookInventoryPurchaseNarration({ itemNames: '' }), '');
});

test('cashbook supplier payments can identify a purchase receipt for invoice settlement', () => {
  const payment = normalizeCashbookTransaction({
    ...receipt,
    transaction_type: 'Payment',
    category: 'Supplier Payment',
    counterpart_account_code: '2001',
    amount: '20000',
    purchase_receipt_id: '20',
  });

  assert.equal(payment.purchase_receipt_id, 20);
  assert.throws(
    () => normalizeCashbookTransaction({ ...receipt, purchase_receipt_id: 20 }),
    { statusCode: 400, message: 'Choose a valid purchase receipt for a supplier payment.' }
  );
});

test('cashbook normalizes database Date values before journal posting', () => {
  assert.equal(normalizeCashbookDate(new Date('2026-11-15T00:00:00.000Z')), '2026-11-15');
  assert.equal(normalizeCashbookDate('2026-11-15'), '2026-11-15');
});

test('cashbook requires the payment method to match its ledger cash account', () => {
  assert.throws(
    () => normalizeCashbookTransaction({ ...receipt, cash_account_code: '1007', payment_method: 'Cash' }),
    { statusCode: 400, message: 'The payment method must match the selected cashbook account.' }
  );
});

test('cashbook receipts and payments produce balanced, correctly sided journals', () => {
  const cash = { code: '1001', name: 'Counter Cash' };
  const receivable = { code: '1101', name: 'Accounts Receivable' };
  const receiptLines = buildCashbookJournalLines({ ...receipt, amount: 1000 }, cash, receivable);
  const paymentLines = buildCashbookJournalLines({
    transaction_type: 'Payment',
    amount: 700,
  }, cash, { code: '5003', name: 'Utilities' });

  assert.deepEqual(
    receiptLines.map(({ accountCode, debit, credit }) => [accountCode, debit, credit]),
    [['1001', 1000, 0], ['1101', 0, 1000]]
  );
  assert.deepEqual(
    paymentLines.map(({ accountCode, debit, credit }) => [accountCode, debit, credit]),
    [['5003', 700, 0], ['1001', 0, 700]]
  );
  for (const lines of [receiptLines, paymentLines]) {
    assert.equal(lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0);
  }
});

test('cashbook category validation rejects cash accounts as counterpart ledgers', () => {
  assert.throws(
    () => validateCashbookCounterpart('Expense', 'Payment', {
      code: '1001',
      name: 'Counter Cash',
      category: 'Asset',
      account_type: 'Cash',
      is_active: true,
    }),
    /non-cash Chart of Accounts entry/
  );
  assert.throws(
    () => validateCashbookCounterpart('Utilities', 'Payment', {
      code: '5002',
      name: 'Salaries / Wages',
      category: 'Expense',
      account_type: 'Operating Expense',
      is_active: true,
    }),
    /does not match/
  );
});

test('only accountants can post new cashbook transactions; cashiers are read-only', () => {
  const accountant = getCashbookActorCapabilities({ id: 4, role: 'ACCOUNTANT' }, 4);
  const manager = getCashbookActorCapabilities({ id: 5, role: 'MANAGER' }, 4);
  const director = getCashbookActorCapabilities({ id: 4, role: 'DIRECTOR' }, 4);
  const cashier = getCashbookActorCapabilities({ id: 6, role: 'CASHIER' });

  assert.equal(accountant.can_create, true);
  assert.equal(accountant.can_post_cashbook, true);
  assert.equal(accountant.can_reverse, false);
  assert.equal(accountant.can_edit, true);
  assert.equal(manager.can_post_cashbook, false);
  assert.equal(manager.can_reverse, true);
  assert.equal(manager.can_edit, true);
  assert.equal(director.can_post_cashbook, false);
  assert.equal(director.can_reverse, true);
  assert.equal(director.can_edit, true);
  assert.equal(cashier.can_post_cashbook, false);
  assert.equal(cashier.can_create, false);
  assert.equal(cashier.can_edit, false);
  assert.equal(cashier.can_reverse, false);
  assert.equal(cashier.can_reconcile, false);
});
