import test from 'node:test';
import assert from 'node:assert/strict';

import {
  allocateDepartmentCreditAmounts,
  excludeCreditPortions,
  subtractDepartmentCreditPortions,
  summarizeDepartmentCredits,
  updateCreditOrderItems,
} from '../helpers/departmentCreditSummary.js';

test('department credit allocation splits a table credit by credited item value', () => {
  const credit = { amount: 35000, amount_paid: 5000, status: 'PartiallySettled' };
  const kitchen = allocateDepartmentCreditAmounts(credit, 21000, 35000);
  const bar = allocateDepartmentCreditAmounts(credit, 14000, 35000);

  assert.equal(kitchen.amount, 21000);
  assert.equal(kitchen.amount_paid, 3000);
  assert.equal(bar.amount, 14000);
  assert.equal(bar.amount_paid, 2000);
  assert.equal(kitchen.amount + bar.amount, credit.amount);
  assert.equal(kitchen.amount_paid + bar.amount_paid, credit.amount_paid);
});

test('department credit sales remain whole UGX after proportional adjustments', () => {
  const adjusted = excludeCreditPortions({
    total_sales: 82195.122,
    total_order_value: 82195.122,
    payable_amount: 82195.122,
    outstanding_balance: 82195.122,
  }, 20000);

  assert.deepEqual(adjusted, {
    total_sales: 62195,
    total_order_value: 62195,
    payable_amount: 62195,
    outstanding_balance: 62195,
  });
});

test('department credit summary separates partial, settled, and outstanding balances', () => {
  const summary = summarizeDepartmentCredits([
    { amount: 100, amount_paid: 0 },
    { amount: 100, amount_paid: 40 },
    { amount: 50, amount_paid: 50 },
  ]);

  assert.deepEqual(summary, {
    partially_paid_credit_count: 1,
    partially_paid_credit_amount: 40,
    partially_paid_credit_balance: 60,
    settled_credit_count: 1,
    settled_credit_amount: 50,
    outstanding_credit_count: 2,
    outstanding_credit_balance: 160,
  });
});

test('a UGX 35000 credit with UGX 5000 paid reports the paid amount and remaining balance', () => {
  const summary = summarizeDepartmentCredits([
    { amount: 35000, amount_paid: 5000, status: 'PartiallySettled' },
  ]);

  assert.equal(summary.partially_paid_credit_count, 1);
  assert.equal(summary.partially_paid_credit_amount, 5000);
  assert.equal(summary.partially_paid_credit_balance, 30000);
  assert.equal(summary.outstanding_credit_balance, 30000);
});

test('department credit summary clamps overpayment and ignores non-positive credits', () => {
  const summary = summarizeDepartmentCredits([
    { amount: 20, amount_paid: 25 },
    { amount: 0, amount_paid: 0 },
    { amount: -10, amount_paid: 5 },
  ]);

  assert.equal(summary.settled_credit_count, 1);
  assert.equal(summary.settled_credit_amount, 20);
  assert.equal(summary.outstanding_credit_count, 0);
  assert.equal(summary.outstanding_credit_balance, 0);
});

test('department credit summary counts credits marked settled even if amount_paid is stale', () => {
  const summary = summarizeDepartmentCredits([
    { amount: 75, amount_paid: 0, paid: true },
    { amount: 125, amount_paid: 25, status: 'FullySettled' },
    { amount: 100, amount_paid: 30, status: 'PartiallySettled' },
  ]);

  assert.equal(summary.settled_credit_count, 2);
  assert.equal(summary.settled_credit_amount, 200);
  assert.equal(summary.partially_paid_credit_count, 1);
  assert.equal(summary.partially_paid_credit_amount, 30);
  assert.equal(summary.outstanding_credit_balance, 70);
});

test('department reports exclude the credit portion and keep non-credit collections', () => {
  const adjusted = excludeCreditPortions({
    total_sales: 205000,
    total_order_value: 205000,
    payable_amount: 205000,
    amount_collected: 100000,
    outstanding_balance: 105000,
  }, 105000);

  assert.deepEqual(adjusted, {
    total_sales: 100000,
    total_order_value: 100000,
    payable_amount: 100000,
    amount_collected: 100000,
    outstanding_balance: 0,
  });
});

test('department reports clamp credit exclusions without making totals negative', () => {
  const adjusted = excludeCreditPortions({
    total_sales: 80000,
    total_order_value: 80000,
    payable_amount: 80000,
    amount_collected: 0,
    outstanding_balance: 80000,
  }, 100000);

  assert.equal(adjusted.total_sales, 0);
  assert.equal(adjusted.payable_amount, 0);
  assert.equal(adjusted.outstanding_balance, 0);
  assert.equal(adjusted.amount_collected, 0);
});

test('department menu rows exclude credit by item while preserving other sales', () => {
  const rows = subtractDepartmentCreditPortions([
    { menu_item: 'Burger', sales: 205000 },
    { menu_item: 'Juice', sales: 20000 },
  ], 'sales', {
    labelKey: 'menu_item',
    amountByItem: { burger: 105000 },
  });

  assert.deepEqual(rows.map(row => row.sales), [100000, 20000]);
});

test('unallocated credit balances are distributed without making report rows negative', () => {
  const rows = subtractDepartmentCreditPortions([
    { staff_name: 'Waiter A', total_sales: 100000 },
    { staff_name: 'Waiter B', total_sales: 100000 },
  ], 'total_sales', { unallocatedAmount: 50000 });

  assert.deepEqual(rows.map(row => row.total_sales), [75000, 75000]);
});

test('unallocated credit deductions round to whole UGX and reconcile across rows', () => {
  const rows = subtractDepartmentCreditPortions([
    { staff_name: 'Waiter A', total_sales: 100.4 },
    { staff_name: 'Waiter B', total_sales: 100.4 },
  ], 'total_sales', { unallocatedAmount: 50.8 });

  assert.deepEqual(rows.map(row => row.total_sales), [74, 75]);
  assert.equal(rows.reduce((total, row) => total + row.total_sales, 0), 149);
});

test('partial credit settlement does not mark the item fully paid', () => {
  const [item] = updateCreditOrderItems([
    { name: 'Burger', price: 100, quantity: 2, creditRequested: true },
  ], { label: 'Burger', amountPaid: 75, fullySettled: false });

  assert.equal(item._rowPaid, false);
  assert.equal(item.is_partially_paid, true);
  assert.equal(item.partial_amount_paid, 75);
  assert.equal(item.remaining_balance, 125);
  assert.equal(item.creditRequested, true);
});

test('fully settled credit marks only the matching item paid', () => {
  const [settled, untouched] = updateCreditOrderItems([
    { name: 'Burger', price: 100, quantity: 1, creditRequested: true },
    { name: 'Juice', price: 20, quantity: 1, creditRequested: true },
  ], { label: 'Burger', amountPaid: 100, fullySettled: true });

  assert.equal(settled._rowPaid, true);
  assert.equal(settled.is_partially_paid, false);
  assert.equal(settled.remaining_balance, 0);
  assert.equal(settled.creditRequested, false);
  assert.equal(untouched._rowPaid, undefined);
});