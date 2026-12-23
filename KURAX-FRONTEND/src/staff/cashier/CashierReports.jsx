import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, FileSpreadsheet, FileText, RefreshCw } from "lucide-react";
import * as XLSX from "xlsx";
import API_URL from "../../config/api";
import { cashierAuthHeaders } from "./cashierApi";
import { downloadReportPdf } from "../reportExport";
import { useData } from "../../customer/components/context/DataContext";

function businessDateString(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function currentRange(preset, baseDate = businessDateString(new Date())) {
  const end = new Date(`${baseDate}T00:00:00.000Z`);
  const start = new Date(end);
  if (preset === "yesterday") {
    start.setUTCDate(start.getUTCDate() - 1);
    const yesterday = start.toISOString().slice(0, 10);
    return { startDate: yesterday, endDate: yesterday };
  }
  if (preset === "week") {
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  } else if (preset === "month") {
    start.setUTCDate(1);
  }
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
}

function formatAmount(value) {
  return `UGX ${Number(value || 0).toLocaleString("en-UG")}`;
}

function formatDate(value) {
  if (!value) return "—";
  return new Date(`${value}T00:00:00`).toLocaleDateString("en-UG", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const PRESETS = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week", "This week"],
  ["month", "This month"],
  ["custom", "Custom range"],
];

export default function CashierReports() {
  const { businessDate } = useData();
  const activeBusinessDate = businessDate || businessDateString(new Date());
  const [preset, setPreset] = useState("today");
  const [range, setRange] = useState(() => currentRange("today", activeBusinessDate));
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (preset !== "custom") setRange(currentRange(preset, activeBusinessDate));
  }, [activeBusinessDate, preset]);

  const loadReport = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        startDate: range.startDate,
        endDate: range.endDate,
      });
      const response = await fetch(`${API_URL}/api/cashier-ops/reports?${params}`, {
        headers: cashierAuthHeaders(),
        cache: "no-store",
        signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Unable to load your report.");
      setReport(result);
    } catch (loadError) {
      if (loadError.name !== "AbortError") {
        setError(loadError.message || "Unable to load your report.");
        setReport(null);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [range.startDate, range.endDate]);

  useEffect(() => {
    const controller = new AbortController();
    void loadReport(controller.signal);
    return () => controller.abort();
  }, [loadReport, refreshKey]);

  const summaryRows = useMemo(() => {
    if (!report) return [];
    const summary = report.summary;
    return [
      ["Transactions processed", summary.transactionCount],
      ["Total collected", formatAmount(summary.totalCollected)],
      ["Cash collections", formatAmount(summary.cash)],
      ["Mobile Money collections", formatAmount(summary.mobileMoney)],
      ["Card collections", formatAmount(summary.card)],
      ["Split payments", summary.splitPayments],
      ["Credit settlements", formatAmount(summary.creditSettlements)],
      ["Refunds and reversals", formatAmount(summary.refunds)],
      ["Complimentary items approved", summary.complimentaryItems],
      ["Complimentary value waived", formatAmount(summary.complimentaryWaived)],
      ["Petty cash expenses logged", formatAmount(summary.pettyCashExpenses)],
      ["Petty cash expense reversals", formatAmount(summary.pettyCashExpenseReversals)],
      ["Other cashier expenses logged", formatAmount(summary.cashierExpenses)],
      ["Other expense reversals", formatAmount(summary.expenseReversals)],
      ["Net collected", formatAmount(summary.netCollected)],
    ];
  }, [report]);

  function choosePreset(value) {
    setPreset(value);
    if (value !== "custom") setRange(currentRange(value, activeBusinessDate));
  }

  function downloadExcel() {
    if (!report) return;
    const workbook = XLSX.utils.book_new();
    const summary = [
      ["Cashier", report.cashierName],
      ["Reporting period", `${report.startDate} to ${report.endDate}`],
      ...summaryRows,
    ];
    const details = report.transactions.map((transaction) => ({
      Date: transaction.date,
      Time: transaction.timestamp ? new Date(transaction.timestamp).toLocaleTimeString() : "",
      Reference: transaction.reference,
      Type: transaction.type,
      Amount: transaction.amount,
      Method: transaction.method,
      Status: transaction.status,
      Notes: transaction.note || "",
    }));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summary), "Summary");
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(details.length ? details : [{ Message: "No transactions for this period" }]),
      "Transactions",
    );
    XLSX.writeFile(workbook, `cashier-report-${report.startDate}-to-${report.endDate}.xlsx`);
  }

  function downloadPdf() {
    if (!report) return;
    downloadReportPdf({
      filename: `cashier-report-${report.startDate}-to-${report.endDate}.pdf`,
      title: "Cashier Performance & Transaction Report",
      companyName: "Kurax Food Lounge & Bistro",
      periodText: `Cashier: ${report.cashierName} | Period: ${report.startDate} to ${report.endDate}`,
      from: report.startDate,
      to: report.endDate,
      footerLabel: "Cashier Report",
      orientation: "landscape",
      sections: [
        { title: "Transaction summary", columns: ["Metric", "Value"], rows: summaryRows },
        {
          title: "Transaction history",
          columns: ["Date", "Time", "Reference", "Type", "Amount", "Method", "Status"],
          rows: report.transactions.map((transaction) => [
            transaction.date,
            transaction.timestamp ? new Date(transaction.timestamp).toLocaleTimeString() : "",
            transaction.reference,
            transaction.type,
            formatAmount(transaction.amount),
            transaction.method,
            transaction.status,
          ]),
        },
      ],
    });
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-black/10 bg-white p-5 shadow-sm md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2 text-yellow-600">
            <FileText size={18} />
            <h2 className="text-xl font-black text-zinc-900">My Reports</h2>
          </div>
          <p className="mt-1 text-sm text-zinc-500">
            {report?.cashierName ? `Cashier: ${report.cashierName}` : "Your own cashier transactions"}
            {report ? ` · ${formatDate(report.startDate)} – ${formatDate(report.endDate)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setRefreshKey((value) => value + 1)}
            aria-label="Refresh report"
            className="rounded-xl border border-zinc-200 p-2 text-zinc-600 hover:bg-zinc-50"
          >
            <RefreshCw size={17} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={downloadPdf}
            disabled={!report || loading}
            className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
          >
            <FileText size={16} /> PDF
          </button>
          <button
            type="button"
            onClick={downloadExcel}
            disabled={!report || loading}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
          >
            <FileSpreadsheet size={16} /> Excel
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => choosePreset(value)}
            className={`rounded-full px-4 py-2 text-sm font-bold ${
              preset === value ? "bg-yellow-400 text-black" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
            }`}
          >
            {label}
          </button>
        ))}
        {preset === "custom" && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white p-2">
            <CalendarDays size={16} className="text-zinc-500" />
            <input
              aria-label="Start date"
              type="date"
              value={range.startDate}
              onChange={(event) => setRange((current) => ({ ...current, startDate: event.target.value }))}
              className="rounded-lg border border-zinc-200 px-2 py-1 text-sm"
            />
            <span className="text-zinc-400">to</span>
            <input
              aria-label="End date"
              type="date"
              value={range.endDate}
              onChange={(event) => setRange((current) => ({ ...current, endDate: event.target.value }))}
              className="rounded-lg border border-zinc-200 px-2 py-1 text-sm"
            />
          </div>
        )}
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">{error}</div>}
      {loading && <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm font-semibold text-zinc-500">Loading report…</div>}
      {!loading && report && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {summaryRows.map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-2xl border border-black/10 bg-white p-4 shadow-sm">
                <p className="text-xs font-bold uppercase tracking-wide text-zinc-500">{label}</p>
                <p className="mt-2 break-words text-lg font-black text-zinc-900">{value}</p>
              </div>
            ))}
          </div>

          <div className="overflow-hidden rounded-2xl border border-black/10 bg-white shadow-sm">
            <div className="border-b border-zinc-100 px-5 py-4">
              <h3 className="font-black text-zinc-900">Transaction history</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead className="bg-zinc-50 text-xs uppercase text-zinc-500">
                  <tr>
                    {["Date / time", "Reference", "Type", "Amount", "Method", "Status"].map((heading) => (
                      <th key={heading} className="px-4 py-3 font-black">{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {report.transactions.map((transaction) => (
                    <tr key={transaction.id} className="text-zinc-700">
                      <td className="px-4 py-3">
                        <div className="font-bold">{formatDate(transaction.date)}</div>
                        <div className="text-xs text-zinc-500">
                          {transaction.timestamp ? new Date(transaction.timestamp).toLocaleTimeString() : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{transaction.reference}</td>
                      <td className="px-4 py-3">{transaction.type}</td>
                      <td className="px-4 py-3 font-bold">{formatAmount(transaction.amount)}</td>
                      <td className="px-4 py-3">{transaction.method}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                          transaction.status === "Confirmed" ? "bg-emerald-50 text-emerald-700" :
                            transaction.status === "Rejected" || transaction.status === "Reversed" ? "bg-red-50 text-red-700" :
                              "bg-zinc-100 text-zinc-600"
                        }`}>{transaction.status}</span>
                        {transaction.note && <div className="mt-1 max-w-xs truncate text-xs text-zinc-500">{transaction.note}</div>}
                      </td>
                    </tr>
                  ))}
                  {report.transactions.length === 0 && (
                    <tr><td colSpan={6} className="px-4 py-12 text-center text-zinc-500">No transactions for this period.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
