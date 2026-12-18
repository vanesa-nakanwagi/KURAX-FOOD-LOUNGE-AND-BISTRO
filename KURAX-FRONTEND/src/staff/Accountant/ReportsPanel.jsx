import React, { useEffect, useState } from "react";
import { FileText, FileSpreadsheet, PlusCircle, Package, Calendar, Loader2, TrendingUp, Percent } from "lucide-react";
import * as XLSX from "xlsx";
import API_URL from "../../config/api";
import { downloadReportPdf } from "../reportExport";
import Pagination from "../components/Pagination";
import ComplimentaryItemsReport from "./ComplimentaryItemsReport";
import DiscountAuditReport from "./DiscountAuditReport";

function buildReportSections(reportType, data) {
  if (reportType === "income") {
    const revenueRows = (data.revenue || []).map((row) => [row.account_code, row.account_name, Number(row.amount || 0)]);
    const expenseRows = (data.expenses || []).map((row) => [row.account_code, row.account_name, Number(row.amount || 0)]);

    return [
      {
        title: "Revenue",
        columns: ["Account Code", "Account", "Amount (UGX)"],
        rows: [...revenueRows, ["", "Net Sales", Number(data.totalRevenue || 0)]],
      },
      {
        title: "Sales Adjustments",
        columns: ["Metric", "Amount (UGX)"],
        rows: [
          ["Gross Sales", Number(data.grossSales || 0)],
          ["Menu promotional discounts", Number(data.menuDiscounts || 0)],
          ["Special bill discounts", Number(data.specialBillDiscounts || 0)],
          ["Discounts", Number(data.totalDiscounts || 0)],
          ["Approved voids", Number(data.voidedSales ?? data.totalRefunds ?? 0)],
          ["Net Sales", Number(data.netSales ?? data.totalRevenue ?? 0)],
        ],
      },
      {
        title: "Cost of Goods Sold",
        columns: ["Account", "Amount (UGX)"],
        rows: [["Cost of goods sold", Number(data.costOfGoodsSold || 0)]],
      },
      {
        title: "Gross Profit",
        columns: ["Metric", "Amount"],
        rows: [
          ["Gross Profit (UGX)", Number(data.grossProfit || 0)],
          ["Gross Profit Margin", `${Number(data.grossProfitMargin || 0).toFixed(1)}%`],
        ],
      },
      {
        title: "Expenses",
        columns: ["Account Code", "Account", "Amount (UGX)"],
        rows: [...expenseRows, ["", "Total Operating Expenses", Number(data.totalOperatingExpenses ?? data.totalExpenses ?? 0)]],
      },
      {
        title: "Net Profit",
        columns: ["Metric", "Amount (UGX)"],
        rows: [["Net Profit", Number(data.netProfit || 0)]],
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
    Number(row.menu_discounts || 0),
    Number(row.special_discounts || 0),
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
        ['Menu promotional discounts (UGX)', Number(summary.totalMenuDiscounts || 0)],
        ['Special bill discounts (UGX)', Number(summary.totalSpecialDiscounts || 0)],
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
      columns: ['Menu item', 'Category', 'Qty sold', 'Selling price (UGX)', 'Unit Purchase Cost (UGX)', 'Gross sales (UGX)', 'Menu discount (UGX)', 'Special bill discount (UGX)', 'Net sales (UGX)', 'Total cost of goods sold (UGX)', 'Gross profit (UGX)', 'Margin (%)', 'Contribution (UGX)', 'Status'],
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

export default function ReportsPanel({ dark = false, initialDateRange, timeRange, onDateRangeChange, hideFinancialTabs = false }) {
  const [activeTab, setActiveTab] = useState(hideFinancialTabs ? "menu-profitability" : "reports");
  const [reportType, setReportType] = useState("income");
  const [dateRange, setDateRange] = useState(() => {
    if (initialDateRange?.start && initialDateRange?.end) return initialDateRange;
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const lastDay = String(new Date(year, now.getMonth() + 1, 0).getDate()).padStart(2, "0");
    return { start: `${year}-${month}-01`, end: `${year}-${month}-${lastDay}` };
  });
  const [reportData, setReportData] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [menuProfitability, setMenuProfitability] = useState(null);
  const [menuProfitabilityLoading, setMenuProfitabilityLoading] = useState(false);
  const [menuProfitabilityError, setMenuProfitabilityError] = useState("");
  const [menuProfitabilityPage, setMenuProfitabilityPage] = useState(1);
  const [menuProfitabilityPageSize, setMenuProfitabilityPageSize] = useState(10);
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
    if (initialDateRange?.start && initialDateRange?.end) setDateRange(initialDateRange);
  }, [initialDateRange?.start, initialDateRange?.end]);

  const updateDateRange = (nextRange) => {
    setDateRange(nextRange);
    onDateRangeChange?.(nextRange);
  };

  const [purchaseForm, setPurchaseForm] = useState({
    purchase_date: new Date().toISOString().split("T")[0],
    supplier: "",
    description: "",
    accounting_category_code: "",
    total_amount: "",
    invoice_number: "",
    notes: "",
    payments: [{ payment_method: "Cash", amount: "", external_reference: "" }],
  });
  const [savingPurchase, setSavingPurchase] = useState(false);
  const [purchaseOptions, setPurchaseOptions] = useState({ category_accounts: [], payment_methods: [] });
  const [purchaseRecords, setPurchaseRecords] = useState([]);
  const [purchaseRecordsLoading, setPurchaseRecordsLoading] = useState(true);
  const [purchaseError, setPurchaseError] = useState("");
  const [purchaseRequestId, setPurchaseRequestId] = useState(() => (
    globalThis.crypto?.randomUUID?.()
    || `purchase-${Date.now()}-${Math.random().toString(36).slice(2)}`
  ));

  const [snapshotForm, setSnapshotForm] = useState({
    snapshot_date: new Date().toISOString().split("T")[0],
    total_value: "",
    notes: ""
  });
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  const loadPurchaseRecords = async () => {
    const response = await fetch(`${API_URL}/api/accountant/purchases`, {
      headers: { "Content-Type": "application/json", ...staffAuthHeaders() },
    });
    if (!response.ok) throw new Error(await response.text());
    setPurchaseRecords(await response.json());
  };

  useEffect(() => {
    if (hideFinancialTabs) {
      setPurchaseRecordsLoading(false);
      return undefined;
    }
    let active = true;
    const loadPurchaseData = async () => {
      setPurchaseRecordsLoading(true);
      setPurchaseError("");
      try {
        const [optionsResponse, recordsResponse] = await Promise.all([
          fetch(`${API_URL}/api/accountant/purchases/options`, {
            headers: { "Content-Type": "application/json", ...staffAuthHeaders() },
          }),
          fetch(`${API_URL}/api/accountant/purchases`, {
            headers: { "Content-Type": "application/json", ...staffAuthHeaders() },
          }),
        ]);
        if (!optionsResponse.ok) throw new Error(await optionsResponse.text());
        if (!recordsResponse.ok) throw new Error(await recordsResponse.text());
        const [options, records] = await Promise.all([optionsResponse.json(), recordsResponse.json()]);
        if (!active) return;
        setPurchaseOptions(options);
        setPurchaseRecords(records);
        setPurchaseForm((current) => ({
          ...current,
          accounting_category_code: current.accounting_category_code || options.category_accounts[0]?.code || "",
        }));
      } catch (error) {
        if (active) setPurchaseError(error.message || "Could not load purchase records.");
      } finally {
        if (active) setPurchaseRecordsLoading(false);
      }
    };
    loadPurchaseData();
    return () => { active = false; };
  }, [hideFinancialTabs]);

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
      });
      if (menuFilters.category && menuFilters.category !== 'ALL') params.set('category', menuFilters.category);
      if (menuFilters.search) params.set('search', menuFilters.search);

      const res = await fetch(`${API_URL}/api/reports/menu-profitability?${params.toString()}`, {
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
    setReportData(null);
    setError("");
  };

  const savePurchase = async () => {
    if (!purchaseForm.purchase_date || !purchaseForm.supplier.trim() || !purchaseForm.description.trim()
      || !purchaseForm.accounting_category_code || !purchaseForm.total_amount) {
      alert("Date, supplier, description, category and total amount are required.");
      return;
    }
    const payments = purchaseForm.payments
      .filter((payment) => String(payment.amount).trim() !== "")
      .map(({ payment_method, amount, external_reference }) => ({
        payment_method,
        amount,
        external_reference,
      }));
    const totalPaid = payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    if (totalPaid > Number(purchaseForm.total_amount)) {
      alert("Initial payments cannot exceed the purchase total.");
      return;
    }
    setSavingPurchase(true);
    try {
      const res = await fetch(`${API_URL}/api/accountant/purchases`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...staffAuthHeaders() },
        body: JSON.stringify({
          ...purchaseForm,
          request_id: purchaseRequestId,
          payments,
        })
      });
      if (!res.ok) throw new Error(await res.text());
      const { purchase } = await res.json();
      setPurchaseForm({
        purchase_date: new Date().toISOString().split("T")[0],
        supplier: "",
        description: "",
        accounting_category_code: purchaseOptions.category_accounts[0]?.code || "",
        total_amount: "",
        invoice_number: "",
        notes: "",
        payments: [{ payment_method: "Cash", amount: "", external_reference: "" }],
      });
      setPurchaseRequestId(globalThis.crypto?.randomUUID?.()
        || `purchase-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      setPurchaseError("");
      alert(`Purchase recorded. Paid: ${formatUGX(purchase.amount_paid)}. Outstanding: ${formatUGX(purchase.outstanding_balance)}.`);
      try {
        await loadPurchaseRecords();
      } catch (error) {
        setPurchaseError(`Purchase saved, but the history refresh failed: ${error.message}`);
      }
    } catch (err) {
      setPurchaseError(err.message || "Could not record the purchase.");
      alert("Error: " + err.message);
    } finally {
      setSavingPurchase(false);
    }
  };

  const saveSnapshot = async () => {
    if (!snapshotForm.snapshot_date || !snapshotForm.total_value) {
      alert("Date and total inventory value are required");
      return;
    }
    setSavingSnapshot(true);
    try {
      const res = await fetch(`${API_URL}/api/accountant/inventory-snapshots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshotForm)
      });
      if (!res.ok) throw new Error(await res.text());
      alert("Inventory snapshot saved");
      setSnapshotForm({
        snapshot_date: new Date().toISOString().split("T")[0],
        total_value: "",
        notes: ""
      });
    } catch (err) {
      alert("Error: " + err.message);
    } finally {
      setSavingSnapshot(false);
    }
  };

  const getReportTitle = () => reportType === "income" ? "Income Statement" : "Balance Sheet";

  const handleExportPdf = () => {
    if (!reportData) return;
    const asOfDate = reportType === "balance";
    const dateLabel = dateRange.end || "latest";
    downloadReportPdf({
      filename: `${reportType}_report_${dateLabel}.pdf`,
      title: getReportTitle(),
      companyName: asOfDate ? "KURAX FOOD LOUNGE AND BISTRO" : "",
      periodText: `${asOfDate ? `As of: ${dateLabel}` : `Period: ${dateRange.start} to ${dateLabel}`}${timeRange?.start || timeRange?.end ? `, ${timeRange.start || "00:00"} to ${timeRange.end || "23:59"}` : ""}`,
      footerLabel: "Financial Report",
      from: dateRange.start,
      to: dateLabel,
      sections: buildReportSections(reportType, reportData),
    });
  };

  const handleExportExcel = () => {
    if (!reportData) return;
    const asOfDate = reportType === "balance";
    const rows = [
      [getReportTitle()],
      ...(asOfDate ? [["KURAX FOOD LOUNGE AND BISTRO"]] : []),
      [asOfDate ? "As of" : "Period start", asOfDate ? dateRange.end : dateRange.start],
      ...(!asOfDate ? [["Period end", dateRange.end]] : []),
      ...(timeRange?.start || timeRange?.end ? [["Time", `${timeRange.start || "00:00"} to ${timeRange.end || "23:59"}`]] : []),
      [],
    ];

    buildReportSections(reportType, reportData).forEach((section) => {
      rows.push([section.title], section.columns, ...section.rows, []);
    });

    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    worksheet["!cols"] = [{ wch: 38 }, { wch: 22 }, { wch: 22 }];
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
  const purchaseAmountPaid = purchaseForm.payments.reduce(
    (sum, payment) => sum + (Number(payment.amount) || 0),
    0
  );
  const purchaseOutstanding = Math.max(0, (Number(purchaseForm.total_amount) || 0) - purchaseAmountPaid);

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div>
        <h2 className={`text-2xl font-black uppercase leading-none ${textClass}`}>
          {hideFinancialTabs ? "Menu Profitability" : "Financial Reports & Inventory"}
        </h2>
        <p className="text-yellow-600 text-[13px] font-medium mt-1 italic">
          {hideFinancialTabs
            ? "Track menu performance and profit by category and item."
            : "Generate income statement / balance sheet • Record purchases • Log inventory snapshots"}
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
            onClick={() => setActiveTab("inventory")}
            className={`px-5 py-2 text-[10px] font-black uppercase tracking-wider transition-all
              ${activeTab === "inventory"
                ? "text-yellow-600 border-b-2 border-yellow-500"
                : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"}`}
          >
            <Package size={12} className="inline mr-1" /> Inventory Data Entry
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
        <div className={`rounded-2xl p-6 space-y-5 ${containerClass}`}>
          <div className="flex flex-wrap gap-4 items-end">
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
                onChange={(e) => updateDateRange({ ...dateRange, start: e.target.value })}
                className={inputClass + " w-44"}
              />
            </div>
            <div>
              <label className={labelClass}>End Date</label>
              <input
                type="date"
                value={dateRange.end}
                onChange={(e) => updateDateRange({ ...dateRange, end: e.target.value })}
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
              <header className="border-b border-gray-200 pb-4">
                <h3 className="text-xl font-black">{getReportTitle()}</h3>
                {reportType === "balance" && <p className="mt-1 text-sm font-semibold">KURAX FOOD LOUNGE AND BISTRO</p>}
                <p className="mt-1 text-sm text-gray-500">
                  {reportType === "balance"
                    ? `As of ${dateRange.end}`
                    : `${dateRange.start} to ${dateRange.end}`}
                </p>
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
        <div className={`rounded-2xl p-6 space-y-5 ${containerClass}`}>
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
                  ['Menu promotions', menuProfitability.summary.totalMenuDiscounts],
                  ['Special bill discounts', menuProfitability.summary.totalSpecialDiscounts],
                  ['Net sales', menuProfitability.summary.totalNetSales],
                  ['Recipe COGS', menuProfitability.summary.totalCogs],
                  ['Direct purchase costs', menuProfitability.summary.totalDirectPurchaseCosts],
                  ['Total cost', menuProfitability.summary.totalCost],
                  ['Gross profit', menuProfitability.summary.grossProfit],
                  ['Gross margin', menuProfitability.summary.grossProfitMargin === null
                    ? 'COST REVIEW'
                    : `${Number(menuProfitability.summary.grossProfitMargin || 0).toFixed(1)}%`],
                ].map(([label, value]) => (
                  <div key={label} className="border-l-2 border-amber-500 bg-zinc-50 px-4 py-3">
                    <p className="text-[10px] font-black uppercase text-zinc-500">{label}</p>
                    <p className="mt-1 text-lg font-black">
                      {label.includes('margin') || value === null ? (value === null ? 'COST REVIEW' : value) : formatUGX(value)}
                    </p>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[1200px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-200">
                      <th className="px-2 py-2">Menu item</th>
                      <th className="px-2 py-2">Category</th>
                      <th className="px-2 py-2">Qty sold</th>
                      <th className="px-2 py-2">Selling price</th>
                      <th className="px-2 py-2">Unit Purchase Cost</th>
                      <th className="px-2 py-2">Gross sales</th>
                      <th className="px-2 py-2">Menu discount</th>
                      <th className="px-2 py-2">Special discount</th>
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
                        <td className="px-2 py-2 font-semibold">{row.menu_name}</td>
                        <td className="px-2 py-2">{row.category}</td>
                        <td className="px-2 py-2">{Number(row.quantity_sold || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.selling_price || 0)}</td>
                        <td className="px-2 py-2">{row.is_recipe_based
                          ? '—'
                          : row.unit_purchase_cost !== null && row.unit_purchase_cost !== undefined
                            ? formatUGX(row.unit_purchase_cost)
                            : <span className="font-bold text-amber-700">COST MISSING</span>}</td>
                        <td className="px-2 py-2">{formatUGX(row.gross_sales || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.menu_discounts || 0)}</td>
                        <td className="px-2 py-2">{formatUGX(row.special_discounts || 0)}</td>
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

      {/* ========== TAB 2: INVENTORY DATA ENTRY ========== */}
      {!hideFinancialTabs && activeTab === "inventory" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Record Purchase */}
          <div className={`rounded-2xl p-6 space-y-4 ${containerClass}`}>
            <h3 className="text-[11px] font-black uppercase text-yellow-600 flex items-center gap-2">
              <PlusCircle size={14} /> Record Purchase
            </h3>
            <div className="space-y-3">
              <input
                type="date"
                value={purchaseForm.purchase_date}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, purchase_date: e.target.value }))}
                className={inputClass}
              />
              <input
                type="text"
                placeholder="Supplier *"
                value={purchaseForm.supplier}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, supplier: e.target.value }))}
                className={inputClass}
              />
              <input
                type="text"
                placeholder="Purchase description / item *"
                value={purchaseForm.description}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, description: e.target.value }))}
                className={inputClass}
              />
              <select
                value={purchaseForm.accounting_category_code}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, accounting_category_code: e.target.value }))}
                className={inputClass}
              >
                <option value="">Select expense or asset category *</option>
                {purchaseOptions.category_accounts.map((account) => (
                  <option key={account.code} value={account.code}>
                    {account.code} - {account.name} ({account.category})
                  </option>
                ))}
              </select>
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Purchase total (UGX) *"
                value={purchaseForm.total_amount}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, total_amount: e.target.value }))}
                className={inputClass}
              />
              <input
                type="text"
                placeholder="Invoice Number (optional)"
                value={purchaseForm.invoice_number}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, invoice_number: e.target.value }))}
                className={inputClass}
              />
              <div className="space-y-3 rounded-xl border border-gray-200 dark:border-white/10 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-black uppercase text-gray-600 dark:text-gray-300">Initial payments (optional)</p>
                  <button
                    type="button"
                    onClick={() => setPurchaseForm((current) => ({
                      ...current,
                      payments: [...current.payments, { payment_method: "Cash", amount: "", external_reference: "" }],
                    }))}
                    className="text-[10px] font-black uppercase text-yellow-700"
                  >
                    Add method
                  </button>
                </div>
                {purchaseForm.payments.map((payment, index) => (
                  <div key={`${index}-${purchaseForm.payments.length}`} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
                    <select
                      value={payment.payment_method}
                      onChange={(e) => setPurchaseForm((current) => ({
                        ...current,
                        payments: current.payments.map((row, rowIndex) => rowIndex === index
                          ? { ...row, payment_method: e.target.value }
                          : row),
                      }))}
                      className={inputClass}
                    >
                      {purchaseOptions.payment_methods.map((method) => (
                        <option key={method.payment_method} value={method.payment_method}>{method.payment_method}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder="Amount paid (UGX)"
                      value={payment.amount}
                      onChange={(e) => setPurchaseForm((current) => ({
                        ...current,
                        payments: current.payments.map((row, rowIndex) => rowIndex === index
                          ? { ...row, amount: e.target.value }
                          : row),
                      }))}
                      className={inputClass}
                    />
                    <button
                      type="button"
                      aria-label="Remove payment method"
                      onClick={() => setPurchaseForm((current) => ({
                        ...current,
                        payments: current.payments.filter((_, rowIndex) => rowIndex !== index),
                      }))}
                      className="rounded-lg px-3 text-xs font-black text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                    >
                      Remove
                    </button>
                    <input
                      type="text"
                      placeholder="Payment reference (optional)"
                      value={payment.external_reference}
                      onChange={(e) => setPurchaseForm((current) => ({
                        ...current,
                        payments: current.payments.map((row, rowIndex) => rowIndex === index
                          ? { ...row, external_reference: e.target.value }
                          : row),
                      }))}
                      className={`${inputClass} sm:col-span-2`}
                    />
                  </div>
                ))}
                <div className="flex flex-wrap justify-between gap-2 text-xs font-bold">
                  <span>Paid now: {formatUGX(purchaseAmountPaid)}</span>
                  <span>Outstanding: {formatUGX(purchaseOutstanding)}</span>
                </div>
              </div>
              <textarea
                placeholder="Notes (optional)"
                value={purchaseForm.notes}
                onChange={(e) => setPurchaseForm((current) => ({ ...current, notes: e.target.value }))}
                className={inputClass + " resize-none h-20"}
              />
              <button
                onClick={savePurchase}
                disabled={savingPurchase || !purchaseOptions.category_accounts.length}
                className="w-full bg-yellow-500 hover:bg-yellow-600 text-black font-black py-3 rounded-xl text-[10px] uppercase disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {savingPurchase ? <Loader2 size={14} className="animate-spin" /> : "Save Purchase"}
              </button>
            </div>
          </div>

          <div className={`rounded-2xl p-6 space-y-4 ${containerClass} lg:col-span-2`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className={`text-[11px] font-black uppercase ${textClass}`}>Purchase records and payment history</h3>
                <p className="mt-1 text-xs text-gray-500">Outstanding balances can be settled from the Cashbook supplier payment screen.</p>
              </div>
              {purchaseRecordsLoading && <Loader2 size={16} className="animate-spin text-yellow-600" />}
            </div>
            {purchaseError && <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700">{purchaseError}</p>}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-xs">
                <thead className="border-b border-gray-200 text-[9px] uppercase text-gray-500 dark:border-white/10">
                  <tr>
                    <th className="px-2 py-2">Date / supplier</th>
                    <th className="px-2 py-2">Purchase</th>
                    <th className="px-2 py-2">Category</th>
                    <th className="px-2 py-2">Total</th>
                    <th className="px-2 py-2">Paid</th>
                    <th className="px-2 py-2">Balance</th>
                    <th className="px-2 py-2">Status</th>
                    <th className="px-2 py-2">Payment history</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-white/5">
                  {purchaseRecords.map((record) => (
                    <tr key={`${record.source}-${record.id}`} className="align-top">
                      <td className="px-2 py-3">
                        <div className="font-bold">{record.purchase_date}</div>
                        <div>{record.supplier || "Supplier not recorded"}</div>
                        {record.invoice_number && <div className="text-[10px] text-gray-500">Invoice: {record.invoice_number}</div>}
                      </td>
                      <td className="px-2 py-3">{record.description || record.notes || "Legacy purchase"}</td>
                      <td className="px-2 py-3">{record.category_name || "Unavailable"}</td>
                      <td className="px-2 py-3">{formatUGX(record.total_amount)}</td>
                      <td className="px-2 py-3">{record.amount_paid === null ? "—" : formatUGX(record.amount_paid)}</td>
                      <td className="px-2 py-3">{record.outstanding_balance === null ? "—" : formatUGX(record.outstanding_balance)}</td>
                      <td className="px-2 py-3">
                        <span className={`rounded-full px-2 py-1 text-[9px] font-black uppercase ${record.status === "Paid"
                          ? "bg-emerald-100 text-emerald-700"
                          : record.status === "Unpaid" || record.status === "Partially Paid"
                            ? "bg-amber-100 text-amber-700"
                            : "bg-gray-100 text-gray-600"}`}>
                          {record.status}
                        </span>
                      </td>
                      <td className="max-w-[360px] px-2 py-3">
                        {record.payments?.length
                          ? record.payments.map((payment) => (
                            <div key={payment.id} className="mb-1">
                              <span className="font-bold">{formatUGX(payment.amount)} · {payment.payment_method}</span>
                              <span className="text-gray-500"> · {payment.transaction_date} · {payment.reference} · {payment.created_by}</span>
                              {payment.external_reference && <span className="text-gray-500"> · Ref: {payment.external_reference}</span>}
                              {payment.status === "Reversed" && <span className="ml-1 font-bold text-red-600">Reversed</span>}
                              <div className="text-[10px] text-gray-500">Balance after: {formatUGX(payment.remaining_balance_after)}</div>
                            </div>
                          ))
                          : <span className="text-gray-500">No payments recorded</span>}
                      </td>
                    </tr>
                  ))}
                  {!purchaseRecordsLoading && !purchaseRecords.length && (
                    <tr><td colSpan="8" className="px-2 py-6 text-center text-gray-500">No purchase records found.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Inventory Snapshot */}
          <div className={`rounded-2xl p-6 space-y-4 ${containerClass}`}>
            <h3 className="text-[11px] font-black uppercase text-emerald-600 flex items-center gap-2">
              <Calendar size={14} /> Inventory Snapshot (Total Stock Value)
            </h3>
            <div className="space-y-3">
              <input
                type="date"
                value={snapshotForm.snapshot_date}
                onChange={(e) => setSnapshotForm({ ...snapshotForm, snapshot_date: e.target.value })}
                className={inputClass}
              />
              <input
                type="number"
                placeholder="Total Inventory Value (UGX) *"
                value={snapshotForm.total_value}
                onChange={(e) => setSnapshotForm({ ...snapshotForm, total_value: e.target.value })}
                className={inputClass}
              />
              <textarea
                placeholder="Notes (e.g., physical count done by ...)"
                value={snapshotForm.notes}
                onChange={(e) => setSnapshotForm({ ...snapshotForm, notes: e.target.value })}
                className={inputClass + " resize-none h-24"}
              />
              <button
                onClick={saveSnapshot}
                disabled={savingSnapshot}
                className="w-full bg-emerald-500 hover:bg-emerald-600 text-white font-black py-3 rounded-xl text-[10px] uppercase disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {savingSnapshot ? <Loader2 size={14} className="animate-spin" /> : "Save Snapshot"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}