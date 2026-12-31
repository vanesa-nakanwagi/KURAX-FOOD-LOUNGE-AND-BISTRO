import test from "node:test";
import assert from "node:assert/strict";
import { creditBalance, getTableSummary, itemTotal } from "./cashierTableSummary.js";

test("table item total remains available to the rendered card", () => {
  assert.equal(itemTotal({ price: 2500, quantity: 2 }), 5000);
});

test("tables with valid outstanding credit are classified as credit, not open", () => {
  const summary = getTableSummary({
    orders: [{
      status: "Open",
      items: [{
        price: 15000,
        quantity: 1,
        paidAmount: 10000,
        creditRequested: true,
        is_partially_paid: true,
        remaining_balance: 5000,
      }],
    }],
    credits: [{
      status: "PartiallySettled",
      amount: 5000,
      amount_paid: 2000,
      balance: 3000,
    }],
  });

  assert.equal(summary.isOpen, false);
  assert.equal(summary.isClosed, false);
  assert.equal(summary.hasOutstandingCredits, true);
  assert.equal(summary.outstandingCredits, 3000);
});

test("ordinary unpaid items remain open when no outstanding credit exists", () => {
  const summary = getTableSummary({
    orders: [{ status: "Open", items: [{ price: 10000, quantity: 1 }] }],
    credits: [],
  });

  assert.equal(summary.isOpen, true);
  assert.equal(summary.isClosed, false);
  assert.equal(summary.hasOutstandingCredits, false);
  assert.equal(summary.unpaid, 10000);
});

test("rejected credit is not treated as an outstanding credit", () => {
  assert.equal(creditBalance({
    status: "Rejected",
    amount: 5000,
    amount_paid: 0,
    balance: 5000,
  }), 0);

  const summary = getTableSummary({
    orders: [{
      status: "Open",
      items: [{
        price: 10000,
        quantity: 1,
        creditRejected: true,
        creditStatus: "Rejected",
      }],
    }],
    credits: [{
      status: "Rejected",
      amount: 5000,
      amount_paid: 0,
      balance: 5000,
    }],
  });

  assert.equal(summary.isOpen, true);
  assert.equal(summary.hasOutstandingCredits, false);
});
