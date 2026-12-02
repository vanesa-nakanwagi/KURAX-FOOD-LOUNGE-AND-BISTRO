import React, { useCallback, useEffect, useState } from "react";
import { Clock, Receipt } from "lucide-react";
import API_URL from "../../config/api";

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

export default function CashierRequestsPanel({ theme, readOnlyDate = false }) {
  const isDark = theme === "dark";
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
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
            <div
              key={request.id}
              className={`rounded-xl border p-4 ${
                isDark ? "border-white/10 bg-zinc-900" : "border-black/5 bg-white shadow-sm"
              }`}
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
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Payment method</p>
                  <p className="mt-1 text-xs font-black text-yellow-600">
                    {request.method || "Awaiting cashier selection"}
                  </p>
                </div>
                <p className={`text-sm font-black ${isDark ? "text-white" : "text-zinc-900"}`}>{formatAmount(request.amount)}</p>
              </div>
              <p className="mt-3 text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                {request.status === "PendingManagerApproval"
                  ? "Waiting for manager review"
                  : "Cashier will select the payment method"}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
