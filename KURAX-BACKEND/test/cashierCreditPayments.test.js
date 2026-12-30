import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProportionalPartialPayment } from '../helpers/cashierCreditPayments.js';
import { getOrderItemPaidAmount } from '../helpers/complimentaryItems.js';
import { applyApprovedCreditToItems } from '../helpers/approvedCreditItems.js';

test('allocates a partial bill payment proportionally and preserves the unpaid balance', () => {
  const sourceOrders = [{
    id: 1,
    items: [
      { name: 'Meal A', quantity: 1, price: 120000 },
      { name: 'Meal B', quantity: 1, price: 85000 },
    ],
  }];

  const result = applyProportionalPartialPayment(sourceOrders, 100000, {
    paymentMethod: 'Cash',
    paidAt: '2025-01-01T10:00:00.000Z',
  });
  const items = result.orders[0].items;

  assert.equal(result.appliedAmount, 100000);
  assert.equal(result.remainingAmount, 105000);
  assert.equal(getOrderItemPaidAmount(items[0]), 58536.59);
  assert.equal(getOrderItemPaidAmount(items[1]), 41463.41);
  assert.equal(items.reduce((total, item) => total + getOrderItemPaidAmount(item), 0), 100000);
  assert.equal(result.fiscalItems.reduce((total, item) => total + item.payableAmount, 0), 205000);
  assert.deepEqual(result.fiscalItems.map((item) => item.name), ['Meal A', 'Meal B']);
  assert.ok(items.every((item) => item.is_partially_paid === true && item._rowPaid !== true));

  const rejectedItems = items;
  assert.equal(
    rejectedItems.reduce((total, item) => total + getOrderItemPaidAmount(item), 0),
    100000
  );
  assert.equal(
    rejectedItems.reduce((total, item) => total + item.price - getOrderItemPaidAmount(item), 0),
    105000
  );
});

test('credit approval preserves the amount paid before approval', () => {
  const result = applyProportionalPartialPayment([{
    id: 1,
    items: [{ name: 'Meal', quantity: 1, price: 205000 }],
  }], 100000, { paymentMethod: 'Cash' });
  const approved = applyApprovedCreditToItems(result.orders[0].items, { markAllUnpaid: true });
  const item = approved.items[0];

  assert.equal(approved.changed, true);
  assert.equal(item.creditApproved, true);
  assert.equal(getOrderItemPaidAmount(item), 100000);
});
