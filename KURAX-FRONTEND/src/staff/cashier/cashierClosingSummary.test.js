import assert from "node:assert/strict";
import test from "node:test";
import {
  getCashierBalanceCardValues,
  findCashierClosingSummary,
  getCashierClosingCardValues,
} from "./cashierClosingSummary.js";

test("selects only the archived cashier totals for the requested business date", () => {
  const rows = [
    { closing_date: "2026-12-23", mtn: "5000" },
    { closing_date: "2026-12-24T00:00:00.000Z", mtn: "10000" },
  ];

  assert.equal(findCashierClosingSummary(rows, "2026-12-24"), rows[1]);
  assert.equal(findCashierClosingSummary(rows, "2026-12-25"), null);
});

test("restores the cashier collection and counter figures from the closing snapshot", () => {
  assert.deepEqual(getCashierClosingCardValues({
    cash_on_counter: "715000",
    cash: "500000",
    card: "95000",
    mtn: "10000",
    airtel: "4000",
  }), {
    cashOnCounter: 715000,
    cashRevenue: 500000,
    cardRevenue: 95000,
    mtnRevenue: 10000,
    airtelRevenue: 4000,
    grossRevenue: 609000,
  });
});

test("clears the cashier balance cards after close while preserving balances on an open day", () => {
  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: true,
    cash: 715000,
    card: 95000,
    mtn: 10000,
    airtel: 4000,
  }), {
    cash: 0,
    card: 0,
    mtn: 0,
    airtel: 0,
  });

  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: false,
    cash: 715000,
    card: 95000,
    mtn: 10000,
    airtel: 4000,
  }), {
    cash: 715000,
    card: 95000,
    mtn: 10000,
    airtel: 4000,
  });
});
