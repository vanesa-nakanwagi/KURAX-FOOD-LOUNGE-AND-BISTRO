import React, { useState, useMemo, useEffect, useCallback } from "react";
import { useData } from "../../../customer/components/context/DataContext";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import API_URL from "../../../config/api";
import MonthlyFinancialBreakdown from "../../components/MonthlyFinancialBreakdown";
import { 
  Target,
  FileText, Loader2,
  Printer,
  Activity, ArrowUpCircle, AlertCircle, RefreshCw, Save,
} from "lucide-react";

// --- HELPERS ---
function fmtUGX(n) {
  return `UGX ${Number(n || 0).toLocaleString()}`;
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString();
}

function getKampalaDate(date = new Date()) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function includeOrderInReport(order) {
  if (!order.payment_confirmed) return false;
  const status = (order.status || "").toLowerCase();
  const allowed = ["paid", "closed", "confirmed", "served", "credit"];
  return allowed.includes(status);
}

function getDisplayPaymentMethod(order) {
  let items = order.items;
  if (typeof items === "string") {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  if (!Array.isArray(items)) items = [];

  let hasCreditItem = false;
  let settlementMethods = new Set();

  items.forEach(item => {
    const isCredit = (item.payment_method && item.payment_method.toUpperCase().includes("CREDIT")) 
                     || item.creditRequested === true 
                     || (item.credit_status === "Approved");
    if (isCredit) {
      hasCreditItem = true;
      const method = item.payment_method;
      if (method && !method.toUpperCase().includes("CREDIT")) {
        settlementMethods.add(method.toLowerCase());
      }
    }
  });

  if (hasCreditItem) {
    if (settlementMethods.size > 0) {
      return `credit/${Array.from(settlementMethods).join(",")}`;
    }
    return "Credit";
  }

  return order.payment_method || "—";
}

function getOrderDisplayTotal(order) {
  let items = order.items;
  if (typeof items === "string") {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  if (!Array.isArray(items)) items = [];

  let total = 0;
  items.forEach(item => {
    const isPaid = item._rowPaid === true;
    const isCredit = (item.payment_method && item.payment_method.toUpperCase().includes("CREDIT")) 
                     || item.creditRequested === true 
                     || (item.credit_status === "Approved");
    if (isPaid || isCredit) {
      const qty = Number(item.quantity) || 1;
      const price = Number(item.price) || 0;
      total += qty * price;
    }
  });
  return total > 0 ? total : Number(order.total || 0);
}

function parseItems(raw) {
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return []; }
  }
  return Array.isArray(raw) ? raw : [];
}

function resolveItems(order, allOrders) {
  const ownItems = parseItems(order.items);
  if (ownItems.length > 0) return ownItems;

  let sourceIds = order.original_order_ids;
  if (typeof sourceIds === 'string') {
    try { sourceIds = JSON.parse(sourceIds); } catch { sourceIds = []; }
  }
  if (!Array.isArray(sourceIds) || sourceIds.length === 0) return [];

  for (const sid of sourceIds) {
    const src = allOrders.find(o => o.id === sid || o.id === Number(sid));
    if (src) {
      const srcItems = parseItems(src.items);
      if (srcItems.length > 0) return srcItems;
    }
  }
  return [];
}

