import React, { useState, useEffect, useCallback } from "react";
import {
  Bike, ChevronDown, ChevronUp, RefreshCw,
  Phone, MapPin, Clock, CheckCircle2, Package,
  AlertTriangle, ChevronLeft, ChevronRight, Download,
  FileText, CalendarDays
} from "lucide-react";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import API_URL from "../../../config/api";
import { useData } from "../../../customer/components/context/DataContext";

// ─── STATUS CONFIG ────────────────────────────────────────────────────────────
const STATUS = {
  pending:   { label: "Pending",    color: "text-yellow-700",  bg: "bg-yellow-50 border-yellow-200"  },
  out:       { label: "On the Way", color: "text-orange-700",  bg: "bg-orange-50 border-orange-200"  },
  delivered: { label: "Delivered",  color: "text-blue-700",    bg: "bg-blue-50 border-blue-200"    },
  paid:      { label: "Paid ✓",     color: "text-emerald-700", bg: "bg-emerald-50 border-emerald-200" },
  collected: { label: "Collected",  color: "text-emerald-700", bg: "bg-emerald-50 border-emerald-200" },
};

function fmtTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function fmtDate(str) {
  if (!str) return "";
  const [y, m, d] = str.split("-");
  return `${d}/${m}/${y}`;
}

function kampalaToday() {
  const now = new Date();
  const offset = 3 * 60 * 60 * 1000;
  const eatNow = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + offset);
  return eatNow.toISOString().split("T")[0];
}

function prevDay(d) {
  const dt = new Date(`${d}T00:00:00.000Z`); dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().split("T")[0];
}

function nextDay(d) {
  const dt = new Date(`${d}T00:00:00.000Z`); dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().split("T")[0];
}

