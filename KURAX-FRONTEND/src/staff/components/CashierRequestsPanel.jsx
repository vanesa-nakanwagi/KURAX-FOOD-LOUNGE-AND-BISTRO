import React, { useCallback, useEffect, useState } from "react";
import {
  Banknote, BookOpen, CheckCircle2, Clock, CreditCard, Receipt,
  Smartphone, X,
} from "lucide-react";
import API_URL from "../../config/api";

const PAYMENT_METHODS = [
  { value: "Cash", label: "Cash", icon: Banknote },
  { value: "Card", label: "Card", icon: CreditCard },
  { value: "Momo-MTN", label: "MTN Momo", icon: Smartphone },
  { value: "Momo-Airtel", label: "Airtel Momo", icon: Smartphone },
  { value: "Credit", label: "Credit", icon: BookOpen },
];

function getStaffToken() {
  try {
    return JSON.parse(localStorage.getItem("kurax_user") || "{}").token || "";
  } catch {
    return "";
  }
}

function formatAmount(amount) {
  return `UGX ${Number(amount || 0).toLocaleString()}`;
}

export default function CashierRequestsPanel({ theme, readOnlyDate = false, onUpdated }) {
  const isDark = theme === "dark";
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState(null);
  const [method, setMethod] = useState("");
  const [creditName, setCreditName] = useState("");
  const [creditPhone, setCreditPhone] = useState("");
  const [creditPayBy, setCreditPayBy] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const fetchRequests = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    setLoadError("");
    try {
      const token = getStaffToken();
      const response = await fetch(`${API_URL}/api/cashier-ops/my-payment-requests`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not load cashier requests.");
      setRequests(Array.isArray(result) ? result : []);
    } catch (error) {
      console.error("Could not load sent cashier requests:", error);
      setLoadError(error.message || "Could not load cashier requests.");
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRequests();
    const intervalId = setInterval(() => fetchRequests(false), 8000);
    return () => clearInterval(intervalId);
  }, [fetchRequests]);

  const openEditor = (request) => {
    if (readOnlyDate) return;
    setEditing(request);
    setMethod(request.method || "Cash");
    setCreditName(request.credit_name || "");
    setCreditPhone(request.credit_phone || "");
    setCreditPayBy(request.credit_pay_by || "");
    setSaveError("");
  };

  const savePaymentMethod = async (event) => {
    event.preventDefault();
    if (!editing || saving) return;
    if (method === "Credit" && (!creditName.trim() || !creditPhone.trim())) {
      setSaveError("Client name and phone number are required for credit.");
      return;
    }

    setSaving(true);
    setSaveError("");
    try {
      const response = await fetch(
        `${API_URL}/api/cashier-ops/payment-requests/${editing.id}/payment-method`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getStaffToken()}`,
          },
          body: JSON.stringify({
            method,
            credit_info: method === "Credit"
              ? { name: creditName.trim(), phone: creditPhone.trim(), pay_by: creditPayBy.trim() }
              : null,
          }),
        }
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not update payment method.");

      setEditing(null);
      await fetchRequests();
      onUpdated?.();
    } catch (error) {
      console.error("Could not update cashier payment method:", error);
      setSaveError(error.message || "Could not update payment method.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section>
      {readOnlyDate && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs font-semibold text-amber-700">
          Historical business date selected. Payment requests cannot be edited.
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-yellow-500 border-t-transparent" />
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-6 text-center">
          <p className="text-sm font-semibold text-red-500">{loadError}</p>
          <button onClick={fetchRequests} className="mt-3 rounded-lg bg-yellow-500 px-4 py-2 text-xs font-black uppercase text-black">
            Retry
          </button>
        </div>
      ) : requests.length === 0 ? (
        <div className={`rounded-2xl border py-16 text-center ${isDark ? "border-white/5 bg-zinc-900" : "border-black/5 bg-white"}`}>
          <Receipt size={32} className="mx-auto mb-3 text-zinc-400" />
          <p className="text-xs font-black uppercase tracking-widest text-zinc-500">No pending cashier requests</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {requests.map((request) => (
            <button
              key={request.id}
              type="button"
              onClick={() => openEditor(request)}
              disabled={readOnlyDate}
              className={`rounded-xl border p-4 text-left transition hover:border-yellow-500/50 ${
                isDark ? "border-white/10 bg-zinc-900 hover:bg-zinc-800" : "border-black/5 bg-white shadow-sm hover:bg-yellow-50/30"
              } ${readOnlyDate ? "cursor-not-allowed opacity-70" : ""}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={`truncate text-sm font-black uppercase ${isDark ? "text-white" : "text-yellow-900"}`}>
                    {request.table_name || "WALK-IN"}
                  </p>
                  <p className="mt-1 truncate text-xs font-semibold text-zinc-500">
                    {request.label || (request.is_item ? request.item?.name : "Table payment") || "Payment request"}
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/10 px-2 py-1 text-[9px] font-black uppercase text-amber-600">
                  <Clock size={10} /> {request.status === "PendingManagerApproval" ? "Manager review" : "With cashier"}
                </span>
              </div>
              <div className="mt-4 flex items-end justify-between gap-2">
                <div>
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Requested method</p>
                  <p className="mt-1 text-xs font-black text-yellow-600">{request.method}</p>
                </div>
                <p className={`text-sm font-black ${isDark ? "text-white" : "text-zinc-900"}`}>{formatAmount(request.amount)}</p>
              </div>
              <p className="mt-3 text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                {readOnlyDate ? "Read-only" : request.status === "PendingManagerApproval"
                  ? "Open to update and resend to cashier"
                  : "Open to change payment method"}
              </p>
            </button>
          ))}
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-2 pb-0 backdrop-blur-sm sm:items-center sm:pb-4">
          <form onSubmit={savePaymentMethod} className={`max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border shadow-2xl sm:rounded-2xl ${isDark ? "border-white/10 bg-zinc-950" : "border-yellow-200 bg-white"}`}>
            <div className="h-1 bg-gradient-to-r from-yellow-500 to-amber-600" />
            <div className="flex items-start justify-between gap-3 border-b border-black/5 p-4 sm:p-6">
              <div className="min-w-0">
                <p className="text-[9px] font-black uppercase tracking-widest text-zinc-500">Update existing cashier request · #{editing.id}</p>
                <h2 className={`mt-1 truncate text-lg font-black uppercase ${isDark ? "text-white" : "text-yellow-900"}`}>
                  {editing.table_name || "WALK-IN"}
                </h2>
                <p className="mt-1 text-xs font-bold text-zinc-500">
                  {editing.label || "Payment request"} · {formatAmount(editing.amount)}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} className="rounded-full bg-zinc-500/10 p-2 text-zinc-500" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4 p-4 sm:p-6">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {PAYMENT_METHODS.map(({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setMethod(value)}
                    className={`flex items-center justify-center gap-2 rounded-xl border-2 px-2 py-3 text-[10px] font-black uppercase ${
                      method === value
                        ? "border-yellow-500 bg-yellow-500/10 text-yellow-600"
                        : isDark ? "border-white/10 text-zinc-400" : "border-zinc-200 text-zinc-500"
                    }`}
                  >
                    <Icon size={15} /> {label}
                  </button>
                ))}
              </div>

              {method === "Credit" && (
                <div className="space-y-3">
                  <input value={creditName} onChange={(event) => setCreditName(event.target.value)} placeholder="Client full name *" className="w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-3 text-sm outline-none focus:border-yellow-500" />
                  <input value={creditPhone} onChange={(event) => setCreditPhone(event.target.value)} placeholder="Client phone number *" type="tel" className="w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-3 text-sm outline-none focus:border-yellow-500" />
                  <input value={creditPayBy} onChange={(event) => setCreditPayBy(event.target.value)} placeholder="Expected pay-by date or note (optional)" className="w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-3 text-sm outline-none focus:border-yellow-500" />
                </div>
              )}

              {saveError && <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-500">{saveError}</p>}
              <div className="flex items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-3 text-xs font-semibold text-emerald-600">
                <CheckCircle2 size={15} />
                This changes request #{editing.id}; it will not create a second cashier request.
              </div>
              <button type="submit" disabled={saving} className="w-full rounded-xl bg-yellow-500 py-3 text-xs font-black uppercase tracking-widest text-black disabled:opacity-50">
                {saving ? "Updating existing request..." : "Update request for cashier"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