export default function TargetSettings() {
  const { 
    monthlyTargets = {}, 
    orders: filteredOrders,
    allOrders,
    refreshData 
  } = useData() || {};
  const { theme } = useTheme();

  const isDark = theme === 'dark';
  
  // --- Report State ---
  const [reportDate, setReportDate] = useState(() => getKampalaDate());
  const [reportType, setReportType] = useState("daily");
  const [customStart, setCustomStart] = useState(() => getKampalaDate());
  const [customEnd, setCustomEnd] = useState(() => getKampalaDate());
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);

  // --- Target Setting ---
  const [targetMonth, setTargetMonth] = useState(() => {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  });
  const monthLabel = (() => {
    const [year, month] = targetMonth.split('-');
    const d = new Date(Number(year), Number(month) - 1, 1);
    return d.toLocaleString("default", { month: "long", year: "numeric" }).toUpperCase();
  })();
  const currentTarget = monthlyTargets?.[targetMonth]?.revenue || 0;
  const [editTargetValue, setEditTargetValue] = useState('');
  const [savingTarget, setSavingTarget] = useState(false);
  
  const [targetProgress, setTargetProgress] = useState({
    target: 7000000,
    grossSales: 0,
    collectedSales: 0,
    outstandingBalance: 0,
    voidedSales: 0,
    voidedCogs: 0,
    salesBreakdown: {},
    settlementBreakdown: {},
    complimentaryPaid: 0,
    complimentaryWaived: 0,
    creditSettlements: 0,
    creditBalance: 0,
    expenses: 0,
    inventoryPurchases: 0,
    inventoryPurchaseBreakdown: {},
    cashBalance: 0,
    bankBalance: 0,
    balanceSheetAssets: {},
    remaining: 7000000,
    percentage: 0,
    cash_on_counter: 0,
  });
  const [loadingTarget, setLoadingTarget] = useState(true);
  const [chartPeriodMode, setChartPeriodMode] = useState("month");
  const [selectedChartDay, setSelectedChartDay] = useState(() => getKampalaDate());
  const [dailyChartProgress, setDailyChartProgress] = useState(null);
  const [dailyChartLoading, setDailyChartLoading] = useState(false);
  const [dailyChartError, setDailyChartError] = useState("");
  const [chartRefreshKey, setChartRefreshKey] = useState(0);
  
  // --- Petty Cash ---
  const [pettyCashData, setPettyCashData] = useState({ total_out: 0 });
  const [loadingPettyCash, setLoadingPettyCash] = useState(false);
  
  // --- Credits ---
  const [creditsData, setCreditsData] = useState({ 
    total_credits: 0, 
    settled_amount: 0, 
    outstanding_amount: 0,
    partially_settled_outstanding: 0,
    settled_count: 0,
  });
  const [loadingCredits, setLoadingCredits] = useState(false);
  const [error, setError] = useState(null);

  // Helper: get week start/end
  const getWeekRange = (dateStr) => {
    const [year, month, day] = dateStr.split('-').map(Number);
    const selectedDate = new Date(year, month - 1, day);
    const dayOfWeek = selectedDate.getDay();
    const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const weekStart = new Date(selectedDate);
    weekStart.setDate(selectedDate.getDate() - diff);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    return { start: fmt(weekStart), end: fmt(weekEnd) };
  };

  // Fetch target progress
  const fetchTargetProgress = useCallback(async () => {
    setLoadingTarget(true);
    setError(null);
    try {
      const response = await fetch(`${API_URL}/api/manager/target-progress?month=${targetMonth}`);
      if (response.ok) {
        const data = await response.json();
        setTargetProgress({
          target: Number(data.target) || 7000000,
          grossSales: Number(data.grossSales) || 0,
          collectedSales: Number(data.collectedSales) || 0,
          outstandingBalance: Number(data.outstandingBalance) || 0,
          voidedSales: Number(data.voidedSales) || 0,
          voidedCogs: Number(data.voidedCogs) || 0,
          salesBreakdown: data.salesBreakdown || {},
          settlementBreakdown: data.settlementBreakdown || {},
          complimentaryPaid: Number(data.complimentaryPaid) || 0,
          complimentaryWaived: Number(data.complimentaryWaived) || 0,
          creditSettlements: Number(data.creditSettlements) || 0,
          creditBalance: Number(data.creditBalance) || 0,
          expenses: Number(data.expenses) || 0,
          inventoryPurchases: Number(data.inventoryPurchases) || 0,
          inventoryPurchaseBreakdown: data.inventoryPurchaseBreakdown || {},
          cashBalance: Number(data.cashBalance) || 0,
          bankBalance: Number(data.bankBalance) || 0,
          balanceSheetAssets: data.balanceSheetAssets || {},
          remaining: Number(data.remaining) || 0,
          percentage: data.percentage || 0,
          cash_on_counter: Number(data.cash_on_counter) || 0,
        });
      }
    } catch (err) {
      console.error("Failed to fetch target progress:", err);
    } finally {
      setLoadingTarget(false);
    }
  }, [targetMonth]);

  const saveTarget = async () => {
    if (!editTargetValue || isNaN(editTargetValue)) {
      alert("Please enter a valid amount");
      return;
    }
    setSavingTarget(true);
    try {
      const res = await fetch(`${API_URL}/api/manager/targets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          month_key: targetMonth,
          revenue_goal: parseFloat(editTargetValue),
          waiter_quota: 0
        })
      });
      if (res.ok) {
        alert(`Target for ${monthLabel} set to UGX ${Number(editTargetValue).toLocaleString()}`);
        setEditTargetValue("");
        if (refreshData) refreshData();
        fetchTargetProgress();
        setChartRefreshKey(value => value + 1);
      } else {
        const err = await res.json();
        alert(err.error || "Failed to update target");
      }
    } catch (err) {
      alert("Network error: " + err.message);
    } finally {
      setSavingTarget(false);
    }
  };

  const fetchPettyCashForDate = useCallback(async (date) => {
    setLoadingPettyCash(true);
    try {
      let url = "";
      if (reportType === "daily") {
        url = `${API_URL}/api/manager/petty-cash-summary?period=daily&date=${date}`;
      } else if (reportType === "weekly") {
        const { start, end } = getWeekRange(date);
        url = `${API_URL}/api/manager/petty-cash-summary?period=weekly&startDate=${start}&endDate=${end}`;
      } else if (reportType === "custom") {
        url = `${API_URL}/api/manager/petty-cash-summary?period=custom&startDate=${customStart}&endDate=${customEnd}`;
      } else {
        url = `${API_URL}/api/manager/petty-cash-summary?period=monthly&month=${date.substring(0, 7)}`;
      }
      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        setPettyCashData({
          total_out: Number(data.total_out) || 0,
        });
      }
    } catch (err) {
      console.error("Failed to fetch petty cash:", err);
    } finally {
      setLoadingPettyCash(false);
    }
  }, [customEnd, customStart, reportType]);

  useEffect(() => {
    const events = new EventSource(`${API_URL}/api/overview/stream`);
    events.onmessage = (event) => {
      try {
        if (JSON.parse(event.data).type === "PETTY") {
          fetchPettyCashForDate(reportDate);
          fetchTargetProgress();
          setChartRefreshKey(value => value + 1);
        }
      } catch {}
    };
    return () => events.close();
  }, [fetchPettyCashForDate, fetchTargetProgress, reportDate]);

  const fetchCreditsForPeriod = useCallback(async () => {
    setLoadingCredits(true);
    try {
      let url = "";
      if (reportType === "daily") {
        url = `${API_URL}/api/manager/credits-summary?period=daily&date=${reportDate}`;
      } else if (reportType === "weekly") {
        const { start, end } = getWeekRange(reportDate);
        url = `${API_URL}/api/manager/credits-summary?period=weekly&startDate=${start}&endDate=${end}`;
      } else if (reportType === "custom") {
        url = `${API_URL}/api/manager/credits-summary?period=custom&startDate=${customStart}&endDate=${customEnd}`;
      } else {
        url = `${API_URL}/api/manager/credits-summary?period=monthly&month=${reportDate.substring(0, 7)}`;
      }
      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        setCreditsData({
          total_credits: data.total_credits || 0,
          settled_amount: Number(data.settled_amount) || 0,
          outstanding_amount: Number(data.outstanding_amount) || 0,
          partially_settled_outstanding: Number(data.partially_settled_outstanding) || 0,
          settled_count: data.settled_count || 0,
        });
      }
    } catch (err) {
      console.error("Failed to fetch credits:", err);
    } finally {
      setLoadingCredits(false);
    }
  }, [customEnd, customStart, reportType, reportDate]);

  useEffect(() => {
    fetchTargetProgress();
    const intervalId = window.setInterval(() => {
      if (!document.hidden) fetchTargetProgress();
    }, 30_000);
    window.addEventListener("focus", fetchTargetProgress);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", fetchTargetProgress);
    };
  }, [fetchTargetProgress]);

  useEffect(() => {
    if (chartPeriodMode !== "day") {
      setDailyChartProgress(null);
      setDailyChartError("");
      setDailyChartLoading(false);
      return undefined;
    }

    let active = true;
    const fetchDailyChart = async () => {
      try {
        const response = await fetch(
          `${API_URL}/api/manager/target-progress?day=${encodeURIComponent(selectedChartDay)}`
        );
        if (!response.ok) throw new Error(`Daily financial summary request failed (${response.status}).`);
        const data = await response.json();
        if (active) {
          setDailyChartProgress(data);
          setDailyChartError("");
        }
      } catch (requestError) {
        console.error("Failed to load manager daily financial chart:", requestError);
        if (active) setDailyChartError("Unable to load the daily financial chart.");
      } finally {
        if (active) setDailyChartLoading(false);
      }
    };

    setDailyChartProgress(null);
    setDailyChartError("");
    setDailyChartLoading(true);
    fetchDailyChart();
    const refreshOnFocus = () => fetchDailyChart();
    const intervalId = window.setInterval(() => {
      if (!document.hidden) fetchDailyChart();
    }, 30_000);
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [chartPeriodMode, selectedChartDay, chartRefreshKey]);

  useEffect(() => {
    fetchPettyCashForDate(reportDate);
    fetchCreditsForPeriod();
  }, [reportDate, reportType, customStart, customEnd, fetchPettyCashForDate, fetchCreditsForPeriod]);

  useEffect(() => {
    if (refreshData) refreshData();
  }, [refreshData]);

  // ─── Build a set of order IDs that are referenced as source orders (use allOrders) ──────────
  const referencedSourceIds = useMemo(() => {
    const ids = new Set();
    allOrders.forEach(order => {
      if (!order.original_order_ids) return;
      let sourceIds = order.original_order_ids;
      if (typeof sourceIds === 'string') {
        try { sourceIds = JSON.parse(sourceIds); } catch { return; }
      }
      if (Array.isArray(sourceIds)) {
        sourceIds.forEach(id => ids.add(Number(id)));
      }
    });
    return ids;
  }, [allOrders]);

  // ─── REPORT DATA (choose source based on reportType) ──────────────────
  const reportData = useMemo(() => {
    const sourceOrders = reportType === "daily" ? filteredOrders : allOrders;

    const orderKampalaDate = (order) => {
      const raw = order.timestamp || order.date || order.created_at;
      if (!raw) return null;
      const d = new Date(raw);
      if (isNaN(d.getTime())) return null;
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    };

    let dateFilteredOrders = [];
    try {
      sourceOrders.forEach(order => {
        if (referencedSourceIds.has(Number(order.id))) return;
        if (!includeOrderInReport(order)) return;

        const kDate = orderKampalaDate(order);
        if (!kDate) return;

        if (reportType === "daily") {
          if (kDate === reportDate) dateFilteredOrders.push(order);
        } else if (reportType === "weekly") {
          const { start, end } = getWeekRange(reportDate);
          if (kDate >= start && kDate <= end) dateFilteredOrders.push(order);
        } else if (reportType === "monthly") {
          const targetMonthStr = reportDate.substring(0, 7);
          if (kDate.substring(0, 7) === targetMonthStr) dateFilteredOrders.push(order);
        } else if (kDate >= customStart && kDate <= customEnd) {
          dateFilteredOrders.push(order);
        }
      });
    } catch (err) {
      console.error("Date filtering error:", err);
      dateFilteredOrders = [];
    }

    const enrichedOrders = dateFilteredOrders.map(order => {
      const resolvedItems = resolveItems(order, allOrders);
      return {
        ...order,
        display_total: getOrderDisplayTotal(order),
        display_method: getDisplayPaymentMethod(order),
        items_parsed: resolvedItems,
      };
    });

    let totalGrossRevenue = 0;
    let totalCash = 0, totalMtn = 0, totalAirtel = 0, totalCard = 0;
    let totalItemsSold = 0;
    let kitchenItems = 0, baristaItems = 0, barmanItems = 0;
    const staffMap = {};

    enrichedOrders.forEach(order => {
      const amount = order.display_total;
      totalGrossRevenue += amount;

      const method = (order.display_method || "").toLowerCase();
      if (method.includes("cash"))                                                    totalCash   += amount;
      else if (method.includes("mtn"))                                                totalMtn    += amount;
      else if (method.includes("airtel"))                                             totalAirtel += amount;
      else if (method.includes("card") || method.includes("visa") || method.includes("pos")) totalCard += amount;
      else                                                                            totalCash   += amount;

      const items = order.items_parsed;
      items.forEach(item => {
        if (item.status === "VOIDED" || item.voidProcessed === true) return;
        const qty = Number(item.quantity) || 1;
        totalItemsSold += qty;

        const station  = (item.station   || "").toLowerCase();
        const category = (item.category  || "").toLowerCase();
        if (station === "barista" || category.includes("barista") || category.includes("coffee") || category.includes("tea")) {
          baristaItems += qty;
        } else if (station === "barman" || category.includes("bar") || category.includes("cocktail") || category.includes("drink") || category.includes("beer")) {
          barmanItems += qty;
        } else {
          kitchenItems += qty;
        }
      });

      const staffName = order.staff_name || order.waiter_name || "Unknown";
      if (!staffMap[staffName]) {
        staffMap[staffName] = { items: 0, revenue: 0, orderIds: [] };
      }
      staffMap[staffName].revenue += amount;
      items.forEach(item => {
        if (item.status !== "VOIDED") staffMap[staffName].items += Number(item.quantity) || 1;
      });
      if (!staffMap[staffName].orderIds.includes(order.id)) {
        staffMap[staffName].orderIds.push(order.id);
      }
    });

    const staffPerformanceArray = Object.entries(staffMap).map(([name, data]) => ({
      staff_name: name,
      ...data
    }));

    return {
      totalTransactions: enrichedOrders.length,
      totalItemsSold,
      totalRevenue: totalGrossRevenue,
      totalCash,
      totalMtn,
      totalAirtel,
      totalCard,
      kitchenItems,
      baristaItems,
      barmanItems,
      staffPerformance: staffPerformanceArray,
      avgOrderValue: enrichedOrders.length > 0 ? totalGrossRevenue / enrichedOrders.length : 0,
      avgItemValue: totalItemsSold > 0 ? totalGrossRevenue / totalItemsSold : 0,
    };
  }, [filteredOrders, allOrders, reportDate, reportType, customStart, customEnd, referencedSourceIds]);

  const getDateRangeText = () => {
    try {
      if (reportType === "daily") {
        const [year, month, day] = reportDate.split('-');
        const date = new Date(Number(year), Number(month) - 1, Number(day));
        return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      } else if (reportType === "weekly") {
        const { start, end } = getWeekRange(reportDate);
        const [sy, sm, sd] = start.split('-');
        const [ey, em, ed] = end.split('-');
        const startDate = new Date(Number(sy), Number(sm)-1, Number(sd));
        const endDate   = new Date(Number(ey), Number(em)-1, Number(ed));
        return `${startDate.toLocaleDateString("en-GB", { day:"numeric", month:"short" })} - ${endDate.toLocaleDateString("en-GB", { day:"numeric", month:"short", year:"numeric" })}`;
      } else if (reportType === "monthly") {
        const [year, month] = reportDate.split('-');
        const date = new Date(Number(year), Number(month) - 1, 1);
        return date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
      }
      const startDate = new Date(`${customStart}T12:00:00`);
      const endDate = new Date(`${customEnd}T12:00:00`);
      return `${startDate.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} - ${endDate.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
    } catch {
      return reportDate;
    }
  };

  const generatePDF = async () => {
    setIsGeneratingPDF(true);
    try {
      let url = "", filename = "";
      if (reportType === "daily") {
        url = `${API_URL}/api/manager/export-pdf?type=daily&date=${reportDate}`;
        filename = `Kurax_Daily_Report_${reportDate}.pdf`;
      } else if (reportType === "weekly") {
        url = `${API_URL}/api/manager/export-pdf?type=weekly&date=${reportDate}`;
        filename = `Kurax_Weekly_Report_${reportDate}.pdf`;
      } else if (reportType === "custom") {
        url = `${API_URL}/api/manager/export-pdf?type=custom&startDate=${customStart}&endDate=${customEnd}`;
        filename = `Kurax_Custom_Report_${customStart}_to_${customEnd}.pdf`;
      } else {
        const monthValue = reportDate.substring(0, 7);
        url = `${API_URL}/api/manager/export-pdf?type=monthly&month=${monthValue}`;
        filename = `Kurax_Monthly_Report_${monthValue}.pdf`;
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Server responded with ${res.status}`);
      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(downloadUrl);
    } catch (e) {
      console.error("PDF Generation Error:", e);
      alert(`Failed to generate PDF: ${e.message}`);
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    fetchTargetProgress();
    setChartRefreshKey(value => value + 1);
    fetchCreditsForPeriod();
    fetchPettyCashForDate(reportDate);
    fetchCreditSettlementsForPeriod();
  };

  const cardClass = isDark ? "bg-zinc-900/40 border-white/5 shadow-2xl" : "bg-white border-black/5 shadow-xl";
  const mutedClass = isDark ? "text-zinc-500" : "text-zinc-400";

  const monthlyProgressPercent = Number(targetProgress.percentage) || 0;
  const chartProgress = chartPeriodMode === "day" ? dailyChartProgress : targetProgress;

  return (
    <div className={`min-h-full min-w-0 w-full max-w-full overflow-x-hidden p-3 font-[Outfit] transition-colors duration-300 sm:p-4 md:p-8 ${isDark ? 'bg-black text-white' : 'bg-zinc-50 text-zinc-900'}`}>
      <div className="mx-auto w-full max-w-7xl space-y-4 sm:space-y-6 lg:space-y-8">
        
        {error && (
          <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center gap-3">
            <AlertCircle size={20} className="text-red-400" />
            <p className="text-sm font-bold text-red-400">{error}</p>
            <button onClick={handleRetry} className="ml-auto px-3 py-1 rounded-lg bg-red-500/20 text-red-400 text-xs font-black flex items-center gap-1">
              <RefreshCw size={10} /> Retry
            </button>
          </div>
        )}

        {/* HEADER */}
        <div className="flex min-w-0 flex-col items-start justify-between gap-4 md:flex-row md:items-center">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-black uppercase italic tracking-tighter sm:gap-3 sm:text-3xl">
              <Target className="shrink-0 text-yellow-500" size={28} />
              Performance Analytics
            </h1>
            <p className={`text-[10px] font-black uppercase tracking-widest mt-1 ${mutedClass}`}>
              Set Monthly Sales Goals & Track Sales, Settlements, Expenses, and Current Cash
            </p>
          </div>
          <div className="flex w-full gap-3 md:w-auto">
            <button onClick={handleRetry} className={`px-4 py-3 rounded-2xl font-black uppercase text-[10px] flex items-center gap-2 border ${isDark ? "border-white/10 hover:bg-white/5" : "border-black/10 hover:bg-black/5"}`}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {/* MONTHLY TARGET SETTING CARD */}
        <div className={`rounded-2xl border p-4 sm:p-6 ${cardClass}`}>
          <div className="flex flex-col md:flex-row gap-6 items-start md:items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-xl bg-yellow-500/10"><Target size={24} className="text-yellow-500" /></div>
              <div>
                <p className={`text-[10px] font-black uppercase tracking-widest ${mutedClass}`}>Monthly Sales Target</p>
                <h2 className="text-xl font-black italic">{monthLabel}</h2>
                {currentTarget > 0 && <p className="text-[9px] text-emerald-500 mt-1">Target: {fmtUGX(currentTarget)}</p>}
              </div>
            </div>
            <div className="flex w-full flex-col items-stretch gap-3 md:w-auto md:flex-row md:flex-wrap md:items-center">
              <input type="month" value={targetMonth} onChange={(e) => setTargetMonth(e.target.value)} className={`w-full px-3 py-2 rounded-xl text-xs font-black border outline-none md:w-auto ${isDark ? "bg-zinc-800 border-zinc-700 text-white" : "bg-white border-gray-300"}`} />
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                <input type="number" value={editTargetValue} onChange={(e) => setEditTargetValue(e.target.value)} placeholder="Target amount UGX" className={`w-full min-w-0 px-4 py-3 rounded-xl font-black text-sm sm:w-48 ${isDark ? "bg-zinc-800 border-zinc-700" : "bg-white border-gray-300"} border outline-none`} />
                <button onClick={saveTarget} disabled={savingTarget} className="flex items-center justify-center gap-2 rounded-xl bg-yellow-500 px-5 py-3 text-[10px] font-black uppercase text-black hover:bg-yellow-400 disabled:opacity-50 sm:px-6">
                  {savingTarget ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Set Target
                </button>
              </div>
            </div>
          </div>
          {currentTarget > 0 && (
            <div className="mt-4 pt-4 border-t border-white/10">
              <div className="flex justify-between text-[9px] font-black uppercase">
                <span className={mutedClass}>Gross Sales toward target</span>
                <span className="text-yellow-500">{monthlyProgressPercent.toFixed(1)}%</span>
              </div>
              <div className="w-full h-2 bg-white/10 rounded-full mt-1 overflow-hidden">
                <div className="h-full bg-yellow-500 rounded-full transition-all" style={{ width: `${Math.min(monthlyProgressPercent, 100)}%` }} />
              </div>
            </div>
          )}
        </div>

        {/* TWO COLUMN LAYOUT */}
        <div className="grid grid-cols-1 gap-6">
          {chartPeriodMode === "day" && dailyChartLoading ? (
            <div className={`rounded-2xl border p-8 text-center text-sm font-bold ${isDark ? "border-white/10 bg-zinc-900 text-zinc-400" : "border-gray-200 bg-white text-gray-500"}`}>
              Loading daily financial chart...
            </div>
          ) : chartPeriodMode === "day" && dailyChartError ? (
            <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
              {dailyChartError}
            </div>
          ) : chartProgress ? (
            <MonthlyFinancialBreakdown
              month={targetMonth}
              target={chartProgress.target}
              grossSales={chartProgress.grossSales}
              collectedSales={chartProgress.collectedSales}
              outstandingBalance={chartProgress.outstandingBalance}
              voidedSales={chartProgress.voidedSales}
              voidedCogs={chartProgress.voidedCogs}
              salesBreakdown={chartProgress.salesBreakdown}
              settlementBreakdown={chartProgress.settlementBreakdown}
              inventoryPurchases={chartProgress.inventoryPurchases}
              inventoryPurchaseBreakdown={chartProgress.inventoryPurchaseBreakdown}
              complimentaryPaid={chartProgress.complimentaryPaid}
              complimentaryWaived={chartProgress.complimentaryWaived}
              creditSettlements={chartProgress.creditSettlements}
              expenses={chartProgress.expenses}
              cashBalance={chartProgress.cashBalance}
              bankBalance={chartProgress.bankBalance}
              balanceSheetAssets={chartProgress.balanceSheetAssets}
              remaining={chartProgress.remaining}
              percentage={chartProgress.percentage}
              isDark={isDark}
              periodMode={chartPeriodMode}
              selectedDate={selectedChartDay}
              onPeriodModeChange={setChartPeriodMode}
              onSelectedDateChange={setSelectedChartDay}
            />
          ) : null}
        </div>

        {/* Report section */}
        <div className={`rounded-2xl border p-4 sm:p-6 ${cardClass}`}>
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 mb-6">
            <div className="flex items-center gap-4"><div className="p-3 rounded-xl bg-yellow-500/10"><FileText size={20} className="text-yellow-500" /></div><div><p className={`text-[10px] font-black uppercase tracking-widest ${mutedClass}`}>Reports</p><h2 className="text-lg font-black italic uppercase">Transaction Reports</h2><p className={`text-[9px] mt-1 ${mutedClass}`}>Generate detailed business insights</p></div></div>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Report date range">
              {["daily", "weekly", "monthly", "custom"].map(key => (
                <button key={key} onClick={() => {
                  setReportType(key);
                  const today = getKampalaDate();
                  if (key === "monthly") setReportDate(today.substring(0, 7));
                  else if (key !== "custom") setReportDate(today);
                }} className={`rounded-lg px-3 py-2 text-xs font-bold ${reportType === key ? "bg-yellow-400 text-black" : "border border-zinc-200 bg-white text-zinc-600"}`}>
                  {key[0].toUpperCase() + key.slice(1)}
                </button>
              ))}
              {reportType === "monthly" ? (
                <input aria-label="Report month" type="month" value={reportDate} onChange={event => setReportDate(event.target.value)} className={`rounded-md border px-2 py-2 text-sm ${isDark ? "border-zinc-700 bg-zinc-800 text-white" : "border-stone-300 bg-white"}`} />
              ) : reportType === "custom" ? (
                <>
                  <input aria-label="From date" type="date" value={customStart} onChange={event => setCustomStart(event.target.value)} className={`rounded-md border px-2 py-2 text-sm ${isDark ? "border-zinc-700 bg-zinc-800 text-white" : "border-stone-300 bg-white"}`} />
                  <input aria-label="To date" type="date" value={customEnd} onChange={event => setCustomEnd(event.target.value)} className={`rounded-md border px-2 py-2 text-sm ${isDark ? "border-zinc-700 bg-zinc-800 text-white" : "border-stone-300 bg-white"}`} />
                </>
              ) : (
                <input aria-label={reportType === "weekly" ? "Week containing date" : "Report date"} type="date" value={reportDate} onChange={event => setReportDate(event.target.value)} className={`rounded-md border px-2 py-2 text-sm ${isDark ? "border-zinc-700 bg-zinc-800 text-white" : "border-stone-300 bg-white"}`} />
              )}
              
            </div>
          </div>

          <div className={`mb-6 p-3 rounded-xl text-center ${isDark ? "bg-white/5" : "bg-black/5"}`}>
            <p className="text-[10px] font-black uppercase tracking-widest">{reportType.toUpperCase()} REPORT · {getDateRangeText()}</p>
          </div>
          
          <button onClick={generatePDF} disabled={isGeneratingPDF} className="w-full py-4 bg-gradient-to-r from-yellow-500 to-yellow-600 text-black rounded-2xl font-black uppercase italic text-xs flex items-center justify-center gap-2 hover:scale-[1.02] transition-all disabled:opacity-20 shadow-xl">
            {isGeneratingPDF ? <><Loader2 size={16} className="animate-spin" /> Generating PDF...</> : <><Printer size={16} /> Download PDF Report</>}
          </button>
        </div>
      </div>
    </div>
  );
}
