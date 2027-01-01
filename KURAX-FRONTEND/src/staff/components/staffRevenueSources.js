import { getRevenueTodayAmount } from "../../utils/revenueToday.js";

const REVENUE_STAFF_ROLES = new Set(["WAITER", "MANAGER", "SUPERVISOR"]);

function isRevenueStaff(staff) {
  return REVENUE_STAFF_ROLES.has(String(staff?.role || "").toUpperCase());
}

function normalizeStaffName(name) {
  return String(name || "").trim().toLowerCase();
}

export function aggregateDailyCashierRevenueByStaff(historyRows, staffDirectory) {
  const staffById = new Map();
  const staffByName = new Map();
  staffDirectory.filter(isRevenueStaff).forEach(staff => {
    staffById.set(String(staff.id), staff);
    const name = normalizeStaffName(staff.name);
    const namedStaff = staffByName.get(name) || [];
    namedStaff.push(staff);
    staffByName.set(name, namedStaff);
  });

  const totals = new Map();
  historyRows.forEach(row => {
    const amount = getRevenueTodayAmount(row);
    if (amount <= 0) return;
    const matches = new Map();
    const idMatch = staffById.get(String(row.staff_id || ""));
    if (idMatch) matches.set(String(idMatch.id), idMatch);
    (staffByName.get(normalizeStaffName(row.requested_by)) || [])
      .forEach(staff => matches.set(String(staff.id), staff));

    matches.forEach(staff => {
      const key = String(staff.id);
      const current = totals.get(key) || { staff_id: staff.id, staff_name: staff.name, role: staff.role, total_sales: 0 };
      current.total_sales += amount;
      totals.set(key, current);
    });
  });

  return Array.from(totals.values())
    .map(row => ({ ...row, total_sales: Number(row.total_sales.toFixed(2)) }))
    .sort((a, b) => b.total_sales - a.total_sales);
}

export function mapMonthlyHubRevenueByStaff(staffDirectory, incomeResults) {
  const incomeByStaffId = new Map(
    incomeResults.map(({ staff, income }) => [String(staff.id), Number(income?.monthly_income) || 0])
  );
  return staffDirectory
    .filter(isRevenueStaff)
    .map(staff => ({
      staff_id: staff.id,
      staff_name: staff.name,
      role: staff.role,
      total_sales: incomeByStaffId.get(String(staff.id)) || 0,
    }))
    .sort((a, b) => b.total_sales - a.total_sales);
}
