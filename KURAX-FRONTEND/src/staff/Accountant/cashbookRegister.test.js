import test from "node:test";
import assert from "node:assert/strict";
import { buildCashbookRegister, buildCashbookReportRows } from "./cashbookRegister.js";

test("cashbook groups bank and cash balances on both sides and balances the grand totals", () => {
  const accounts = [
    { code: "1001", account_type: "Cash" },
    { code: "1002", account_type: "Bank" },
  ];
  const balances = [
    {
      account_type: "Cash",
      opening_balance: 1000,
      total_debits: 500,
      total_credits: 200,
      closing_balance: 1300,
    },
    {
      account_type: "Bank",
      opening_balance: 2000,
      total_debits: 100,
      total_credits: 300,
      closing_balance: 1800,
    },
  ];
  const entries = [
    { account_code: "1001", debit: 500, credit: 0, description: "Cash receipt" },
    { account_code: "1002", debit: 100, credit: 0, description: "Bank receipt" },
    { account_code: "1001", debit: 0, credit: 200, description: "Cash payment" },
    { account_code: "1002", debit: 0, credit: 300, description: "Bank payment" },
  ];

  const register = buildCashbookRegister(entries, balances, accounts);
  const reportRows = buildCashbookReportRows(register);

  assert.deepEqual(register.totalDebits, { bank: 100, cash: 500 });
  assert.deepEqual(register.totalCredits, { bank: 300, cash: 200 });
  assert.deepEqual(register.grandTotals.debit, { bank: 2100, cash: 1500 });
  assert.deepEqual(register.grandTotals.credit, { bank: 2100, cash: 1500 });
  assert.equal(reportRows[0][1], "Opening Balance");
  assert.equal(reportRows.at(-1)[1], "GRAND TOTAL");
  assert.equal(reportRows.at(-1)[5], "GRAND TOTAL");

  const rowsWithDailyOpening = buildCashbookReportRows(register, [
    { date: "2026-03-01", bank: 2000, cash: 1000 },
    { date: "2026-03-02", bank: 1800, cash: 1300 },
  ], "2026-03-01");
  assert.equal(rowsWithDailyOpening[1][1], "Opening Balance · 2026-03-02");
  assert.equal(rowsWithDailyOpening[1][2], 1800);
  assert.equal(rowsWithDailyOpening[1][3], 1300);
});
