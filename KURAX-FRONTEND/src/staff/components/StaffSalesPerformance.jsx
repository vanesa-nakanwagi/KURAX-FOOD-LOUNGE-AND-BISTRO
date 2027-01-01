import React, { useEffect, useMemo, useState } from "react";
import { BarChart3, CalendarDays, Download, Loader2, RefreshCw, ShieldAlert, Users } from "lucide-react";
import { useData } from "../../customer/components/context/DataContext";
import API_URL from "../../config/api";
import Pagination from "./Pagination";
import {
  aggregateDailyCashierRevenueByStaff,
  mapMonthlyHubRevenueByStaff,
} from "./staffRevenueSources";

const REPORT_ROLES = ["DIRECTOR", "MANAGER", "SUPERVISOR", "ACCOUNTANT"];
const STAFF_ROLES = ["", "MANAGER", "SUPERVISOR", "WAITER"];

function dateString(date) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getRange(preset, baseDate) {
  const todayString = baseDate || dateString(new Date());
  const today = new Date(`${todayString}T12:00:00Z`);
  if (preset === "today") return { startDate: todayString, endDate: todayString };
  if (preset === "yesterday") {
    const yesterday = new Date(today);
    yesterday.setUTCDate(today.getUTCDate() - 1);
    const value = dateString(yesterday);
    return { startDate: value, endDate: value };
  }
  if (preset === "week") {
    const start = new Date(today);
    start.setUTCDate(today.getUTCDate() - today.getUTCDay());
    return { startDate: dateString(start), endDate: todayString };
  }
  if (preset === "month") {
    return { startDate: `${todayString.slice(0, 7)}-01`, endDate: todayString };
  }
  return { startDate: todayString, endDate: todayString };
}

function getMonthRange(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = String(new Date(year, monthNumber, 0).getDate()).padStart(2, "0");
  return { startDate: `${month}-01`, endDate: `${month}-${lastDay}` };
}

