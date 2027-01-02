import React, { useEffect, useRef, useState } from "react";
import { FileText, FileSpreadsheet, Loader2, TrendingUp, Percent, Printer } from "lucide-react";
import * as XLSX from "xlsx";
import API_URL from "../../config/api";
import { downloadReportPdf } from "../reportExport";
import Pagination from "../components/Pagination";
import ComplimentaryItemsReport from "./ComplimentaryItemsReport";
import DiscountAuditReport from "./DiscountAuditReport";
import { useData } from "../../customer/components/context/DataContext";

function buildReportSections(reportType, data) {
  if (reportType === "income") {
    const amountOrUnavailable = (value) => value == null ? "Not available" : Number(value);
    const percentOrUnavailable = (value) => value == null ? "Not available" : `${Number(value).toFixed(2)}%`;
    const revenueByCode = new Map((data.revenue || []).map((row) => [row.account_code, row]));
    const operatingExpenses = new Map((data.expenses || []).map((row) => [row.account_code, row]));
    const revenueRows = [
      ["4001", "Food Sales"],
      ["4002", "Bar Sales"],
      ["4003", "Barista Sales"],
      ["4005", "Other Sales"],
    ].map(([code, label]) => [label, Number(revenueByCode.get(code)?.amount || 0)]);
    const expenseRows = [
      ["5001", "Rent"],
      ["5002", "Salaries and Wages"],
      ["5003", "Utilities"],
      ["5004", "Transport"],
      ["5005", "Cleaning"],
      ["5006", "Repairs and Maintenance"],
      ["5007", "Marketing"],
      ["5008", "Petty Expenses"],
      ["5009", "Other Operating Expenses"],
      ["5011", "Other Operating Expenses (Sundry)"],
    ].map(([code, label]) => [label, Number(operatingExpenses.get(code)?.amount || 0)]);
    const inventory = data.inventoryRollForward || {};

    return [
      {
        title: "Revenue",
        columns: ["Revenue stream", "Amount (UGX)"],
        rows: [...revenueRows, ["Gross Sales", Number(data.grossSales || 0)]],
      },
      {
        title: "Less: Discounts, Complimentary Waivers and Approved Voids",
        columns: ["Adjustment", "Amount (UGX)"],
        rows: [
          ["Discounts", Number(data.totalDiscounts || 0)],
          ["Complimentary waivers", Number(data.complimentaryWaived || 0)],
          ["Approved voids", Number(data.voidedSales || 0)],
          ["Net Sales", Number(data.netSales ?? data.totalRevenue ?? 0)],
        ],
      },
      {
        title: "Cost of Goods Sold",
        columns: ["Inventory roll-forward", "Amount (UGX)"],
        rows: [
          ["Opening Inventory", Number(inventory.openingInventory || 0)],
          ["Add: Opening Inventory Introduced During Period", Number(inventory.openingInventoryAdditions || 0)],
          ["Add: Inventory Purchases", Number(inventory.inventoryPurchases || 0)],
          ["Less: Closing Inventory", Number(inventory.closingInventory || 0)],
          ["Total Cost of Goods Sold", amountOrUnavailable(data.costOfGoodsSold)],
        ],
      },
      {
        title: "Gross Profit",
        columns: ["Measure", "Amount"],
        rows: [
          ["Gross Profit", amountOrUnavailable(data.grossProfit)],
          ["Gross Profit Margin", percentOrUnavailable(data.grossProfitMargin)],
        ],
      },
      { title: "Operating Expenses", columns: ["Expense category", "Amount (UGX)"], rows: [
        ...expenseRows,
        ["Total Operating Expenses", Number(data.totalOperatingExpenses || 0)],
      ] },
      {
        title: "Net Profit",
        columns: ["Measure", "Amount"],
        rows: [
          ["Net Profit", amountOrUnavailable(data.netProfit)],
          ["Net Profit Margin", percentOrUnavailable(data.netProfitMargin)],
        ],
      },
      {
        title: "Inventory and COGS Reconciliation",
        columns: ["Reconciliation", "Amount (UGX)"],
        rows: [
          ["Posted COGS ledger (reference)", Number(data.cogsLedgerAmount || 0)],
          ["Inventory edit reclassification", Number(data.inventoryEditAdjustments || 0)],
          ["Adjusted posted COGS", Number(data.adjustedCogsLedgerAmount || 0)],
          ["Roll-forward less adjusted posted COGS", amountOrUnavailable(data.cogsReconciliationVariance)],
          ["Status", data.cogsReconciliationStatus || "Not available"],
          ["Cost coverage", data.inventoryCostCoverageNote || "Review inventory coverage before relying on departmental margins."],
        ],
      },
    ];
  }

  const currentYear = data.asOfDate?.slice(0, 4) || "Current year";
  const priorYear = data.priorAsOfDate?.slice(0, 4) || "Prior year";
  const accountRows = (accounts = []) => accounts.map((account) => [
    account.account_name,
    Number(account.balance || 0),
    Number(account.prior_balance || 0),
  ]);
  const columns = ["Account", `${currentYear} (UGX)`, `${priorYear} (UGX)`];

  return [
    {
      title: "Assets",
      columns,
      rows: [
        ["Current assets", "", ""],
        ...accountRows(data.assets?.current_accounts),
        ["Total current assets", Number(data.assets?.total_current_assets || 0), Number(data.assets?.prior_year_total_current_assets || 0)],
        ["Non-current assets", "", ""],
        ...accountRows(data.assets?.non_current_accounts),
        ["Total non-current assets", Number(data.assets?.total_non_current_assets || 0), Number(data.assets?.prior_year_total_non_current_assets || 0)],
        ["Total assets", Number(data.assets?.total_assets || 0), Number(data.assets?.prior_year_total_assets || 0)],
      ],
    },
    {
      title: "Liabilities and shareholders' equity",
      columns,
      rows: [
        ["Current liabilities", "", ""],
        ...accountRows(data.liabilities?.current_accounts),
        ["Total current liabilities", Number(data.liabilities?.total_current_liabilities || 0), Number(data.liabilities?.prior_year_total_current_liabilities || 0)],
        ["Non-current liabilities", "", ""],
        ...accountRows(data.liabilities?.non_current_accounts),
        ["Total non-current liabilities", Number(data.liabilities?.total_non_current_liabilities || 0), Number(data.liabilities?.prior_year_total_non_current_liabilities || 0)],
        ["Total liabilities", Number(data.liabilities?.total_liabilities || 0), Number(data.liabilities?.prior_year_total_liabilities || 0)],
        ["Shareholders' equity", "", ""],
        ...accountRows(data.equity?.accounts),
        ["Total shareholders' equity", Number(data.equity?.total_equity || 0), Number(data.equity?.prior_year_total_equity || 0)],
        ["Total liabilities and shareholders' equity", Number(data.total_liabilities_and_equity || 0), Number(data.prior_year_total_liabilities_and_equity || 0)],
        ["Balance difference", Number(data.difference || 0), Number(data.prior_year_difference || 0)],
      ],
    },
  ];
}

