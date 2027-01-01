import React, { useState, useMemo, useCallback, useEffect } from "react";
import { useData } from "../../../customer/components/context/DataContext";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import { CreditedItemsPanel, PayModal, VoidModal } from "../../waiter/components/ManageTables";
import {
  Utensils, Plus, ChevronUp, ChevronDown, CheckCircle,
  AlertTriangle, Clock, Receipt, Banknote, Send,
  User, BookOpen, ClipboardList, Search, Hourglass,
  CheckCircle2, XCircle, CircleDollarSign
} from "lucide-react";
import API_URL from "../../../config/api";
import { filterCreditsForStaff } from "../../../utils/creditSummary";
import {
  getActiveOrderItems,
  getPaidOrderItems,
  getOrderItemsWithPaymentState,
  getOrderServiceState,
  getReadyOrderItemLines,
  getServiceTabItems,
  hasVoidedOrderItems,
  hasOutstandingCreditItems,
  hasReadyForServiceItems,
  isItemFullyPaid,
  isOrderPartiallyServed,
  isOrderItemVoided,
  isOrderItemServed,
} from "../../../utils/paymentStatus";
import ComplimentaryItemControl from "../../components/ComplimentaryItemControl";
import OrderBillPreview from "../../components/OrderBillPreview";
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
function getBusinessDate(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return value ? toLocalDateStr(new Date(value)) : null;
}

function fmtUGX(n) {
  return `UGX ${Number(n || 0).toLocaleString()}`;
}

function isMeasuredPour(item) {
  return Number(item?.serving_volume_ml ?? item?.drink_serving?.volume_ml) > 0;
}

const PENDING_LS_KEY = "supervisor_pending_payments_v1";
const PENDING_TTL_MS = 4 * 60 * 60 * 1000;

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
      Object.entries(parsed).filter(([, timestamp]) => now - timestamp < PENDING_TTL_MS)
    );
  } catch {
    console.warn("Could not read pending supervisor payments from local storage.");
    return {};
  }
}

function savePendingToLS(map) {
  try {
    localStorage.setItem(PENDING_LS_KEY, JSON.stringify(map));
  } catch (error) {
    console.warn("Could not persist pending supervisor payments:", error);
  }
}

// ─── CREDIT STATUS HELPER ────────────────────────────────────────────────────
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

