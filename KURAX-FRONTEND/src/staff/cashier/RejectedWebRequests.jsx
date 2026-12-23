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

function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-UG", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Kampala",
  }).format(date);
}

function getItemsSummary(items) {
  let parsed = items;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      console.error("Could not parse rejected web request items:", error);
      return "Item details unavailable";
    }
  }
  if (!Array.isArray(parsed)) return "Item details unavailable";
  return parsed.map((item) => `${item.name || item.menu_name || "Item"} × ${item.quantity || 1}`).join(", ");
}

const PRESETS = [
  ["today", "Today"],
  ["week", "This week"],
  ["month", "This month"],
  ["custom", "Custom range"],
];

export default function RejectedWebRequests() {
  const { businessDate } = useData();
  const activeBusinessDate = businessDate || businessDateString(new Date());
  const [preset, setPreset] = useState("today");
  const [range, setRange] = useState(() => currentRange("today", activeBusinessDate));
  const [requests, setRequests] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (preset !== "custom") setRange(currentRange(preset, activeBusinessDate));
  }, [activeBusinessDate, preset]);

  const invalidRange = !range.startDate || !range.endDate || range.startDate > range.endDate;
  const loadRequests = useCallback(async (signal) => {
    if (invalidRange) {
      setError("Choose a valid date range.");
      setRequests(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        startDate: range.startDate,
        endDate: range.endDate,
      });
      const response = await fetch(`${API_URL}/api/cashier-ops/rejected-public-requests?${params}`, {
        headers: cashierAuthHeaders(),
        cache: "no-store",
        signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Unable to load rejected website requests.");
      if (!Array.isArray(result)) throw new Error("The rejected requests response was not a list.");
      setRequests(result);
    } catch (loadError) {
      if (loadError.name !== "AbortError") {
        setError(loadError.message || "Unable to load rejected website requests.");
        setRequests(null);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [invalidRange, range.endDate, range.startDate]);

  useEffect(() => {
    const controller = new AbortController();
    void loadRequests(controller.signal);
    return () => controller.abort();
  }, [loadRequests, refreshKey]);

  const summary = useMemo(() => ({
    count: requests?.length || 0,
    total: (requests || []).reduce((sum, request) => sum + Number(request.amount || 0), 0),
  }), [requests]);

  function choosePreset(value) {
    setPreset(value);
    if (value !== "custom") setRange(currentRange(value, activeBusinessDate));
  }

  function downloadExcel() {
    if (!requests) return;
    try {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        ["Reporting period", `${range.startDate} to ${range.endDate}`],
        ["Rejected requests", summary.count],
        ["Total rejected order value", summary.total],
      ]), "Summary");
      const details = requests.map((request) => ({
        "Rejected at": formatDateTime(request.rejected_at),
        "Order reference": request.public_order_ref,
        Customer: request.customer_name,
        Email: request.customer_email,
        Phone: request.mobile_money_number,
        Provider: request.payment_provider,
        "Delivery type": request.delivery_type,
        Location: [request.city, request.location_desc].filter(Boolean).join(" · "),
        Items: getItemsSummary(request.order_items),
        "Order total (UGX)": Number(request.amount || 0),
        "Rejection reason": request.public_reject_reason || "",
        "Rejected by": request.rejected_by || "",
      }));
      XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.json_to_sheet(details.length ? details : [{ Message: "No rejected requests for this period" }]),
        "Rejected Requests",
      );
      XLSX.writeFile(workbook, `rejected-web-requests-${range.startDate}-to-${range.endDate}.xlsx`);
    } catch (downloadError) {
      setError(downloadError.message || "Could not download the Excel report.");
    }
  }

  function downloadPdf() {
    if (!requests) return;
    try {
      downloadReportPdf({
        filename: `rejected-web-requests-${range.startDate}-to-${range.endDate}.pdf`,
        title: "Rejected Website Requests",
        companyName: "Kurax Food Lounge & Bistro",
        periodText: `Period: ${range.startDate} to ${range.endDate} | Requests: ${summary.count} | Total: ${formatAmount(summary.total)}`,
        from: range.startDate,
        to: range.endDate,
        footerLabel: "Rejected Web Requests",
        orientation: "landscape",
        sections: [{
          title: "Rejected requests",
          columns: ["Rejected at", "Reference", "Customer", "Phone", "Provider", "Items", "Amount", "Reason", "Rejected by"],
          rows: requests.map((request) => [
            formatDateTime(request.rejected_at),
            request.public_order_ref || "",
            request.customer_name || "",
            request.mobile_money_number || "",
            request.payment_provider || "",
            getItemsSummary(request.order_items),
            formatAmount(request.amount),
            request.public_reject_reason || "",
            request.rejected_by || "",
          ]),
        }],
      });
    } catch (downloadError) {
      setError(downloadError.message || "Could not download the PDF report.");
    }
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-black/10 bg-white p-5 shadow-sm md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2 text-red-600">
            <FileText size={18} />
            <h2 className="text-xl font-black text-zinc-900">Rejected Web Requests</h2>
          </div>
          <p className="mt-1 text-sm text-zinc-500">
            {requests
              ? `${formatDate(range.startDate)} – ${formatDate(range.endDate)} · ${summary.count} request${summary.count === 1 ? "" : "s"} · ${formatAmount(summary.total)}`
              : "Review rejected public website payment requests"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setRefreshKey((value) => value + 1)}
            aria-label="Refresh rejected requests"
            className="rounded-xl border border-zinc-200 p-2 text-zinc-600 hover:bg-zinc-50"
          >
            <RefreshCw size={17} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={downloadPdf}
            disabled={!requests || loading}
            className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
          >
            <FileText size={16} /> PDF
          </button>
          <button
            type="button"
            onClick={downloadExcel}
            disabled={!requests || loading}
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
      {loading && <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm font-semibold text-zinc-500">Loading rejected requests…</div>}
      {!loading && requests && (
        <div className="overflow-hidden rounded-2xl border border-black/10 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="bg-zinc-50 text-xs uppercase text-zinc-500">
                <tr>
                  {["Rejected at", "Reference / customer", "Contact", "Items", "Amount", "Reason", "Rejected by"].map((heading) => (
                    <th key={heading} className="px-4 py-3 font-black">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {requests.map((request) => (
                  <tr key={request.id} className="align-top text-zinc-700">
                    <td className="whitespace-nowrap px-4 py-3">{formatDateTime(request.rejected_at)}</td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs font-bold text-red-700">{request.public_order_ref}</div>
                      <div className="mt-1 font-bold text-zinc-900">{request.customer_name}</div>
                      <div className="text-xs text-zinc-500">{request.delivery_type}{request.city ? ` · ${request.city}` : ""}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div>{request.mobile_money_number}</div>
                      <div className="text-xs text-zinc-500">{request.payment_provider}</div>
                    </td>
                    <td className="max-w-sm whitespace-normal px-4 py-3">{getItemsSummary(request.order_items)}</td>
                    <td className="whitespace-nowrap px-4 py-3 font-black">{formatAmount(request.amount)}</td>
                    <td className="max-w-xs whitespace-normal px-4 py-3 text-red-700">{request.public_reject_reason || "—"}</td>
                    <td className="px-4 py-3">{request.rejected_by || "—"}</td>
                  </tr>
                ))}
                {requests.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-12 text-center text-zinc-500">No rejected website requests for this period.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
