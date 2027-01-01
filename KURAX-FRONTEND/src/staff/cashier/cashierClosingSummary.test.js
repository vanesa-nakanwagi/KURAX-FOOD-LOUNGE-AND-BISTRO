import assert from "node:assert/strict";
import test from "node:test";
import {
  getCashierBalanceCardValues,
  getCashierCreditSettlementValues,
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

test("separates credit repayments from sales receipts by payment channel", () => {
  assert.deepEqual(getCashierCreditSettlementValues({
    dailySummary: {
      credit_settlements_breakdown: {
        cash: "1000",
        card: "2000",
        mtn: "0",
        airtel: "3000",
      },
    },
  }), {
    cash: 1000,
    card: 2000,
    mtn: 0,
    airtel: 3000,
  });

  assert.deepEqual(getCashierCreditSettlementValues({
    closedSummary: {
      credit_paid_cash: "400",
      credit_paid_card: "500",
      credit_paid_mtn: "600",
      credit_paid_airtel: "700",
    },
  }), {
    cash: 400,
    card: 500,
    mtn: 600,
    airtel: 700,
  });
});

test("shows daily channel movement and clears figures after close", () => {
  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: true,
    cashMovement: 5000,
    cardOpening: 90000,
    cardClosing: 95000,
    mtnOpening: 8000,
    mtnClosing: 10000,
    airtelOpening: 3000,
    airtelClosing: 4000,
  }), {
    cash: 0,
    card: 0,
    mtn: 0,
    airtel: 0,
  });

  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: false,
    cashMovement: 5000,
    cardOpening: 90000,
    cardClosing: 95000,
    mtnOpening: 8000,
    mtnClosing: 10000,
    airtelOpening: 3000,
    airtelClosing: 4000,
  }), {
    cash: 5000,
    card: 5000,
    mtn: 2000,
    airtel: 1000,
  });

  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: false,
    cashMovement: 7000,
    cardOpening: 180000,
    cardClosing: 182000,
    mtnOpening: 10000,
    mtnClosing: 10000,
    airtelOpening: 0,
    airtelClosing: 13000,
    creditSettlements: {
      cash: 2000,
      card: 0,
      mtn: 0,
      airtel: 3000,
    },
  }), {
    cash: 5000,
    card: 2000,
    mtn: 0,
    airtel: 10000,
  });

  assert.deepEqual(getCashierBalanceCardValues({
    dayClosed: false,
    cashMovement: 0,
    cardOpening: 180000,
    cardClosing: 180000,
    mtnOpening: 10000,
    mtnClosing: 10000,
    airtelOpening: 0,
    airtelClosing: 0,
  }), {
    cash: 0,
    card: 0,
    mtn: 0,
    airtel: 0,
  });
});