function formatUGX(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

function buildMenuProfitabilitySections(report) {
  const summary = report?.summary || {};
  const rows = (report?.rows || []).map((row) => [
    row.menu_name || '',
    row.category || '',
    Number(row.quantity_sold || 0),
    Number(row.selling_price || 0),
    row.is_recipe_based
      ? '—'
      : row.unit_purchase_cost !== null && row.unit_purchase_cost !== undefined
        ? Number(row.unit_purchase_cost)
        : 'COST MISSING',
    Number(row.gross_sales || 0),
    Number(row.voided_sales || 0),
    Number(row.menu_discounts || 0),
    Number(row.special_discounts || 0),
    Number(row.complimentary_waived || 0),
    Number(row.net_sales || 0),
    row.has_cost_data
      ? Number(row.total_cogs ?? (Number(row.cogs || 0) + Number(row.direct_purchase_cost || 0)))
      : 'COST REVIEW',
    row.has_cost_data ? Number(row.gross_profit || 0) : 'COST REVIEW',
    row.has_cost_data ? Number(row.gross_profit_margin || 0) : 'COST REVIEW',
    row.has_cost_data ? Number(row.contribution || 0) : 'COST REVIEW',
    row.profitability_status || 'Profitable',
  ]);

  return [
    {
      title: 'Summary',
      columns: ['Metric', 'Value'],
      rows: [
        ['Gross sales (UGX)', Number(summary.totalGrossSales || 0)],
        ['Approved voids (UGX)', Number(summary.totalApprovedVoids || 0)],
        ['Menu promotional discounts (UGX)', Number(summary.totalMenuDiscounts || 0)],
        ['Special bill discounts (UGX)', Number(summary.totalSpecialDiscounts || 0)],
        ['Complimentary waivers (UGX)', Number(summary.totalComplimentaryWaived || 0)],
        ['Total discounts (UGX)', Number(summary.totalDiscounts || 0)],
        ['Total net sales (UGX)', Number(summary.totalNetSales || 0)],
        ['Recipe COGS (UGX)', Number(summary.totalCogs || 0)],
        ['Direct purchase costs (UGX)', Number(summary.totalDirectPurchaseCosts || 0)],
        ['Total cost (UGX)', summary.totalCost === null ? 'COST REVIEW' : Number(summary.totalCost || 0)],
        ['Gross profit (UGX)', summary.grossProfit === null ? 'COST REVIEW' : Number(summary.grossProfit || 0)],
        ['Gross margin (%)', summary.grossProfitMargin === null ? 'COST REVIEW' : Number(summary.grossProfitMargin || 0)],
        ['Items requiring cost review', Number(summary.costReviewCount || 0)],
      ],
    },
    {
      title: 'Menu Item Profitability',
      columns: ['Menu item', 'Category', 'Qty sold', 'Selling price (UGX)', 'Unit Purchase Cost (UGX)', 'Gross sales (UGX)', 'Approved voids (UGX)', 'Menu discount (UGX)', 'Special bill discount (UGX)', 'Complimentary waiver (UGX)', 'Net sales (UGX)', 'Total cost of goods sold (UGX)', 'Gross profit (UGX)', 'Margin (%)', 'Contribution (UGX)', 'Status'],
      rows,
    },
  ];
}

function staffAuthHeaders() {
  try {
    const token = JSON.parse(localStorage.getItem('kurax_user') || '{}').token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

function currentBusinessDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kampala" }).format(new Date());
}

function currentMonthRange(businessDate) {
  const date = businessDate || currentBusinessDate();
  const [year, month] = date.slice(0, 7).split("-");
  const lastDay = String(new Date(Number(year), Number(month), 0).getDate()).padStart(2, "0");
  return { start: `${year}-${month}-01`, end: `${year}-${month}-${lastDay}` };
}

function getPeriodPresetRange(preset, referenceDate) {
  if (!referenceDate) return null;
  if (preset === "daily") return { start: referenceDate, end: referenceDate };
  if (preset === "monthly") return currentMonthRange(referenceDate);
  if (preset === "weekly") {
    const date = new Date(`${referenceDate}T00:00:00.000Z`);
    const weekday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - weekday);
    const start = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 6);
    return { start, end: date.toISOString().slice(0, 10) };
  }
  return null;
}