function formatMoney(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

function MetricCard({ label, value, accent }) {
  return (
    <div className={`rounded-2xl border p-5 ${accent}`}>
      <p className="text-[10px] font-black uppercase tracking-[0.18em] opacity-60">{label}</p>
      <p className="mt-3 text-2xl font-black tracking-tight">{value}</p>
    </div>
  );
}

function BarList({ title, rows, valueKey, formatter }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const max = Math.max(...rows.map(row => Number(row[valueKey] || 0)), 1);

  useEffect(() => {
    setPage(1);
  }, [rows]);

  return (
    <section className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm">
      <h3 className="mb-4 flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-zinc-700">
        <BarChart3 size={15} className="text-yellow-600" /> {title}
      </h3>
      <div className="space-y-3">
        {rows.length === 0 && <p className="text-sm text-zinc-400">No data for this period.</p>}
        {visibleRows.map(row => (
          <div key={row.staff_id || row.staff_name}>
            <div className="mb-1 flex justify-between gap-3 text-xs">
              <span className="truncate font-semibold text-zinc-700">{row.staff_name}</span>
              <span className="shrink-0 font-bold text-zinc-500">{formatter(row[valueKey])}</span>
            </div>
            <div className="h-2 rounded-full bg-zinc-100">
              <div className="h-2 rounded-full bg-yellow-500 transition-all" style={{ width: `${(Number(row[valueKey] || 0) / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
      {rows.length > pageSize && (
        <Pagination
          page={currentPage}
          pageSize={pageSize}
          totalRecords={rows.length}
          onPageChange={setPage}
          onPageSizeChange={size => { setPageSize(size); setPage(1); }}
        />
      )}
    </section>
  );
}

export default function StaffSalesPerformance({ role: roleProp, initialRange, historicalMode = false, timeRange = {}, onDateRangeChange }) {
  const { currentUser, businessDate } = useData();
  const selectedBusinessDate = businessDate || dateString(new Date());
  const role = (roleProp || currentUser?.role || JSON.parse(localStorage.getItem("kurax_user") || "{}").role || "").toUpperCase();
  const [preset, setPreset] = useState(() => initialRange ? "custom" : "today");
  const [reportMonth, setReportMonth] = useState(() => (businessDate || dateString(new Date())).slice(0, 7));
  const [reportMonthEdited, setReportMonthEdited] = useState(false);
  const [customStart, setCustomStart] = useState(() => initialRange?.start || businessDate || dateString(new Date()));
  const [customEnd, setCustomEnd] = useState(() => initialRange?.end || businessDate || dateString(new Date()));
  const [customRangeEdited, setCustomRangeEdited] = useState(false);
  const [staffId, setStaffId] = useState("");
  const [staffRole, setStaffRole] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("all");
  const [staffPage, setStaffPage] = useState(1);
  const [staffPageSize, setStaffPageSize] = useState(20);
  const [staffDirectory, setStaffDirectory] = useState([]);
  const [report, setReport] = useState(null);
  const [today, setToday] = useState(null);
  const [monthlyReport, setMonthlyReport] = useState(null);
  const [hubDailyStaffRows, setHubDailyStaffRows] = useState([]);
  const [hubMonthlyStaffRows, setHubMonthlyStaffRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isGeneratingStaffPDF, setIsGeneratingStaffPDF] = useState(false);
  const [error, setError] = useState("");
  const [revenueSourceError, setRevenueSourceError] = useState("");

  const range = useMemo(() => preset === "custom"
    ? { startDate: customStart, endDate: customEnd }
    : preset === "month" ? getMonthRange(reportMonthEdited ? reportMonth : selectedBusinessDate.slice(0, 7)) : getRange(preset, selectedBusinessDate),
  [preset, customStart, customEnd, reportMonth, reportMonthEdited, selectedBusinessDate]);
  const monthlyRevenuePeriod = reportMonthEdited ? reportMonth : selectedBusinessDate.slice(0, 7);

  useEffect(() => {
    if (!reportMonthEdited) setReportMonth(selectedBusinessDate.slice(0, 7));
  }, [selectedBusinessDate, reportMonthEdited]);

  useEffect(() => {
    if (!initialRange && !customRangeEdited) {
      setCustomStart(selectedBusinessDate);
      setCustomEnd(selectedBusinessDate);
    }
  }, [selectedBusinessDate, initialRange, customRangeEdited]);

  useEffect(() => {
    if (!initialRange?.start || !initialRange?.end) return;
    setPreset("custom");
    setCustomStart(initialRange.start);
    setCustomEnd(initialRange.end);
  }, [initialRange?.start, initialRange?.end]);

  useEffect(() => {
    if (!REPORT_ROLES.includes(role)) return;
    fetch(`${API_URL}/api/staff/performance-list`)
      .then(response => response.ok ? response.json() : [])
      .then(data => setStaffDirectory(data.filter(staff => REPORT_ROLES.includes(staff.role) || staff.role === "WAITER")))
      .catch(() => setStaffDirectory([]));
  }, [role]);

  useEffect(() => {
    const revenueStaff = staffDirectory.filter(staff =>
      ["WAITER", "MANAGER", "SUPERVISOR"].includes(String(staff.role || "").toUpperCase())
    );
    if (!revenueStaff.length || historicalMode) return;
    let cancelled = false;
    setRevenueSourceError("");

    const loadHubRevenue = async () => {
      try {
        const [dailyResponse, monthlyResults] = await Promise.all([
          fetch(`${API_URL}/api/orders/cashier-history?date=${encodeURIComponent(selectedBusinessDate)}`),
          Promise.all(revenueStaff.map(async staff => {
            const params = new URLSearchParams({
              staffId: String(staff.id),
              month: monthlyRevenuePeriod,
            });
            const response = await fetch(`${API_URL}/api/summaries/staff-monthly-income?${params}`);
            if (!response.ok) throw new Error("Unable to load monthly staff revenue.");
            return { staff, income: await response.json() };
          })),
        ]);
        if (!dailyResponse.ok) throw new Error("Unable to load daily staff revenue.");
        const dailyHistory = await dailyResponse.json();
        if (!Array.isArray(dailyHistory)) throw new Error("Daily staff revenue response was invalid.");
        if (cancelled) return;
        setHubDailyStaffRows(aggregateDailyCashierRevenueByStaff(dailyHistory, revenueStaff));
        setHubMonthlyStaffRows(mapMonthlyHubRevenueByStaff(revenueStaff, monthlyResults));
      } catch (loadError) {
        if (!cancelled) setRevenueSourceError(loadError.message || "Unable to load staff revenue.");
      }
    };

    loadHubRevenue();
    return () => { cancelled = true; };
  }, [staffDirectory, selectedBusinessDate, monthlyRevenuePeriod, historicalMode]);

  useEffect(() => {
    if (!REPORT_ROLES.includes(role)) return;
    let cancelled = false;
    const query = filters => new URLSearchParams(filters).toString();
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const selectedMonthRange = getMonthRange(reportMonthEdited ? reportMonth : selectedBusinessDate.slice(0, 7));
        const selectedFilters = { ...range, staffId, role: staffRole, paymentStatus };
        if (timeRange.start) selectedFilters.startTime = timeRange.start;
        if (timeRange.end) selectedFilters.endTime = timeRange.end;
        const [selectedResponse, todayResponse, monthResponse] = await Promise.all([
          fetch(`${API_URL}/api/manager/staff-sales-performance?${query(selectedFilters)}`),
          historicalMode ? Promise.resolve(null) : fetch(`${API_URL}/api/manager/staff-sales-performance?${query({ ...getRange("today", selectedBusinessDate), paymentStatus })}`),
          historicalMode ? Promise.resolve(null) : fetch(`${API_URL}/api/manager/staff-sales-performance?${query({ ...selectedMonthRange, paymentStatus })}`)
        ]);
        if (!selectedResponse.ok || (todayResponse && !todayResponse.ok) || (monthResponse && !monthResponse.ok)) throw new Error("Unable to load performance data");
        const [selectedData, todayData, monthData] = await Promise.all([
          selectedResponse.json(),
          todayResponse ? todayResponse.json() : Promise.resolve(null),
          monthResponse ? monthResponse.json() : Promise.resolve(null),
        ]);
        if (!cancelled) {
          setReport(selectedData);
          setToday(historicalMode ? selectedData : todayData);
          setMonthlyReport(monthData);
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [role, range, reportMonth, reportMonthEdited, selectedBusinessDate, staffId, staffRole, paymentStatus, historicalMode, timeRange.start, timeRange.end]);

  useEffect(() => {
    setStaffPage(1);
  }, [range.startDate, range.endDate, staffId, staffRole, paymentStatus, timeRange.start, timeRange.end]);

  const generateStaffPerformancePDF = async () => {
    if (!monthlyReport?.staff?.length) {
      alert("No staff performance data available.");
      return;
    }
    const monthKey = reportMonthEdited ? reportMonth : selectedBusinessDate.slice(0, 7);
    setIsGeneratingStaffPDF(true);
    try {
      const response = await fetch(`${API_URL}/api/manager/export-staff-pdf?month=${monthKey}&paymentStatus=${encodeURIComponent(paymentStatus)}`);
      if (response.ok) {
        const blob = await response.blob();
        const downloadUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = `Kurax_Staff_Performance_${monthKey}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(downloadUrl);
      } else {
        const responseError = await response.json().catch(() => ({ error: "Unknown error" }));
        alert(responseError.error || "Failed to generate staff report");
      }
    } catch (downloadError) {
      console.error("Staff PDF Error:", downloadError);
      alert("Network error during PDF generation.");
    } finally {
      setIsGeneratingStaffPDF(false);
    }
  };

  if (!REPORT_ROLES.includes(role)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md rounded-2xl border border-red-200 bg-red-50 p-8 text-center text-red-800">
          <ShieldAlert className="mx-auto mb-3" />
          <h2 className="font-black uppercase tracking-wide">Restricted report</h2>
          <p className="mt-2 text-sm">Staff sales performance is available to Directors, Managers, and Supervisors only.</p>
        </div>
      </div>
    );
  }

  const selectedRows = report?.staff || [];
  const totalStaffPages = Math.max(1, Math.ceil(selectedRows.length / staffPageSize));
  const currentStaffPage = Math.min(staffPage, totalStaffPages);
  const paginatedStaffRows = selectedRows.slice(
    (currentStaffPage - 1) * staffPageSize,
    currentStaffPage * staffPageSize,
  );
  const dailyRows = report?.daily || [];
  const selectedDateLabel = "Selected date's";
  const historicalDailyStaffRows = useMemo(() => {
    const totals = new Map();
    dailyRows.forEach(day => Object.entries(day.staff || {}).forEach(([name, sales]) => {
      totals.set(name, (totals.get(name) || 0) + Number(sales || 0));
    }));
    return Array.from(totals, ([staff_name, total_sales]) => ({ staff_name, total_sales }));
  }, [dailyRows]);
  const matchesStaffFilters = row =>
    (!staffId || String(row.staff_id) === String(staffId))
    && (!staffRole || String(row.role || "").toUpperCase() === staffRole);
  const dailyStaffRows = historicalMode
    ? historicalDailyStaffRows
    : hubDailyStaffRows.filter(matchesStaffFilters);
  const monthlyStaffRows = historicalMode
    ? monthlyReport?.staff || []
    : hubMonthlyStaffRows.filter(matchesStaffFilters);

  return (
    <div className="space-y-6 pb-24 animate-in fade-in duration-500">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <div className="h-6 w-1 rounded-full bg-yellow-500" />
            <p className="text-xl font-semibold uppercase tracking-[0.14em] text-yellow-900">Staff Sales Performance</p>
          </div>
          <p className="text-sm text-zinc-500">Sales and orders handled by Managers, Supervisors, and Waiters.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!historicalMode && <button onClick={generateStaffPerformancePDF} disabled={isGeneratingStaffPDF || loading} className="flex items-center justify-center gap-2 rounded-xl bg-yellow-500 px-4 py-2.5 text-xs font-bold text-zinc-950 hover:bg-yellow-400 disabled:opacity-50">
            {isGeneratingStaffPDF ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            {isGeneratingStaffPDF ? "Generating..." : "Staff Report"}
          </button>}
          <button onClick={() => window.location.reload()} className="flex items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-zinc-700">
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </header>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {revenueSourceError && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{revenueSourceError}</div>}
      {loading && <div className="rounded-2xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500">Loading staff performance...</div>}

      {!loading && report && <>
        <section className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${historicalMode ? "lg:grid-cols-2" : "lg:grid-cols-4"}`}>
          {historicalMode ? <>
            <MetricCard label="Items in selected period" value={report?.summary?.total_items || 0} accent="border-yellow-200 bg-yellow-50 text-yellow-950" />
            <MetricCard label="Sales in selected period" value={formatMoney(report?.summary?.total_sales)} accent="border-emerald-200 bg-emerald-50 text-emerald-950" />
          </> : <>
          <MetricCard label={`${selectedDateLabel} orders`} value={today?.summary?.total_orders || 0} accent="border-yellow-200 bg-yellow-50 text-yellow-950" />
          <MetricCard label={`${selectedDateLabel} sales`} value={formatMoney(today?.summary?.total_sales)} accent="border-emerald-200 bg-emerald-50 text-emerald-950" />
          <MetricCard label="Monthly orders" value={monthlyReport?.summary?.total_orders || 0} accent="border-blue-200 bg-blue-50 text-blue-950" />
          <MetricCard label="Monthly sales" value={formatMoney(monthlyReport?.summary?.total_sales)} accent="border-orange-200 bg-orange-50 text-orange-950" />
          </>}
        </section>

        <section className="grid grid-cols-1 gap-3 rounded-2xl border border-black/5 bg-white p-4 shadow-sm md:grid-cols-2 xl:grid-cols-6">
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">{historicalMode ? "Selected business range" : "Period"}
            <select disabled={historicalMode} value={preset} onChange={event => setPreset(event.target.value)} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm font-semibold normal-case tracking-normal outline-none focus:border-yellow-500 disabled:bg-zinc-50">
              <option value="today">Today</option><option value="yesterday">Yesterday</option><option value="week">This week</option><option value="month">This month</option><option value="custom">Custom range</option>
            </select>
          </label>
          {!historicalMode && <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Report month
            <input type="month" value={reportMonthEdited ? reportMonth : selectedBusinessDate.slice(0, 7)} onChange={event => { if (event.target.value) { setReportMonth(event.target.value); setReportMonthEdited(true); } }} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm font-semibold normal-case tracking-normal outline-none focus:border-yellow-500" />
          </label>}
          {preset === "custom" && <>
            <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Start date<input type="date" max={customEnd} value={customStart} onChange={event => { setCustomRangeEdited(true); setCustomStart(event.target.value); if (historicalMode) onDateRangeChange?.({ start: event.target.value, end: customEnd }); }} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm normal-case tracking-normal" /></label>
            <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">End date<input type="date" min={customStart} value={customEnd} onChange={event => { setCustomRangeEdited(true); setCustomEnd(event.target.value); if (historicalMode) onDateRangeChange?.({ start: customStart, end: event.target.value }); }} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm normal-case tracking-normal" /></label>
          </>}
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Staff member
            <select value={staffId} onChange={event => setStaffId(event.target.value)} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm font-semibold normal-case tracking-normal"><option value="">All staff</option>{staffDirectory.map(staff => <option key={staff.id} value={staff.id}>{staff.name}</option>)}</select>
          </label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Role
            <select value={staffRole} onChange={event => setStaffRole(event.target.value)} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm font-semibold normal-case tracking-normal">{STAFF_ROLES.map(value => <option key={value} value={value}>{value || "All roles"}</option>)}</select>
          </label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Payment status
            <select value={paymentStatus} onChange={event => setPaymentStatus(event.target.value)} className="mt-2 w-full rounded-xl border border-zinc-200 p-2.5 text-sm font-semibold normal-case tracking-normal"><option value="all">All payment statuses</option><option value="paid">Paid</option><option value="pending">Pending payment</option><option value="credit">Credit</option></select>
          </label>
        </section>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <BarList title="Daily sales by staff" rows={dailyStaffRows} valueKey="total_sales" formatter={formatMoney} />
          <BarList title="Monthly sales by staff" rows={monthlyStaffRows} valueKey="total_sales" formatter={formatMoney} />
        </section>

        <section className="overflow-hidden rounded-2xl border border-black/5 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-zinc-100 p-5">
            <div><h2 className="flex items-center gap-2 text-sm font-black uppercase tracking-[0.14em] text-zinc-800"><Users size={16} className="text-yellow-600" /> Staff performance</h2><p className="mt-1 text-xs text-zinc-500">{range.startDate} to {range.endDate} · {report.summary.total_items} items · {formatMoney(report.summary.total_sales)}</p></div>
            <CalendarDays size={18} className="text-zinc-400" />
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm"><thead className="bg-zinc-50 text-[10px] uppercase tracking-widest text-zinc-500"><tr><th className="px-5 py-3">Staff</th><th className="px-5 py-3">Role</th><th className="px-5 py-3">Orders</th><th className="px-5 py-3">Items</th><th className="px-5 py-3">Total sales</th><th className="px-5 py-3">Average/day</th><th className="px-5 py-3">Payment breakdown</th></tr></thead>
              <tbody className="divide-y divide-zinc-100">{paginatedStaffRows.map(row => <tr key={row.staff_id || row.staff_name} className="hover:bg-yellow-50/40"><td className="px-5 py-4 font-bold text-zinc-800">{row.staff_name}</td><td className="px-5 py-4 text-xs font-semibold text-zinc-500">{row.role}</td><td className="px-5 py-4 font-bold">{row.orders_count}</td><td className="px-5 py-4 font-bold">{row.items_count}</td><td className="px-5 py-4 font-black text-yellow-700">{formatMoney(row.total_sales)}</td><td className="px-5 py-4 text-zinc-600">{formatMoney(row.average_sales_per_day)}</td><td className="px-5 py-4 text-xs text-zinc-500">{Object.entries(row.payment_breakdown).map(([method, count]) => `${method}: ${count}`).join(" · ") || "No items"}</td></tr>)}{selectedRows.length === 0 && <tr><td colSpan="7" className="px-5 py-10 text-center text-zinc-400">No staff sales found for the selected filters.</td></tr>}</tbody>
            </table>
          </div>
          {selectedRows.length > 0 && <div className="px-5">
            <Pagination
              page={currentStaffPage}
              pageSize={staffPageSize}
              totalRecords={selectedRows.length}
              onPageChange={setStaffPage}
              onPageSizeChange={size => { setStaffPageSize(size); setStaffPage(1); }}
            />
          </div>}
        </section>

        <section className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm"><h2 className="mb-4 text-sm font-black uppercase tracking-[0.14em] text-zinc-800">Daily breakdown</h2><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">{dailyRows.map(day => <div key={day.date} className="rounded-xl bg-zinc-50 p-4"><p className="text-xs font-bold text-zinc-500">{day.date}</p><p className="mt-2 font-black text-zinc-900">{formatMoney(day.total_sales)}</p><p className="text-xs text-zinc-500">{day.items_count} items</p></div>)}</div></section>
      </>}
    </div>
  );
}
