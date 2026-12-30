import React, { useState, useMemo, useCallback, useEffect } from "react";
import { useData } from "../../../customer/components/context/DataContext";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import { useNavigate } from 'react-router-dom';
import { 
  Plus, RotateCcw, Send, Bell, Lock, AlertCircle, X, Coffee, Wine, Smartphone, CreditCard, Phone,
  Utensils, ChevronUp, ChevronDown, CheckCircle, 
  AlertTriangle, Clock, Receipt, Banknote,
  Calendar, User, BookOpen, ClipboardList, Search, Hourglass,
  CheckCircle2, XCircle, Award, CircleDollarSign, Zap
} from "lucide-react";
import API_URL from "../../../config/api";
import { filterCreditsForStaff } from "../../../utils/creditSummary";
import {
  getActiveOrderItems,
  getOrderBusinessDate,
  getPaidOrderItems,
  getOrderItemsWithPaymentState,
  getOrderServiceState,
  getReadyOrderItemLines,
  getServiceTabItems,
  hasVoidedOrderItems,
  hasOutstandingCreditItems,
  isManagerCreatedOrder,
  isOrderOwnedByStaff,
  isOrderPartiallyServed,
  isItemFullyPaid,
  isOrderItemVoided,
  isOrderItemServed,
} from "../../../utils/paymentStatus";
import ComplimentaryItemControl from "../../components/ComplimentaryItemControl";
import OrderBillPreview from "../../components/OrderBillPreview";
import Pagination from "../../components/Pagination";
import {
  expandOrderItemUnits,
  getOrderItemOutstandingAmount,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
} from "../../../utils/orderItemAmounts";

// ─── HELPERS ─────────────────────────────────────────────────────────────────
function toLocalDateStr(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.toLocaleString("en-US", { timeZone: "Africa/Nairobi" }))
    .toISOString().split("T")[0];
}
function getTodayLocal() { return toLocalDateStr(new Date()); }
function getStaffToken() {
  try { return JSON.parse(localStorage.getItem("kurax_user") || "{}").token || ""; }
  catch { return ""; }
}

// ✅ Full amount formatter (no abbreviations)
function fmtUGX(n) {
  return `UGX ${Number(n || 0).toLocaleString()}`;
}

function isMeasuredPour(item) {
  return Number(item?.serving_volume_ml ?? item?.drink_serving?.volume_ml) > 0;
}

// ─── PENDING PAYMENT PERSISTENCE ─────────────────────────────────────────────
const PENDING_LS_KEY   = "manager_pending_payments_v1";
const PENDING_TTL_MS   = 4 * 60 * 60 * 1000; // 4 hours

function pendingTableKey(tableName) {
  return `pending_table_${String(tableName).trim().toUpperCase()}`;
}
function pendingItemKey(tableName, itemName, unitIndex) {
  const suffix = Number.isInteger(unitIndex) ? `_unit_${unitIndex + 1}` : "";
  return `pending_item_${String(tableName).trim().toUpperCase()}_${String(itemName).trim()}${suffix}`;
}