export default function RiderLedger() {
  const { businessDate } = useData();
  const activeBusinessDate = businessDate || kampalaToday();
  const [period,   setPeriod]   = useState("daily");
  const [date,     setDate]     = useState(activeBusinessDate);
  const [customStart, setCustomStart] = useState(activeBusinessDate);
  const [customEnd, setCustomEnd] = useState(activeBusinessDate);
  const [riderFilter, setRiderFilter] = useState("");
  const [riders, setRiders] = useState([]);
  const [data,     setData]     = useState(null);
  const [loading,  setLoading]  = useState(true);
  const [expanded, setExpanded] = useState({});

  useEffect(() => {
    if (period !== "custom") setDate(activeBusinessDate);
  }, [activeBusinessDate, period]);

  const getRange = useCallback(() => {
    if (period === "custom") {
      return {
        startDate: customStart,
        endDate: customEnd >= customStart ? customEnd : customStart,
      };
    }
    if (period === "weekly") {
      const selected = new Date(`${date}T00:00:00.000Z`);
      const day = selected.getUTCDay();
      const mondayOffset = day === 0 ? -6 : 1 - day;
      const monday = new Date(selected);
      monday.setUTCDate(selected.getUTCDate() + mondayOffset);
      const sunday = new Date(monday);
      sunday.setUTCDate(monday.getUTCDate() + 6);
      return {
        startDate: monday.toISOString().split("T")[0],
        endDate: sunday.toISOString().split("T")[0],
      };
    }
    if (period === "monthly") {
      const [year, month] = date.split("-").map(Number);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return {
        startDate: `${year}-${String(month).padStart(2, "0")}-01`,
        endDate: `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
      };
    }
    return { startDate: date, endDate: date };
  }, [period, date, customStart, customEnd]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const range = getRange();
      const params = new URLSearchParams({
        startDate: range.startDate,
        endDate: range.endDate,
      });
      if (riderFilter) params.set("riderId", riderFilter);
      const res  = await fetch(`${API_URL}/api/delivery/rider-ledger?${params}`);
      const json = await res.json();
      setData(json);
    } catch (err) {
      console.error("Ledger fetch error:", err);
    } finally {
      setLoading(false);
    }
  }, [getRange, riderFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch(`${API_URL}/api/delivery/riders?includeInactive=1`)
      .then(res => res.json())
      .then(result => setRiders(Array.isArray(result) ? result : []))
      .catch(() => setRiders([]));
  }, []);

  const toggleRider = (id) => setExpanded(prev => ({ ...prev, [id]: !prev[id] }));
  const isToday     = date === activeBusinessDate;

  const ledger      = data?.ledger || [];
  const totalCollected = ledger.reduce((s, r) => s + Number(r.collected || 0), 0);
  const totalOrders    = ledger.reduce((s, r) => s + Number(r.total_orders || 0), 0);
  const totalPaid      = ledger.reduce((s, r) => s + Number(r.paid_orders || 0), 0);
  const range = getRange();

  const downloadCsv = () => {
    const rows = [["Rider", "Period", "Orders", "Paid Orders", "Gross Total", "Collected", "Outstanding"]];
    ledger.forEach(rider => {
      const collected = Number(rider.collected || 0);
      const gross = Number(rider.gross_total || 0);
      rows.push([
        rider.rider_name,
        `${range.startDate} to ${range.endDate}`,
        Number(rider.total_orders || 0),
        Number(rider.paid_orders || 0),
        gross,
        collected,
        Math.max(gross - collected, 0),
      ]);
    });
    const csv = rows.map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rider-report-${range.startDate}-to-${range.endDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const downloadPdf = () => {
    const doc = new jsPDF({ orientation: "landscape" });
    doc.setFontSize(16);
    doc.text("Kurax Rider Collection Report", 14, 16);
    doc.setFontSize(9);
    doc.text(`Period: ${range.startDate} to ${range.endDate}`, 14, 23);

    autoTable(doc, {
      startY: 28,
      head: [["Rider", "Orders", "Paid", "Gross Total", "Collected", "Outstanding"]],
      body: ledger.map(rider => {
        const collected = Number(rider.collected || 0);
        const gross = Number(rider.gross_total || 0);
        return [
          rider.rider_name,
          Number(rider.total_orders || 0),
          Number(rider.paid_orders || 0),
          `UGX ${gross.toLocaleString()}`,
          `UGX ${collected.toLocaleString()}`,
          `UGX ${Math.max(gross - collected, 0).toLocaleString()}`,
        ];
      }),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [234, 179, 8], textColor: [0, 0, 0] },
    });

    ledger.forEach(rider => {
      const collections = rider.collections || [];
      if (!collections.length) return;
      doc.addPage();
      doc.setFontSize(13);
      doc.text(`${rider.rider_name} - Collections`, 14, 16);
      autoTable(doc, {
        startY: 22,
        head: [["Date", "Order", "Client", "Method", "Amount"]],
        body: collections.map(row => [
          row.collection_date ? fmtDate(row.collection_date) : "—",
          row.order_id ? `#${row.order_id}` : "—",
          row.client_name || "—",
          row.method || "—",
          `UGX ${Number(row.amount || 0).toLocaleString()}`,
        ]),
        styles: { fontSize: 8 },
        headStyles: { fillColor: [234, 179, 8], textColor: [0, 0, 0] },
      });
    });

    doc.save(`rider-report-${range.startDate}-to-${range.endDate}.pdf`);
  };

  return (
    <div className="space-y-4">
      {/* Date Navigator */}
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <p className="text-[9px] font-black uppercase tracking-[0.2em] text-gray-500 mb-0.5">Delivery</p>
          <h3 className="text-xl font-black uppercase italic text-gray-900">Rider Ledger</h3>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <div className="flex rounded-xl border border-gray-200 bg-white p-1">
            {[
              ["daily", "Daily"],
              ["weekly", "Weekly"],
              ["monthly", "Monthly"],
              ["custom", "Custom"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() => setPeriod(value)}
                className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all ${
                  period === value ? "bg-yellow-500 text-black" : "text-gray-500 hover:bg-gray-50"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {period === "daily" && (
            <div className="flex items-center gap-1">
              <button onClick={() => setDate(prevDay(date))} className="p-2 rounded-xl border border-gray-200 bg-white text-gray-500">
                <ChevronLeft size={14}/>
              </button>
              <input
                type="date"
                value={date}
                max={activeBusinessDate}
                onChange={event => setDate(event.target.value)}
                className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold"
              />
              <button onClick={() => setDate(nextDay(date))} disabled={isToday} className="p-2 rounded-xl border border-gray-200 bg-white text-gray-500 disabled:opacity-30">
                <ChevronRight size={14}/>
              </button>
            </div>
          )}
          {period === "weekly" && (
            <input type="date" value={date} onChange={event => setDate(event.target.value)} className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold" />
          )}
          {period === "monthly" && (
            <input type="month" value={date.slice(0, 7)} onChange={event => setDate(`${event.target.value}-01`)} className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold" />
          )}
          {period === "custom" && (
            <div className="flex items-center gap-2">
              <input type="date" value={customStart} max={activeBusinessDate} onChange={event => setCustomStart(event.target.value)} className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold" />
              <span className="text-[9px] font-black uppercase text-gray-400">to</span>
              <input type="date" value={customEnd} max={activeBusinessDate} onChange={event => setCustomEnd(event.target.value)} className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold" />
            </div>
          )}

          <select value={riderFilter} onChange={event => setRiderFilter(event.target.value)} className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold text-gray-700">
            <option value="">All Riders</option>
            {riders.map(rider => (
              <option key={rider.id} value={rider.id}>{rider.name}</option>
            ))}
          </select>

          <button onClick={downloadCsv} disabled={loading || ledger.length === 0} className="flex items-center gap-2 px-3 py-2 rounded-xl border border-gray-200 bg-white text-[9px] font-black uppercase text-gray-600 hover:text-emerald-700 disabled:opacity-40">
            <Download size={12}/> CSV
          </button>
          <button onClick={downloadPdf} disabled={loading || ledger.length === 0} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-yellow-500 text-black text-[9px] font-black uppercase hover:bg-yellow-400 disabled:opacity-40">
            <FileText size={12}/> PDF
          </button>
          <button onClick={load} className="p-2 rounded-xl border border-gray-200 bg-white text-gray-500">
            <RefreshCw size={14} className={loading ? "animate-spin" : ""}/>
          </button>
        </div>
      </div>

      {/* Stats Bar */}
      {!loading && ledger.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {[
            { label: "Total Orders",    value: totalOrders,    color: "text-gray-600" },
            { label: "Completed",       value: totalPaid,      color: "text-emerald-600" },
            { label: "Total Collected", value: `UGX ${Number(totalCollected).toLocaleString()}`, color: "text-yellow-600" },
          ].map(({ label, value, color }) => (
            <div key={label} className="bg-white border border-gray-200 rounded-2xl px-4 py-3">
              <p className="text-[9px] font-black uppercase tracking-widest text-gray-500 mb-1">{label}</p>
              <p className={`text-lg font-black italic ${color}`}>{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Rider Rows */}
      {loading ? (
        <div className="space-y-3">
          {[1,2,3].map(i => <div key={i} className="h-20 rounded-2xl bg-gray-100 animate-pulse"/>)}
        </div>
      ) : ledger.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-2xl py-14 text-center">
          <Package size={28} className="mx-auto mb-3 opacity-30 text-gray-400"/>
          <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 opacity-60">
            No deliveries recorded for {isToday ? "today" : fmtDate(date)}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {ledger.map(rider => {
            const isOpen    = expanded[rider.rider_id];
            const collected = Number(rider.collected    || 0);
            const gross     = Number(rider.gross_total  || 0);
            const pending   = gross - collected;
            const paidCnt   = Number(rider.paid_orders  || 0);
            const totalCnt  = Number(rider.total_orders || 0);
            const pctDone   = totalCnt > 0 ? Math.round((paidCnt / totalCnt) * 100) : 0;

            return (
              <div key={rider.rider_id} className="bg-white border border-gray-200 rounded-2xl overflow-hidden">
                <button 
                  onClick={() => toggleRider(rider.rider_id)} 
                  className="w-full p-4 flex items-center justify-between gap-4 text-left hover:bg-yellow-50/50 transition-all"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center font-black text-base shrink-0 bg-yellow-100 text-yellow-700">
                      {(rider.rider_name || "?")[0].toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-black uppercase italic text-gray-900 truncate">{rider.rider_name}</p>
                      <span className="text-[9px] font-bold text-gray-500">{totalCnt} orders</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <div className="text-right hidden sm:block">
                      <p className="text-[9px] font-black uppercase tracking-widest text-gray-500">Collected</p>
                      <p className="text-sm font-black italic text-emerald-600">UGX {collected.toLocaleString()}</p>
                    </div>
                    {pending > 0 && (
                      <div className="text-right hidden sm:block">
                        <p className="text-[9px] font-black uppercase tracking-widest text-gray-500">Outstanding</p>
                        <p className="text-sm font-black italic text-orange-600">UGX {pending.toLocaleString()}</p>
                      </div>
                    )}
                    <div className={`px-3 py-1.5 rounded-xl border text-[10px] font-black 
                      ${pctDone === 100 
                        ? "text-emerald-600 border-emerald-200 bg-emerald-50" 
                        : "text-gray-500 border-gray-200 bg-gray-50"}`}>
                      {pctDone}%
                    </div>
                    {isOpen ? <ChevronUp size={16} className="text-gray-500"/> : <ChevronDown size={16} className="text-gray-500"/>}
                  </div>
                </button>

                {isOpen && (
                  <div className="border-t border-gray-200">
                    {rider.orders.map(order => {
                      const st = STATUS[order.delivery_status] || STATUS.pending;
                      return (
                        <div key={order.id} className="grid grid-cols-12 gap-2 px-4 py-3 text-xs items-center hover:bg-gray-50 transition-all">
                          <div className="col-span-4 font-black truncate text-gray-900">{order.client_name}</div>
                          <div className="col-span-3">
                            <span className={`px-2 py-0.5 rounded-lg border text-[9px] font-black uppercase ${st.bg} ${st.color}`}>
                              {st.label}
                            </span>
                          </div>
                          <div className="col-span-5 text-right font-black italic text-gray-500">
                            UGX {Number(order.total || 0).toLocaleString()}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}