export default function ReportsPanel({ dark = false, initialDateRange, timeRange, onDateRangeChange, hideFinancialTabs = false }) {
  const { businessDate } = useData();
  const activeBusinessDate = businessDate || currentBusinessDate();
  const defaultRangeRef = useRef(currentMonthRange(activeBusinessDate));
  const [activeTab, setActiveTab] = useState(hideFinancialTabs ? "menu-profitability" : "reports");
  const [reportType, setReportType] = useState("income");
  const [dateRange, setDateRange] = useState(() => {
    if (initialDateRange?.start && initialDateRange?.end) return initialDateRange;
    return currentMonthRange(activeBusinessDate);
  });
  const [periodPreset, setPeriodPreset] = useState(() => (
    initialDateRange?.start && initialDateRange?.end ? "custom" : "monthly"
  ));
  const [reportData, setReportData] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [menuProfitability, setMenuProfitability] = useState(null);
  const [menuProfitabilityLoading, setMenuProfitabilityLoading] = useState(false);
  const [menuProfitabilityError, setMenuProfitabilityError] = useState("");
  const [menuProfitabilityPage, setMenuProfitabilityPage] = useState(1);
  const [menuProfitabilityPageSize, setMenuProfitabilityPageSize] = useState(10);
  const menuTableRef = useRef(null);
  const [menuFilters, setMenuFilters] = useState({
    start: dateRange.start,
    end: dateRange.end,
    category: 'ALL',
    search: '',
    sortBy: 'gross_profit',
    sortDir: 'desc',
  });

  const availableCategories = [...new Set([
    'Fast Foods',
    'Local Foods',
    'Drinks & Cocktails',
    ...(menuProfitability?.categories || []),
  ].filter(Boolean))].sort();
  const menuProfitabilityRows = menuProfitability?.rows || [];
  const menuProfitabilityTotalPages = Math.max(
    1,
    Math.ceil(menuProfitabilityRows.length / menuProfitabilityPageSize),
  );
  const currentMenuProfitabilityPage = Math.min(menuProfitabilityPage, menuProfitabilityTotalPages);
  const paginatedMenuProfitabilityRows = menuProfitabilityRows.slice(
    (currentMenuProfitabilityPage - 1) * menuProfitabilityPageSize,
    currentMenuProfitabilityPage * menuProfitabilityPageSize,
  );

  useEffect(() => {
    if (initialDateRange?.start && initialDateRange?.end) {
      setDateRange(initialDateRange);
      setPeriodPreset("custom");
    }
  }, [initialDateRange?.start, initialDateRange?.end]);

  useEffect(() => {
    const previousDefault = defaultRangeRef.current;
    const nextDefault = currentMonthRange(activeBusinessDate);
    defaultRangeRef.current = nextDefault;
    if (initialDateRange?.start && initialDateRange?.end) return;

    setDateRange(current => (
      current.start === previousDefault.start && current.end === previousDefault.end
        ? nextDefault
        : current
    ));
    setMenuFilters(current => (
      current.start === previousDefault.start && current.end === previousDefault.end
        ? { ...current, start: nextDefault.start, end: nextDefault.end }
        : current
    ));
  }, [activeBusinessDate, initialDateRange?.start, initialDateRange?.end]);

  useEffect(() => {
    if (!initialDateRange?.start || !initialDateRange?.end) return;
    setMenuFilters(current => (
      current.start === dateRange.start && current.end === dateRange.end
        ? { ...current, start: initialDateRange.start, end: initialDateRange.end }
        : current
    ));
  }, [initialDateRange?.start, initialDateRange?.end]);

  useEffect(() => {
    if (menuTableRef.current) menuTableRef.current.scrollLeft = 0;
  }, [menuProfitability]);

  const updateDateRange = (nextRange) => {
    setDateRange(nextRange);
    onDateRangeChange?.(nextRange);
  };

  const generateReport = async () => {
    if (!dateRange.start || !dateRange.end) {
      setError("Please select both start and end dates");
      return;
    }
    setIsLoading(true);
    setError("");
    try {
      const endpoint = reportType === "income"
        ? `${API_URL}/api/accountant/reports/income-statement`
        : `${API_URL}/api/accountant/reports/balance-sheet`;
      const body = reportType === "income"
        ? { startDate: dateRange.start, endDate: dateRange.end, startTime: timeRange?.start || null, endTime: timeRange?.end || null }
        : { asOfDate: dateRange.end, startTime: timeRange?.start || null, endTime: timeRange?.end || null };
      const res = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      setReportData(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const loadMenuProfitability = async () => {
    if (!menuFilters.start || !menuFilters.end) {
      setMenuProfitabilityError('Please select both dates for the menu profitability report.');
      return;
    }

    setMenuProfitabilityLoading(true);
    setMenuProfitabilityError('');

    try {
      const params = new URLSearchParams({
        startDate: menuFilters.start,
        endDate: menuFilters.end,
        sortBy: menuFilters.sortBy,
        sortDir: menuFilters.sortDir,
        _ts: String(Date.now()),
      });
      if (menuFilters.category && menuFilters.category !== 'ALL') params.set('category', menuFilters.category);
      if (menuFilters.search) params.set('search', menuFilters.search);

      const res = await fetch(`${API_URL}/api/reports/menu-profitability?${params.toString()}`, {
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...staffAuthHeaders() },
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      setMenuProfitability(data);
      setMenuProfitabilityPage(1);
    } catch (err) {
      setMenuProfitabilityError(err.message || 'Unable to generate the menu profitability report.');
    } finally {
      setMenuProfitabilityLoading(false);
    }
  };

  const selectReportMonth = (value) => {
    if (!value) return;
    const [year, month] = value.split("-").map(Number);
    const lastDay = String(new Date(year, month, 0).getDate()).padStart(2, "0");
    updateDateRange({
      start: `${value}-01`,
      end: `${value}-${lastDay}`,
    });
    setPeriodPreset("monthly");
    setReportData(null);
    setError("");
  };

  const selectPeriodPreset = (preset) => {
    setPeriodPreset(preset);
    const nextRange = getPeriodPresetRange(preset, dateRange.end || activeBusinessDate);
    if (!nextRange) return;
    updateDateRange(nextRange);
    setReportData(null);
    setError("");
  };

  const getReportTitle = () => reportType === "income" ? "Income Statement" : "Balance Sheet";
  const generatedAtLabel = reportData?.generatedAt
    ? new Date(reportData.generatedAt).toLocaleString("en-UG", { timeZone: "Africa/Kampala" })
    : "";

  const handleExportPdf = () => {
    if (!reportData) return;
    const asOfDate = reportType === "balance";
    const dateLabel = dateRange.end || "latest";
    downloadReportPdf({
      filename: `${reportType}_report_${dateLabel}.pdf`,
      title: getReportTitle(),
      companyName: "KURAX FOOD LOUNGE AND BISTRO",
      brandAccent: reportType === "income",
      periodText: `${asOfDate ? `As of: ${dateLabel}` : `Period: ${dateRange.start} to ${dateLabel}`}${timeRange?.start || timeRange?.end ? `, ${timeRange.start || "00:00"} to ${timeRange.end || "23:59"}` : ""}${generatedAtLabel ? `  |  Generated: ${generatedAtLabel}` : ""}`,
      footerLabel: "Financial Report",
      from: dateRange.start,
      to: dateLabel,
      sections: buildReportSections(reportType, reportData).map((section) => ({
        ...section,
        rows: section.rows.map((row) => row.map((value) => (
          typeof value === "number" ? formatUGX(value) : value
        ))),
      })),
    });
  };

  const handleExportExcel = () => {
    if (!reportData) return;
    const asOfDate = reportType === "balance";
    const rows = [
      [getReportTitle()],
      ["KURAX FOOD LOUNGE AND BISTRO"],
      [asOfDate ? "As of" : "Period start", asOfDate ? dateRange.end : dateRange.start],
      ...(!asOfDate ? [["Period end", dateRange.end]] : []),
      ...(timeRange?.start || timeRange?.end ? [["Time", `${timeRange.start || "00:00"} to ${timeRange.end || "23:59"}`]] : []),
      ...(generatedAtLabel ? [["Generated", generatedAtLabel]] : []),
      [],
    ];

    buildReportSections(reportType, reportData).forEach((section) => {
      rows.push([section.title], section.columns, ...section.rows, []);
    });

    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet["!cols"] = [{ wch: 38 }, { wch: 22 }, { wch: 22 }];
    if (reportType === "income") {
      Object.keys(worksheet)
        .filter((cell) => !cell.startsWith("!"))
        .forEach((cell) => {
          if (typeof worksheet[cell].v === "number") worksheet[cell].z = '"UGX" #,##0.00;[Red]("UGX" #,##0.00)';
        });
    }
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Financial Report");
    XLSX.writeFile(workbook, `${reportType}_report_${dateRange.end || "latest"}.xlsx`);
  };

  const exportMenuProfitabilityExcel = () => {
    if (!menuProfitability) return;
    const reportSections = buildMenuProfitabilitySections(menuProfitability);
    const rows = [
      ['Menu Profitability Report'],
      ['Period', `${menuFilters.start} to ${menuFilters.end}`],
      ['Category', menuFilters.category === 'ALL' ? 'All categories' : menuFilters.category],
      ...(menuFilters.search ? [['Search', menuFilters.search]] : []),
      [],
    ];

    reportSections.forEach((section) => rows.push([section.title], section.columns, ...section.rows, []));
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet['!cols'] = [{ wch: 28 }, { wch: 22 }, { wch: 12 }, ...Array(7).fill({ wch: 20 }), { wch: 18 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Menu Profitability');
    XLSX.writeFile(workbook, `menu_profitability_${menuFilters.start}_to_${menuFilters.end}.xlsx`);
  };

  const exportMenuProfitabilityPdf = () => {
    if (!menuProfitability) return;
    const filterText = [
      menuFilters.category !== 'ALL' ? `Category: ${menuFilters.category}` : '',
      menuFilters.search ? `Search: ${menuFilters.search}` : '',
    ].filter(Boolean).join(' | ');
    downloadReportPdf({
      filename: `menu_profitability_${menuFilters.start}_to_${menuFilters.end}.pdf`,
      title: 'Menu Profitability Report',
      companyName: 'KURAX FOOD LOUNGE AND BISTRO',
      periodText: `Period: ${menuFilters.start} to ${menuFilters.end}${filterText ? ` | ${filterText}` : ''}`,
      footerLabel: 'Menu Profitability Report',
      from: menuFilters.start,
      to: menuFilters.end,
      orientation: 'landscape',
      sections: buildMenuProfitabilitySections(menuProfitability),
    });
  };

  // ✅ FIXED: input styles with proper text color based on theme
  const inputClass = dark
    ? "w-full bg-zinc-800 border border-white/10 rounded-xl p-3 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-yellow-500"
    : "w-full bg-white border border-gray-300 rounded-xl p-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500";

  const containerClass = dark
    ? "bg-zinc-900/30 border-white/5"
    : "bg-white border-gray-200 shadow-sm";

  const textClass = dark ? "text-white" : "text-gray-900";
  const labelClass = "block text-[9px] font-black uppercase text-gray-500 dark:text-gray-400 mb-1";
  return (
    <div className="w-full max-w-full min-w-0 space-y-6 animate-in fade-in duration-500">
      <div>
        <h2 className={`text-2xl font-black uppercase leading-none ${textClass}`}>
          {hideFinancialTabs ? "Menu Profitability" : "Financial Reports"}
        </h2>
        <p className="text-yellow-600 text-[13px] font-medium mt-1 italic">
          {hideFinancialTabs
            ? "Track menu performance and profit by category and item."
            : "Generate income statements and balance sheets."}
        </p>
      </div>

      {/* Tabs */}
      {!hideFinancialTabs ? (
        <div className="flex gap-2 border-b border-gray-200 dark:border-white/10">
          <button
            onClick={() => setActiveTab("reports")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "reports"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            <FileText size={12} className="inline mr-1" /> Generate Report
          </button>
          <button
            onClick={() => setActiveTab("menu-profitability")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "menu-profitability"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            <TrendingUp size={12} className="inline mr-1" /> Menu Profitability
          </button>
          <button
            onClick={() => setActiveTab("complimentary")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "complimentary"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            Complimentary Items
          </button>
          <button
            onClick={() => setActiveTab("discount-audit")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "discount-audit"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            <Percent size={12} className="inline mr-1" /> Discount Audit
          </button>
        </div>
      ) : (
        <div className="flex gap-2 border-b border-gray-200 dark:border-white/10">
          <button
            onClick={() => setActiveTab("menu-profitability")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "menu-profitability"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            <TrendingUp size={12} className="inline mr-1" /> Menu Profitability
          </button>
          <button
            onClick={() => setActiveTab("complimentary")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "complimentary"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            Complimentary Items
          </button>
        </div>
      )}

      {activeTab === "complimentary" && <ComplimentaryItemsReport />}
      {!hideFinancialTabs && activeTab === "discount-audit" && <DiscountAuditReport />}

      {/* ========== TAB 1: REPORTS ========== */}
      {!hideFinancialTabs && activeTab === "reports" && (
        <div className={`w-full max-w-full min-w-0 rounded-2xl p-6 space-y-5 ${containerClass}`}>
          <div className="flex flex-wrap gap-4 items-end">
            <div>
              <label className={labelClass}>Reporting Period</label>
              <select
                value={periodPreset}
                onChange={(e) => selectPeriodPreset(e.target.value)}
                className={inputClass + " w-40"}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="custom">Custom date range</option>
              </select>
            </div>
            <div>
              <label className={labelClass}>Report Month</label>
              <input
                type="month"
                value={dateRange.start.slice(0, 7)}
                onChange={(e) => selectReportMonth(e.target.value)}
                className={inputClass + " w-44"}
              />
            </div>
            <div>
              <label className={labelClass}>Report Type</label>
              <select
                value={reportType}
                onChange={(e) => setReportType(e.target.value)}
                className={inputClass + " w-40"}
              >
                <option value="income">Income Statement (P&L)</option>
                <option value="balance">Balance Sheet</option>
              </select>
            </div>
            <div>
              <label className={labelClass}>Start Date</label>
              <input
                type="date"
                value={dateRange.start}
                onChange={(e) => {
                  setPeriodPreset("custom");
                  updateDateRange({ ...dateRange, start: e.target.value });
                }}
                className={inputClass + " w-44"}
              />
            </div>
            <div>
              <label className={labelClass}>End Date</label>
              <input
                type="date"
                value={dateRange.end}
                onChange={(e) => {
                  setPeriodPreset("custom");
                  updateDateRange({ ...dateRange, end: e.target.value });
                }}
                className={inputClass + " w-44"}
              />
            </div>
            <button
              onClick={generateReport}
              disabled={isLoading}
              className="bg-yellow-500 hover:bg-yellow-600 text-black font-black px-5 py-3 rounded-xl text-[10px] uppercase disabled:opacity-50 flex items-center gap-2"
            >
              {isLoading ? <Loader2 size={14} className="animate-spin" /> : "Generate Report"}
            </button>
            {reportData && (
              <>
                <button
                  onClick={() => window.print()}
                  className="border border-gray-300 dark:border-white/20 px-4 py-3 rounded-xl text-[10px] font-black hover:bg-gray-100 dark:hover:bg-white/5 flex items-center gap-2 text-gray-700 dark:text-gray-300"
                >
                  <Printer size={12} /> Print
                </button>
                <button
                  onClick={handleExportPdf}
                  className="border border-gray-300 dark:border-white/20 px-4 py-3 rounded-xl text-[10px] font-black hover:bg-gray-100 dark:hover:bg-white/5 flex items-center gap-2 text-gray-700 dark:text-gray-300"
                >
                  <FileText size={12} /> Export PDF
                </button>
                <button
                  onClick={handleExportExcel}
                  className="border border-gray-300 dark:border-white/20 px-4 py-3 rounded-xl text-[10px] font-black hover:bg-gray-100 dark:hover:bg-white/5 flex items-center gap-2 text-gray-700 dark:text-gray-300"
                >
                  <FileSpreadsheet size={12} /> Export Excel
                </button>
              </>
            )}
          </div>

          {error && <div className="text-red-500 text-sm">{error}</div>}

          {reportData && (
            <section className="report-preview mt-6 space-y-5 bg-white p-5 text-gray-900">
              <style>{`
                @media print {
                  body * { visibility: hidden !important; }
                  .report-preview, .report-preview * { visibility: visible !important; }
                  .report-preview { position: absolute !important; inset: 0 !important; width: 100% !important; margin: 0 !important; padding: 24px !important; color: #111 !important; background: #fff !important; }
                  .report-preview table { page-break-inside: auto; }
                  .report-preview tr { page-break-inside: avoid; page-break-after: auto; }
                }
              `}</style>
              <header className={`border-b-2 pb-4 ${reportType === "income" ? "border-yellow-500" : "border-gray-200"}`}>
                <h3 className="text-xl font-black">{getReportTitle()}</h3>
                <p className="mt-1 text-sm font-semibold">KURAX FOOD LOUNGE AND BISTRO</p>
                <p className="mt-1 text-sm text-gray-500">
                  {reportType === "balance"
                    ? `As of ${dateRange.end}`
                    : `${dateRange.start} to ${dateRange.end}`}
                </p>
                {generatedAtLabel && <p className="mt-1 text-xs text-gray-500">Generated {generatedAtLabel}</p>}
              </header>
              {buildReportSections(reportType, reportData).map((section) => (
                <div key={section.title} className="overflow-x-auto">
                  <h4 className="mb-2 text-sm font-bold uppercase text-gray-600">{section.title}</h4>
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-gray-300">
                        {section.columns.map((column) => (
                          <th key={column} className="px-3 py-2 font-bold">{column}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {section.rows.map((row, rowIndex) => (
                        <tr key={`${section.title}-${rowIndex}`} className="border-b border-gray-100">
                          {row.map((value, columnIndex) => (
                            <td key={`${section.title}-${rowIndex}-${columnIndex}`} className="px-3 py-2">
                              {typeof value === "number"
                                ? formatUGX(value)
                                : value}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {activeTab === "menu-profitability" && (
        <div className={`w-full max-w-full min-w-0 rounded-2xl p-6 space-y-5 ${containerClass}`}>
          <div className="flex flex-wrap gap-4 items-end">
            <div>
              <label className={labelClass}>Start Date</label>
              <input type="date" value={menuFilters.start} onChange={(e) => setMenuFilters((current) => ({ ...current, start: e.target.value }))} className={inputClass + " w-44"} />
            </div>
            <div>
              <label className={labelClass}>End Date</label>
              <input type="date" value={menuFilters.end} onChange={(e) => setMenuFilters((current) => ({ ...current, end: e.target.value }))} className={inputClass + " w-44"} />
            </div>
            <div>
              <label className={labelClass}>Category</label>
              <select value={menuFilters.category} onChange={(e) => setMenuFilters((current) => ({ ...current, category: e.target.value }))} className={inputClass + " w-40"}>
                <option value="ALL">All categories</option>
                {availableCategories.map((category) => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Search</label>
              <input type="text" value={menuFilters.search} onChange={(e) => setMenuFilters((current) => ({ ...current, search: e.target.value }))} placeholder="Menu item" className={inputClass + " w-52"} />
            </div>
            <div>
              <label className={labelClass}>Sort</label>
              <select value={menuFilters.sortBy} onChange={(e) => setMenuFilters((current) => ({ ...current, sortBy: e.target.value }))} className={inputClass + " w-40"}>
                <option value="gross_profit">Gross profit</option>
                <option value="net_sales">Net sales</option>
                <option value="cogs">Cost of goods sold</option>
                <option value="gross_profit_margin">Margin</option>
                <option value="menu_name">Menu item</option>
              </select>
            </div>
            <button onClick={loadMenuProfitability} disabled={menuProfitabilityLoading} className="bg-yellow-500 hover:bg-yellow-600 text-black font-black px-5 py-3 rounded-xl text-[10px] uppercase disabled:opacity-50 flex items-center gap-2">
              {menuProfitabilityLoading ? <Loader2 size={14} className="animate-spin" /> : 'Run report'}
            </button>
            <button onClick={exportMenuProfitabilityExcel} disabled={!menuProfitability || menuProfitabilityLoading} aria-label="Download menu profitability as Excel" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[10px] font-black uppercase text-emerald-800 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50">
              <FileSpreadsheet size={14} /> Excel
            </button>
            <button onClick={exportMenuProfitabilityPdf} disabled={!menuProfitability || menuProfitabilityLoading} aria-label="Download menu profitability as PDF" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[10px] font-black uppercase text-red-800 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50">
              <FileText size={14} /> PDF
            </button>
          </div>

          {menuProfitabilityError && <div className="text-red-500 text-sm">{menuProfitabilityError}</div>}

          {menuProfitability && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  ['Gross sales', menuProfitability.summary.totalGrossSales],
                  ['Approved voids', menuProfitability.summary.totalApprovedVoids],
                  ['Menu promotions', menuProfitability.summary.totalMenuDiscounts],
                  ['Special bill discounts', menuProfitability.summary.totalSpecialDiscounts],
                  ['Complimentary waivers', menuProfitability.summary.totalComplimentaryWaived],
                  ['Total discounts', menuProfitability.summary.totalDiscounts],
                  ['Net sales', menuProfitability.summary.totalNetSales],
                  ['Recipe COGS', menuProfitability.summary.totalCogs],
                  ['Direct purchase costs', menuProfitability.summary.totalDirectPurchaseCosts],
                  ['Total cost', menuProfitability.summary.totalCost],
                  ['Gross profit', menuProfitability.summary.grossProfit],
                  ['Gross margin', menuProfitability.summary.grossProfitMargin === null
                    ? 'COST REVIEW'
                    : `${Number(menuProfitability.summary.grossProfitMargin || 0).toFixed(1)}%`],
                ].map(([label, value]) => (
                  <div key={label} className="border-l-2 border-amber-500 bg-zinc-50 px-4 py-3 text-gray-900 dark:bg-zinc-800 dark:text-white">
                    <p className="text-[10px] font-black uppercase text-zinc-500">{label}</p>
                    <p className="mt-1 text-lg font-black">
                      {label.includes('margin') || value === null ? (value === null ? 'COST REVIEW' : value) : formatUGX(value)}
                    </p>
                  </div>
                ))}
              </div>

              <p className="text-xs text-gray-500 dark:text-gray-400">
                Scroll horizontally to view all report columns. Menu item names stay visible on the left.
              </p>
              <div ref={menuTableRef} tabIndex={0} aria-label="Menu profitability table" className="w-full max-w-full min-w-0 overflow-x-auto overscroll-x-contain">
                <table className="w-full min-w-[2050px] border-collapse whitespace-nowrap text-left text-sm text-gray-800 dark:text-gray-100">
                  <thead>
                    <tr className="border-b border-gray-200">
                      <th className="sticky left-0 z-20 min-w-[200px] bg-white px-3 py-2 text-gray-700 dark:bg-zinc-900 dark:text-gray-200">Menu item</th>
                      <th className="px-2 py-2">Category</th>
                      <th className="px-2 py-2">Qty sold</th>
                      <th className="px-2 py-2">Selling price</th>
                      <th className="px-2 py-2">Unit Purchase Cost</th>
                      <th className="px-2 py-2">Gross sales</th>
                      <th className="px-2 py-2">Approved voids</th>
                      <th className="px-2 py-2">Menu discount</th>
                      <th className="px-2 py-2">Special discount</th>
                      <th className="px-2 py-2">Complimentary waiver</th>
                      <th className="px-2 py-2">Net sales</th>
                      <th className="px-2 py-2">Total cost of goods sold</th>
                      <th className="px-2 py-2">Gross profit</th>
                      <th className="px-2 py-2">Margin</th>
                      <th className="px-2 py-2">Contribution</th>
                      <th className="px-2 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedMenuProfitabilityRows.map((row) => (
                      <tr key={`${row.menu_name}-${row.category}`} className="border-b border-gray-100 align-top">
                        <td className="sticky left-0 z-10 bg-white px-2 py-2 font-semibold dark:bg-zinc-900">{row.menu_name}</td>
                        <td className="px-2 py-2">{row.category}</td>
                        <td className="px-2 py-2">{Number(row.quantity_sold || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.selling_price || 0)}</td>
                        <td className="px-2 py-2">{row.is_recipe_based
                          ? '—'
                          : row.unit_purchase_cost !== null && row.unit_purchase_cost !== undefined
                            ? formatUGX(row.unit_purchase_cost)
                            : <span className="font-bold text-amber-700">COST MISSING</span>}</td>
                        <td className="px-2 py-2">{formatUGX(row.gross_sales || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.voided_sales || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.menu_discounts || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.special_discounts || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.complimentary_waived || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.net_sales || 0)}</td>
                        <td className="px-2 py-2">{row.has_cost_data
                          ? formatUGX(row.total_cogs ?? (Number(row.cogs || 0) + Number(row.direct_purchase_cost || 0)))
                          : 'COST REVIEW'}</td>
                        <td className="px-2 py-2 font-bold text-emerald-700">{row.has_cost_data ? formatUGX(row.gross_profit) : 'COST REVIEW'}</td>
                        <td className="px-2 py-2">{row.has_cost_data ? `${Number(row.gross_profit_margin || 0).toFixed(1)}%` : 'COST REVIEW'}</td>
                        <td className="px-2 py-2">{row.has_cost_data ? formatUGX(row.contribution) : 'COST REVIEW'}</td>
                        <td className="px-2 py-2"><span className={`rounded-full px-2 py-1 text-[10px] font-black uppercase ${!row.has_cost_data || Number(row.gross_profit || 0) < 0 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>{row.profitability_status || 'Profitable'}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {menuProfitabilityRows.length > 0 && (
                <Pagination
                  page={currentMenuProfitabilityPage}
                  pageSize={menuProfitabilityPageSize}
                  totalRecords={menuProfitabilityRows.length}
                  onPageChange={setMenuProfitabilityPage}
                  onPageSizeChange={(size) => {
                    setMenuProfitabilityPageSize(size);
                    setMenuProfitabilityPage(1);
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

    </div>
  );
}