function loadPendingFromLS() {
  try {
    const raw = localStorage.getItem(PENDING_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const now = Date.now();
    return Object.fromEntries(
      Object.entries(parsed).filter(([, ts]) => now - ts < PENDING_TTL_MS)
    );
  } catch {
    return {};
  }
}

function savePendingToLS(map) {
  try {
    localStorage.setItem(PENDING_LS_KEY, JSON.stringify(map));
  } catch {}
}

// ─── PAY MODAL ────────────────────────────────────────────────────────────────
function PayModal({ target, onClose, onSend, onComplimentaryUpdated }) {
  const [sending,     setSending]     = useState(false);

  const isItem   = target?.type === "item";
  const allPayableItems = isItem
    ? (target?.item ? [target.item] : [])
    : (target?.items || []);
  const hasUnpricedMeasuredPour = allPayableItems.some(item => (
    isMeasuredPour(item) && getOrderItemPayableAmount(item) <= 0
  ));
  const complimentaryItems = allPayableItems.filter(item => (
    !isMeasuredPour(item) || getOrderItemOutstandingAmount(item) > 0
  ));
  const amount   = isItem
    ? getOrderItemOutstandingAmount(target?.item || {})
    : Number(target?.payableTotal ?? target?.total ?? 0);

  const isUnitSplit = isItem && Number(target?.item?._unitCount) > 1;
  const label    = isItem
    ? `${target?.item?.name || "Item"}${isUnitSplit ? ` · Unit ${target.item._unitIndex + 1}` : ""}`
    : `Full Table · ${target?.tableName || ""}`;
  const canSend = amount > 0 || hasUnpricedMeasuredPour;
  const amountLabel = hasUnpricedMeasuredPour
    ? amount > 0 ? `${fmtUGX(amount)} + pour price set at cashier` : "Pour price set at cashier"
    : fmtUGX(amount);

  const handleSend = async () => {
    if (!canSend || sending) return;
    setSending(true);
    try {
      await onSend({
        type:       target?.type,
        tableName:  target?.tableName,
        amount,
        label,
        orderId:    target?.orderId,
        orderIds:   target?.orderIds || [],
        item:       isItem ? target?.item : null,
      });
    } catch (err) {
      console.error("PayModal send error:", err);
    } finally {
      setSending(false);
      onClose();
    }
  };

  if (!target) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm px-2 pb-0 sm:pb-4">
      <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl border border-yellow-200 shadow-xl overflow-hidden max-h-[90vh] overflow-y-auto">
        <div className="h-1 bg-gradient-to-r from-yellow-500 to-yellow-600" />
        <div className="sticky top-0 bg-white z-10 flex items-center justify-between px-4 sm:px-6 pt-4 sm:pt-6 pb-4 border-b border-yellow-100">
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-black text-zinc-600 uppercase tracking-widest">{isItem ? "Item Payment" : "Table Payment"} · {target?.tableName}</p>
            <h2 className="text-base sm:text-lg font-medium text-yellow-900 uppercase tracking-tight leading-tight truncate">{label}</h2>
            <p className="text-zinc-600 text-xs mt-0.5 font-bold">{amountLabel}</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-yellow-100 flex items-center justify-center hover:bg-yellow-200 shrink-0 transition-all">
            <X size={16} className="text-yellow-700" />
          </button>
        </div>
        <div className="p-4 sm:p-6 space-y-4 sm:space-y-5">
          {complimentaryItems.length > 0 && (
            <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
              <p className="text-[10px] font-black uppercase tracking-widest text-amber-900">
                Complimentary requests
              </p>
              <div className="mt-2 divide-y divide-amber-100">
                {complimentaryItems.map((item, index) => (
                  <div key={`${item._orderId}-${item._orderItemIndex}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <p className="text-xs font-semibold text-zinc-700">
                      {item.name} · {fmtUGX(Number(item.price || 0) * Number(item.quantity || 1))}
                    </p>
                    <ComplimentaryItemControl
                      order={{ id: item._orderId ?? target.orderId, tableName: target.tableName, staff_id: item.staff_id }}
                      item={item}
                      onUpdated={onComplimentaryUpdated}
                    />
                  </div>
                ))}
              </div>
            </section>
          )}
          <div className="rounded-xl border border-yellow-200 bg-yellow-50/50 p-4 text-center">
            <p className="text-[10px] font-black uppercase tracking-widest text-yellow-800">Payment method selected by cashier</p>
            <p className="mt-1 text-xs text-zinc-600">The cashier will confirm payment or request manager approval for credit.</p>
          </div>
          <div className="bg-yellow-50 rounded-xl sm:rounded-2xl p-3 sm:p-4 flex justify-between items-center border border-yellow-200">
            <span className="text-[10px] sm:text-[11px] font-semibold text-yellow-700 uppercase tracking-widest">{isItem ? "Item Total" : "Table Total"}</span>
            <span className="font-black text-yellow-900 text-sm sm:text-base text-right">{amountLabel}</span>
          </div>
          <button disabled={!canSend || sending} onClick={handleSend}
            className={`w-full py-3 sm:py-4 rounded-xl sm:rounded-2xl font-black text-xs sm:text-sm uppercase tracking-widest transition-all flex items-center justify-center gap-2 shadow-md
              ${canSend && !sending ? "bg-yellow-500 text-black hover:bg-yellow-600 active:scale-[0.98] shadow-yellow-500/30" : "bg-gray-100 text-gray-400 cursor-not-allowed"}`}>
            {sending ? "Sending…" : canSend ? <><Send size={15}/> Send to Cashier</> : "Invalid amount"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── VOID MODAL ──────────────────────────────────────────────────────────────
function VoidModal({ item, tableName, onClose, onConfirmVoid }) {
  const [reason, setReason]   = useState("");
  const [loading, setLoading] = useState(false);

  if (!item) return null;

  const handleVoid = async () => {
    if (!reason.trim() || loading) return;
    setLoading(true);
    try {
      await onConfirmVoid(item, reason);
    } catch (err) {
      console.error("VoidModal error:", err);
    } finally {
      setLoading(false);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-white/95 backdrop-blur-sm px-2">
      <div className="w-full max-w-sm bg-white rounded-t-2xl sm:rounded-2xl border border-red-200 shadow-xl overflow-hidden">
        <div className="p-4 sm:p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-red-100 flex items-center justify-center">
              <AlertTriangle size={16} className="text-red-600" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-black text-gray-900 text-xs sm:text-sm">Request Void</p>
              <p className="text-[9px] sm:text-[10px] text-gray-500 truncate">{tableName} · {item?.name}</p>
            </div>
            <button onClick={onClose} className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gray-100 flex items-center justify-center hover:bg-gray-200 transition-all">
              <X size={14} className="text-gray-500" />
            </button>
          </div>
          <div className="bg-gray-50 rounded-xl sm:rounded-2xl p-3 sm:p-4 mb-4 border border-gray-200">
            <div className="flex justify-between items-center gap-2">
              <span className="text-gray-900 font-black text-xs sm:text-sm truncate">{item?.name}</span>
              <span className="text-yellow-600 font-black text-xs sm:text-sm shrink-0">x{item?.quantity || 1}</span>
            </div>
            <p className="text-gray-500 text-[9px] sm:text-[10px] mt-1">{fmtUGX(item?.price || 0)}</p>
          </div>
          <textarea 
            value={reason} 
            onChange={e => setReason(e.target.value)}
            placeholder="Reason for void request…"
            className="w-full bg-white border border-gray-200 rounded-xl sm:rounded-2xl p-3 sm:p-4 text-sm text-gray-900 placeholder-gray-400 outline-none focus:border-red-400 focus:ring-1 focus:ring-red-400/30 resize-none h-16 sm:h-20 mb-4" 
          />
          <div className="flex items-center gap-2 px-3 py-2 bg-yellow-50 border border-yellow-200 rounded-xl mb-4">
            <div className="w-1.5 h-1.5 rounded-full bg-yellow-500 animate-pulse shrink-0" />
            <p className="text-[8px] sm:text-[9px] font-black text-yellow-700 uppercase tracking-widest">Request will be sent to accountant for approval</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button 
              onClick={onClose}
              className="py-2.5 sm:py-3 rounded-xl border border-gray-200 text-gray-500 font-black text-[10px] sm:text-xs uppercase tracking-widest hover:bg-gray-50 transition-all"
            >
              Cancel
            </button>
            <button 
              onClick={handleVoid} 
              disabled={!reason.trim() || loading}
              className="py-2.5 sm:py-3 rounded-xl bg-red-600 text-white font-black text-[10px] sm:text-xs uppercase tracking-widest hover:bg-red-700 transition-all disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
            >
              {loading ? "Sending…" : "Request Void"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── CREDIT STATUS HELPER ─────────────────────────────────────────────────────
function getCreditStatusDisplay(credit) {
  const status = credit.status;
  const isFullySettled = status === "FullySettled" || credit.paid === true;
  const isPartiallySettled = status === "PartiallySettled";
  const isRejected = status === "Rejected";
  const isPendingManager = status === "PendingManagerApproval";
  const isPendingCashier = status === "PendingCashier";
  const isApproved = status === "Approved";
  
  if (isFullySettled) return { label: "Settled", color: "text-emerald-500", bg: "bg-emerald-500/10", icon: <CheckCircle2 size={10} /> };
  if (isPartiallySettled) return { label: "Partially Settled", color: "text-yellow-500", bg: "bg-yellow-500/10", icon: <Clock size={10} /> };
  if (isRejected) return { label: "Rejected", color: "text-red-500", bg: "bg-red-500/10", icon: <XCircle size={10} /> };
  if (isPendingManager || isPendingCashier) return { label: "Pending Approval", color: "text-orange-500", bg: "bg-orange-500/10", icon: <Clock size={10} className="animate-pulse" /> };
  if (isApproved) return { label: "Approved", color: "text-purple-500", bg: "bg-purple-500/10", icon: <CheckCircle size={10} /> };
  return { label: "Outstanding", color: "text-purple-400", bg: "bg-purple-500/10", icon: <BookOpen size={10} /> };
}

// ─── CREDITED ITEMS PANEL (full amounts) ─────────────────────────────────────
function CreditedItemsPanel({ creditedItems, theme }) {
  const isDark = theme === "dark";
  const myCredits = creditedItems || [];
  
  const creditStats = useMemo(() => {
    const settled = myCredits.filter(c => c.status === "FullySettled" || c.paid === true);
    const partiallySettled = myCredits.filter(c => c.status === "PartiallySettled");
    const approved = myCredits.filter(c => c.status === "Approved");
    const rejected = myCredits.filter(c => c.status === "Rejected");
    const fullySettledAmount = settled.reduce((s, c) => s + Number(c.amount_paid || c.amount || 0), 0);
    const partiallySettledPaidAmount = partiallySettled.reduce((s, c) => s + Number(c.amount_paid || 0), 0);
    const settledAmount = fullySettledAmount + partiallySettledPaidAmount;
    const approvedAmount = approved.reduce((s, c) => s + Number(c.amount || 0), 0);
    const partiallySettledRemaining = partiallySettled.reduce((s, c) => s + Number(c.balance || c.amount || 0), 0);
    const outstandingAmount = approvedAmount + partiallySettledRemaining;
    const rejectedAmount = rejected.reduce((s, c) => s + Number(c.amount || 0), 0);
    return {
      settled: { count: settled.length + partiallySettled.length, amount: settledAmount },
      outstanding: { count: approved.length + partiallySettled.length, amount: outstandingAmount },
      rejected: { count: rejected.length, amount: rejectedAmount },
      total: myCredits.length,
      totalAmount: myCredits.reduce((s, c) => s + Number(c.amount || 0), 0),
    };
  }, [myCredits]);

  if (!creditedItems || creditedItems.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 sm:py-28 gap-3 sm:gap-4">
        <div className={`w-12 h-12 sm:w-16 sm:h-16 rounded-xl sm:rounded-2xl flex items-center justify-center
          ${isDark ? "bg-purple-500/10 border border-purple-500/20" : "bg-purple-50 border border-purple-100"}`}>
          <BookOpen size={24} className="text-purple-400/60"/>
        </div>
        <div className="text-center">
          <p className={`text-[10px] sm:text-xs font-black uppercase tracking-[0.25em] ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>No credit requests</p>
          <p className={`text-[8px] sm:text-[10px] mt-1 ${isDark ? "text-zinc-700" : "text-zinc-400"}`}>Credits requested will appear here</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6 pb-6 sm:pb-8">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        {/* Settled Credits */}
        <div className={`rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"}`}>
          <div className="flex items-center gap-2 sm:gap-3 mb-3 sm:mb-4">
            <div className="p-1.5 sm:p-2 rounded-lg sm:rounded-xl bg-emerald-500/10"><CheckCircle2 size={14} className="text-emerald-500" /></div>
            <h3 className={`text-xs sm:text-sm font-semibold text-yellow-600 uppercase tracking-tighter ${isDark ? "text-white" : "text-yellow-900"}`}>Settled Credits</h3>
            <span className="ml-auto text-[8px] sm:text-[10px] font-black text-emerald-500 whitespace-nowrap">{creditStats.settled.count} records</span>
          </div>
          <div className="mb-3 pb-2 border-b border-zinc-100">
            <p className="text-[9px] sm:text-[10px] text-yellow-900">Total Settled</p>
            <p className="text-base sm:text-lg font-black text-emerald-600 break-words">{fmtUGX(creditStats.settled.amount)}</p>
          </div>
          <div className="space-y-2 sm:space-y-3 max-h-80 overflow-y-auto">
            {myCredits.filter(c => c.status === "FullySettled" || c.status === "PartiallySettled" || c.paid === true).map((credit, idx) => {
              const sd = getCreditStatusDisplay(credit);
              const displayAmount = credit.status === "PartiallySettled" ? credit.amount_paid : (credit.amount_paid || credit.amount);
              return (
                <div key={idx} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-zinc-800/50" : "bg-zinc-50"}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className={`text-[10px] sm:text-[11px] font-black break-words ${isDark ? "text-white" : "text-yellow-900"}`}>{credit.table_name || "Table"}</p>
                      <p className={`text-[7px] sm:text-[8px] font-bold uppercase mt-0.5 break-words ${isDark ? "text-zinc-600" : "text-zinc-600"}`}>{credit.client_name || "Client"} · {credit.label || "Credit"}</p>
                      {credit.settle_method && <p className="text-[6px] sm:text-[7px] text-emerald-500 mt-1 break-words">Paid via {credit.settle_method}</p>}
                      {credit.status === "PartiallySettled" && credit.balance > 0 && (
                        <p className="text-[6px] sm:text-[7px] text-yellow-500 mt-1 break-words">Remaining: {fmtUGX(credit.balance)}</p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] sm:text-[11px] font-black text-emerald-500 whitespace-nowrap">{fmtUGX(displayAmount)}</p>
                      <div className="flex items-center gap-1 mt-1 justify-end">{sd.icon}<span className={`text-[6px] sm:text-[7px] font-black uppercase ${sd.color}`}>{sd.label}</span></div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {/* Outstanding Credits */}
        <div className={`rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"}`}>
          <div className="flex items-center gap-2 sm:gap-3 mb-3 sm:mb-4">
            <div className="p-1.5 sm:p-2 rounded-lg sm:rounded-xl bg-orange-500/10"><AlertCircle size={14} className="text-orange-500" /></div>
            <h3 className={`text-xs sm:text-sm font-semibold uppercase tracking-tighter ${isDark ? "text-white" : "text-yellow-900"}`}>Outstanding Credits</h3>
            <span className="ml-auto text-[8px] sm:text-[10px] font-black text-orange-500 whitespace-nowrap">{creditStats.outstanding.count} records</span>
          </div>
          <div className="mb-3 pb-2 border-b border-zinc-100">
            <p className="text-[9px] sm:text-[10px] text-yellow-900">Total Outstanding</p>
            <p className="text-base sm:text-lg font-black text-orange-600 break-words">{fmtUGX(creditStats.outstanding.amount)}</p>
          </div>
          <div className="space-y-2 sm:space-y-3 max-h-80 overflow-y-auto">
            {myCredits.filter(c => c.status === "Approved" || c.status === "PartiallySettled").map((credit, idx) => {
              const sd = getCreditStatusDisplay(credit);
              const displayAmount = credit.status === "PartiallySettled" ? (credit.balance || credit.amount) : credit.amount;
              return (
                <div key={idx} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-zinc-800/50" : "bg-zinc-50"}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className={`text-[10px] sm:text-[11px] font-black break-words ${isDark ? "text-white" : "text-yellow-900"}`}>{credit.table_name || "Table"}</p>
                      <p className={`text-[7px] sm:text-[8px] font-bold uppercase mt-0.5 break-words ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>{credit.client_name || "Client"} · {credit.pay_by ? `Pay by: ${credit.pay_by}` : "No due date"}</p>
                      {Number(credit.amount_paid) > 0 && <p className="text-[6px] sm:text-[7px] text-yellow-500 mt-1 break-words">Paid: {fmtUGX(credit.amount_paid)}</p>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] sm:text-[11px] font-black text-orange-500 whitespace-nowrap">{fmtUGX(displayAmount)}</p>
                      <div className="flex items-center gap-1 mt-1 justify-end">{sd.icon}<span className={`text-[6px] sm:text-[7px] font-black uppercase ${sd.color}`}>{sd.label}</span></div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {/* Rejected Credits */}
        <div className={`rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"}`}>
          <div className="flex items-center gap-2 sm:gap-3 mb-3 sm:mb-4">
            <div className="p-1.5 sm:p-2 rounded-lg sm:rounded-xl bg-red-500/10"><XCircle size={14} className="text-red-500" /></div>
            <h3 className={`text-xs sm:text-sm font-semibold uppercase tracking-tighter ${isDark ? "text-white" : "text-yellow-900"}`}>Rejected Credits</h3>
            <span className="ml-auto text-[8px] sm:text-[10px] font-black text-red-500 whitespace-nowrap">{creditStats.rejected.count} records</span>
          </div>
          <div className="mb-3 pb-2 border-b border-zinc-100">
            <p className="text-[9px] sm:text-[10px] text-yellow-900">Total Rejected</p>
            <p className="text-base sm:text-lg font-black text-red-600 break-words">{fmtUGX(creditStats.rejected.amount)}</p>
          </div>
          <div className="space-y-2 sm:space-y-3 max-h-80 overflow-y-auto">
            {myCredits.filter(c => c.status === "Rejected").map((credit, idx) => {
              const sd = getCreditStatusDisplay(credit);
              return (
                <div key={idx} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-zinc-800/50" : "bg-zinc-50"}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className={`text-[10px] sm:text-[11px] font-black break-words ${isDark ? "text-white" : "text-zinc-900"}`}>{credit.table_name || "Table"}</p>
                      <p className={`text-[7px] sm:text-[8px] font-bold uppercase mt-0.5 break-words ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>{credit.client_name || "Client"}</p>
                      {credit.reject_reason && <p className="text-[6px] sm:text-[7px] text-red-500 mt-1 break-words">Reason: {credit.reject_reason}</p>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] sm:text-[11px] font-black text-red-500 whitespace-nowrap">{fmtUGX(credit.amount)}</p>
                      <div className="flex items-center gap-1 mt-1 justify-end">{sd.icon}<span className={`text-[6px] sm:text-[7px] font-black uppercase ${sd.color}`}>{sd.label}</span></div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {/* Pending approvals */}
      {myCredits.filter(c => c.status === "PendingCashier" || c.status === "PendingManagerApproval").length > 0 && (
        <div className={`rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"}`}>
          <div className="flex items-center gap-2 sm:gap-3 mb-3 sm:mb-4">
            <div className="p-1.5 sm:p-2 rounded-lg sm:rounded-xl bg-yellow-500/10"><Clock size={14} className="text-yellow-500" /></div>
            <h3 className={`text-xs sm:text-sm font-black uppercase tracking-tighter ${isDark ? "text-white" : "text-zinc-900"}`}>Pending Approvals</h3>
            <span className="ml-auto text-[8px] sm:text-[10px] font-black text-yellow-500 whitespace-nowrap">
              {myCredits.filter(c => c.status === "PendingCashier" || c.status === "PendingManagerApproval").length} records
            </span>
          </div>
          <div className="space-y-2 sm:space-y-3 max-h-80 overflow-y-auto">
            {myCredits.filter(c => c.status === "PendingCashier" || c.status === "PendingManagerApproval").map((credit, idx) => {
              const sd = getCreditStatusDisplay(credit);
              return (
                <div key={idx} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-zinc-800/50" : "bg-zinc-50"}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className={`text-[10px] sm:text-[11px] font-black break-words ${isDark ? "text-white" : "text-zinc-900"}`}>{credit.table_name || "Table"}</p>
                      <p className={`text-[7px] sm:text-[8px] font-bold uppercase mt-0.5 break-words ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>{credit.client_name || "Client"} · {credit.label || "Credit"}</p>
                      {credit.pay_by && <p className="text-[6px] sm:text-[7px] text-amber-500 mt-1 break-words">Pay by: {credit.pay_by}</p>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className={`text-[10px] sm:text-[11px] font-black whitespace-nowrap ${sd.color}`}>{fmtUGX(credit.amount)}</p>
                      <div className="flex items-center gap-1 mt-1 justify-end">{sd.icon}<span className={`text-[6px] sm:text-[7px] font-black uppercase ${sd.color}`}>{sd.label}</span></div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── RECENTLY PAID ITEMS PANEL (full amounts) ────────────────────────────────
function RecentlyPaidItemsPanel({ orders, theme, onComplimentaryUpdated }) {
  const isDark = theme === "dark";
  const paidItems = useMemo(() => {
    const items = getPaidOrderItems(orders).map(({ order, item, itemIndex }) => ({
      id: `${order.id}_${item.name}_${item._unitIndex ?? itemIndex}`,
      order_id: order.id,
      table_name: order.table_name,
      name: item.name,
      unitIndex: item._unitIndex,
      unitCount: item._unitCount,
      quantity: item.quantity || 1,
      price: item.price || 0,
      total: getOrderItemPayableAmount(item),
      payment_method: item.payment_method || "Cash",
      paid_at: item.paid_at || new Date().toISOString(),
      timestamp: order.timestamp || order.created_at,
      order: { id: order.id, staff_id: order.staff_id, status: order.status },
      orderItem: { ...item, _orderId: order.id, _orderItemIndex: item._orderItemIndex ?? itemIndex },
    }));
    items.sort((a, b) => new Date(b.paid_at) - new Date(a.paid_at));
    return items;
  }, [orders]);

  if (paidItems.length === 0) {
    return (
      <div className={`rounded-xl sm:rounded-2xl p-6 sm:p-8 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"} text-center`}>
        <div className="flex flex-col items-center justify-center gap-3">
          <div className={`w-10 h-10 sm:w-12 sm:h-12 rounded-lg sm:rounded-xl flex items-center justify-center ${isDark ? "bg-emerald-500/10" : "bg-emerald-50"}`}>
            <CheckCircle2 size={20} className="text-emerald-400" />
          </div>
          <p className={`text-[10px] sm:text-[11px] font-black uppercase tracking-wider ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>No paid items yet</p>
          <p className="text-[8px] sm:text-[9px] text-zinc-400">Items paid by cashier will appear here</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-sm border ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-zinc-100"}`}>
      <div className="flex items-center gap-2 sm:gap-3 mb-3 sm:mb-4 flex-wrap">
        <div className="p-1.5 sm:p-2 rounded-lg sm:rounded-xl bg-emerald-500/10"><CheckCircle2 size={14} className="text-emerald-500" /></div>
        <h3 className={`text-xs sm:text-sm font-semibold uppercase tracking-tighter ${isDark ? "text-white" : "text-yellow-900"}`}>Paid Items History</h3>
        <span className="ml-auto text-[8px] sm:text-[10px] font-medium text-emerald-500 whitespace-nowrap">Total: {paidItems.length} items</span>
      </div>
      <div className="space-y-2 sm:space-y-3 max-h-96 overflow-y-auto">
        {paidItems.map((item, idx) => {
          const date = new Date(item.paid_at);
          const dateStr = date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
          return (
            <div key={idx} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-zinc-800/50" : "bg-zinc-50"}`}>
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className={`text-[10px] sm:text-[11px] font-medium break-words ${isDark ? "text-white" : "text-yellow-900"}`}>
                      {item.name}{item.unitCount > 1 ? ` · Unit ${item.unitIndex + 1}` : ""}
                    </p>
                    <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-500 text-[6px] sm:text-[7px] font-black uppercase">Paid</span>
                  </div>
                  <p className={`text-[8px] sm:text-[9px] font-bold uppercase mt-1 ${isDark ? "text-zinc-900" : "text-zinc-600"}`}>
                    Table: {item.table_name || "WALK-IN"} · Order #{String(item.order_id).slice(-6)}
                  </p>
                  <div className="flex items-center gap-2 sm:gap-3 mt-1 flex-wrap">
                    <p className="text-[7px] sm:text-[8px] text-zinc-500">Qty: {item.quantity}</p>
                    <p className="text-[7px] sm:text-[8px] text-emerald-500">Paid via: {item.payment_method}</p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[10px] sm:text-[11px] font-black text-emerald-500 whitespace-nowrap">{fmtUGX(item.total)}</p>
                  <p className="text-[7px] sm:text-[8px] text-zinc-500 mt-1">{dateStr}</p>
                </div>
              </div>
              <ComplimentaryItemControl
                order={item.order}
                item={item.orderItem}
                onUpdated={onComplimentaryUpdated}
                presentation="modal"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── ORDER CARD ───────────────────────────────────────────────────────────────
function OrderCard({ 
  order, 
  theme, 
  onServeItem,
  onServeAllItems,
  onAddItems,
  onPayTable,
  onPayItem,
  onVoidItem,
  tablePaymentPending,
  isPaying,
  isServing,
}) {
  const [expanded, setExpanded] = useState(false);
  const navigate = useNavigate();
  const isDark = theme === "dark";

  if (!order) return null;

  const allNonVoidedItems = (order.items || []).filter(i => i.status !== "VOIDED" && !i.voidProcessed);
  const nonVoidedItems = getActiveOrderItems(order.items || []);
  const readyItems = getReadyOrderItemLines(nonVoidedItems);
  const remainingTotal = nonVoidedItems.reduce((sum, item) => sum + getOrderItemOutstandingAmount(item), 0);
  const hasUnpricedMeasuredPour = nonVoidedItems.some(item => (
    !item._rowPaid && isMeasuredPour(item) && getOrderItemPayableAmount(item) <= 0
  ));
  const remainingTotalLabel = hasUnpricedMeasuredPour
    ? remainingTotal > 0 ? `${fmtUGX(remainingTotal)} + pour price at cashier` : "Pour price at cashier"
    : fmtUGX(remainingTotal);
  const isReady = readyItems.length > 0;
  const isServed = nonVoidedItems.length > 0 && nonVoidedItems.every(item =>
    item.served === true || item._orderStatus === "Served" || isItemFullyPaid(item)
  );
  const isPartiallyServed = isOrderPartiallyServed(nonVoidedItems);

  const hasPendingVoid    = allNonVoidedItems.some(item => item.voidRequested === true && item.voidProcessed !== true);
  const hasPendingPayment = allNonVoidedItems.some(item => item.paymentRequested === true && !item._rowPaid);

  const handleAddMore = () => {
    if (onAddItems) {
      onAddItems(order);
      return;
    }
    navigate('/staff/manager/new-order', { state: { tableName: order.tableName, isAppending: true } });
  };

  const payableItems = nonVoidedItems.filter(item =>
    !item._rowPaid && item.status !== "VOIDED" && !item.voidProcessed
      && !item.paymentRequested && (!item.creditRequested || item.creditRejected === true)
      && !item.complimentaryRequestPending
      && (getOrderItemOutstandingAmount(item) > 0 || isMeasuredPour(item))
  );

  const allItemsVoided = order.items?.length > 0 &&
    order.items.every(item => item.voidProcessed === true || item.status === "VOIDED");

  const allItemsPaidOrRequested = order.items?.length > 0 &&
    order.items.every(item =>
      item._rowPaid === true || item.paymentRequested === true
      || (item.creditRequested === true && item.creditRejected !== true) ||
      item.complimentaryRequestPending === true || item.status === "VOIDED" || item.voidProcessed === true
    );

  const allItemsPaid      = allNonVoidedItems.length > 0 && allNonVoidedItems.every(item => item._rowPaid === true);
  const hasAnyPaidItems   = allNonVoidedItems.some(item => item._rowPaid === true);
  const hasAnyCreditItems = allNonVoidedItems.some(item =>
    item.creditRequested === true && item.creditRejected !== true
  );
  const hasRejectedCreditItems = allNonVoidedItems.some(item =>
    item.creditRejected === true && item._rowPaid !== true
  );
  const hasAnyPendingItems       = nonVoidedItems.some(item => !item._rowPaid
    && !item.paymentRequested && (!item.creditRequested || item.creditRejected === true)
    && !item.complimentaryRequestPending);
  const hasAnyPaymentRequested   = allNonVoidedItems.some(item => item.paymentRequested === true);
  const hasPendingCompRequests   = allNonVoidedItems.some(item => item.complimentaryRequestPending === true);

  const isAwaitingCashier = tablePaymentPending || hasAnyPaymentRequested;

  // ── Display status ──
  let displayStatus = order.status;
  let displayColor  = "text-zinc-400";
  let displayBg     = "bg-zinc-500/10 border-zinc-500/20";
  let displayDot    = "bg-zinc-400";
  let statusIcon    = null;

  if (allItemsVoided) {
    displayStatus = "All Voided"; displayColor = "text-red-400";
    displayBg = "bg-red-500/10 border-red-500/20"; displayDot = "bg-red-400";
    statusIcon = <XCircle size={10} />;
  } else if (allItemsPaid) {
    displayStatus = "Paid"; displayColor = "text-emerald-400";
    displayBg = "bg-emerald-500/10 border-emerald-500/20"; displayDot = "bg-emerald-400";
    statusIcon = <CheckCircle2 size={10} />;
  } else if (hasRejectedCreditItems) {
    displayStatus = "Pay"; displayColor = "text-red-400";
    displayBg = "bg-red-500/10 border-red-500/20"; displayDot = "bg-red-400";
    statusIcon = <CircleDollarSign size={10} />;
  } else if (hasAnyPaidItems && hasAnyCreditItems) {
    displayStatus = "Mixed Payment"; displayColor = "text-purple-400";
    displayBg = "bg-purple-500/10 border-purple-500/20"; displayDot = "bg-purple-400";
    statusIcon = <CreditCard size={10} />;
  } else if (hasAnyCreditItems) {
    displayStatus = "Credit"; displayColor = "text-purple-400";
    displayBg = "bg-purple-500/10 border-purple-500/20"; displayDot = "bg-purple-400";
    statusIcon = <BookOpen size={10} />;
  } else if (isAwaitingCashier) {
    displayStatus = "Awaiting Cashier"; displayColor = "text-yellow-500";
    displayBg = "bg-yellow-500/10 border-yellow-500/20"; displayDot = "bg-yellow-400 animate-pulse";
    statusIcon = <Hourglass size={10} className="animate-pulse" />;
  } else if (hasAnyPaidItems) {
    displayStatus = "Partially Paid"; displayColor = "text-blue-400";
    displayBg = "bg-blue-500/10 border-blue-500/20"; displayDot = "bg-blue-400";
    statusIcon = <Banknote size={10} />;
  } else if (isServed) {
    displayStatus = "Served"; displayColor = "text-blue-400";
    displayBg = "bg-blue-500/10 border-blue-500/20"; displayDot = "bg-blue-400";
    statusIcon = <Utensils size={10} />;
  } else if (isPartiallyServed) {
    displayStatus = "Partially Served"; displayColor = "text-blue-400";
    displayBg = "bg-blue-500/10 border-blue-500/20"; displayDot = "bg-blue-400";
    statusIcon = <Utensils size={10} />;
  } else if (isReady) {
    displayStatus = "Ready"; displayColor = "text-yellow-900";
    displayBg = "bg-yellow-400/10 border-yellow-400/30"; displayDot = "bg-yellow-400";
    statusIcon = <Bell size={10} />;
  }

  // Collapsed view for fully paid tables
  if (allItemsPaid) {
    return (
      <div className={`rounded-xl sm:rounded-2xl border overflow-hidden transition-all duration-300 mb-4
        ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-black/5 shadow-sm"}`}>
        <div className="px-3 sm:px-4 pt-3 sm:pt-4 pb-2 sm:pb-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className={`font-medium text-sm sm:text-base uppercase ${isDark ? "text-white" : "text-yellow-900"}`}>{order.tableName}</span>
              <p className="text-[9px] sm:text-[10px] font-bold text-zinc-500">
                {nonVoidedItems.length} items · {remainingTotalLabel}
              </p>
            </div>
            <div className="flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 rounded-lg sm:rounded-xl border text-[7px] sm:text-[8px] font-black uppercase bg-emerald-500/10 border-emerald-500/20 text-emerald-400">
              <CheckCircle2 size={8} /> Paid
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-xl sm:rounded-2xl border overflow-hidden transition-all duration-300 mb-4
      ${hasPendingVoid    ? "border-orange-500/30 shadow-lg shadow-orange-500/5" : ""}
      ${hasPendingPayment ? "border-yellow-500/30 shadow-lg shadow-yellow-500/5" : ""}
      ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-black/5 shadow-sm"}`}>

      <div className="px-3 sm:px-4 pt-3 sm:pt-4 pb-2 sm:pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <span className={`font-medium text-sm sm:text-base uppercase ${isDark ? "text-white" : "text-yellow-900"}`}>{order.tableName}</span>
            <p className="text-[9px] sm:text-[10px] font-bold text-zinc-900">
              {nonVoidedItems.length} items · {remainingTotalLabel}
            </p>
          </div>
          <div className={`flex items-center gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 rounded-lg sm:rounded-xl border text-[7px] sm:text-[8px] font-black uppercase ${displayBg} ${displayColor}`}>
            {statusIcon}
            <span className="w-1 h-1 rounded-full hidden sm:inline-block" /> {displayStatus}
          </div>
        </div>

        <button onClick={() => setExpanded(!expanded)}
          className={`mt-3 w-full flex items-center justify-center gap-1.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[8px] sm:text-[9px] font-black uppercase tracking-widest transition-all
            ${isDark ? "bg-white/5 text-zinc-400" : "bg-zinc-50 text-yellow-900"}`}>
          <Utensils size={10} /> {expanded ? "Hide Items" : "View Items"} {expanded ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
        </button>
        {readyItems.length > 1 && (
          <button
            onClick={() => onServeAllItems?.(readyItems)}
            disabled={isServing}
            className="mt-2 w-full rounded-lg bg-emerald-500/10 py-2 text-[8px] font-black uppercase tracking-widest text-emerald-600 transition-all hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50 sm:rounded-xl sm:text-[9px]"
          >
            {isServing ? "Serving..." : `Serve all (${readyItems.length})`}
          </button>
        )}
      </div>

      {expanded && (
        <div className="px-3 sm:px-4 pb-3 space-y-2 border-t border-black/5 pt-3">
          <div className="mb-2 flex items-center gap-2">
            <CircleDollarSign size={10} className="text-yellow-500" />
            <p className="text-[7px] sm:text-[8px] font-black text-yellow-600 uppercase tracking-widest">
              Click the receipt icon on any item to pay it individually
            </p>
          </div>
          {nonVoidedItems.map((item, i) => {
            const isPaid = isItemFullyPaid(item);
            const isItemServed = isOrderItemServed(item);
            const isPendingPayment = item.paymentRequested === true && !isPaid;
            const isPendingComp = item.complimentaryRequestPending === true;
            const isCreditRejected = item.creditRejected === true;
            const isCreditRequested = item.creditRequested === true && !isCreditRejected;
            const isVoidRequested = item.voidRequested && !item.voidProcessed;
            return (
              <div key={i} className={`p-2 sm:p-3 rounded-lg sm:rounded-xl ${isDark ? "bg-white/5" : "bg-zinc-50"}`}>
                <div className="flex justify-between items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-yellow-900 text-[10px] sm:text-[12px] break-words">
                        {item.name}{item._unitCount > 1 ? ` · Unit ${item._unitIndex + 1}` : ""}
                        {isPaid && (
                          <span className="ml-2 inline-flex items-center gap-1 text-[7px] sm:text-[8px] text-emerald-400 font-black uppercase bg-emerald-500/10 px-1.5 py-0.5 rounded-full">
                            <CheckCircle2 size={8} /> Paid
                          </span>
                        )}
                        {isVoidRequested && <span className="ml-1 sm:ml-2 text-[7px] sm:text-[8px] text-orange-400 font-black uppercase">(waiting accountant)</span>}
                        {isPendingPayment && <span className="ml-1 sm:ml-2 text-[7px] sm:text-[8px] text-yellow-400 font-black uppercase">(awaiting cashier)</span>}
                        {isPendingComp && <span className="ml-1 sm:ml-2 text-[7px] sm:text-[8px] text-amber-500 font-black uppercase">(comp request pending cashier)</span>}
                        {(isCreditRequested || isCreditRejected) && !isPaid && <span className={`ml-1 sm:ml-2 text-[7px] sm:text-[8px] font-black uppercase ${isCreditRejected ? "text-red-400" : "text-purple-400"}`}>{isCreditRejected ? "(credit rejected · payment due)" : item.is_partially_paid ? "(partially paid · balance due)" : item.creditApproved ? "(credit approved · balance due)" : "(credit pending)"}</span>}
                      </p>
                      <p className="text-[8px] sm:text-[9px] font-bold text-zinc-600">
                        ×{item.quantity || 1} · {fmtUGX(item.price || 0)}
                      </p>
                      {isCreditRejected && getOrderItemPaidAmount(item) > 0 && (
                        <p className="text-[8px] font-semibold text-red-500">
                          Paid {fmtUGX(getOrderItemPaidAmount(item))} · Due {fmtUGX(getOrderItemOutstandingAmount(item))}
                        </p>
                      )}
                      {item.production_status && <p className="mt-0.5 text-[7px] sm:text-[8px] font-bold uppercase tracking-wide text-zinc-500">
                        {item.station || 'Kitchen'} · {item.production_status === 'Completed' ? 'Ready' : item.production_status}
                        {item.production_staff_name ? ` · ${item.production_staff_name}` : ''}
                      </p>}
                    </div>
                  </div>
                  <div className="flex gap-1 sm:gap-1.5 shrink-0">
                    {isItemServed && !isPaid && item.status !== 'VOIDED' && !item.voidProcessed &&
                     !isPendingPayment && !isCreditRequested && !isPendingComp && !tablePaymentPending && !isPaying && (
                      <button onClick={() => onPayItem && onPayItem(item, order)}
                        className="p-1.5 bg-yellow-500/10 text-yellow-500 rounded-lg hover:bg-yellow-500/20 transition-all" title="Pay this item individually">
                        <Receipt size={11} />
                      </button>
                    )}
                    {item.readyForService && !isItemServed && !isPaid && item.status !== 'VOIDED' &&
                     !item.voidProcessed && !isVoidRequested && !isPendingPayment && !isCreditRequested && !isPendingComp && !isServing && (
                      <button onClick={() => onServeItem && onServeItem(item)}
                        className="px-2 py-1 bg-emerald-500/10 text-emerald-600 rounded-lg hover:bg-emerald-500/20 text-[8px] font-black uppercase" title="Serve this ready item">
                        Serve
                      </button>
                    )}
                    {isItemServed && (
                      <span className="px-2 py-1 bg-blue-500/10 text-blue-500 rounded-lg text-[8px] font-black uppercase">Served</span>
                    )}
                    {isPendingPayment && (
                      <div className="p-1.5 bg-yellow-500/20 text-yellow-400 rounded-lg flex items-center gap-1">
                        <Hourglass size={9} /> <span className="text-[6px] sm:text-[8px] font-black hidden sm:inline">Awaiting</span>
                      </div>
                    )}
                    {!isPaid && item.status !== 'VOIDED' && !item.voidProcessed &&
                     !item.voidRequested && !isPendingPayment && !isCreditRequested &&
                     !tablePaymentPending && !isPaying && (
                      <button onClick={() => onVoidItem && onVoidItem(item, order)}
                        className="p-1.5 bg-red-500/10 text-red-500 rounded-lg hover:bg-red-500/20 transition-all" title="Request void for this item">
                        <AlertTriangle size={11} />
                      </button>
                    )}
                    {isVoidRequested && (
                      <div className="p-1.5 bg-orange-500/20 text-orange-400 rounded-lg flex items-center gap-1">
                        <Hourglass size={9} /> <span className="text-[6px] sm:text-[8px] font-black hidden sm:inline">Wait</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className={`px-3 sm:px-4 pb-3 sm:pb-4 pt-2 border-t ${isDark ? "border-white/5" : "border-black/5"}`}>
        <div className="flex flex-col gap-2">
          <div className="grid min-w-0 grid-cols-2 gap-2">
            <button onClick={handleAddMore}
              className="flex min-h-11 w-full min-w-0 items-center justify-center gap-1 rounded-lg border border-yellow-500/40 px-2 py-1.5 text-center text-[8px] font-black uppercase tracking-widest text-yellow-600 sm:gap-1.5 sm:py-2.5 sm:text-[10px] sm:rounded-xl">
              <Plus size={12} strokeWidth={3} /> Add Items
            </button>
            <OrderBillPreview tableName={order.tableName} items={order.items} theme={theme} />
          </div>

          {isServed && payableItems.length > 0 && !hasPendingPayment && !isAwaitingCashier && !hasPendingCompRequests && !isPaying && (
            <button onClick={() => onPayTable && onPayTable(order)}
              className="w-full py-1.5 sm:py-2.5 bg-yellow-500 text-black font-black text-[8px] sm:text-[10px] uppercase tracking-widest rounded-lg sm:rounded-xl flex items-center justify-center gap-1 sm:gap-1.5 shadow-lg transition-all hover:bg-yellow-400 active:scale-[0.98] shadow-yellow-500/20">
              <Send size={11} /> Pay Full Table
            </button>
          )}

          {isServed && isAwaitingCashier && !allItemsPaid && (
            <div className="w-full py-1.5 sm:py-2.5 bg-yellow-500/20 border border-yellow-500/30 text-yellow-400 font-black text-[8px] sm:text-[10px] uppercase tracking-widest rounded-lg sm:rounded-xl flex items-center justify-center gap-1 sm:gap-1.5">
              <Hourglass size={11} className="animate-pulse" /> Sent to Cashier — Awaiting Confirmation
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

// ─── VOIDED ITEMS PANEL (full amounts) ───────────────────────────────────────
function VoidedItemsPanel({ voidedItems, theme }) {
  const isDark = theme === "dark";
  if (!voidedItems || voidedItems.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 sm:py-28 gap-3 sm:gap-4">
        <div className={`w-12 h-12 sm:w-16 sm:h-16 rounded-xl sm:rounded-2xl flex items-center justify-center
          ${isDark ? "bg-red-500/10 border border-red-500/20" : "bg-red-50 border border-red-100"}`}>
          <AlertTriangle size={24} className="text-red-400/60"/>
        </div>
        <div className="text-center">
          <p className={`text-[10px] sm:text-xs font-black uppercase tracking-[0.25em] ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>No voided items</p>
          <p className={`text-[8px] sm:text-[10px] mt-1 ${isDark ? "text-zinc-700" : "text-zinc-400"}`}>Cancelled items will appear here</p>
        </div>
      </div>
    );
  }
  const totalVoided = voidedItems.reduce((sum, item) => sum + (Number(item.price) * Number(item.quantity || 1)), 0);
  return (
    <div className="space-y-3 sm:space-y-4 pb-6 sm:pb-8">
      <div className={`rounded-xl sm:rounded-2xl border p-3 sm:p-4 ${isDark ? "bg-red-500/5 border-red-500/20" : "bg-red-50 border-red-100"}`}>
        <p className="text-[7px] sm:text-[8px] font-black uppercase tracking-widest text-red-400 mb-1">Total Voided Value</p>
        <p className="text-lg sm:text-2xl font-black text-red-400">{fmtUGX(totalVoided)}</p>
        <p className={`text-[8px] sm:text-[9px] font-bold mt-0.5 ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>{voidedItems.length} item{voidedItems.length !== 1 ? "s" : ""} voided</p>
      </div>
      <div className="space-y-2">
        <p className={`text-[8px] sm:text-[9px] font-black uppercase tracking-[0.2em] ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>Voided Items · {voidedItems.length}</p>
        {voidedItems.map((item, idx) => (
          <div key={idx} className={`rounded-xl sm:rounded-2xl border p-3 sm:p-4 ${isDark ? "bg-red-500/5 border-red-500/20" : "bg-red-50/60 border-red-200"}`}>
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 sm:gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap mb-1.5">
                  <span className={`font-black text-xs sm:text-sm uppercase tracking-tight break-words ${isDark ? "text-white" : "text-zinc-900"}`}>
                    {item.name}{item._unitCount > 1 ? ` · Unit ${item._unitIndex + 1}` : ""}
                  </span>
                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-[6px] sm:text-[8px] font-black uppercase">
                    <CheckCircle size={7} /> Voided
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 mb-1">
                  <span className={`text-[9px] sm:text-[10px] font-bold ${isDark ? "text-zinc-300" : "text-zinc-600"}`}>Table: {item.tableName} · Order #{item._orderId}</span>
                  <span className={`text-[8px] sm:text-[9px] ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>· x{item.quantity || 1}</span>
                </div>
                {item.voidReason && <p className={`text-[8px] sm:text-[9px] font-bold break-words ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>Reason: {item.voidReason}</p>}
                {item.voidedAt && <p className={`text-[7px] sm:text-[8px] font-bold mt-1 ${isDark ? "text-zinc-700" : "text-zinc-400"}`}>{new Date(item.voidedAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</p>}
              </div>
              <div className="text-right shrink-0">
                <p className="text-base sm:text-lg font-black text-red-400">{fmtUGX(Number(item.price) * Number(item.quantity || 1))}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── MAIN COMPONENT ───────────────────────────────────────────────────────────
export default function OrderHistory({ onAddItems }) {
  const { orders = [], currentUser, refreshData, businessDate } = useData() || {};
  const { theme } = useTheme();
  const today = businessDate || getTodayLocal();

  const savedUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("kurax_user") || "{}"); }
    catch { return {}; }
  }, []);

  const staffUser = [currentUser, savedUser].find(user =>
    String(user?.role || "").trim().toUpperCase() === "MANAGER"
  );
  const currentStaffId   = staffUser?.id;
  const currentStaffName = staffUser?.name ?? "Manager";

  const [activeTab,    setActiveTab]    = useState("Live");
  const [searchQuery,  setSearchQuery]  = useState("");
  const [managerTablesPage, setManagerTablesPage] = useState(1);
  const [managerTablesPageSize, setManagerTablesPageSize] = useState(10);
  const [payTarget,    setPayTarget]    = useState(null);
  const [voidTarget,   setVoidTarget]   = useState(null);
  const [creditsData,  setCreditsData]  = useState([]);
  const [managerPaidOrders, setManagerPaidOrders] = useState([]);
  const [managerTableOrders, setManagerTableOrders] = useState([]);
  const [isPaying,     setIsPaying]     = useState(false);
  const [isServing, setIsServing] = useState(false);

  const [pendingPayments, setPendingPayments] = useState(() => loadPendingFromLS());

  useEffect(() => {
    savePendingToLS(pendingPayments);
  }, [pendingPayments]);

  const markPending = useCallback((key) => {
    setPendingPayments(prev => {
      const next = { ...prev, [key]: Date.now() };
      savePendingToLS(next);
      return next;
    });
  }, []);

  const clearPending = useCallback((key) => {
    setPendingPayments(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      savePendingToLS(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!orders || orders.length === 0) return;
    const cashierPendingTables = new Set(orders
      .filter(order => order.sent_to_cashier === true)
      .map(order => (order.table_name || order.tableName || "WALK-IN").trim().toUpperCase()));
    setPendingPayments(prev => {
      let changed = false;
      const next = { ...prev };
      orders.forEach(order => {
        const tableName = (order.table_name || order.tableName || "WALK-IN").trim().toUpperCase();
        if (order.status === "Paid" || order.is_paid || order.isPaid) {
          const tableKey = pendingTableKey(tableName);
          if (next[tableKey]) { delete next[tableKey]; changed = true; }
        }
        let orderItems = order.items || [];
        if (typeof orderItems === "string") {
          try { orderItems = JSON.parse(orderItems); } catch { orderItems = []; }
        }
        let hasApprovedCredit = false;
        orderItems.forEach(item => {
          if (Array.isArray(item.unitStates)) {
            item.unitStates.forEach((state, unitIndex) => {
              const itemKey = pendingItemKey(tableName, item.name, unitIndex);
              if ((state?.paid === true || state?.paymentRequested !== true) && next[itemKey]) {
                delete next[itemKey];
                changed = true;
              }
            });
          } else if (isItemFullyPaid(item) || item.creditApproved === true) {
            const itemKey = pendingItemKey(tableName, item.name);
            if (next[itemKey]) { delete next[itemKey]; changed = true; }
          }
          if (item.creditApproved === true) hasApprovedCredit = true;
        });
        const tableKey = pendingTableKey(tableName);
        if (hasApprovedCredit && !cashierPendingTables.has(tableName) && next[tableKey]) {
          delete next[tableKey];
          changed = true;
        }
      });
      if (changed) {
        savePendingToLS(next);
        return next;
      }
      return prev;
    });
  }, [orders]);

  const dailyStaffOrders = useMemo(() => managerTableOrders.filter(order => {
    return getOrderBusinessDate(order) === today;
  }), [managerTableOrders, today]);

  const managerCredits = useMemo(() => creditsData.filter(credit => {
    return filterCreditsForStaff([credit], currentStaffName, currentStaffId).length > 0;
  }), [creditsData, currentStaffId, currentStaffName]);

  const groupedTableOrders = useMemo(() => {
    const groups = {};
    dailyStaffOrders.forEach(order => {
      const key      = (order.table_name || order.tableName || "WALK-IN").trim().toUpperCase();
      const orderItems = getOrderItemsWithPaymentState(order);
      const rowPaid = orderItems.length > 0 && orderItems.every(item => isItemFullyPaid(item));
      if (!groups[key]) {
        groups[key] = {
          tableName: key,
          displayId: order.id ? String(order.id).slice(-6) : "000000",
          total:     0,
          items:     [],
          status:    order.status || "Pending",
          timestamp: order.timestamp || order.created_at,
          orderIds:  [],
          _rows:     [],
        };
      }
      const g = groups[key];
      g.total += Number(order.total) || 0;
      g.orderIds.push(order.id);
      g._rows.push({ id: order.id, paid: rowPaid, total: Number(order.total) || 0 });
      orderItems.forEach((item, orderItemIndex) => {
        const row = item;
        expandOrderItemUnits(row, {
          _orderId: order.id,
          _orderItemIndex: item._orderItemIndex ?? orderItemIndex,
          staff_id: order.staff_id,
          creditRequested: item.creditRequested || false,
          voidReason: item.voidReason || null,
          voidedAt: item.voidedAt || null,
          tableName: key,
        }).forEach((unit) => {
          const unitKey = pendingItemKey(key, item.name, unit._unitIndex);
          g.items.push({
            ...unit,
            paymentRequested: unit.paymentRequested || !!pendingPayments[unitKey],
          });
        });
      });
      const rank = { Paid: 7, Served: 6, Ready: 5, Delayed: 4, Preparing: 3, Pending: 2 };
      if ((rank[order.status] || 0) > (rank[g.status] || 0)) g.status = order.status;
    });
    Object.values(groups).forEach(g => {
      g.items = g.items.map((item, idx) => ({ ...item, _itemIndex: idx }));
      g.total = g.items.reduce((sum, item) => {
        if (item.status !== "VOIDED" && !item.voidProcessed) {
          return sum + getOrderItemOutstandingAmount(item);
        }
        return sum;
      }, 0);
    });
    return groups;
  }, [dailyStaffOrders, pendingPayments]);

  const enrichedGroups = useMemo(() =>
    Object.values(groupedTableOrders).map(group => ({
      ...group,
      allPaid: group._rows.length > 0 && group._rows.every(r => r.paid),
      tablePaymentPending: !!pendingPayments[pendingTableKey(group.tableName)],
    })),
    [groupedTableOrders, pendingPayments]
  );

  const voidedItemsList = useMemo(() => {
    const items = [];
    enrichedGroups.forEach(group => {
      (group.items || []).forEach(item => {
        if (isOrderItemVoided(item)) {
          items.push({ ...item, tableName: group.tableName });
        }
      });
    });
    return items;
  }, [enrichedGroups]);

  const fetchCredits = useCallback(async () => {
    const token = getStaffToken();
    if (!token || !currentStaffId) {
      setCreditsData([]);
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/cashier-ops/my-credits`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setCreditsData(filterCreditsForStaff(await res.json(), currentStaffName, currentStaffId));
      } else {
        setCreditsData([]);
        console.error("Failed to fetch manager credits:", res.status);
      }
    } catch (err) { console.error("Failed to fetch credits:", err); }
  }, [currentStaffId, currentStaffName]);

  useEffect(() => { fetchCredits(); }, [fetchCredits, refreshData]);

  const fetchManagerTableOrders = useCallback(async () => {
    const token = getStaffToken();
    if (!token || !currentStaffId) {
      setManagerTableOrders([]);
      return;
    }
    try {
      const query = new URLSearchParams({
        staff_id: String(currentStaffId),
        date: today,
      });
      const response = await fetch(`${API_URL}/api/orders?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      setManagerTableOrders((Array.isArray(result) ? result : []).filter(order =>
        isManagerCreatedOrder(order) && isOrderOwnedByStaff(order, currentStaffId, currentStaffName)
      ));
    } catch (error) {
      setManagerTableOrders([]);
      console.error("Failed to fetch manager table orders:", error);
    }
  }, [currentStaffId, currentStaffName, today]);

  useEffect(() => {
    const refreshVisibleOrders = () => {
      if (document.visibilityState === "visible") fetchManagerTableOrders();
    };
    fetchManagerTableOrders();
    const interval = window.setInterval(refreshVisibleOrders, 30000);
    window.addEventListener("focus", refreshVisibleOrders);
    document.addEventListener("visibilitychange", refreshVisibleOrders);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshVisibleOrders);
      document.removeEventListener("visibilitychange", refreshVisibleOrders);
    };
  }, [fetchManagerTableOrders]);

  const fetchManagerPaidOrders = useCallback(async () => {
    const token = getStaffToken();
    if (!token || !currentStaffId) {
      setManagerPaidOrders([]);
      return;
    }
    try {
      const query = new URLSearchParams({ staff_id: String(currentStaffId) });
      const response = await fetch(`${API_URL}/api/orders?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      setManagerPaidOrders((Array.isArray(result) ? result : []).filter(order =>
        isManagerCreatedOrder(order) && isOrderOwnedByStaff(order, currentStaffId, currentStaffName)
      ));
    } catch (error) {
      setManagerPaidOrders([]);
      console.error("Failed to fetch manager-owned orders:", error);
    }
  }, [currentStaffId, currentStaffName]);

  useEffect(() => { fetchManagerPaidOrders(); }, [fetchManagerPaidOrders, refreshData]);

  const handleServeItem = useCallback(async (item) => {
    if (isServing) return;
    setIsServing(true);
    try {
      const response = await fetch(`${API_URL}/api/orders/${item._orderId}/items/${item._orderItemIndex}/serve`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        alert(result.error || "Could not serve this item.");
        return;
      }
      await Promise.all([refreshData?.(), fetchManagerTableOrders()]);
    } catch (err) {
      alert(`Could not serve item: ${err.message}`);
    } finally {
      setIsServing(false);
    }
  }, [isServing, refreshData, fetchManagerTableOrders]);

  const handleServeAllItems = useCallback(async (items) => {
    if (isServing) return;
    setIsServing(true);
    let servedCount = 0;
    const failures = [];
    try {
      for (const item of items) {
        try {
          const response = await fetch(`${API_URL}/api/orders/${item._orderId}/items/${item._orderItemIndex}/serve`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
          if (!response.ok) {
            const result = await response.json().catch(() => ({}));
            failures.push(`${item.name}: ${result.error || "Could not serve item."}`);
          } else {
            servedCount += 1;
          }
        } catch (err) {
          failures.push(`${item.name}: ${err.message}`);
        }
      }
      if (servedCount > 0) {
        await Promise.all([refreshData?.(), fetchManagerTableOrders()]);
      }
      if (failures.length > 0) {
        alert(`Served ${servedCount} of ${items.length} items. ${failures.slice(0, 3).join(" ")}`);
      }
    } catch (err) {
      alert(`Could not refresh served items: ${err.message}`);
    } finally {
      setIsServing(false);
    }
  }, [isServing, refreshData, fetchManagerTableOrders]);

  const handleSend = useCallback(async (payload) => {
    const tableName = String(payload.tableName || "").trim().toUpperCase();
    const isItemPay = payload.type === "item";
    const lsKey = isItemPay
      ? pendingItemKey(tableName, payload.item?.name || "", payload.item?._unitIndex)
      : pendingTableKey(tableName);
    markPending(lsKey);
    try {
      const requestBody = {
        order_ids:    payload.orderIds,
        table_name:   payload.tableName,
        label:        payload.label,
        amount:       payload.amount,
        is_item:      isItemPay,
        item:         payload.item,
        requested_by: currentStaffName,
        staff_id:     currentStaffId,
      };
      const res = await fetch(`${API_URL}/api/cashier-ops/send-to-cashier`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getStaffToken()}` },
        body: JSON.stringify(requestBody),
      });
      if (res.ok) {
        alert("Success: Payment request sent to cashier!");
        await Promise.all([refreshData?.(), fetchManagerTableOrders(), fetchCredits()]);
      } else {
        const error = await res.json().catch(() => ({}));
        alert(`Error: Failed to send payment - ${error.error || "Unknown error"}`);
        clearPending(lsKey);
      }
    } catch (err) {
      console.error("Send failed:", err);
      alert(`Network error: ${err.message}`);
      clearPending(lsKey);
    } finally {
      setIsPaying(false);
    }
  }, [currentStaffName, currentStaffId, refreshData, fetchManagerTableOrders, fetchCredits, markPending, clearPending]);

  const handleVoidConfirm = useCallback(async (item, reason) => {
    const orderId = item?._orderId;
    if (!orderId) { alert("Error: Could not find order ID for this item"); return; }
    try {
      const res = await fetch(`${API_URL}/api/orders/void-item`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: orderId,
          item_name: item.name,
          item_index: item._orderItemIndex,
          unit_index: item._unitIndex,
          reason,
          requested_by: currentStaffName,
        }),
      });
      if (res.ok) {
        alert(`Success: Void request for "${item.name}" sent to accountant for approval!`);
        refreshData?.();
      } else {
        const errData = await res.json().catch(() => ({}));
        alert(`Error: Failed to send void request - ${errData.error || "Unknown error"}`);
      }
    } catch (err) {
      alert(`Network error: ${err.message}`);
    }
  }, [currentStaffName, refreshData]);

  const filteredOrders = useMemo(() =>
    enrichedGroups.filter(g => {
      const matchSearch = g.tableName.toLowerCase().includes(searchQuery.toLowerCase());
      const hasOutstandingCredit = hasOutstandingCreditItems({ items: g.items || [] });
      return matchSearch
        && !hasOutstandingCredit
        && !(activeTab === "Live" && hasVoidedOrderItems(g.items || []))
        && getServiceTabItems(g.items || [], activeTab).length > 0;
    }).map(g => ({
      ...g,
      tableItems: g.items,
      hasServedItems: getOrderServiceState(g.items || []).hasServedItems,
      items: getServiceTabItems(g.items || [], activeTab),
    })),
    [enrichedGroups, searchQuery, activeTab]
  );
  const currentManagerTablesPage = Math.min(
    managerTablesPage,
    Math.max(1, Math.ceil(filteredOrders.length / managerTablesPageSize)),
  );
  const paginatedOrders = filteredOrders.slice(
    (currentManagerTablesPage - 1) * managerTablesPageSize,
    currentManagerTablesPage * managerTablesPageSize,
  );

  const totalPaidItemsCount = useMemo(() => {
    return getPaidOrderItems(managerPaidOrders).length;
  }, [managerPaidOrders]);

  const counts = useMemo(() => {
    const acc = { Live: 0, Served: 0, Paid: totalPaidItemsCount, Credits: managerCredits.length, Voided: voidedItemsList.length };
    enrichedGroups.forEach(g => {
      if (hasOutstandingCreditItems({ items: g.items || [] })) return;
      if (!hasVoidedOrderItems(g.items || []) && getServiceTabItems(g.items || [], "Live").length > 0) acc.Live++;
      if (getServiceTabItems(g.items || [], "Served").length > 0) acc.Served++;
    });
    return acc;
  }, [enrichedGroups, voidedItemsList, managerCredits.length, totalPaidItemsCount]);

  return (
    <div className={`min-h-screen min-w-0 w-full max-w-full overflow-x-hidden pb-6 font-[Outfit] sm:pb-8 ${theme === "dark" ? "bg-zinc-950 text-white" : "bg-zinc-50 text-zinc-900"}`}>
      <div className={`w-full border-b px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between
        ${theme === "dark" ? "bg-zinc-950/80 backdrop-blur-xl border-white/5" : "bg-white/80 backdrop-blur-xl border-black/5"}`}>
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full sm:rounded-2xl bg-yellow-500 flex items-center justify-center font-black text-black shadow-lg shadow-yellow-500/20">
            {currentStaffName[0]}
          </div>
          <div className="min-w-0">
            <h1 className="text-[20px] sm:text-sm font-semibold text-yellow-900 uppercase tracking-tight truncate">{currentStaffName.split(" ")[0]}'s Tables</h1>
            <p className="text-[8px] sm:text-[10px] font-bold text-zinc-500 uppercase tracking-widest">{today}</p>
          </div>
        </div>
        <div className="hidden md:flex items-center gap-2 px-3 sm:px-4 py-1.5 sm:py-2 bg-white/5 rounded-lg sm:rounded-xl border border-white/5">
          <ClipboardList size={12} className="text-yellow-500" />
          <span className="text-[8px] sm:text-[10px] font-semi-bold text-yellow-900 uppercase tracking-widest">{dailyStaffOrders.length} Active Orders</span>
        </div>
      </div>

      <div className="px-4 sm:px-6 pt-6">
        <div className="flex flex-col md:flex-row gap-3 sm:gap-4 mb-6 sm:mb-8">
          <div className="grid w-full grid-cols-3 gap-1 rounded-xl border border-white/5 bg-white/5 p-1 sm:flex sm:w-fit sm:flex-wrap sm:rounded-2xl">
            {["Live", "Served", "Paid", "Credits", "Voided"].map(tab => {
              const isActive = activeTab === tab;
              const count = counts[tab] || 0;
              let activeStyles = "bg-yellow-500 text-black shadow-yellow-500/20";
              if (tab === "Voided")  activeStyles = "bg-red-500 text-white shadow-red-500/20";
              if (tab === "Credits") activeStyles = "bg-purple-500 text-white shadow-purple-500/20";
              if (tab === "Paid")    activeStyles = "bg-emerald-500 text-white shadow-emerald-500/20";
              const badgeStyles = isActive
                ? "bg-white/20 text-current"
                : theme === "dark" ? "bg-white/10 text-zinc-400" : "bg-black/5 text-zinc-500";
              return (
                <button key={tab} onClick={() => {
                  setActiveTab(tab);
                  setManagerTablesPage(1);
                }}
                  className={`flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 text-[8px] font-black uppercase tracking-wide transition-all sm:w-auto sm:gap-2 sm:rounded-xl sm:px-5 sm:text-[11px] sm:tracking-widest
                    ${isActive ? `${activeStyles} shadow-lg scale-[1.02]` : "text-zinc-500 hover:text-zinc-300"}`}>
                  {tab}
                  {count > 0 && <span className={`px-1 py-0.5 rounded-md text-[7px] sm:text-[9px] font-black leading-none ${badgeStyles}`}>{count}</span>}
                </button>
              );
            })}
          </div>
          <div className="relative flex-1">
            <Search className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 text-zinc-500" size={14} />
            <input type="text" placeholder="Search table name..." value={searchQuery} onChange={e => {
              setSearchQuery(e.target.value);
              setManagerTablesPage(1);
            }}
              className="w-full bg-white/5 border border-white/10 rounded-xl sm:rounded-2xl py-2 sm:py-3 pl-9 sm:pl-12 pr-3 sm:pr-4 text-xs sm:text-sm outline-none focus:border-yellow-500/50 transition-all text-white placeholder-zinc-500" />
          </div>
        </div>

        {activeTab === "Voided" ? (
          <VoidedItemsPanel voidedItems={voidedItemsList} theme={theme} />
        ) : activeTab === "Credits" ? (
          <CreditedItemsPanel creditedItems={managerCredits} theme={theme} />
        ) : activeTab === "Paid" ? (
          <RecentlyPaidItemsPanel orders={managerPaidOrders} theme={theme} onComplimentaryUpdated={refreshData} />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
              {paginatedOrders.map(order => (
                <OrderCard
                  key={order.tableName}
                  order={order}
                  theme={theme}
                  onAddItems={onAddItems}
                  tablePaymentPending={order.tablePaymentPending}
                  isPaying={isPaying}
                  isServing={isServing}
                  onServeItem={handleServeItem}
                  onServeAllItems={handleServeAllItems}
                  onPayItem={(item, ord) => {
                    if (isPaying) return;
                    const lsKey = pendingItemKey(ord?.tableName ?? order.tableName, item?.name, item?._unitIndex);
                    if (pendingPayments[lsKey]) {
                      alert("Warning: A payment request for this item is already pending with the cashier.");
                      return;
                    }
                    setIsPaying(true);
                    setPayTarget({
                      type:     "item",
                      item,
                      tableName: ord?.tableName ?? order.tableName,
                      total: getOrderItemOutstandingAmount(item || {}),
                      orderId:  item?._orderId ?? null,
                      orderIds: item?._orderId ? [item._orderId] : [],
                    });
                  }}
                  onPayTable={(o) => {
                    if (isPaying) return;
                    const lsKey = pendingTableKey(o.tableName);
                    if (pendingPayments[lsKey]) {
                      alert("Warning: A payment request for this table is already pending with the cashier.");
                      return;
                    }
                    setIsPaying(true);
                    const payableItems = (o.items || []).filter(item =>
                      !item._rowPaid && (!item.creditRequested || item.creditRejected === true)
                      && item.status !== "VOIDED" &&
                      !item.voidProcessed && !item.paymentRequested && !item.complimentaryRequestPending &&
                      (getOrderItemPayableAmount(item) > 0 || isMeasuredPour(item))
                    );
                    const payableTotal = payableItems.reduce((sum, item) =>
                      sum + getOrderItemOutstandingAmount(item), 0);
                    setPayTarget({
                      type:         "table",
                      tableName:    o.tableName,
                      total:        payableTotal,
                      payableTotal,
                      items:        payableItems,
                      orderIds:     o.orderIds,
                      orderId:      null,
                    });
                  }}
                  onVoidItem={(item, ord) => setVoidTarget({ item, order: ord })}
                />
              ))}
              {filteredOrders.length === 0 && (
                <div className="col-span-full py-20 sm:py-32 text-center opacity-30">
                  <div className="flex justify-center mb-3 sm:mb-4"><Utensils size={36} className="sm:w-12 sm:h-12" /></div>
                  <p className="font-black uppercase tracking-[0.3em] text-[10px] sm:text-xs">No {activeTab} Orders Found</p>
                </div>
              )}
            </div>
            {filteredOrders.length > 0 && (
              <Pagination
                page={currentManagerTablesPage}
                pageSize={managerTablesPageSize}
                totalRecords={filteredOrders.length}
                onPageChange={setManagerTablesPage}
                onPageSizeChange={(size) => {
                  setManagerTablesPageSize(size);
                  setManagerTablesPage(1);
                }}
              />
            )}
          </div>
        )}
      </div>

      {payTarget && (
        <PayModal
          target={payTarget}
          onClose={() => { setPayTarget(null); setIsPaying(false); }}
          onSend={async (payload) => { await handleSend(payload); setPayTarget(null); }}
          onComplimentaryUpdated={() => {
            setPayTarget(null);
            setIsPaying(false);
            refreshData();
          }}
        />
      )}
      {voidTarget && (
        <VoidModal
          item={voidTarget.item}
          tableName={voidTarget.order?.tableName}
          onClose={() => setVoidTarget(null)}
          onConfirmVoid={handleVoidConfirm}
        />
      )}
    </div>
  );
}