import assert from 'node:assert/strict';
import test from 'node:test';
import { getRevenueTodayAmount } from './revenueToday.js';

test('counts only the paid tender from pending mixed-credit requests', () => {
  assert.equal(getRevenueTodayAmount({
    method: 'Credit',
    status: 'PendingManagerApproval',
    amount: 105000,
    payment_details: [
      { method: 'Cash', amount: 100000 },
      { method: 'Credit', amount: 105000 },
    ],
  }), 100000);
});

test('counts cash, card, and mobile tenders from approved or rejected mixed-credit requests', () => {
  const paymentDetails = [
    { method: 'Cash', amount: 50000 },
    { method: 'Card', amount: 25000 },
    { method: 'Momo-MTN', amount: 25000 },
    { method: 'Credit', amount: 105000 },
  ];

  assert.equal(getRevenueTodayAmount({
    method: 'Credit',
    status: 'Approved',
    payment_details: paymentDetails,
  }), 100000);
  assert.equal(getRevenueTodayAmount({
    method: 'Credit',
    status: 'Rejected',
    payment_details: JSON.stringify(paymentDetails),
  }), 100000);
});

test('does not count full-credit requests or rejected ordinary payments as revenue', () => {
  assert.equal(getRevenueTodayAmount({
    method: 'Credit',
    status: 'Approved',
    amount: 205000,
  }), 0);
  assert.equal(getRevenueTodayAmount({
    method: 'Cash',
    status: 'Rejected',
    amount: 100000,
  }), 0);
});

test('keeps existing confirmed cash and split-payment totals unchanged', () => {
  assert.equal(getRevenueTodayAmount({
    method: 'Cash',
    status: 'Confirmed',
    amount: 100000,
  }), 100000);
  assert.equal(getRevenueTodayAmount({
    method: 'Split',
    status: 'Confirmed',
    amount: 205000,
  }), 205000);
});
