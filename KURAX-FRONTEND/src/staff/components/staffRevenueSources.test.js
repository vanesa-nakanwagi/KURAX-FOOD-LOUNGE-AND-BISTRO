import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateDailyCashierRevenueByStaff,
  mapMonthlyHubRevenueByStaff,
} from "./staffRevenueSources.js";

test("daily staff revenue uses confirmed cashier receipts and non-credit partial tenders", () => {
  const staff = [
    { id: 1, name: "Shadia", role: "WAITER" },
    { id: 2, name: "Manager", role: "MANAGER" },
    { id: 3, name: "Cashier", role: "CASHIER" },
  ];

  assert.deepEqual(aggregateDailyCashierRevenueByStaff([
    { staff_id: 1, status: "Confirmed", method: "Cash", amount: "20000" },
    {
      staff_id: 1,
      status: "PendingManagerApproval",
      method: "Credit",
      payment_details: [{ method: "Airtel", amount: "5000" }, { method: "Credit", amount: "10000" }],
    },
    { staff_id: 2, requested_by: "Manager", status: "Confirmed", method: "Card", amount: "25000" },
    { staff_id: 3, status: "Confirmed", method: "Cash", amount: "70000" },
    { staff_id: 1, status: "Pending", method: "Cash", amount: "90000" },
  ], staff), [
    { staff_id: 1, staff_name: "Shadia", role: "WAITER", total_sales: 25000 },
    { staff_id: 2, staff_name: "Manager", role: "MANAGER", total_sales: 25000 },
  ]);
});

test("monthly staff revenue maps the same per-staff income endpoint values", () => {
  assert.deepEqual(mapMonthlyHubRevenueByStaff([
    { id: 1, name: "Shadia", role: "WAITER" },
    { id: 2, name: "Supervisor", role: "SUPERVISOR" },
    { id: 3, name: "Cashier", role: "CASHIER" },
  ], [
    { staff: { id: 1 }, income: { monthly_income: "235000" } },
    { staff: { id: 2 }, income: { monthly_income: "40000" } },
  ]), [
    { staff_id: 1, staff_name: "Shadia", role: "WAITER", total_sales: 235000 },
    { staff_id: 2, staff_name: "Supervisor", role: "SUPERVISOR", total_sales: 40000 },
  ]);
});