// ─── SUPERVISOR ORDER CARD (read‑only) ─────────────────────────────────────
function SupervisorOrderCard({
  order, theme, onServeItem, onServeAllItems, onPayItem, onPayTable, onVoidItem, tablePaymentPending, isPaying, isServing,
  onAddItems, onComplimentaryUpdated, readOnlyDate,
}) {
  const [expanded, setExpanded] = useState(false);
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
  const allItemsPaid = allNonVoidedItems.length > 0 && allNonVoidedItems.every(item => item._rowPaid === true);
  const hasRejectedCreditItems = allNonVoidedItems.some(item =>
    item.creditRejected === true && !isItemFullyPaid(item)
  );
  const allItemsServed = nonVoidedItems.length > 0 && nonVoidedItems.every(item =>
    isOrderItemServed(item) || isItemFullyPaid(item)
  );
  const isPartiallyServed = isOrderPartiallyServed(nonVoidedItems);
  const hasReadyItems = readyItems.length > 0;
  const hasPendingVoid = allNonVoidedItems.some(item => item.voidRequested === true && item.voidProcessed !== true);
  const hasPendingPayment = allNonVoidedItems.some(item => item.paymentRequested === true && !item._rowPaid);
  const hasPendingCompRequests = allNonVoidedItems.some(item => item.complimentaryRequestPending === true);
  const payableItems = nonVoidedItems.filter(item =>
    !item._rowPaid && (!item.creditRequested || item.creditRejected === true) && !item.paymentRequested
    && !item.complimentaryRequestPending
    && (getOrderItemOutstandingAmount(item) > 0 || isMeasuredPour(item))
  );
  const isAwaitingCashier = tablePaymentPending || hasPendingPayment;

  // Status display
  let displayStatus = order.status;
  let displayColor = "text-zinc-400";
  let displayBg = "bg-zinc-500/10 border-zinc-500/20";
  let statusIcon = null;

  if (allItemsPaid) {
    displayStatus = "Paid";
    displayColor = "text-emerald-400";
    displayBg = "bg-emerald-500/10 border-emerald-500/20";
    statusIcon = <CheckCircle2 size={10} />;
  } else if (hasRejectedCreditItems) {
    displayStatus = "Pay";
    displayColor = "text-red-400";
    displayBg = "bg-red-500/10 border-red-500/20";
    statusIcon = <CircleDollarSign size={10} />;
  } else if (hasPendingVoid) {
    displayStatus = "Void Requested";
    displayColor = "text-orange-400";
    displayBg = "bg-orange-500/10 border-orange-500/20";
    statusIcon = <AlertTriangle size={10} />;
  } else if (hasPendingPayment) {
    displayStatus = "Payment Pending";
    displayColor = "text-yellow-400";
    displayBg = "bg-yellow-500/10 border-yellow-500/20";
    statusIcon = <Hourglass size={10} className="animate-pulse" />;
  } else if (allItemsServed) {
    displayStatus = "Served";
    displayColor = "text-blue-400";
    displayBg = "bg-blue-500/10 border-blue-500/20";
    statusIcon = <Utensils size={10} />;
  } else if (isPartiallyServed) {
    displayStatus = "Partially Served";
    displayColor = "text-blue-400";
    displayBg = "bg-blue-500/10 border-blue-500/20";
    statusIcon = <Utensils size={10} />;
  } else if (hasReadyItems) {
    displayStatus = "Ready";
    displayColor = "text-yellow-900";
    displayBg = "bg-yellow-400/10 border-yellow-400/30";
    statusIcon = <Clock size={10} />;
  }

  return (
    <div className={`rounded-xl sm:rounded-2xl border overflow-hidden transition-all duration-300 mb-4
      ${isDark ? "bg-zinc-900 border-white/5" : "bg-white border-black/5 shadow-sm"}`}>
      <div className="px-3 sm:px-4 pt-3 sm:pt-4 pb-2 sm:pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <span className={`font-medium text-sm sm:text-base uppercase ${isDark ? "text-white" : "text-yellow-900"}`}>
              {order.tableName}
            </span>
            <p className="text-[9px] sm:text-[10px] font-bold text-zinc-500">
              {nonVoidedItems.length} items · {remainingTotalLabel}
              {order.waiterName && <span className="ml-2 text-zinc-400">· {order.waiterName}</span>}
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
        {!readOnlyDate && readyItems.length > 1 && (
          <button
            onClick={() => onServeAllItems?.(readyItems)}
            disabled={isServing}
            className="mt-2 w-full rounded-lg bg-emerald-500/10 py-2 text-[8px] font-black uppercase tracking-widest text-emerald-600 transition-all hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50 sm:rounded-xl sm:text-[9px]"
          >
            {isServing ? "Serving..." : `Serve all (${readyItems.length})`}
          </button>
        )}
        {!readOnlyDate && (
          <div className="mt-2 flex justify-center">
            <OrderBillPreview tableName={order.tableName} items={order.items} theme={theme} />
          </div>
        )}
        {onAddItems && !readOnlyDate && (
          <button
            onClick={() => onAddItems(order)}
            className="mt-2 w-full flex items-center justify-center gap-1.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl bg-yellow-500 text-black text-[8px] sm:text-[9px] font-black uppercase tracking-widest transition-all hover:bg-yellow-400"
          >
            <Plus size={10} /> Add Items
          </button>
        )}
      </div>

      {expanded && (
        <div className="px-3 sm:px-4 pb-3 space-y-2 border-t border-black/5 pt-3">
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
                        {isVoidRequested && <span className="ml-1 sm:ml-2 text-[7px] sm:text-[8px] text-orange-400 font-black uppercase">(void pending)</span>}
                        {isPendingPayment && <span className="ml-1 sm:ml-2 text-[7px] sm:text-[8px] text-yellow-400 font-black uppercase">(payment pending)</span>}
                        {(isCreditRequested || isCreditRejected) && <span className={`ml-1 sm:ml-2 text-[7px] sm:text-[8px] font-black uppercase ${isCreditRejected ? "text-red-400" : "text-purple-400"}`}>{isCreditRejected ? "(credit rejected · payment due)" : item.is_partially_paid ? "(partially paid · balance due)" : item.creditApproved ? "(credit approved · balance due)" : "(credit pending)"}</span>}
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
                  <div className="flex shrink-0 items-center gap-2">
                    {isItemServed && !isPaid && item.status !== "VOIDED" && !item.voidProcessed
                      && !isPendingPayment && !isCreditRequested && !isPendingComp
                      && !tablePaymentPending && !isPaying && !readOnlyDate
                      && (getOrderItemOutstandingAmount(item) > 0 || isMeasuredPour(item)) && (
                      <button onClick={() => onPayItem?.(item, order)}
                        className="rounded-lg bg-yellow-500/10 p-1.5 text-yellow-600 transition-all hover:bg-yellow-500/20"
                        title="Pay this item individually" aria-label={`Pay ${item.name} individually`}>
                        <Receipt size={11} />
                      </button>
                    )}
                    {!readOnlyDate && item.readyForService && !isOrderItemServed(item) && !isPaid && !isVoidRequested && !item.paymentRequested && (!item.creditRequested || item.creditRejected === true) && !item.complimentaryRequestPending && item.status !== "VOIDED" && !item.voidProcessed && !isServing && (
                      <button onClick={() => onServeItem && onServeItem(item)}
                        className="px-2 py-1 bg-emerald-500/10 text-emerald-600 rounded-lg hover:bg-emerald-500/20 text-[8px] font-black uppercase" title="Serve this ready item">
                        Serve
                      </button>
                    )}
                    {isItemServed && <span className="px-2 py-1 bg-blue-500/10 text-blue-500 rounded-lg text-[8px] font-black uppercase">Served</span>}
                    {!readOnlyDate && !isPaid && item.status !== "VOIDED" && !item.voidProcessed
                      && !item.voidRequested && !isPendingPayment && !isCreditRequested
                      && !isPendingComp && !tablePaymentPending && !isPaying && (
                      <button onClick={() => onVoidItem?.(item, order)}
                        className="rounded-lg bg-red-500/10 p-1.5 text-red-500 transition-all hover:bg-red-500/20"
                        title="Request void for this item" aria-label={`Request void for ${item.name}`}>
                        <AlertTriangle size={11} />
                      </button>
                    )}
                    {isVoidRequested && <span className="rounded-lg bg-orange-500/20 p-1.5 text-orange-500" title="Void request pending"><Hourglass size={9} /></span>}
                    {isPendingPayment && <span className="rounded-lg bg-yellow-500/20 p-1.5 text-yellow-600" title="Payment awaiting cashier"><Hourglass size={9} /></span>}
                  </div>
                </div>
                {!readOnlyDate && (
                  <ComplimentaryItemControl
                    order={order}
                    item={item}
                    onUpdated={onComplimentaryUpdated}
                    presentation="modal"
                  />
                )}
              </div>
            );
          })}
          {(order.items || []).filter(item => item.status === "VOIDED" || item.voidProcessed).length > 0 && (
            <div className="mt-3 pt-2 border-t border-white/10">
              <p className="text-[7px] sm:text-[8px] font-black text-zinc-500 uppercase tracking-widest mb-2">Voided Items</p>
              {(order.items || []).filter(item => item.status === "VOIDED" || item.voidProcessed).map((item, i) => (
                <div key={`voided-${i}`} className="p-2 rounded-lg bg-red-500/5 border border-red-500/20">
                  <div className="flex justify-between items-center gap-2">
                    <div className="min-w-0">
                      <p className="font-black text-[9px] sm:text-[11px] line-through text-zinc-500 break-words">{item.name}</p>
                      <p className="text-[7px] sm:text-[8px] font-bold text-zinc-500">×{item.quantity || 1} · {fmtUGX(item.price || 0)}</p>
                    </div>
                    <span className="text-[7px] sm:text-[8px] text-red-400 font-black shrink-0">VOIDED</span>
                  </div>
                  {item.voidReason && <p className="text-[6px] sm:text-[7px] text-zinc-500 mt-1 break-words">Reason: {item.voidReason}</p>}
                </div>
              ))}
            </div>
          )}
          {!readOnlyDate && allItemsServed && payableItems.length > 0
            && !isAwaitingCashier && !hasPendingVoid && !hasPendingCompRequests && !isPaying && (
            <div className="pt-2">
              <button
                onClick={() => onPayTable?.(order, payableItems)}
                className="w-full rounded-lg sm:rounded-xl bg-yellow-500 py-2 text-[8px] font-black uppercase tracking-widest text-black shadow-lg shadow-yellow-500/20 transition-all hover:bg-yellow-400 active:scale-[0.98] sm:py-2.5 sm:text-[10px]"
              >
                <Send size={11} className="mr-1 inline" /> Pay Full Table
              </button>
            </div>
          )}
          {allItemsServed && isAwaitingCashier && !allItemsPaid && (
            <div className="pt-2">
              <div className="flex w-full items-center justify-center gap-1.5 rounded-lg sm:rounded-xl border border-yellow-500/30 bg-yellow-500/20 py-2 text-[8px] font-black uppercase tracking-widest text-yellow-700 sm:py-2.5 sm:text-[10px]">
                <Hourglass size={11} className="animate-pulse" /> Sent to Cashier — Awaiting Confirmation
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── PENDING VOIDS PANEL (with approve/reject) ─────────────────────────────
function PendingVoidsPanel({ pendingVoids, onApprove, onReject, theme, readOnlyDate }) {
  const isDark = theme === "dark";
  if (!pendingVoids || pendingVoids.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 sm:py-28 gap-3 sm:gap-4">
        <div className={`w-12 h-12 sm:w-16 sm:h-16 rounded-xl sm:rounded-2xl flex items-center justify-center
          ${isDark ? "bg-green-500/10 border border-green-500/20" : "bg-green-50 border border-green-100"}`}>
          <CheckCircle2 size={24} className="text-green-400/60"/>
        </div>
        <div className="text-center">
          <p className={`text-[10px] sm:text-xs font-black uppercase tracking-[0.25em] ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>No pending void requests</p>
          <p className={`text-[8px] sm:text-[10px] mt-1 ${isDark ? "text-zinc-700" : "text-zinc-400"}`}>All clear</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingVoids.map((req) => (
        <div key={req.id} className={`p-4 rounded-xl border ${isDark ? "bg-zinc-800 border-zinc-700" : "bg-white border-gray-200"}`}>
          <div className="flex flex-col md:flex-row justify-between gap-3">
            <div>
              <p className="font-bold">Table: {req.table_name}</p>
              <p className="text-sm">Item: {req.item_name} × {req.quantity}</p>
              <p className="text-sm">Amount: {fmtUGX(req.amount)}</p>
              <p className="text-xs text-gray-400">Reason: {req.reason}</p>
              <p className="text-xs text-gray-400">Requested by: {req.requested_by}</p>
            </div>
            {!readOnlyDate && <div className="flex gap-2 self-start">
              <button
                onClick={() => onApprove('void', req.id)}
                className="flex items-center gap-1 px-4 py-2 rounded-lg bg-emerald-500 text-black font-bold text-xs hover:bg-emerald-400 transition"
              >
                <CheckCircle2 size={14} /> Approve
              </button>
              <button
                onClick={() => onReject('void', req.id)}
                className="flex items-center gap-1 px-4 py-2 rounded-lg bg-red-500 text-white font-bold text-xs hover:bg-red-400 transition"
              >
                <XCircle size={14} /> Reject
              </button>
            </div>}
          </div>
        </div>
      ))}
    </div>
  );
}

function VoidedOrderItemsPanel({ voidedItems, theme }) {
  const isDark = theme === "dark";
  return (
    <div className="space-y-3">
      <h3 className={`text-xs font-black uppercase tracking-widest ${isDark ? "text-zinc-400" : "text-zinc-500"}`}>
        Processed voids · {voidedItems.length}
      </h3>
      {voidedItems.length === 0 ? (
        <p className={`rounded-xl border p-4 text-sm ${isDark ? "border-white/10 text-zinc-500" : "border-zinc-200 text-zinc-500"}`}>
          No processed voided items.
        </p>
      ) : (
        <div className="space-y-2">
          {voidedItems.map((item, index) => (
            <div
              key={`${item._orderId}-${item._orderItemIndex}-${item._unitIndex ?? index}`}
              className={`flex flex-col gap-1 rounded-xl border p-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3 ${isDark ? "border-red-500/20 bg-red-500/5" : "border-red-200 bg-red-50/60"}`}
            >
              <div className="min-w-0">
                <p className={`text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
                  {item.name}{item._unitCount > 1 ? ` · Unit ${item._unitIndex + 1}` : ""}
                </p>
                <p className={`text-xs ${isDark ? "text-zinc-400" : "text-zinc-600"}`}>
                  Table: {item.tableName} · Order #{item._orderId}
                </p>
                {item.voidReason && <p className={`mt-1 text-xs ${isDark ? "text-zinc-500" : "text-zinc-500"}`}>Reason: {item.voidReason}</p>}
              </div>
              <span className="shrink-0 text-xs font-black uppercase text-red-500">Voided</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── PENDING CREDITS PANEL (with approve/reject) ───────────────────────────
function PendingCreditsPanel({ pendingCredits, onApprove, onReject, theme, readOnlyDate }) {
  const isDark = theme === "dark";
  if (!pendingCredits || pendingCredits.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 sm:py-28 gap-3 sm:gap-4">
        <div className={`w-12 h-12 sm:w-16 sm:h-16 rounded-xl sm:rounded-2xl flex items-center justify-center
          ${isDark ? "bg-green-500/10 border border-green-500/20" : "bg-green-50 border border-green-100"}`}>
          <CheckCircle2 size={24} className="text-green-400/60"/>
        </div>
        <div className="text-center">
          <p className={`text-[10px] sm:text-xs font-black uppercase tracking-[0.25em] ${isDark ? "text-zinc-600" : "text-zinc-400"}`}>No pending credit approvals</p>
          <p className={`text-[8px] sm:text-[10px] mt-1 ${isDark ? "text-zinc-700" : "text-zinc-400"}`}>All clear</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pendingCredits.map((req) => {
        const sd = getCreditStatusDisplay(req);
        return (
          <div key={req.id} className={`p-4 rounded-xl border ${isDark ? "bg-zinc-800 border-zinc-700" : "bg-white border-gray-200"}`}>
            <div className="flex flex-col md:flex-row justify-between gap-3">
              <div>
                <p className="font-bold">Table: {req.table_name}</p>
                <p className="text-sm">Client: {req.client_name}</p>
                <p className="text-sm">Amount: {fmtUGX(req.amount)}</p>
                {req.pay_by && <p className="text-sm text-gray-400">Pay by: {req.pay_by}</p>}
                <p className="text-xs text-gray-400">Requested by: {req.requested_by}</p>
                <div className="flex items-center gap-1 mt-1">
                  {sd.icon} <span className={`text-xs font-bold ${sd.color}`}>{sd.label}</span>
                </div>
              </div>
              {!readOnlyDate && <div className="flex gap-2 self-start">
                <button
                  onClick={() => onApprove('credit', req.id)}
                  className="flex items-center gap-1 px-4 py-2 rounded-lg bg-emerald-500 text-black font-bold text-xs hover:bg-emerald-400 transition"
                >
                  <CheckCircle2 size={14} /> Approve
                </button>
                <button
                  onClick={() => onReject('credit', req.id)}
                  className="flex items-center gap-1 px-4 py-2 rounded-lg bg-red-500 text-white font-bold text-xs hover:bg-red-400 transition"
                >
                  <XCircle size={14} /> Reject
                </button>
              </div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── RECENTLY PAID ITEMS PANEL (unchanged) ─────────────────────────────────
function RecentlyPaidItemsPanel({ orders, theme, onComplimentaryUpdated, readOnlyDate }) {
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
              {!readOnlyDate && (
                <ComplimentaryItemControl
                  order={item.order}
                  item={item.orderItem}
                  onUpdated={onComplimentaryUpdated}
                  presentation="modal"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── MAIN COMPONENT ──────────────────────────────────────────────────────────
export default function SupervisorDashboard({ onAddItems }) {
  const { refreshData, currentUser, businessDate, businessDateMode } = useData() || {};
  const { theme } = useTheme();
  const isDark = theme === "dark";
  const savedUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("kurax_user") || "null"); }
    catch { return null; }
  }, []);
  const staffUser = [currentUser, savedUser].find(user =>
    String(user?.role || "").trim().toUpperCase() === "SUPERVISOR"
  ) || null;
  const currentStaffId = staffUser?.id;
  const currentStaffName = staffUser?.name || "Supervisor";
  const selectedBusinessDate = businessDate || getTodayLocal();
  const isReadOnlyDate = businessDateMode === "HISTORICAL";

  const [activeTab, setActiveTab] = useState("Live");
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingVoids, setPendingVoids] = useState([]);
  const [pendingCredits, setPendingCredits] = useState([]);
  const [creditsData, setCreditsData] = useState([]);
  const [paidOrders, setPaidOrders] = useState([]);
  const [ownedOrders, setOwnedOrders] = useState([]);
  const [payTarget, setPayTarget] = useState(null);
  const [voidTarget, setVoidTarget] = useState(null);
  const [isPaying, setIsPaying] = useState(false);
  const [isServing, setIsServing] = useState(false);
  const [pendingPayments, setPendingPayments] = useState(() => loadPendingFromLS());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    savePendingToLS(pendingPayments);
  }, [pendingPayments]);

  const markPending = useCallback((key) => {
    setPendingPayments(previous => {
      const next = { ...previous, [key]: Date.now() };
      savePendingToLS(next);
      return next;
    });
  }, []);

  const clearPending = useCallback((key) => {
    setPendingPayments(previous => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      savePendingToLS(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!ownedOrders.length) return;
    setPendingPayments(previous => {
      let changed = false;
      const next = { ...previous };
      ownedOrders.forEach(order => {
        const tableName = String(order.table_name || order.tableName || "WALK-IN").trim().toUpperCase();
        if (order.status === "Paid" || order.is_paid || order.isPaid) {
          const key = pendingTableKey(tableName);
          if (next[key]) {
            delete next[key];
            changed = true;
          }
        }
        let items = order.items || [];
        if (typeof items === "string") {
          try { items = JSON.parse(items); } catch { items = []; }
        }
        items.forEach(item => {
          if (Array.isArray(item.unitStates)) {
            item.unitStates.forEach((state, unitIndex) => {
              const key = pendingItemKey(tableName, item.name, unitIndex);
              if ((state?.paid === true || state?.paymentRequested !== true) && next[key]) {
                delete next[key];
                changed = true;
              }
            });
          } else if (item._rowPaid === true || item.paid_at || item.creditApproved === true
            || item.paymentRequested !== true) {
            const key = pendingItemKey(tableName, item.name);
            if (next[key]) {
              delete next[key];
              changed = true;
            }
          }
        });
      });
      if (changed) savePendingToLS(next);
      return changed ? next : previous;
    });
  }, [ownedOrders]);

  // ── Fetch pending approvals ──
  const fetchPending = useCallback(async () => {
    setLoading(true);
    try {
      // Replace with your actual endpoints
      const [voidsRes, creditsRes] = await Promise.all([
        fetch(`${API_URL}/api/supervisor/pending-voids`),
        fetch(`${API_URL}/api/supervisor/pending-credits`),
      ]);
      if (voidsRes.ok) setPendingVoids(await voidsRes.json());
      else setPendingVoids([]);
      if (creditsRes.ok) setPendingCredits(await creditsRes.json());
      else setPendingCredits([]);
    } catch (err) {
      console.error("Error fetching pending approvals:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPending();
  }, [fetchPending, refreshData]);

  const fetchCredits = useCallback(async () => {
    const token = staffUser?.token || savedUser?.token;
    if (!token || !currentStaffId) {
      setCreditsData([]);
      return;
    }
    try {
      const response = await fetch(`${API_URL}/api/cashier-ops/my-credits`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        setCreditsData([]);
        console.error("Failed to fetch supervisor credits:", response.status);
        return;
      }
      setCreditsData(filterCreditsForStaff(await response.json(), currentStaffName, currentStaffId));
    } catch (error) {
      setCreditsData([]);
      console.error("Failed to fetch supervisor credits:", error);
    }
  }, [staffUser?.token, savedUser?.token, currentStaffId, currentStaffName]);

  useEffect(() => {
    fetchCredits();
  }, [fetchCredits, refreshData]);

  const fetchOwnedOrders = useCallback(async () => {
    const token = staffUser?.token || savedUser?.token;
    if (!token || !currentStaffId) {
      setOwnedOrders([]);
      setPaidOrders([]);
      return;
    }
    try {
      const query = new URLSearchParams({
        staff_id: String(currentStaffId),
        date: selectedBusinessDate,
      });
      const response = await fetch(`${API_URL}/api/orders?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      const ordersForSupervisor = Array.isArray(result) ? result : [];
      setOwnedOrders(ordersForSupervisor);
      setPaidOrders(ordersForSupervisor);
    } catch (error) {
      setOwnedOrders([]);
      setPaidOrders([]);
      console.error("Failed to fetch orders for the logged-in supervisor:", error);
    }
  }, [staffUser?.token, savedUser?.token, currentStaffId, selectedBusinessDate]);

  useEffect(() => {
    const refreshVisibleOrders = () => {
      if (document.visibilityState === "visible") fetchOwnedOrders();
    };
    fetchOwnedOrders();
    const interval = window.setInterval(refreshVisibleOrders, 30000);
    window.addEventListener("focus", refreshVisibleOrders);
    document.addEventListener("visibilitychange", refreshVisibleOrders);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshVisibleOrders);
      document.removeEventListener("visibilitychange", refreshVisibleOrders);
    };
  }, [fetchOwnedOrders]);

  // ── Approval handlers ──
  const handleApprove = async (type, id) => {
    const endpoint = `${API_URL}/api/supervisor/approve-${type}`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        alert(`${type} approved`);
        fetchPending();
        refreshData?.();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`Error: ${err.error || "Unknown"}`);
      }
    } catch (err) {
      alert(`Network error: ${err.message}`);
    }
  };

  const handleReject = async (type, id) => {
    const reason = prompt("Enter rejection reason (optional):");
    const endpoint = `${API_URL}/api/supervisor/reject-${type}`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, reason: reason || "No reason" }),
      });
      if (res.ok) {
        alert(`${type} rejected`);
        fetchPending();
        refreshData?.();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`Error: ${err.error || "Unknown"}`);
      }
    } catch (err) {
      alert(`Network error: ${err.message}`);
    }
  };

  const handleServeItem = async (item) => {
    if (isServing) return;
    setIsServing(true);
    try {
      const response = await fetch(`${API_URL}/api/orders/${item._orderId}/items/${item._orderItemIndex}/serve`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        alert(result.error || "Could not serve this item.");
        return;
      }
      await Promise.all([refreshData?.(), fetchOwnedOrders()]);
    } catch (err) {
      alert(`Could not serve item: ${err.message}`);
    } finally {
      setIsServing(false);
    }
  };

  const handleServeAllItems = async (items) => {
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
        await Promise.all([refreshData?.(), fetchOwnedOrders()]);
      }
      if (failures.length > 0) {
        alert(`Served ${servedCount} of ${items.length} items. ${failures.slice(0, 3).join(" ")}`);
      }
    } catch (err) {
      alert(`Could not refresh served items: ${err.message}`);
    } finally {
      setIsServing(false);
    }
  };

  const handleSend = useCallback(async (payload) => {
    const tableName = String(payload.tableName || "").trim().toUpperCase();
    const isItemPay = payload.type === "item";
    const lsKey = isItemPay
      ? pendingItemKey(tableName, payload.item?.name || "", payload.item?._unitIndex)
      : pendingTableKey(tableName);
    if (pendingPayments[lsKey]) {
      alert(isItemPay
        ? "Warning: A payment request for this item is already pending with the cashier."
        : "Warning: A payment request for this table is already pending with the cashier.");
      return;
    }

    markPending(lsKey);
    try {
      const token = staffUser?.token || savedUser?.token || "";
      const response = await fetch(`${API_URL}/api/cashier-ops/send-to-cashier`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          order_ids: payload.orderIds,
          table_name: payload.tableName,
          label: payload.label,
          amount: payload.amount,
          is_item: isItemPay,
          item: isItemPay ? payload.item : null,
          requested_by: currentStaffName,
          staff_id: currentStaffId,
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Failed to send payment to cashier.");
      }
      alert("Success: Payment request sent to cashier!");
      refreshData?.();
      fetchOwnedOrders();
      fetchCredits();
    } catch (error) {
      clearPending(lsKey);
      alert(`Could not send payment: ${error.message}`);
    } finally {
      setIsPaying(false);
    }
  }, [
    pendingPayments, markPending, staffUser?.token, savedUser?.token,
    currentStaffName, currentStaffId, refreshData, fetchOwnedOrders, fetchCredits, clearPending,
  ]);

  const handleVoidConfirm = useCallback(async (item, reason) => {
    const orderId = item?._orderId;
    if (!orderId) {
      alert("Could not find the order for this item.");
      return;
    }
    const token = staffUser?.token || savedUser?.token || "";
    try {
      const response = await fetch(`${API_URL}/api/orders/void-item`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          order_id: orderId,
          item_name: item.name,
          item_index: item._orderItemIndex,
          unit_index: item._unitIndex,
          reason,
          requested_by: currentStaffName,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        alert(result.error || "Could not send the void request.");
        return;
      }
      alert(`Void request for "${item.name}" sent for approval.`);
      await Promise.all([refreshData?.(), fetchOwnedOrders()]);
    } catch (error) {
      alert(`Could not send the void request: ${error.message}`);
    }
  }, [staffUser?.token, savedUser?.token, currentStaffName, refreshData, fetchOwnedOrders]);

  const staffOrders = useMemo(() => ownedOrders.filter(order => {
    const isSelectedDate = getBusinessDate(order.business_date || order.timestamp || order.created_at) === selectedBusinessDate;
    if (!isSelectedDate) return false;
    return !order.sent_to_cashier || hasOutstandingCreditItems(order) || isSelectedDate || hasReadyForServiceItems(order);
  }), [ownedOrders, selectedBusinessDate]);

  // ── Group this supervisor's orders by table ──
  const groupedTableOrders = useMemo(() => {
    const groups = {};
    staffOrders.forEach(order => {
      const key = (order.table_name || order.tableName || "WALK-IN").trim().toUpperCase();
      if (!groups[key]) {
        groups[key] = {
          tableName: key,
          waiterName: order.staff_name || order.waiterName || "Unknown",
          total: 0,
          items: [],
          status: order.status || "Pending",
          orderIds: [],
          tablePaymentPending: false,
          _rows: [],
        };
      }
      const g = groups[key];
      g.total += Number(order.total) || 0;
      g.orderIds.push(order.id);
      const orderItems = getOrderItemsWithPaymentState(order);
      const hasItemPaymentRequest = orderItems.some(item => {
        const hasLocalRequest = Array.isArray(item.unitStates)
          ? item.unitStates.some((_, unitIndex) => pendingPayments[pendingItemKey(key, item.name, unitIndex)])
          : pendingPayments[pendingItemKey(key, item.name)];
        const hasServerRequest = item.paymentRequested === true
          || item.unitStates?.some(state => state?.paymentRequested === true);
        return hasServerRequest || hasLocalRequest;
      });
      g.tablePaymentPending = g.tablePaymentPending
        || (order.sent_to_cashier === true && !hasItemPaymentRequest);
      g._rows.push({
        id: order.id,
        paid: orderItems.length > 0 && orderItems.every(item => isItemFullyPaid(item)),
      });
      orderItems.forEach((item, orderItemIndex) => {
        const row = item;
        expandOrderItemUnits(row, {
          _orderId: order.id,
          _orderItemIndex: item._orderItemIndex ?? orderItemIndex,
          voidReason: item.voidReason || null,
          voidedAt: item.voidedAt || null,
          tableName: key,
        }).forEach((unit) => {
          const itemKey = pendingItemKey(key, unit.name, unit._unitIndex);
          g.items.push({
            ...unit,
            paymentRequested: unit.paymentRequested || Boolean(pendingPayments[itemKey]),
          });
        });
      });
      const rank = { Paid: 7, Served: 6, Ready: 5, Delayed: 4, Preparing: 3, Pending: 2 };
      if ((rank[order.status] || 0) > (rank[g.status] || 0)) g.status = order.status;
    });
    Object.values(groups).forEach(g => {
      g.total = g.items.reduce((sum, item) => {
        if (item.status !== "VOIDED" && !item.voidProcessed) {
          return sum + getOrderItemOutstandingAmount(item);
        }
        return sum;
      }, 0);
    });
    return groups;
  }, [staffOrders, pendingPayments]);

  // ── Filter orders for Live / Served tabs ──
  const filteredOrders = useMemo(() => {
    const allGroups = Object.values(groupedTableOrders);
    return allGroups.filter(g => {
      const matchSearch = g.tableName.toLowerCase().includes(searchQuery.toLowerCase());
      const hasOutstandingCredit = hasOutstandingCreditItems({ items: g.items || [] });
      return matchSearch
        && !hasOutstandingCredit
        && !(activeTab === "Live" && hasVoidedOrderItems(g.items || []))
        && getServiceTabItems(g.items || [], activeTab).length > 0;
    }).map(g => ({
      ...g,
      hasServedItems: getOrderServiceState(g.items || []).hasServedItems,
      items: getServiceTabItems(g.items || [], activeTab),
    }));
  }, [groupedTableOrders, searchQuery, activeTab]);

  const voidedItemsList = useMemo(() => Object.values(groupedTableOrders)
    .flatMap(group => (group.items || [])
      .filter(isOrderItemVoided)
      .map(item => ({ ...item, tableName: group.tableName }))),
  [groupedTableOrders]);

  // ── Counts for tabs ──
  const totalPaidItems = useMemo(() => {
    return getPaidOrderItems(paidOrders).length;
  }, [paidOrders]);

  const counts = useMemo(() => {
    const acc = {
      Live: 0,
      Served: 0,
      Paid: totalPaidItems,
      Credits: creditsData.length,
      Approvals: pendingCredits.length,
      Voided: pendingVoids.length + voidedItemsList.length,
    };
    const allGroups = Object.values(groupedTableOrders);
    allGroups.forEach(g => {
      if (hasOutstandingCreditItems({ items: g.items || [] })) return;
      if (!hasVoidedOrderItems(g.items || []) && getServiceTabItems(g.items || [], "Live").length > 0) acc.Live++;
      if (getServiceTabItems(g.items || [], "Served").length > 0) acc.Served++;
    });
    return acc;
  }, [groupedTableOrders, pendingCredits, pendingVoids, totalPaidItems, creditsData.length, voidedItemsList.length]);

  // ── Render ──
  return (
    <div className={`min-h-full min-w-0 w-full max-w-full overflow-x-hidden pb-6 font-[Outfit] sm:pb-8 ${isDark ? "bg-zinc-950 text-white" : "bg-zinc-50 text-zinc-900"}`}>
      {/* Header */}
      <div className={`w-full border-b px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between
        ${isDark ? "bg-zinc-950/80 backdrop-blur-xl border-white/5" : "bg-white/80 backdrop-blur-xl border-black/5"}`}>
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-yellow-500 flex items-center justify-center font-black text-black shadow-lg shadow-yellow-500/20">
            S
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-semibold text-yellow-900 uppercase tracking-tight truncate">
              Supervisor Dashboard
            </h1>
            <p className="text-[8px] sm:text-[10px] font-bold text-zinc-500 uppercase tracking-widest">
              {selectedBusinessDate}
            </p>
          </div>
        </div>
        <div className="hidden md:flex items-center gap-2 px-3 py-1.5 bg-white/5 rounded-lg border border-white/5">
          <ClipboardList size={12} className="text-yellow-500" />
          <span className="text-[8px] font-semibold text-yellow-900 uppercase tracking-widest">
            {staffOrders.length} Orders
          </span>
        </div>
      </div>

      <div className="px-4 sm:px-6 pt-6">
        {isReadOnlyDate && (
          <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs font-semibold text-amber-700">
            Historical business date selected. This panel is read-only.
          </div>
        )}
        {/* Tabs */}
        <div className={`mb-4 grid w-full grid-cols-3 gap-1 rounded-xl border p-1 sm:flex sm:w-fit sm:flex-nowrap sm:gap-1 sm:rounded-2xl ${isDark ? "border-white/5 bg-white/5" : "border-zinc-200 bg-white"}`}>
          {["Live", "Served", "Paid", "Credits", "Approvals", "Voided"].map(tab => {
            const isActive = activeTab === tab;
            const count = counts[tab] || 0;
            let activeStyles = "bg-yellow-500 text-black shadow-yellow-500/20";
            if (tab === "Voided")  activeStyles = "bg-red-500 text-white shadow-red-500/20";
            if (tab === "Credits") activeStyles = "bg-purple-500 text-white shadow-purple-500/20";
            if (tab === "Approvals") activeStyles = "bg-orange-500 text-white shadow-orange-500/20";
            if (tab === "Paid")    activeStyles = "bg-emerald-500 text-white shadow-emerald-500/20";
            const badgeStyles = isActive
              ? "bg-white/20 text-current"
              : isDark ? "bg-white/10 text-zinc-400" : "bg-black/5 text-zinc-500";
            return (
              <button key={tab} onClick={() => setActiveTab(tab)}
                className={`flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 text-[8px] font-black uppercase tracking-wide transition-all sm:w-auto sm:shrink-0 sm:gap-2 sm:rounded-xl sm:px-5 sm:text-[11px] sm:tracking-widest
                  ${isActive ? `${activeStyles} shadow-lg scale-[1.02]` : isDark ? "text-zinc-500 hover:text-zinc-300" : "text-zinc-500 hover:text-zinc-900"}`}>
                {tab}
                {count > 0 && <span className={`px-1 py-0.5 rounded-md text-[7px] sm:text-[9px] font-black leading-none ${badgeStyles}`}>{count}</span>}
              </button>
            );
          })}
        </div>

        {/* Search */}
        <div className="relative mb-6">
          <Search className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 text-zinc-500" size={14} />
          <input
            type="text"
            placeholder="Search table name..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className={`w-full rounded-xl border py-2 pl-9 pr-3 text-xs outline-none transition-all focus:border-yellow-500/50 sm:rounded-2xl sm:py-3 sm:pl-12 sm:pr-4 sm:text-sm ${isDark ? "border-white/10 bg-white/5 text-white placeholder-zinc-500" : "border-zinc-200 bg-white text-zinc-900 placeholder-zinc-400"}`}
          />
        </div>

        {/* Content */}
        {loading ? (
          <div className="flex justify-center py-20">
            <div className="animate-spin w-8 h-8 border-4 border-yellow-500 border-t-transparent rounded-full" />
          </div>
        ) : (
          <>
            {activeTab === "Voided" && (
              <div className="space-y-6">
                {pendingVoids.length > 0 && (
                  <PendingVoidsPanel
                    pendingVoids={pendingVoids}
                    onApprove={handleApprove}
                    onReject={handleReject}
                    theme={theme}
                    readOnlyDate={isReadOnlyDate}
                  />
                )}
                <VoidedOrderItemsPanel voidedItems={voidedItemsList} theme={theme} />
              </div>
            )}
            {activeTab === "Credits" && (
              <CreditedItemsPanel creditedItems={creditsData} theme={theme} />
            )}
            {activeTab === "Approvals" && (
              <PendingCreditsPanel
                pendingCredits={pendingCredits}
                onApprove={handleApprove}
                onReject={handleReject}
                theme={theme}
                readOnlyDate={isReadOnlyDate}
              />
            )}
            {activeTab === "Paid" && (
              <RecentlyPaidItemsPanel orders={paidOrders} theme={theme} onComplimentaryUpdated={refreshData} readOnlyDate={isReadOnlyDate} />
            )}
            {(activeTab === "Live" || activeTab === "Served") && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
                {filteredOrders.map(order => (
                  <SupervisorOrderCard
                    key={order.tableName}
                    order={order}
                    theme={theme}
                    tablePaymentPending={Boolean(
                      pendingPayments[pendingTableKey(order.tableName)] || order.tablePaymentPending
                    )}
                    isPaying={isPaying}
                    isServing={isServing}
                    onServeItem={handleServeItem}
                    onServeAllItems={handleServeAllItems}
                    onPayItem={(item, tableOrder) => {
                      if (isPaying || isReadOnlyDate) return;
                      const tableName = tableOrder?.tableName || order.tableName;
                      const lsKey = pendingItemKey(tableName, item?.name || "", item?._unitIndex);
                      if (pendingPayments[lsKey]) {
                        alert("Warning: A payment request for this item is already pending with the cashier.");
                        return;
                      }
                      setIsPaying(true);
                      setPayTarget({
                        type: "item",
                        item,
                        tableName,
                        total: getOrderItemOutstandingAmount(item || {}),
                        orderId: item?._orderId ?? null,
                        orderIds: item?._orderId ? [item._orderId] : [],
                      });
                    }}
                    onPayTable={(tableOrder, payableItems) => {
                      if (isPaying || isReadOnlyDate) return;
                      const lsKey = pendingTableKey(tableOrder.tableName);
                      if (pendingPayments[lsKey]) {
                        alert("Warning: A payment request for this table is already pending with the cashier.");
                        return;
                      }
                      const payableTotal = payableItems.reduce((sum, item) =>
                        sum + getOrderItemOutstandingAmount(item), 0);
                      setIsPaying(true);
                      setPayTarget({
                        type: "table",
                        tableName: tableOrder.tableName,
                        total: payableTotal,
                        payableTotal,
                        items: payableItems,
                        orderIds: tableOrder.orderIds,
                        orderId: null,
                      });
                    }}
                    onVoidItem={(item, tableOrder) => setVoidTarget({ item, order: tableOrder })}
                    onAddItems={onAddItems}
                    onComplimentaryUpdated={refreshData}
                    readOnlyDate={isReadOnlyDate}
                  />
                ))}
                {filteredOrders.length === 0 && (
                  <div className="col-span-full py-12 text-center opacity-40 sm:py-32">
                    <div className="flex justify-center mb-3 sm:mb-4"><Utensils size={36} className="sm:w-12 sm:h-12" /></div>
                    <p className="font-black uppercase tracking-[0.3em] text-[10px] sm:text-xs">No {activeTab} Orders</p>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {payTarget && (
        <PayModal
          target={payTarget}
          onClose={() => {
            setPayTarget(null);
            setIsPaying(false);
          }}
          onSend={handleSend}
          onComplimentaryUpdated={() => {
            setPayTarget(null);
            setIsPaying(false);
            refreshData?.();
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