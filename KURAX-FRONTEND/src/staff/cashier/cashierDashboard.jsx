import React, { useState, useMemo, useEffect, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import SideBar from "./SideBar";
import {
  Menu, Banknote, Smartphone, CreditCard, X, Wallet,
  Trash2, PlusCircle, ShieldCheck, Printer, ArrowRightLeft,
  BookOpen, User, Phone, Calendar, RefreshCw, Clock,
  CheckCircle, XCircle, AlertTriangle, TrendingUp, TrendingDown, Send, CheckCircle2,
  Bike, CircleDollarSign, Award, Target, Activity, Sparkles,
  Zap, ArrowUpRight, Coffee
} from "lucide-react";
import API_URL from "../../config/api";
import PettyCashPanel from "./PettyCashPanel";
import Cashbook from "../Accountant/Cashbook";
import DeliveryModal from "./DeliveryModal";
import DeliveriesPanel from "./DeliveriesPanel";
import CreditLedgerPanel from "./CreditLedgerPanel";
import CashierReports from "./CashierReports";
import RejectedWebRequests from "./RejectedWebRequests";
import CashierTablesPanel from "./CashierTablesPanel";
import ComplimentaryRequestsPanel from "./ComplimentaryRequestsPanel";
import { useData } from "../../customer/components/context/DataContext";
import { cashierAuthHeaders, readCashierSession } from "./cashierApi";
import { getCashierSectionUrl, resolveCashierLocation } from "./cashierNavigation";
import {
  findCashierClosingSummary,
  getCashierBalanceCardValues,
  getCashierClosingCardValues,
  getCashierCreditSettlementValues,
} from "./cashierClosingSummary";
import { getOrderItemPayableAmount } from "../../utils/orderItemAmounts";
import { formatKampalaDateTime } from "../../utils/kampalaDateTime";
import ReceiptPrint from "../components/ReceiptPrint";

// ─── HELPERS ─────────────────────────────────────────────────────
function toLocalDateStr(date) {
  const d = date instanceof Date ? date : new Date(date);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
function getTodayLocal() { return toLocalDateStr(new Date()); }
function formatBusinessDate(value) {
  if (!value) return "Business day";
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return "Business day";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    timeZone: "UTC",
  }).format(parsed);
}
function timeAgo(ts) {
  const mins = Math.floor((Date.now() - new Date(ts)) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}
function methodStyle(method) {
  switch (method) {
    case "Cash":        return { color: "text-emerald-600",  icon: <Banknote size={24} /> };
    case "Card":        return { color: "text-blue-600",     icon: <CreditCard size={24} /> };
    case "Momo-MTN":    return { color: "text-purple-600",   icon: <Smartphone size={24} /> };
    case "Momo-Airtel": return { color: "text-purple-600",   icon: <Smartphone size={24} /> };
    case "Credit":      return { color: "text-purple-600",   icon: <BookOpen size={24} /> };
    case "Split":       return { color: "text-amber-600",    icon: <ArrowRightLeft size={24} /> };
    default:            return { color: "text-zinc-600",     icon: <Banknote size={24} /> };
  }
}

function formatFullAmount(n) {
  const num = Number(n || 0);
  return `UGX ${num.toLocaleString()}`;
}

function getEfrisStatus(order) {
  const status = String(order?.efris_status || order?.efrisStatus || "").toLowerCase();
  if (status === "fiscalized" || order?.efris_fdn || order?.fdn) return "Fiscalized";
  if (status === "pending") return "Pending";
  if (status === "failed") return "Failed";
  return "Not Fiscalized";
}

function getFiscalizableOrderIds(order) {
  let orderIds = order?.order_ids;
  if (typeof orderIds === "string") {
    try {
      orderIds = JSON.parse(orderIds);
    } catch {
      orderIds = [];
    }
  }
  if (orderIds && typeof orderIds === "object" && !Array.isArray(orderIds)) {
    orderIds = Object.values(orderIds);
  }
  const candidates = [
    ...(Array.isArray(order?.new_order_ids) ? order.new_order_ids : []),
    ...(Array.isArray(orderIds) ? orderIds : []),
    order?.new_order_id,
    order?.order_id,
  ];
  return [...new Set(candidates
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0))];
}

function isComplimentaryQueuePayment(queue) {
  return queue?.is_item === true && queue?.item?.complimentary === true;
}

function mapCashierQueueRow(order) {
  return {
    id: order.id,
    table_name: order.table_name,
    label: order.label || `Order #${order.id}`,
    requested_by: order.requested_by || order.waiter_name || "Waiter",
    method: order.method || null,
    amount: Number(order.amount) || 0,
    status: order.status || "Pending",
    created_at: order.created_at,
    age_minutes: Math.floor((Date.now() - new Date(order.created_at)) / 60000),
    credit_name: order.credit_name,
    credit_phone: order.credit_phone,
    credit_pay_by: order.credit_pay_by,
    is_item: order.is_item,
    is_public_order: order.is_public_order === true,
    is_pastry_order: order.is_pastry_order === true,
    public_order_ref: order.public_order_ref,
    preparation_status: order.preparation_status || "NotSent",
    customer_name: order.customer_name,
    customer_email: order.customer_email,
    mobile_money_number: order.mobile_money_number,
    payment_provider: order.payment_provider,
    delivery_type: order.delivery_type,
    city: order.city,
    location_desc: order.location_desc,
    order_items: Array.isArray(order.order_items) ? order.order_items : [],
    manual_pour_items: Array.isArray(order.manual_pour_items) ? order.manual_pour_items : [],
    item: order.item,
    transaction_id: order.transaction_id,
    order_ids: order.order_ids,
    public_payment_status: order.public_payment_status,
    public_reject_reason: order.public_reject_reason,
  };
}

const CASHIER_PAYMENT_OPTIONS = [
  { value: "Cash", label: "Cash" },
  { value: "Card", label: "Card" },
  { value: "Momo-MTN", label: "MTN Momo" },
  { value: "Momo-Airtel", label: "Airtel Momo" },
  { value: "Credit", label: "Credit" },
];

// ─── STAT CARD  ────────────────────────────────────────────────
function StatCard({ icon, label, value, color, note, trend, dateLabel }) {
  const formattedValue = value === null || value === undefined
    ? "Balance unavailable"
    : formatFullAmount(value);

  const colorBgMap = {
    "text-emerald-600": "bg-emerald-50",
    "text-blue-600":    "bg-blue-50",
    "text-purple-600":  "bg-purple-50",
    "text-rose-600":    "bg-rose-50",
    "text-yellow-600":  "bg-yellow-50",
    "text-orange-600":  "bg-orange-50",
  };

  const iconBg = colorBgMap[color] || "bg-zinc-100";

  return (
    <div className="group relative overflow-hidden rounded-2xl bg-white p-5 shadow-sm hover:shadow-md transition-all duration-300 border border-gray-200 hover:border-yellow-500/30">
      <div className="relative z-10">
        <div className="flex items-center justify-between mb-3">
          <div className={`p-2.5 rounded-xl ${iconBg}`}>{icon}</div>
          <span className="text-[8px] font-black text-gray-400 uppercase tracking-wider">{dateLabel}</span>
        </div>
        <p className="text-[11px] font-bold text-gray-700 uppercase tracking-wider mb-1 truncate">{label}</p>
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className={`text-2xl font-black ${color} break-words whitespace-normal`}>
            {formattedValue}
          </span>
        </div>
        {note && <p className="text-[11px] text-zinc-500 mt-1 leading-tight">{note}</p>}
        {trend && (
          <div className={`flex items-center gap-1 mt-1.5 ${trend > 0 ? "text-emerald-500" : "text-red-500"}`}>
            {trend > 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
            <span className="text-[9px] font-black">{Math.abs(trend)}%</span>
            <span className="text-[8px] text-zinc-400 ml-1">vs yesterday</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── SALES AND COLLECTIONS CARD ──────────────────────────────────────────────
function GrossRevenueCard({
  grossSales,
  discounts,
  complimentaryWaived,
  voidedAmount,
  netSalesAfterComplimentary,
  salesReceipts,
  cashReceipts,
  cardReceipts,
  mtnReceipts,
  airtelReceipts,
  outstandingSales,
  creditSettledToday,
  dateLabel,
}) {
  return (
    <div className="group relative overflow-hidden rounded-2xl bg-white p-5 shadow-sm hover:shadow-md transition-all duration-300 border border-gray-200 hover:border-yellow-500/30">
      <div className="relative z-10">
        <div className="flex items-center justify-between mb-3">
          <div className="p-2.5 rounded-xl bg-emerald-50">
            <TrendingUp size={18} className="text-emerald-600" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[7px] font-black uppercase text-emerald-400 tracking-wider">Live</span>
            </span>
            <span className="text-[8px] font-black text-gray-400 uppercase tracking-wider">{dateLabel}</span>
          </div>
        </div>
        <p className="text-[11px] font-bold text-gray-700 uppercase tracking-wider mb-2">Sales and collections</p>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Gross sales</p>
            <p className="text-[11px] font-black text-emerald-600">{formatFullAmount(grossSales)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Discounts</p>
            <p className="text-[11px] font-black text-zinc-800">{formatFullAmount(discounts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Total voided amount</p>
            <p className="text-[11px] font-black text-zinc-800">{formatFullAmount(voidedAmount)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Complimentary waived</p>
            <p className="text-[11px] font-black text-zinc-800">{formatFullAmount(complimentaryWaived)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Net sales</p>
            <p className="text-[11px] font-black text-zinc-800">{formatFullAmount(netSalesAfterComplimentary)}</p>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
            <p className="text-[9px] text-zinc-500 font-bold">Cash received</p>
            <p className="text-[11px] font-black text-blue-700">{formatFullAmount(cashReceipts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">MTN mobile money received</p>
            <p className="text-[11px] font-black text-blue-700">{formatFullAmount(mtnReceipts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Card received</p>
            <p className="text-[11px] font-black text-blue-700">{formatFullAmount(cardReceipts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Airtel mobile money received</p>
            <p className="text-[11px] font-black text-blue-700">{formatFullAmount(airtelReceipts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
            <p className="text-[9px] text-zinc-500 font-bold">Receipts from new sales</p>
            <p className="text-[11px] font-black text-blue-700">{formatFullAmount(salesReceipts)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Outstanding on today&apos;s sales</p>
            <p className="text-[11px] font-black text-amber-700">{formatFullAmount(outstandingSales)}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] text-zinc-500 font-bold">Repayments of previous credit</p>
            <p className="text-[11px] font-black text-purple-700">{formatFullAmount(creditSettledToday)}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── MAIN DASHBOARD ───────────────────────────────────────────────────────────
export default function CashierDashboard({ onCashCounterChange }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { todaySummary, dayClosed, dayClosureInfo, refreshData, businessDate, orders: restaurantOrders = [] } = useData();
  const activeBusinessDate = businessDate || getTodayLocal();
  const businessDateLabel = formatBusinessDate(activeBusinessDate);

  const loggedInUser = useMemo(() => {
    return readCashierSession() || {};
  }, []);
  const cashierName = loggedInUser?.name || "Cashier";
  const isDark = false;

  const cashierLocation = resolveCashierLocation(location.pathname);
  const activeSection = cashierLocation?.section || "PENDING";
  const orderStatusFilter = activeSection === "CLOSED"
    ? cashierLocation.orderStatus
    : "CLOSED";
  const [isSidebarOpen,      setIsSidebarOpen]      = useState(false);
  const [showShiftSummary,   setShowShiftSummary]   = useState(false);
  const [showReceipt,        setShowReceipt]        = useState(false);
  const [selectedSettlement, setSelectedSettlement] = useState(null);
  const [confirmedReceipt, setConfirmedReceipt] = useState(null);

  const [processingOrder,    setProcessingOrder]    = useState(null);
  const [cashierPaymentLines, setCashierPaymentLines] = useState([]);
  const [cashierPourPrices, setCashierPourPrices] = useState({});
  const [creditName, setCreditName] = useState("");
  const [creditPhone, setCreditPhone] = useState("");
  const [creditPayBy, setCreditPayBy] = useState("");
  const [rejecting,          setRejecting]          = useState(false);
  const [rejectNote,         setRejectNote]         = useState("");

  useEffect(() => {
    if (!cashierLocation) {
      navigate("/cashier/collection", { replace: true });
      return;
    }
    if (location.pathname !== cashierLocation.canonicalUrl || location.search || location.hash) {
      navigate(cashierLocation.canonicalUrl, { replace: true });
    }
  }, [cashierLocation, location.hash, location.pathname, location.search, navigate]);

  const navigateToSection = section => {
    const destination = getCashierSectionUrl(section);
    if (section !== activeSection || destination !== location.pathname) {
      navigate(destination);
    }
  };

  const navigateToOrderStatus = status => {
    const destination = getCashierSectionUrl("CLOSED", status);
    if (destination !== location.pathname) navigate(destination);
  };

  const updateCashierPourPrice = (key, value) => {
    setCashierPourPrices((prices) => ({ ...prices, [key]: value }));
  };
  const [confirming,         setConfirming]         = useState(false);
  const [animatingIds,       setAnimatingIds]       = useState([]);
  const [requestingApproval, setRequestingApproval] = useState(false);
  const [efrisBusyIds,       setEfrisBusyIds]       = useState([]);
  const [efrisMessage,       setEfrisMessage]       = useState("");

  const [liveQueue,          setLiveQueue]          = useState([]);
  const [pastryQueue,        setPastryQueue]        = useState([]);
  const [pastryQueueError,   setPastryQueueError]   = useState("");
  const [queueError,        setQueueError]         = useState("");
  const [specialDiscountSettings, setSpecialDiscountSettings] = useState({
    max_discount_type: "percentage",
    max_discount_value: 0,
  });
  const [showSpecialDiscount, setShowSpecialDiscount] = useState(false);
  const [specialDiscountType, setSpecialDiscountType] = useState("percentage");
  const [specialDiscountValue, setSpecialDiscountValue] = useState("");
  const [specialDiscountReason, setSpecialDiscountReason] = useState("");
  const [applyingSpecialDiscount, setApplyingSpecialDiscount] = useState(false);
  const [credits,            setCredits]            = useState([]);
  const [history,            setHistory]            = useState([]);
  const [qLoading,           setQLoading]           = useState(true);
  
  const [pettyCashOutTotal,  setPettyCashOutTotal]  = useState(0);
  const [cashCounterFromSummary, setCashCounterFromSummary] = useState(null);
  const [cashMovementFromSummary, setCashMovementFromSummary] = useState(null);
  const [bankCardBalanceFromSummary, setBankCardBalanceFromSummary] = useState(null);
  const [cashOpeningBalance, setCashOpeningBalance] = useState(null);
  const [bankCardOpeningBalance, setBankCardOpeningBalance] = useState(null);
  const [mtnOpeningBalance, setMtnOpeningBalance] = useState(null);
  const [airtelOpeningBalance, setAirtelOpeningBalance] = useState(null);
  const handlePettyCashSummaryChange = useCallback((outTotal, closingCash, cashMovement, openingCash) => {
    const asOptionalBalance = (value) => (
      value === null || value === undefined || !Number.isFinite(Number(value))
        ? null
        : Number(value)
    );
    setPettyCashOutTotal(Number(outTotal) || 0);
    setCashCounterFromSummary(asOptionalBalance(closingCash));
    setCashMovementFromSummary(asOptionalBalance(cashMovement));
    setCashOpeningBalance(asOptionalBalance(openingCash));
  }, []);
  const [closedDaySummary, setClosedDaySummary] = useState(null);
  const [closedDaySummaryUnavailable, setClosedDaySummaryUnavailable] = useState(false);

  const [deliveryOrder,      setDeliveryOrder]      = useState(null);
  const [deliveryRefreshKey, setDeliveryRefreshKey] = useState(0);
  const [deliveryBadge,      setDeliveryBadge]      = useState(0);

  const [isFinalizing, setIsFinalizing] = useState(false);

  useEffect(() => {
    if (dayClosed) {
      fetchAll();
    }
  }, [dayClosed]);

  useEffect(() => {
    setCashCounterFromSummary(null);
    setCashMovementFromSummary(null);
    setBankCardBalanceFromSummary(null);
    setCashOpeningBalance(null);
    setBankCardOpeningBalance(null);
    setMtnOpeningBalance(null);
    setAirtelOpeningBalance(null);
  }, [activeBusinessDate]);

  useEffect(() => {
    let active = true;
    setClosedDaySummary(null);
    setClosedDaySummaryUnavailable(false);
    if (!dayClosed) return () => { active = false; };

    const params = new URLSearchParams({
      from: activeBusinessDate,
      to: activeBusinessDate,
      limit: "1",
    });
    fetch(`${API_URL}/api/day-closure/closing-history?${params}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Could not load archived cashier totals (HTTP ${response.status}).`);
        }
        const rows = await response.json();
        if (!Array.isArray(rows)) throw new Error("Archived cashier totals response was invalid.");
        const snapshot = findCashierClosingSummary(rows, activeBusinessDate);
        if (!snapshot) throw new Error(`No archived cashier totals found for ${activeBusinessDate}.`);
        if (active) setClosedDaySummary(snapshot);
      })
      .catch((error) => {
        console.error("Closed-day cashier totals unavailable:", error);
        if (active) setClosedDaySummaryUnavailable(true);
      });

    return () => { active = false; };
  }, [activeBusinessDate, dayClosed]);

  const summaryMatchesBusinessDate =
    String(todaySummary?.summary_date || "").slice(0, 10) === activeBusinessDate;
  const summaryForBusinessDate = summaryMatchesBusinessDate ? todaySummary : null;
  const closedSummaryMatchesBusinessDate =
    dayClosed && String(closedDaySummary?.closing_date || "").slice(0, 10) === activeBusinessDate;
  const closedCardValues = getCashierClosingCardValues(closedSummaryMatchesBusinessDate ? closedDaySummary : null);
  const displayedCreditSettlements = getCashierCreditSettlementValues({
    dailySummary: summaryForBusinessDate,
    closedSummary: closedSummaryMatchesBusinessDate ? closedDaySummary : null,
  });
  const cashRevenue = Number(summaryForBusinessDate?.total_cash ?? 0);
  const cardRevenue = Number(summaryForBusinessDate?.total_card ?? 0);
  const momoMTN = Number(summaryForBusinessDate?.total_mtn ?? 0);
  const momoAirtel = Number(summaryForBusinessDate?.total_airtel ?? 0);
  const grossRevenue = cashRevenue + cardRevenue + momoMTN + momoAirtel;
  const creditSettledToday = Number(
    summaryForBusinessDate?.credit_settlements_today ??
    summaryForBusinessDate?.total_settled_credits ??
    0
  );

  const totalMobileMoney = momoMTN + momoAirtel;
  const netCashAfterPetty = cashRevenue - pettyCashOutTotal;
  const cashOnCounter = cashCounterFromSummary;
  const bankCardAvailableBalance = bankCardBalanceFromSummary
    ?? Number(summaryForBusinessDate?.bank_card_closing_balance
      ?? summaryForBusinessDate?.bank_card_available_balance
      ?? 0);
  const mtnAvailableBalance = Number(
    summaryForBusinessDate?.mtn_closing_balance
      ?? summaryForBusinessDate?.mtn_available_balance
      ?? 0
  );
  const airtelAvailableBalance = Number(
    summaryForBusinessDate?.airtel_closing_balance
      ?? summaryForBusinessDate?.airtel_available_balance
      ?? 0
  );
  const displayedCashRevenue = closedSummaryMatchesBusinessDate
    ? closedCardValues.cashRevenue
    : cashRevenue;
  const displayedCardRevenue = closedSummaryMatchesBusinessDate
    ? closedCardValues.cardRevenue
    : cardRevenue;
  const displayedMtnRevenue = closedSummaryMatchesBusinessDate
    ? closedCardValues.mtnRevenue
    : momoMTN;
  const displayedAirtelRevenue = closedSummaryMatchesBusinessDate
    ? closedCardValues.airtelRevenue
    : momoAirtel;
  const displayedSalesReceipts = displayedCashRevenue
    + displayedCardRevenue
    + displayedMtnRevenue
    + displayedAirtelRevenue;
  const cashMovementToday = cashMovementFromSummary
    ?? (cashOnCounter !== null && cashOpeningBalance !== null
      ? cashOnCounter - cashOpeningBalance
      : cashOnCounter);
  const displayedBalanceCards = getCashierBalanceCardValues({
    dayClosed,
    cashMovement: cashMovementToday,
    cardOpening: bankCardOpeningBalance,
    cardClosing: bankCardAvailableBalance,
    mtnOpening: mtnOpeningBalance,
    mtnClosing: mtnAvailableBalance,
    airtelOpening: airtelOpeningBalance,
    airtelClosing: airtelAvailableBalance,
    creditSettlements: displayedCreditSettlements,
  });

  useEffect(() => {
    onCashCounterChange?.(cashCounterFromSummary === null ? null : (dayClosed ? 0 : cashOnCounter));
  }, [cashCounterFromSummary, cashOnCounter, dayClosed, onCashCounterChange]);

  const creditNeedsForwarding = useMemo(
    () => credits.filter(c => c.status === "PendingCashier").length,
    [credits]
  );
  const creditPendingManager = useMemo(
    () => credits.filter(c => c.status === "PendingManagerApproval").length,
    [credits]
  );
  const creditApprovedNotSettled = useMemo(
    () => credits.filter(c => c.status === "Approved").length,
    [credits]
  );
  const totalCreditsNeedingAction = creditNeedsForwarding + creditPendingManager + creditApprovedNotSettled;


  const fetchAll = useCallback(async () => {
    const [qResult, pastryResult, cResult, hResult, pResult, discountResult] = await Promise.allSettled([
        fetch(`${API_URL}/api/cashier-ops/cashier-queue`, { headers: cashierAuthHeaders() }),
        fetch(`${API_URL}/api/cashier-ops/pastry-queue`, { headers: cashierAuthHeaders() }),
        fetch(`${API_URL}/api/credits`),
        fetch(`${API_URL}/api/cashier-ops/cashier-history`),
        fetch(`${API_URL}/api/summaries/petty-cash?date=${activeBusinessDate}`, {
          headers: cashierAuthHeaders(),
          cache: "no-store",
        }),
        fetch(`${API_URL}/api/discounts/config`, { headers: cashierAuthHeaders(), cache: "no-store" }),
    ]);

    if (qResult.status === "rejected") {
      console.error("Cashier payment queue request failed:", qResult.reason);
      setQueueError("Unable to reach the cashier payment queue. Please retry.");
    } else {
      const qRes = qResult.value;
      try {
        if (qRes.ok) {
          setQueueError("");
          const rows = await qRes.json();
          setLiveQueue(rows.map(mapCashierQueueRow));
        } else {
          const error = await qRes.json().catch(() => ({}));
          setQueueError(error.error || "Unable to load cashier payment queue.");
        }
      } catch (error) {
        console.error("Cashier payment queue response failed:", error);
        setQueueError("Unable to load cashier payment queue.");
      }
    }

    if (pastryResult.status === "rejected") {
      console.error("Cashier pastry queue request failed:", pastryResult.reason);
      setPastryQueueError("Unable to reach the pastry orders queue. Please retry.");
    } else if (!pastryResult.value.ok) {
      const error = await pastryResult.value.json().catch(() => ({}));
      setPastryQueueError(error.error || "Unable to load pastry orders.");
    } else {
      try {
        const pastryRows = await pastryResult.value.json();
        setPastryQueue(pastryRows.map(mapCashierQueueRow));
        setPastryQueueError("");
      } catch (error) {
        console.error("Cashier pastry queue response failed:", error);
        setPastryQueueError("Unable to load pastry orders.");
      }
    }

    const readOptionalData = async (label, result) => {
      if (result.status === "rejected") {
        console.error(`${label} request failed:`, result.reason);
        return null;
      }
      if (!result.value.ok) return null;
      try {
        return await result.value.json();
      } catch (error) {
        console.error(`${label} response failed:`, error);
        return null;
      }
    };
    const [creditsData, historyData, pettyCashData, discountSettings] = await Promise.all([
      readOptionalData("Credits", cResult),
      readOptionalData("Cashier history", hResult),
      readOptionalData("Petty cash", pResult),
      readOptionalData("Discount settings", discountResult),
    ]);

    if (creditsData !== null) setCredits(creditsData);
    if (historyData !== null) setHistory(historyData);
    if (discountSettings) {
        setSpecialDiscountSettings({
          max_discount_type: discountSettings.max_discount_type || "percentage",
          max_discount_value: Number(discountSettings.max_discount_value ?? discountSettings.max_discount_percent) || 0,
        });
      } else {
        console.error("Discount settings unavailable.");
        setSpecialDiscountSettings({ max_discount_type: "percentage", max_discount_value: 0 });
      }
    if (pettyCashData) {
      setPettyCashOutTotal(Number(pettyCashData.total_out) || 0);
      const serverCounterCash = Number(pettyCashData.cash_closing_balance);
      setCashCounterFromSummary(
        pettyCashData.cash_closing_balance === null || pettyCashData.cash_closing_balance === undefined
          || !Number.isFinite(serverCounterCash)
          ? null
          : serverCounterCash
      );
      const serverCashMovement = Number(pettyCashData.cash_on_counter_today);
      setCashMovementFromSummary(
        pettyCashData.cash_on_counter_today === null || pettyCashData.cash_on_counter_today === undefined
          || !Number.isFinite(serverCashMovement)
          ? null
          : serverCashMovement
      );
      const serverBankCardBalance = Number(pettyCashData.bank_card_closing_balance);
      setBankCardBalanceFromSummary(
        pettyCashData.bank_card_closing_balance === null
          || pettyCashData.bank_card_closing_balance === undefined
          || !Number.isFinite(serverBankCardBalance)
          ? null
          : serverBankCardBalance
      );
      const readBalance = (value) => {
        const balance = Number(value);
        return value === null || value === undefined || !Number.isFinite(balance) ? null : balance;
      };
      setCashOpeningBalance(readBalance(pettyCashData.cash_opening_balance));
      setBankCardOpeningBalance(readBalance(pettyCashData.bank_card_opening_balance));
      setMtnOpeningBalance(readBalance(pettyCashData.mtn_opening_balance));
      setAirtelOpeningBalance(readBalance(pettyCashData.airtel_opening_balance));
    }

    setQLoading(false);
  }, [activeBusinessDate]);

  useEffect(() => {
    fetchAll();
    const id = setInterval(fetchAll, 8000);
    return () => clearInterval(id);
  }, [fetchAll]);

  useEffect(() => {
    if (!processingOrder || processingOrder.is_public_order) return;
    const latestRequest = liveQueue.find(order => String(order.id) === String(processingOrder.id));
    if (!latestRequest) return;
    const changed = ["method", "amount", "status", "credit_name", "credit_phone", "credit_pay_by"]
      .some(key => latestRequest[key] !== processingOrder[key]);
    if (!changed) return;
    if (Number(latestRequest.amount) !== Number(processingOrder.amount)) {
      setCashierPaymentLines((lines) => lines.length === 1
        ? [{ ...lines[0], amount: String(latestRequest.amount) }]
        : lines);
    }
    setProcessingOrder(latestRequest);
  }, [liveQueue, processingOrder]);

  const handleRefresh = () => {
    refreshData();
    fetchAll();
  };

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch(`${API_URL}/api/delivery/stats`);
        if (res.ok) {
          const data = await res.json();
          setDeliveryBadge(Number(data.out_for_delivery || 0) + Number(data.pending || 0));
        }
      } catch { /* silent */ }
    };
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, [deliveryRefreshKey]);

  const openModal = (order) => {
    if (dayClosed) {
      alert("Day is closed. Cannot process payments.");
      return;
    }
    setProcessingOrder(order);
    setCashierPourPrices(Object.fromEntries(
      (order.manual_pour_items || []).map((item) => [item.price_key, ""])
    ));
    const isExistingCredit = !order.is_public_order && order.method === "Credit";
    setCashierPaymentLines([{
      method: isExistingCredit ? "Credit" : order.is_public_order ? order.method || "" : "",
      amount: order.manual_pour_items?.length ? "" : String(Number(order.amount) || 0),
      transaction_id: "",
    }]);
    setCreditName(isExistingCredit ? order.credit_name || "" : "");
    setCreditPhone(isExistingCredit ? order.credit_phone || "" : "");
    setCreditPayBy(isExistingCredit ? order.credit_pay_by || "" : "");
    setRejecting(false);
    setRejectNote("");
    setShowSpecialDiscount(false);
    setSpecialDiscountType("percentage");
    setSpecialDiscountValue("");
    setSpecialDiscountReason("");
  };

  const updatePaymentLine = (index, key, value) => {
    setCashierPaymentLines((lines) => {
      const updated = lines.map((line, lineIndex) => (
        lineIndex === index ? { ...line, [key]: value } : line
      ));
      const creditIndex = updated.findIndex((line) => line.method === "Credit");
      if (creditIndex >= 0 && key === "amount" && index !== creditIndex) {
        const dueCents = Math.round(Number(cashierAmountDue ?? processingOrder?.amount ?? 0) * 100);
        const paidCents = updated
          .filter((line) => line.method && line.method !== "Credit")
          .reduce((total, line) => total + Math.round(Number(line.amount) * 100), 0);
        updated[creditIndex] = {
          ...updated[creditIndex],
          amount: String(Math.max(0, dueCents - paidCents) / 100),
        };
      }
      return updated;
    });
  };

  const handlePaymentMethodChange = (index, method) => {
    setCashierPaymentLines((lines) => {
      const updated = lines.map((line, lineIndex) => (
        lineIndex === index
          ? { ...line, method, transaction_id: method === line.method ? line.transaction_id : "" }
          : line
      ));
      const creditIndex = updated.findIndex((line) => line.method === "Credit");
      if (creditIndex >= 0) {
        const dueCents = Math.round(Number(cashierAmountDue ?? processingOrder?.amount ?? 0) * 100);
        const paidCents = updated
          .filter((line) => line.method && line.method !== "Credit")
          .reduce((total, line) => total + Math.round(Number(line.amount) * 100), 0);
        updated[creditIndex] = {
          ...updated[creditIndex],
          amount: String(Math.max(0, dueCents - paidCents) / 100),
        };
      }
      return updated;
    });
  };

  const addPaymentLine = () => {
    setCashierPaymentLines((lines) => {
      if (lines.length >= 4) return lines;
      return [...lines, { method: "", amount: "", transaction_id: "" }];
    });
  };

  const removePaymentLine = (index) => {
    setCashierPaymentLines((lines) => {
      const updated = lines.filter((_, lineIndex) => lineIndex !== index);
      const creditIndex = updated.findIndex((line) => line.method === "Credit");
      if (creditIndex >= 0) {
        const dueCents = Math.round(Number(cashierAmountDue ?? processingOrder?.amount ?? 0) * 100);
        const paidCents = updated
          .filter((line) => line.method && line.method !== "Credit")
          .reduce((total, line) => total + Math.round(Number(line.amount) * 100), 0);
        updated[creditIndex] = {
          ...updated[creditIndex],
          amount: String(Math.max(0, dueCents - paidCents) / 100),
        };
      }
      return updated;
    });
  };

  const handleApplySpecialDiscount = async () => {
    if (!processingOrder || applyingSpecialDiscount) return;
    const value = Number(specialDiscountValue);
    const discountAmount = specialDiscountType === "percentage"
      ? Number(processingOrder.amount) * value / 100
      : value;
    if (!Number.isFinite(value) || value <= 0 || !specialDiscountReason.trim()) {
      alert("Enter a positive discount value and reason.");
      return;
    }
    if (!Number.isFinite(discountAmount) || discountAmount <= 0 || discountAmount >= Number(processingOrder.amount)) {
      alert("The discount must be positive and leave a payable balance above zero.");
      return;
    }
    setApplyingSpecialDiscount(true);
    try {
      const response = await fetch(`${API_URL}/api/discounts/cashier-queue/${processingOrder.id}`, {
        method: "POST",
        headers: cashierAuthHeaders(true),
        body: JSON.stringify({
          discount_type: specialDiscountType,
          discount_value: value,
          reason: specialDiscountReason.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not apply the discount.");
      const updated = {
        amount: Number(result.amount_due),
        special_discount_applied: Number(result.discount_amount),
      };
      setProcessingOrder((current) => current && current.id === processingOrder.id
        ? { ...current, ...updated }
        : current);
      setLiveQueue((current) => current.map((item) => item.id === processingOrder.id
        ? { ...item, ...updated }
        : item));
      setCashierPaymentLines((lines) => lines.length === 1
        ? [{ ...lines[0], amount: String(updated.amount) }]
        : lines);
      setShowSpecialDiscount(false);
      setSpecialDiscountValue("");
      setSpecialDiscountReason("");
      alert(`Special bill discount of ${formatFullAmount(result.discount_amount)} applied.`);
    } catch (error) {
      alert(error.message);
    } finally {
      setApplyingSpecialDiscount(false);
    }
  };

  const fiscalizeOrderIds = async (orderIds, updateReceipt = false) => {
    const ids = [...new Set((orderIds || [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) {
      const message = "No paid order ID is available for fiscalization.";
      setEfrisMessage(message);
      if (updateReceipt) {
        setConfirmedReceipt((receipt) => receipt ? {
          ...receipt,
          efrisStatus: "Failed",
          efrisError: message,
          efrisLoading: false,
        } : receipt);
      }
      return null;
    }

    setEfrisBusyIds((current) => [...new Set([...current, ...ids])]);
    setEfrisMessage("");
    let fiscal = null;

    for (const orderId of ids) {
      try {
        const response = await fetch(`${API_URL}/api/efris/fiscalize/${orderId}`, {
          method: "POST",
          headers: cashierAuthHeaders(true),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          const pending = response.status === 409 && result.code === "EFRIS_ALREADY_IN_PROGRESS";
          const message = result.error || "EFRIS fiscalization failed.";
          setEfrisMessage(message);
          if (updateReceipt) {
            setConfirmedReceipt((receipt) => receipt ? {
              ...receipt,
              efrisStatus: pending ? "Pending" : "Failed",
              efrisError: message,
              efrisLoading: false,
            } : receipt);
          }
          continue;
        }
        fiscal = fiscal || {
          fdn: result.fdn,
          verificationCode: result.verificationCode,
          qrCode: result.qrCode,
          businessTin: result.businessTin,
          businessAddress: result.businessAddress,
          taxDetails: result.taxDetails,
        };
      } catch (error) {
        const message = "Could not reach EFRIS. The standard receipt is still available.";
        setEfrisMessage(message);
        if (updateReceipt) {
          setConfirmedReceipt((receipt) => receipt ? {
            ...receipt,
            efrisStatus: "Failed",
            efrisError: message,
            efrisLoading: false,
          } : receipt);
        }
      }
    }

    setEfrisBusyIds((current) => current.filter((id) => !ids.includes(id)));
    if (fiscal) {
      setEfrisMessage("Receipt fiscalized successfully.");
      if (updateReceipt) {
        setConfirmedReceipt((receipt) => receipt ? {
          ...receipt,
          fdn: fiscal.fdn || receipt.fdn,
          verificationCode: fiscal.verificationCode || receipt.verificationCode,
          qrCode: fiscal.qrCode || receipt.qrCode,
          businessTin: fiscal.businessTin || receipt.businessTin,
          businessAddress: fiscal.businessAddress || receipt.businessAddress,
          taxDetails: fiscal.taxDetails || receipt.taxDetails,
          efrisStatus: "Fiscalized",
          efrisError: null,
          title: "TAX E-RECEIPT",
          efrisLoading: false,
        } : receipt);
      }
    }
    await fetchAll();
    refreshData();
    return fiscal;
  };

  const fiscalizeComplimentaryQueuePayment = async (queueId) => {
    const busyId = -Math.abs(Number(queueId));
    setEfrisBusyIds((current) => [...new Set([...current, busyId])]);
    setEfrisMessage("");
    try {
      const response = await fetch(`${API_URL}/api/efris/fiscalize-complimentary/${queueId}`, {
        method: "POST",
        headers: cashierAuthHeaders(true),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setEfrisMessage(result.error || "EFRIS fiscalization failed.");
        return null;
      }
      setEfrisMessage("Complimentary payment fiscalized successfully.");
      return result;
    } catch (error) {
      setEfrisMessage(error.message || "Could not reach EFRIS.");
      return null;
    } finally {
      setEfrisBusyIds((current) => current.filter((id) => id !== busyId));
      await fetchAll();
      refreshData();
    }
  };

  const handleFinalConfirm = async () => {
    const order = processingOrder;
    const payments = cashierPaymentLines.map((payment) => ({
      method: payment.method,
      amount: Number(payment.amount),
      transaction_id: String(payment.transaction_id || "").trim() || null,
    }));
    if (!canConfirm) {
      alert("Select valid payment methods and make the payment amounts equal the amount due.");
      return;
    }

    const confirmed = window.confirm(
      order.is_public_order
        ? order.preparation_status === "NotSent"
          ? "Confirm this payment and send the website order to its preparation stations?"
          : "Confirm this payment for the website order?"
        : "Confirm that you have received this payment? The staff order has already been sent to its preparation stations."
    );
    if (!confirmed) {
      return;
    }

    setConfirmedReceipt(null);
    setConfirming(true);
    setAnimatingIds(prev => [...prev, order.id]);
    try {
      const payload = {
        confirmed_by: cashierName,
        transaction_id: order.is_public_order && payments.length === 1
          ? payments[0].transaction_id
          : null,
        payment_lines: payments,
      };
      if (!order.is_public_order) {
        const methodResponse = await fetch(
          `${API_URL}/api/cashier-ops/payment-requests/${order.id}/payment-method`,
          {
            method: "PATCH",
            headers: cashierAuthHeaders(true),
            body: JSON.stringify({ method: payments[0]?.method }),
          }
        );
        const methodResult = await methodResponse.json().catch(() => ({}));
        if (!methodResponse.ok) {
          alert(methodResult.error || "Could not save the cashier-selected payment method.");
          setConfirming(false);
          setAnimatingIds(prev => prev.filter(id => id !== order.id));
          return;
        }
        if (order.manual_pour_items?.length) {
          payload.manual_pour_prices = cashierPourPriceEntries;
        }
      }
      const endpoint = order.is_public_order
        ? `${API_URL}/api/public-orders/payment-requests/${order.id}/confirm`
        : `${API_URL}/api/cashier-ops/cashier-queue/${order.id}/confirm`;
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: cashierAuthHeaders(true),
        body: JSON.stringify({ ...payload, confirmed_by: cashierName }),
      });
      if (!res.ok) {
        const err = await res.json();
        alert(err.error || "Confirm failed");
        setConfirming(false);
        setAnimatingIds(prev => prev.filter(id => id !== order.id));
        return;
      }
      const result = await res.json();
      if (result.message !== "Already confirmed") {
        const sourceItems = Array.isArray(order.order_items) && order.order_items.length
          ? order.order_items
          : order.item
            ? [order.item]
            : (Array.isArray(order.order_ids) ? order.order_ids : []).flatMap(orderId => {
              const sourceOrder = restaurantOrders.find(candidate => Number(candidate.id) === Number(orderId));
              return Array.isArray(sourceOrder?.items) ? sourceOrder.items : [];
            });
        const payableItems = sourceItems.filter(item =>
          item.status !== "VOIDED"
          && item.voidProcessed !== true
          && item._rowPaid !== true
          && item.creditRequested !== true
          && !(item.payment_method || "").toUpperCase().includes("CREDIT")
          && getOrderItemPayableAmount(item) > 0
        );
        const pricedPourKeys = new Set(cashierPourPriceEntries.map((entry) => (
          `${entry.order_id ?? "detached"}:${entry.item_index ?? -1}`
        )));
        const receiptItems = [
          ...payableItems.filter((item) => !pricedPourKeys.has(
            `${item._orderId ?? "detached"}:${item._orderItemIndex ?? -1}`
          )).map(item => ({
            name: `${item.name || item.package_name || item.title || "Order item"}${item._unitCount > 1 ? ` · Unit ${item._unitIndex + 1}` : ""}`,
            quantity: Number(item.quantity || 1),
            total: getOrderItemPayableAmount(item),
          })),
          ...manualPourItems.map((item, index) => ({
            name: `${item.name || "Measured pour"}${item.volume_ml ? ` · ${item.volume_ml} ml` : ""}${item.unit_index != null ? ` · Unit ${item.unit_index + 1}` : ""}`,
            quantity: Number(item.quantity || 1),
            total: Number(cashierPourPriceEntries[index]?.unit_price || 0) * Number(item.quantity || 1),
          })),
        ];
        const confirmedAmount = Number(result.amount ?? cashierAmountDue);
        const fiscalIds = result.split
          ? [result.new_order_ids?.[0]]
            .filter((id) => Number.isInteger(Number(id)) && Number(id) > 0)
          : [
            ...(Array.isArray(result.new_order_ids) ? result.new_order_ids : []),
            result.new_order_id,
            result.orderId,
            result.order_id,
          ].filter((id) => Number.isInteger(Number(id)) && Number(id) > 0);
        setConfirmedReceipt({
          reference: order.public_order_ref || `POS-${result.new_order_id || order.id}`,
          date: new Date().toISOString(),
          table: order.table_name || (order.is_public_order ? "Online order" : ""),
          customer: order.customer_name,
          staff: order.requested_by,
          items: receiptItems.length
            ? receiptItems
            : [{ name: order.label || "Order payment", quantity: 1, total: confirmedAmount }],
          total: confirmedAmount,
          amountReceived: confirmedAmount,
          paymentMethod: payments.length > 1
            ? payments.map(payment => `${payment.method} ${formatFullAmount(payment.amount)}`).join(" + ")
            : payments[0]?.method,
          transactionId: payments.map(payment => payment.transaction_id).filter(Boolean).join(", "),
          confirmedBy: cashierName,
          fdn: result.efris_fdn || result.fdn || null,
          verificationCode: result.efris_verification_code || result.verificationCode || null,
          qrCode: result.efris_qr_code || result.qrCode || null,
          businessTin: result.efris_business_tin || result.businessTin || null,
          businessAddress: result.efris_business_address || result.businessAddress || null,
          taxDetails: result.efris_tax_details || result.taxDetails || null,
          efrisStatus: result.efris_status || (result.fdn ? "Fiscalized" : "Not Fiscalized"),
          efrisLoading: fiscalIds.length > 0,
        });
        if (fiscalIds.length > 0) {
          void fiscalizeOrderIds(fiscalIds, true);
        }
      }
      await fetchAll();
      refreshData();
    } catch (e) {
      console.error("Confirm failed:", e);
      alert("Could not confirm the payment because the server connection failed. Please retry.");
      setAnimatingIds(prev => prev.filter(id => id !== order.id));
    }
    setTimeout(() => {
      setAnimatingIds(prev => prev.filter(id => id !== order.id));
      setProcessingOrder(null);
      setConfirming(false);
    }, 500);
  };

  const handleForwardCredit = async (order) => {
    const creditLine = cashierPaymentLines.find((payment) => payment.method === "Credit");
    const paidNowLines = cashierPaymentLines.filter((payment) => payment.method !== "Credit");
    if (!creditLine) {
      alert("Add a Credit line for the remaining balance before forwarding for approval.");
      return;
    }
    if (!creditAmountMatchesDue) {
      alert("The paid-now amount and credit balance must equal the amount due.");
      return;
    }
    if (!creditName.trim()) {
      alert(" Client name is required for credit requests!");
      return;
    }
    if (!creditPhone.trim()) {
      alert(" Client phone number is required for credit requests!");
      return;
    }
    if (!cashierAmountDue || cashierAmountDue <= 0) {
      alert(" Invalid credit amount.");
      return;
    }
    if (order.manual_pour_items?.length) {
      alert("Set prices for measured pours before forwarding a credit request. Credit approval for cashier-priced pours is not supported yet.");
      return;
    }
    setRequestingApproval(true);
    try {
      if (paidNowLines.length > 0) {
        const response = await fetch(
          `${API_URL}/api/cashier-ops/cashier-queue/${order.id}/forward-credit`,
          {
            method: "PATCH",
            headers: cashierAuthHeaders(true),
            body: JSON.stringify({
              payment_lines: cashierPaymentLines.map((payment) => ({
                method: payment.method,
                amount: Number(payment.amount),
                transaction_id: String(payment.transaction_id || "").trim() || null,
              })),
              credit_info: {
                name: creditName.trim(),
                phone: creditPhone.trim(),
                pay_by: creditPayBy.trim(),
              },
            }),
          }
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          alert(result.error || "Could not record the payment and forward the remaining balance.");
          setRequestingApproval(false);
          return;
        }
        const paidNow = Number(
          result.paid_now
          ?? paidNowLines.reduce((sum, payment) => sum + Number(payment.amount), 0)
        );
        const creditAmount = Number(result.credit_amount ?? creditLine.amount);
        const fiscalIds = [result.new_order_id || result.new_order_ids?.[0]]
          .filter((id) => Number.isInteger(Number(id)) && Number(id) > 0);
        setConfirmedReceipt({
          title: "PAYMENT RECEIPT",
          reference: `POS-${order.id}-PARTIAL`,
          date: new Date().toISOString(),
          table: order.table_name || "",
          customer: creditName.trim(),
          staff: order.requested_by,
          items: [{
            name: order.label || "Order payment",
            quantity: 1,
            total: cashierAmountDue,
          }],
          total: cashierAmountDue,
          amountReceived: paidNow,
          amountPaid: paidNow,
          balance: creditAmount,
          paymentMethod: paidNowLines
            .map(payment => `${payment.method} ${formatFullAmount(payment.amount)}`)
            .join(" + "),
          transactionId: paidNowLines
            .map(payment => payment.transaction_id)
            .filter(Boolean)
            .join(", "),
          confirmedBy: cashierName,
          efrisStatus: fiscalIds.length ? "Pending" : "Failed",
          efrisError: fiscalIds.length ? null : "No paid order ID was returned for EFRIS fiscalization.",
          efrisLoading: fiscalIds.length > 0,
        });
        if (fiscalIds.length > 0) {
          void fiscalizeOrderIds(fiscalIds, true);
        }
        await fetchAll();
        refreshData();
        setProcessingOrder(null);
        setRequestingApproval(false);
        return;
      }

      const methodResponse = await fetch(
        `${API_URL}/api/cashier-ops/payment-requests/${order.id}/payment-method`,
        {
          method: "PATCH",
          headers: cashierAuthHeaders(true),
          body: JSON.stringify({
            method: "Credit",
            credit_info: {
              name: creditName.trim(),
              phone: creditPhone.trim(),
              pay_by: creditPayBy.trim(),
            },
          }),
        }
      );
      const methodResult = await methodResponse.json().catch(() => ({}));
      if (!methodResponse.ok) {
        alert(methodResult.error || "Could not save the credit details.");
        setRequestingApproval(false);
        return;
      }
      const res = await fetch(`${API_URL}/api/cashier-ops/cashier-queue/${order.id}/request-approval`, {
        method: "PATCH",
        headers: cashierAuthHeaders(true),
        body: JSON.stringify({ 
          requested_by: cashierName,
          payment_method: "CREDIT",
          status: "PendingManagerApproval"
        }),
      });
      if (res.ok) {
        await fetchAll();
        refreshData();
        setProcessingOrder(null);
        setRequestingApproval(false);
        alert(`Credit request forwarded to manager!\n\nClient: ${creditName.trim()}\nAmount: ${formatFullAmount(creditLine.amount)}`);
        return;
      }
      const error = await res.json();
      alert(error.error || "Failed to forward to manager. Please try again.");
    } catch (e) {
      console.error("Forward failed:", e);
      alert("Network error – please try again");
    }
    setRequestingApproval(false);
  };

  const handleReject = async () => {
    if (processingOrder?.method === "Credit"
      || cashierPaymentLines.some((payment) => payment.method === "Credit")) {
      alert(" Cashier cannot reject a credit request. Forward it to the manager for approval or rejection.");
      setProcessingOrder(null);
      setRejecting(false);
      setRejectNote("");
      return;
    }

    setConfirming(true);
    try {
      const endpoint = processingOrder.is_public_order
        ? `${API_URL}/api/public-orders/payment-requests/${processingOrder.id}/reject`
        : `${API_URL}/api/cashier-ops/cashier-queue/${processingOrder.id}/reject`;
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: cashierAuthHeaders(true),
        body: JSON.stringify({ reason: rejectNote || "Rejected by cashier" }),
      });
      if (!response.ok) {
        const error = await response.json();
        alert(error.error || "Reject failed");
        setConfirming(false);
        return;
      }
      await fetchAll();
      refreshData();
    } catch (e) { console.error("Reject failed:", e); }
    setConfirming(false);
    setProcessingOrder(null);
    setRejecting(false);
    setRejectNote("");
  };

  const handleFinalizeShift = async () => {
    const confirmEnd = window.confirm("Are you sure you want to finalize this shift?");
    if (!confirmEnd) return;
    setIsFinalizing(true);
    const payload = {
      waiter_id: loggedInUser?.id,
      waiter_name: loggedInUser?.name,
      role: loggedInUser?.role,
      total_cash: cashRevenue,
      total_mtn: momoMTN,
      total_airtel: momoAirtel,
      total_card: cardRevenue,
      gross_total: grossRevenue,
      petty_cash_spent: pettyCashOutTotal,
    };
    try {
      const res = await fetch(`${API_URL}/api/waiter/end-shift`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) { alert("Shift Finalized."); window.location.reload(); }
      else alert("Failed to finalize shift.");
    } catch { alert("A connection error occurred."); }
    setIsFinalizing(false);
  };

  const normalQueue = liveQueue.filter(r => r.status === "Pending");
  const forwardedQueue = liveQueue.filter(r => r.status === "PendingManagerApproval");

  const closedHistory = history.filter(h => {
    if (orderStatusFilter === "CLOSED") return h.status === "Confirmed" || h.status === "PartiallySettled";
    if (orderStatusFilter === "PENDING") {
      if (h.status === "Pending") return Math.floor((Date.now() - new Date(h.created_at)) / 60000) < 40;
      return false;
    }
    if (orderStatusFilter === "DELAYED") {
      return h.status === "Pending" && Math.floor((Date.now() - new Date(h.created_at)) / 60000) >= 40;
    }
    return true;
  });

  const displayList = (orderStatusFilter === "PENDING" || orderStatusFilter === "DELAYED")
    ? [...normalQueue, ...closedHistory]
    : closedHistory;

  const manualPourItems = !processingOrder?.is_public_order
    && Array.isArray(processingOrder?.manual_pour_items)
    ? processingOrder.manual_pour_items
    : [];
  const cashierPourPricesComplete = manualPourItems.every((item) => {
    const price = Number(cashierPourPrices[item.price_key]);
    return Number.isFinite(price) && price > 0;
  });
  const cashierPourPriceEntries = cashierPourPricesComplete
    ? manualPourItems.map((item) => ({
      order_id: item.order_id,
      item_index: item.item_index,
      unit_index: item.unit_index,
      unit_price: Number(cashierPourPrices[item.price_key]),
    }))
    : [];
  const originalPourDueCents = manualPourItems.reduce(
    (total, item) => total + Math.round(Number(item.estimated_due || 0) * 100),
    0
  );
  const repricedPourDueCents = cashierPourPricesComplete
    ? manualPourItems.reduce((total, item) => (
      total
      + Math.round(Number(cashierPourPrices[item.price_key]) * Number(item.quantity || 1) * 100)
      - Math.round(Number(item.paid_amount || 0) * 100)
    ), 0)
    : null;
  const calculatedCashierDueCents = manualPourItems.length
    ? Math.round(Number(processingOrder?.amount || 0) * 100) - originalPourDueCents + repricedPourDueCents
    : Math.round(Number(processingOrder?.amount || 0) * 100);
  const cashierAmountDue = manualPourItems.length
    ? cashierPourPricesComplete && calculatedCashierDueCents > 0
      ? calculatedCashierDueCents / 100
      : null
    : Number(processingOrder?.amount || 0);

  useEffect(() => {
    if (!processingOrder || !manualPourItems.length || !Number.isFinite(cashierAmountDue)) return;
    setCashierPaymentLines((lines) => lines.length === 1
      ? [{ ...lines[0], amount: String(cashierAmountDue) }]
      : lines);
  }, [processingOrder?.id, cashierAmountDue, manualPourItems.length]);

  const isCredit = !processingOrder?.is_public_order
    && cashierPaymentLines.some((payment) => payment.method === "Credit");
  const creditPaymentLines = cashierPaymentLines.filter((payment) => payment.method === "Credit");
  const paymentTotalCents = cashierPaymentLines.reduce((total, payment) => (
    total + Math.round(Number(payment.amount) * 100)
  ), 0);
  const usedPaymentMethods = cashierPaymentLines.map((payment) => payment.method);
  const creditAmountMatchesDue = isCredit
    && creditPaymentLines.length === 1
    && cashierPaymentLines.length <= 4
    && new Set(usedPaymentMethods).size === usedPaymentMethods.length
    && cashierPaymentLines.every((payment) => {
      const amountCents = Math.round(Number(payment.amount) * 100);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return false;
      if (payment.method === "Credit") return true;
      return ["Cash", "Card", "Momo-MTN", "Momo-Airtel"].includes(payment.method)
        && (!payment.method.startsWith("Momo-")
          || /^\d{4}$/.test(String(payment.transaction_id || "").trim()));
    })
    && paymentTotalCents === Math.round(Number(cashierAmountDue || 0) * 100);
  const selectedMethod = isCredit
    ? "Credit"
    : cashierPaymentLines.length > 1
      ? "Split"
      : cashierPaymentLines[0]?.method || "";
  const discountBillAmount = Number(cashierAmountDue ?? processingOrder?.amount ?? 0);
  const discountValueNumber = Number(specialDiscountValue);
  const discountPreviewAmount = Number.isFinite(discountValueNumber)
    ? Number((specialDiscountType === "percentage"
      ? discountBillAmount * discountValueNumber / 100
      : discountValueNumber).toFixed(2))
    : 0;
  const maximumDiscountAmount = specialDiscountSettings.max_discount_type === "fixed"
    ? Math.min(discountBillAmount, specialDiscountSettings.max_discount_value)
    : discountBillAmount * specialDiscountSettings.max_discount_value / 100;
  const canApplySpecialDiscount = Number.isFinite(discountValueNumber)
    && discountValueNumber > 0
    && discountPreviewAmount > 0
    && discountPreviewAmount < discountBillAmount
    && discountPreviewAmount <= maximumDiscountAmount
    && specialDiscountReason.trim().length >= 3;
  const validCashierPayments = cashierPaymentLines.length > 0
    && cashierPaymentLines.length <= 4
    && cashierPaymentLines.every((payment) => {
      const amountCents = Math.round(Number(payment.amount) * 100);
      return ["Cash", "Card", "Momo-MTN", "Momo-Airtel"].includes(payment.method)
        && Number.isSafeInteger(amountCents)
        && amountCents > 0
        && (!payment.method.startsWith("Momo-")
          || /^\d{4}$/.test(String(payment.transaction_id || "").trim()));
    })
    && new Set(usedPaymentMethods).size === usedPaymentMethods.length;
  const canConfirm = !isCredit
    && (!manualPourItems.length || cashierPourPricesComplete)
    && validCashierPayments
    && cashierAmountDue != null
    && paymentTotalCents === Math.round(Number(cashierAmountDue || 0) * 100);

  return (
    <div className="flex h-screen bg-white font-[Outfit] text-zinc-800 overflow-hidden">
      <SideBar
        activeSection={activeSection}
        setActiveSection={navigateToSection}
        isOpen={isSidebarOpen}
        setIsOpen={setIsSidebarOpen}
        onEndShift={() => setShowShiftSummary(true)}
        stats={{
          cash: cashOnCounter,
          momo: totalMobileMoney,
          card: cardRevenue,
        }}
        deliveryBadge={deliveryBadge}
        creditBadge={totalCreditsNeedingAction}
        liveQueueBadge={normalQueue.length}
        pastryQueueBadge={pastryQueue.length}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

        <header className="flex items-center justify-between px-6 py-4 bg-white/80 border-b border-black/10 sticky top-0 z-50 flex-wrap gap-3 backdrop-blur-md">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden p-2 bg-zinc-100 rounded-xl text-yellow-500"
            >
              <Menu size={20} />
            </button>
            <div>
              <div className="flex items-center gap-3 mb-1">
              <h2 className="text-xl md:text-2xl lg:text-3xl font-bold text-black tracking-tight">
                Welcome back, <span className="text-yellow-600 capitalize whitespace-nowrap">{cashierName}</span>
              </h2>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {normalQueue.length > 0 && !dayClosed && (
              <div className="flex items-center gap-2 px-3 py-2 bg-yellow-500 rounded-xl animate-pulse">
                <AlertTriangle size={13} className="text-black shrink-0" />
                <span className="text-[10px] font-black text-black uppercase tracking-widest whitespace-nowrap">
                  {normalQueue.length} Pending
                </span>
              </div>
            )}
            {creditNeedsForwarding > 0 && (
              <button
                onClick={() => navigateToSection("CREDITS")}
                className="flex items-center gap-2 px-3 py-2 bg-orange-100 border border-orange-300 rounded-xl hover:bg-orange-200 transition-all animate-pulse"
              >
                <Send size={13} className="text-orange-600 shrink-0" />
                <span className="text-[10px] font-black text-orange-700 uppercase tracking-widest whitespace-nowrap">
                  {creditNeedsForwarding} Need Forwarding
                </span>
              </button>
            )}
            {creditPendingManager > 0 && (
              <button
                onClick={() => navigateToSection("CREDITS")}
                className="flex items-center gap-2 px-3 py-2 bg-purple-100 border border-purple-300 rounded-xl hover:bg-purple-200 transition-all"
              >
                <Clock size={13} className="text-purple-600 shrink-0" />
                <span className="text-[10px] font-black text-purple-700 uppercase tracking-widest whitespace-nowrap">
                  {creditPendingManager} Awaiting Mgr
                </span>
              </button>
            )}
            {creditApprovedNotSettled > 0 && (
              <button
                onClick={() => navigateToSection("CREDITS")}
                className="flex items-center gap-2 px-3 py-2 bg-emerald-100 border border-emerald-300 rounded-xl hover:bg-emerald-200 transition-all"
              >
                <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
                <span className="text-[10px] font-black text-emerald-700 uppercase tracking-widest whitespace-nowrap">
                  {creditApprovedNotSettled} Approved - Settle Now
                </span>
              </button>
            )}
            {deliveryBadge > 0 && (
              <button
                onClick={() => navigateToSection("DELIVERIES")}
                className="flex items-center gap-2 px-3 py-2 bg-orange-100 border border-orange-300 rounded-xl hover:bg-orange-200 transition-all"
              >
                <Bike size={13} className="text-orange-600 shrink-0" />
                <span className="text-[10px] font-black text-orange-700 uppercase tracking-widest whitespace-nowrap">
                  {deliveryBadge} Delivery
                </span>
              </button>
            )}
            <button onClick={handleRefresh} className="p-2 bg-zinc-100 rounded-xl text-zinc-600 hover:text-black transition-all shrink-0">
              <RefreshCw size={16} className={qLoading ? "animate-spin" : ""} />
            </button>
          </div>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 md:p-10">
          {efrisMessage && (
            <div
              role="status"
              className={`mb-4 flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-black ${
                efrisMessage.includes("success")
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-amber-200 bg-amber-50 text-amber-800"
              }`}
            >
              <span>{efrisMessage}</span>
              <button type="button" onClick={() => setEfrisMessage("")} className="shrink-0 text-[10px] uppercase underline">
                Dismiss
              </button>
            </div>
          )}

          {/* ── DAY CLOSED BANNER ── */}
          {dayClosed && (
            <div className="mb-6 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 p-4 text-center">
              <div className="flex items-center justify-center gap-2">
                <CheckCircle2 size={18} className="text-emerald-500" />
                <p className="text-[10px] font-black text-emerald-600 uppercase tracking-wider">
                  Day closed - Collection balances reset; opening balances carry forward.
                </p>
              </div>
              {closedDaySummaryUnavailable && (
                <p role="status" className="mt-2 text-[10px] font-bold text-amber-700">
                  Archived totals could not be loaded; the cards show daily-summary values where available.
                </p>
              )}
              {dayClosureInfo && (
                <p className="text-[8px] text-emerald-500/70 mt-1">
                  Closed by {dayClosureInfo.closed_by} at {dayClosureInfo.closed_at ? new Date(dayClosureInfo.closed_at).toLocaleTimeString() : new Date().toLocaleTimeString()}
                </p>
              )}
            </div>
          )}

          {activeSection === "REPORTS" && <CashierReports />}
          {activeSection === "REJECTED_WEB" && <RejectedWebRequests />}

          {activeSection === "CLOSED" && (
            <div className="mb-10 flex gap-6 border-b border-black/10 overflow-x-auto pb-1">
              {["PENDING", "DELAYED", "CLOSED"].map(s => (
                <button
                  key={s}
                  onClick={() => navigateToOrderStatus(s)}
                  className={`pb-2 text-[11px] font-black uppercase tracking-widest relative transition-colors whitespace-nowrap
                    ${orderStatusFilter === s ? "text-yellow-600" : "text-zinc-500 hover:text-zinc-700"}`}
                >
                  {s}
                  {orderStatusFilter === s && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-yellow-500" />}
                </button>
              ))}
            </div>
          )}

          {activeSection === "PENDING" && (
            <div className="space-y-8 animate-in fade-in slide-in-from-top-4 duration-700">

              <h2 className="text-[11px] font-black uppercase tracking-widest text-zinc-600">
                Opening balances and today's movement
              </h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
                <StatCard
                  icon={<Banknote size={18} className="text-emerald-600" />}
                  label="Cash movement today"
                  value={displayedBalanceCards.cash}
                  color="text-emerald-600"
                  note={`Opening: ${cashOpeningBalance === null ? "unavailable" : formatFullAmount(cashOpeningBalance)} · Cash receipts: ${formatFullAmount(displayedCashRevenue)} · Credit paid: ${formatFullAmount(displayedCreditSettlements.cash)} · Petty expenses: ${formatFullAmount(pettyCashOutTotal)}`}
                  dateLabel={businessDateLabel}
                />
                <StatCard
                  icon={<CreditCard size={18} className="text-blue-600" />}
                  label="Bank / Card movement today"
                  value={displayedBalanceCards.card}
                  color="text-blue-600"
                  note={`Opening: ${bankCardOpeningBalance === null ? "unavailable" : formatFullAmount(bankCardOpeningBalance)} · Card receipts: ${formatFullAmount(displayedCardRevenue)} · Credit paid: ${formatFullAmount(displayedCreditSettlements.card)}`}
                  dateLabel={businessDateLabel}
                />
                <StatCard
                  icon={<Smartphone size={18} className="text-yellow-600" />}
                  label="MTN movement today"
                  value={displayedBalanceCards.mtn}
                  color="text-yellow-600"
                  note={`Opening: ${mtnOpeningBalance === null ? "unavailable" : formatFullAmount(mtnOpeningBalance)} · Receipts: ${formatFullAmount(displayedMtnRevenue)} · Credit paid: ${formatFullAmount(displayedCreditSettlements.mtn)}`}
                  dateLabel={businessDateLabel}
                />
                <StatCard
                  icon={<Smartphone size={18} className="text-rose-600" />}
                  label="Airtel movement today"
                  value={displayedBalanceCards.airtel}
                  color="text-rose-600"
                  note={`Opening: ${airtelOpeningBalance === null ? "unavailable" : formatFullAmount(airtelOpeningBalance)} · Receipts: ${formatFullAmount(displayedAirtelRevenue)} · Credit paid: ${formatFullAmount(displayedCreditSettlements.airtel)}`}
                  dateLabel={businessDateLabel}
                />
                <StatCard
                  icon={<Wallet size={18} className="text-rose-600" />}
                  label="Petty Expenses"
                  value={pettyCashOutTotal}
                  color="text-rose-600"
                  note="spent from petty"
                  dateLabel={businessDateLabel}
                />
                <GrossRevenueCard
                  grossSales={Number(summaryForBusinessDate?.gross_sales) || 0}
                  discounts={Number(summaryForBusinessDate?.total_discounts) || 0}
                  complimentaryWaived={Number(summaryForBusinessDate?.complimentary_waived) || 0}
                  voidedAmount={Number(summaryForBusinessDate?.total_voided_amount) || 0}
                  netSalesAfterComplimentary={
                    Number(summaryForBusinessDate?.net_sales_after_complimentary ?? summaryForBusinessDate?.net_sales) || 0
                  }
                  salesReceipts={displayedSalesReceipts}
                  cashReceipts={displayedCashRevenue}
                  cardReceipts={displayedCardRevenue}
                  mtnReceipts={displayedMtnRevenue}
                  airtelReceipts={displayedAirtelRevenue}
                  outstandingSales={Number(summaryForBusinessDate?.outstanding_sales_today) || 0}
                  creditSettledToday={creditSettledToday}
                  dateLabel={businessDateLabel}
                />
              </div>

            </div>
          )}

          {activeSection === "LIVE_QUEUE" && (
            <div className="space-y-6 animate-in fade-in slide-in-from-top-4 duration-700">
              <div>
                <h2 className="text-2xl font-black text-black uppercase tracking-tighter">Live Payment Queue</h2>
                <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">
                  Orders waiting for cashier payment confirmation
                </p>
              </div>
              {dayClosed ? (
                <div className="py-16 text-center border-2 border-dashed border-black/10 rounded-[3rem] bg-zinc-50/50">
                  <ShieldCheck size={32} className="mx-auto text-zinc-400 mb-4" />
                  <p className="text-zinc-500 font-black uppercase text-[10px] tracking-widest italic">Day Closed – No payments can be processed</p>
                </div>
              ) : qLoading ? (
                <div className="space-y-3">
                  {[...Array(2)].map((_, i) => (
                    <div key={i} className="h-28 rounded-[2.5rem] bg-zinc-100/50 animate-pulse border border-black/5" />
                  ))}
                </div>
              ) : queueError ? (
                <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
                  {queueError}
                </div>
              ) : normalQueue.length === 0 ? (
                <div className="py-16 text-center border-2 border-dashed border-black/10 rounded-[3rem] bg-zinc-50/50">
                  <ShieldCheck size={32} className="mx-auto text-zinc-400 mb-4" />
                  <p className="text-zinc-500 font-black uppercase text-[10px] tracking-widest italic">All Clear</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {normalQueue.map(order => (
                    <LiveOrderCard
                      key={order.id}
                      order={order}
                      isAnimating={animatingIds.includes(order.id)}
                      onConfirm={() => openModal(order)}
                      onDelivery={() => setDeliveryOrder(order)}
                      onCreditView={() => navigateToSection("CREDITS")}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {activeSection === "PASTRIES" && (
            <div className="space-y-6 animate-in fade-in slide-in-from-top-4 duration-700">
              <div>
                <h2 className="text-2xl font-black text-black uppercase tracking-tighter">Pastries Orders</h2>
                <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">
                  Website pastry requests waiting for payment confirmation
                </p>
              </div>
              {dayClosed && (
                <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-800">
                  This business date is closed. Pending pastry orders remain here and can be confirmed when the next business date is open.
                </div>
              )}
              {qLoading ? (
                <div className="space-y-3">
                  {[...Array(2)].map((_, i) => (
                    <div key={i} className="h-28 rounded-[2.5rem] bg-zinc-100/50 animate-pulse border border-black/5" />
                  ))}
                </div>
              ) : pastryQueueError ? (
                <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
                  {pastryQueueError}
                </div>
              ) : pastryQueue.length === 0 ? (
                <div className="py-16 text-center border-2 border-dashed border-black/10 rounded-[3rem] bg-zinc-50/50">
                  <ShieldCheck size={32} className="mx-auto text-zinc-400 mb-4" />
                  <p className="text-zinc-500 font-black uppercase text-[10px] tracking-widest italic">No pending pastry orders</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {pastryQueue.map(order => (
                    <LiveOrderCard
                      key={order.id}
                      order={order}
                      disabled={dayClosed}
                      isAnimating={animatingIds.includes(order.id)}
                      onConfirm={() => openModal(order)}
                      onDelivery={() => setDeliveryOrder(order)}
                      onCreditView={() => navigateToSection("CREDITS")}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {activeSection === "TABLES" && <CashierTablesPanel />}
          {activeSection === "COMPS" && <ComplimentaryRequestsPanel />}

          {activeSection === "CREDITS" && (
            <div className="space-y-6 animate-in slide-in-from-bottom-6 duration-500">
              <div>
                <h2 className="text-2xl font-black text-black uppercase tracking-tighter">Credit Ledger</h2>
                <p className="text-purple-600 text-[14px] italic font-medium mt-1">
                  Manage on-account orders, approvals and client settlements
                </p>
              </div>
              <CreditLedgerPanel 
                cashierName={cashierName} 
                onCreditSettled={handleRefresh}
                refreshTrigger={credits}
              />
            </div>
          )}

          {activeSection === "DELIVERIES" && (
            <div className="space-y-6 animate-in fade-in duration-500">
              <div className="flex items-end justify-between flex-wrap gap-3">
                <div>
                  <h2 className="text-2xl font-black text-black uppercase tracking-tighter">Deliveries</h2>
                  <p className="text-orange-600 text-[14px] italic font-medium mt-1">Live dispatch & tracking</p>
                </div>
              </div>
              {normalQueue.length > 0 && !dayClosed && (
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-3">Assign a Live Order for Delivery</p>
                  <div className="space-y-2">
                    {normalQueue.map(order => (
                      <div key={order.id} className="bg-zinc-50 border border-black/10 rounded-[2rem] p-4 flex items-center justify-between gap-4 flex-wrap">
                        <div className="min-w-0">
                          <p className="text-sm font-black text-black uppercase italic truncate">{order.table_name || `Order #${order.id}`}</p>
                          <p className="text-[10px] text-zinc-500 font-bold uppercase mt-0.5">
                            {order.requested_by} · {formatFullAmount(order.amount)} · {timeAgo(order.created_at)}
                          </p>
                        </div>
                        <button
                          onClick={() => setDeliveryOrder(order)}
                          className="flex items-center gap-2 px-5 py-3 bg-orange-500 text-white font-black text-[10px] uppercase rounded-xl hover:bg-orange-600 active:scale-[0.98] transition-all shadow-lg shadow-orange-500/20 shrink-0"
                        >
                          <Bike size={14} /> Assign Rider
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <DeliveriesPanel
                key={deliveryRefreshKey}
                dark={false}
                role="CASHIER"
                cashierName={cashierName}
                onPaymentConfirmed={handleRefresh}
              />
            </div>
          )}

          {activeSection === "PETTY CASH" && (
            <div className="space-y-6 animate-in fade-in duration-500">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-black text-black uppercase">Petty Cash</h2>
                  <p className="text-yellow-600 text-[14px] font-medium mt-1 italic tracking-tight">Track your daily expenses</p>
                </div>
                <div className="px-6 py-4 bg-zinc-50 border border-black/10 rounded-[2rem] flex items-center gap-4 shrink-0">
                  <div className="p-3 bg-rose-100 rounded-xl text-rose-600"><Wallet size={18} /></div>
                  <div>
                    <p className="text-[8px] font-black text-rose-600 uppercase tracking-widest leading-none mb-1.5">Shift Outflow</p>
                    <p className="text-lg font-black text-black italic">{formatFullAmount(pettyCashOutTotal)}</p>
                  </div>
                </div>
              </div>
              <PettyCashPanel
                role="CASHIER"
                staffName={cashierName}
                grossCash={cashRevenue}
                theme="light"
                onTotalChange={handlePettyCashSummaryChange}
              />
            </div>
          )}

          {activeSection === "CASHBOOK" && (
            <div className="space-y-6 animate-in fade-in duration-500">
              <Cashbook cashierMode authHeaders={cashierAuthHeaders} />
            </div>
          )}

          {activeSection === "CLOSED" && (
            <div className="space-y-4 animate-in fade-in duration-500">
              {displayList.length === 0 ? (
                <div className="py-24 text-center border-2 border-dashed border-black/10 rounded-[3rem] bg-zinc-50/50">
                  <ShieldCheck size={32} className="mx-auto text-zinc-400 mb-4" />
                  <p className="text-zinc-500 font-black uppercase text-[10px] tracking-widest italic">No records found</p>
                </div>
              ) : (
                displayList.map(h => (
                  <HistoryCard
                    key={`${h.id}-${h.created_at}`}
                    item={h}
                    onFiscalize={() => isComplimentaryQueuePayment(h)
                      ? void fiscalizeComplimentaryQueuePayment(h.id)
                      : void fiscalizeOrderIds(getFiscalizableOrderIds(h))}
                    fiscalizing={isComplimentaryQueuePayment(h)
                      ? efrisBusyIds.includes(-Math.abs(Number(h.id)))
                      : getFiscalizableOrderIds(h).some((id) => efrisBusyIds.includes(id))}
                  />
                ))
              )}
            </div>
          )}
        </main>
      </div>

      {/* Payment Modal (unchanged) – but we already prevented opening if dayClosed */}
      {processingOrder && !dayClosed && (
        <div className="fixed inset-0 z-[300] bg-white/95 backdrop-blur-xl flex items-center justify-center p-6 animate-in fade-in duration-300">
          <div className="w-full max-w-md bg-white border border-black/10 rounded-[3rem] p-8 shadow-2xl overflow-y-auto max-h-[90vh]">
            <div className="flex items-center justify-between mb-8 pb-4 border-b border-black/10">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <h2 className="text-black font-black uppercase italic text-sm tracking-tighter truncate">
                  {processingOrder.table_name || "TABLE"}
                </h2>
                <span className="text-zinc-400 font-black shrink-0">•</span>
                <h2 className="text-yellow-600 font-black uppercase italic text-sm tracking-tighter shrink-0">
                  #{String(processingOrder.id).slice(-6)}
                </h2>
                <span className="text-[8px] text-zinc-500 font-bold uppercase tracking-widest bg-zinc-100 px-3 py-1.5 rounded-full shrink-0">
                  {processingOrder.requested_by}
                </span>
              </div>
              <button
                onClick={() => { setProcessingOrder(null); setRejecting(false); }}
                className="p-2 bg-zinc-100 rounded-full text-zinc-500 hover:text-black shrink-0 ml-2"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex justify-center mb-6">
              <div className={`p-6 rounded-full ${
                selectedMethod === "Momo-MTN" || selectedMethod === "Momo-Airtel" || selectedMethod === "Credit"
                  ? "bg-purple-100 text-purple-600"
                  : selectedMethod === "Card" ? "bg-blue-100 text-blue-600"
                    : selectedMethod === "Split" ? "bg-amber-100 text-amber-700"
                      : selectedMethod === "Cash" ? "bg-emerald-100 text-emerald-600"
                        : "bg-zinc-100 text-zinc-500"}`}>
                {selectedMethod === "Cash" ? <Banknote size={40} />
                  : selectedMethod === "Card" ? <CreditCard size={40} />
                    : selectedMethod === "Credit" ? <BookOpen size={40} />
                      : selectedMethod === "Split" ? <ArrowRightLeft size={40} />
                        : String(selectedMethod || "").startsWith("Momo-") ? <Smartphone size={40} />
                          : <CircleDollarSign size={40} />}
              </div>
            </div>

            <div className="text-center mb-2">
              <span className="rounded-full bg-zinc-100 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-zinc-700">
                {selectedMethod === "Momo-MTN" ? "MTN Momo"
                  : selectedMethod === "Momo-Airtel" ? "Airtel Momo"
                    : selectedMethod || "Choose payment method"}
              </span>
            </div>

            <h3 className="text-2xl font-black text-black text-center uppercase italic mb-2 tracking-tighter">
              {isCredit
                ? "Forward Credit to Manager"
                : processingOrder.is_public_order && processingOrder.preparation_status === "NotSent"
                  ? "Confirm Payment & Send to Stations"
                  : processingOrder.is_public_order ? "Confirm Payment" : "Select Tender & Confirm"}
            </h3>

            <div className="bg-zinc-50 border border-black/10 rounded-3xl p-6 mb-6 text-center">
              <span className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] block mb-2">
                {processingOrder.label || "Amount Due"}
              </span>
              <span className="text-3xl font-black text-black italic tracking-tighter break-words">
              {cashierAmountDue == null
                ? <span className="text-xl">Enter measured-pour prices</span>
                : formatFullAmount(cashierAmountDue)}
              </span>
            </div>

            <>
              {manualPourItems.length > 0 && (
                <section className="mb-6 space-y-3 rounded-2xl border border-purple-200 bg-purple-50/60 p-4">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-purple-900">Set actual price for each measured pour</p>
                    <p className="mt-1 text-[10px] text-zinc-600">Enter the amount to charge for each pour. Other items keep their existing prices.</p>
                  </div>
                  {manualPourItems.map((item) => (
                    <label key={item.price_key} className="block rounded-xl border border-purple-200 bg-white p-3 text-[9px] font-bold uppercase text-zinc-600">
                      <span className="flex flex-wrap justify-between gap-2">
                        <span>{item.name || "Measured pour"}{item.volume_ml ? ` · ${item.volume_ml} ml` : ""}{item.unit_index != null ? ` · Unit ${item.unit_index + 1}` : ""}{Number(item.quantity || 1) > 1 ? ` · ${item.quantity} pours` : ""}</span>
                      </span>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={cashierPourPrices[item.price_key] || ""}
                        onChange={(event) => updateCashierPourPrice(item.price_key, event.target.value)}
                        placeholder="Actual price per pour (UGX)"
                        className="mt-2 w-full rounded-lg border border-purple-200 bg-white p-2 text-xs font-bold text-zinc-900"
                      />
                    </label>
                  ))}
                  <p className="text-right text-[10px] font-black text-purple-900">
                    {cashierAmountDue == null
                      ? "Enter a positive price for each pour to calculate the amount due."
                      : `Updated amount due: ${formatFullAmount(cashierAmountDue)}`}
                  </p>
                </section>
              )}
              <section className="mb-6 space-y-3 rounded-2xl border border-yellow-200 bg-yellow-50/60 p-4">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-yellow-900">Payment method · cashier</p>
                  <p className="mt-1 text-[10px] text-zinc-600">
                    {processingOrder.is_public_order
                      ? "Record the tender(s) actually received for this website order. The payment amounts must equal the amount due."
                      : "Enter what is paid now, then add Credit for the remaining balance. The cashier records the payment immediately; a manager reviews only the credit balance."}
                  </p>
                </div>
                {cashierPaymentLines.map((payment, index) => {
                  const otherMethods = new Set(cashierPaymentLines
                    .filter((_, lineIndex) => lineIndex !== index)
                    .map((line) => line.method));
                  const options = CASHIER_PAYMENT_OPTIONS.filter((option) => (
                    (!processingOrder.is_public_order || option.value !== "Credit")
                    && (!otherMethods.has(option.value) || option.value === payment.method)
                  ));
                  return (
                    <div key={`payment-${index}`} className="space-y-2 rounded-xl border border-yellow-200 bg-white p-3">
                      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                        <label className="min-w-0 text-[9px] font-bold uppercase text-zinc-600">
                          Method
                          <select
                            value={payment.method}
                            onChange={(event) => handlePaymentMethodChange(index, event.target.value)}
                            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white p-2 text-xs font-bold text-zinc-900"
                          >
                            <option value="">Select</option>
                            {options.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                        <label className="min-w-0 text-[9px] font-bold uppercase text-zinc-600">
                          Amount (UGX)
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            readOnly={payment.method === "Credit"}
                            value={payment.amount}
                            onChange={(event) => updatePaymentLine(index, "amount", event.target.value)}
                            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white p-2 text-xs font-bold text-zinc-900"
                          />
                        </label>
                        {cashierPaymentLines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removePaymentLine(index)}
                            className="rounded-lg border border-red-200 p-2 text-red-600"
                            aria-label="Remove payment line"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                      {payment.method?.startsWith("Momo-") && (
                        <label className="block text-[9px] font-bold uppercase text-zinc-600">
                          Last 4 digits of {payment.method === "Momo-MTN" ? "MTN" : "Airtel"} transaction ID
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={4}
                            pattern="[0-9]{4}"
                            value={payment.transaction_id}
                            onChange={(event) => updatePaymentLine(index, "transaction_id", event.target.value.replace(/\D/g, "").slice(0, 4))}
                            placeholder="4 digits"
                            className="mt-1 w-full rounded-lg border border-purple-200 bg-white p-2 text-xs font-bold uppercase tracking-wider text-zinc-900"
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={addPaymentLine}
                    disabled={cashierPaymentLines.length >= 4 || cashierPaymentLines.some((payment) => payment.method === "Credit")}
                    className="inline-flex items-center gap-2 rounded-lg border border-yellow-300 bg-white px-3 py-2 text-[9px] font-black uppercase text-yellow-900 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <PlusCircle size={13} /> Add payment method
                  </button>
                  <p className={`text-[10px] font-black ${cashierAmountDue != null && paymentTotalCents === Math.round(Number(cashierAmountDue) * 100) ? "text-emerald-700" : "text-amber-800"}`}>
                    {cashierAmountDue != null && paymentTotalCents === Math.round(Number(cashierAmountDue) * 100)
                      ? "Total matches amount due"
                      : cashierAmountDue == null
                        ? "Set the measured-pour prices first"
                        : `Remaining: ${formatFullAmount((Math.round(Number(cashierAmountDue) * 100) - paymentTotalCents) / 100)}`}
                  </p>
                </div>
                {isCredit && (
                  <p className="rounded-lg bg-purple-50 p-2 text-[10px] font-semibold text-purple-700">
                    The Credit amount is calculated from the unpaid remainder. If the manager rejects it, the payment already received remains recorded and the balance stays due.
                  </p>
                )}
              </section>
            </>

            {!processingOrder.is_public_order
              && !isCredit
              && !processingOrder.is_item
              && Array.isArray(processingOrder.order_ids)
              && processingOrder.order_ids.length > 0
              && specialDiscountSettings.max_discount_value > 0 && (
                <section className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-widest text-amber-900">Special bill discount</p>
                      <p className="mt-1 text-[10px] text-amber-800">
                        Director limit: {specialDiscountSettings.max_discount_type === "fixed"
                          ? formatFullAmount(specialDiscountSettings.max_discount_value)
                          : `${specialDiscountSettings.max_discount_value}% of the unpaid balance`}
                      </p>
                    </div>
                    {processingOrder.special_discount_applied > 0 && (
                      <span className="rounded-full bg-emerald-100 px-2 py-1 text-[9px] font-black uppercase text-emerald-700">
                        Applied {formatFullAmount(processingOrder.special_discount_applied)}
                      </span>
                    )}
                  </div>
                  {!processingOrder.special_discount_applied && !showSpecialDiscount && (
                    <button
                      type="button"
                      onClick={() => setShowSpecialDiscount(true)}
                      className="mt-3 rounded-xl border border-amber-300 bg-white px-4 py-2 text-[10px] font-black uppercase text-amber-900 hover:bg-amber-100"
                    >
                      Apply discount
                    </button>
                  )}
                  {showSpecialDiscount && !processingOrder.special_discount_applied && (
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-[9px] font-bold uppercase text-amber-900">
                          Discount type
                          <select
                            value={specialDiscountType}
                            onChange={(event) => setSpecialDiscountType(event.target.value)}
                            className="mt-1 w-full rounded-lg border border-amber-200 bg-white p-2 text-sm text-gray-900"
                          >
                            <option value="percentage">Percentage (%)</option>
                            <option value="fixed">Fixed amount (UGX)</option>
                          </select>
                        </label>
                        <label className="text-[9px] font-bold uppercase text-amber-900">
                          {specialDiscountType === "percentage" ? "Discount (%)" : "Discount (UGX)"}
                          <input
                            type="number"
                            min="0.01"
                            max={specialDiscountType === "percentage" ? "100" : undefined}
                            step="0.01"
                            value={specialDiscountValue}
                            onChange={(event) => setSpecialDiscountValue(event.target.value)}
                            className="mt-1 w-full rounded-lg border border-amber-200 bg-white p-2 text-sm text-gray-900"
                          />
                        </label>
                      </div>
                      <label className="block text-[9px] font-bold uppercase text-amber-900">
                        Reason
                        <textarea
                          value={specialDiscountReason}
                          onChange={(event) => setSpecialDiscountReason(event.target.value)}
                          maxLength={500}
                          rows={2}
                          className="mt-1 w-full rounded-lg border border-amber-200 bg-white p-2 text-sm text-gray-900"
                          placeholder="Reason required for audit"
                        />
                      </label>
                      <div className="rounded-xl bg-white p-3 text-xs text-gray-700">
                        <p>Discount preview: <strong>{formatFullAmount(discountPreviewAmount)}</strong></p>
                        <p>Final payable: <strong>{formatFullAmount(Math.max(0, discountBillAmount - discountPreviewAmount))}</strong></p>
                        {discountPreviewAmount > maximumDiscountAmount && (
                          <p role="alert" className="mt-1 text-[10px] font-bold text-red-700">
                            Exceeds the Director limit of {formatFullAmount(maximumDiscountAmount)}.
                          </p>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setShowSpecialDiscount(false)}
                          className="flex-1 rounded-xl border border-amber-200 bg-white px-3 py-2 text-[10px] font-black uppercase text-gray-600"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleApplySpecialDiscount}
                          disabled={!canApplySpecialDiscount || applyingSpecialDiscount}
                          className="flex-1 rounded-xl bg-amber-600 px-3 py-2 text-[10px] font-black uppercase text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {applyingSpecialDiscount ? "Applying…" : "Apply discount"}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}

            {processingOrder.is_public_order && (
              <div className="bg-amber-50 border border-amber-200 rounded-3xl p-5 mb-6 space-y-3">
                <p className="text-[9px] font-black text-amber-700 uppercase tracking-widest">
                  Website order · {processingOrder.public_order_ref}
                </p>
                <p className="text-sm font-bold text-zinc-800">
                  {processingOrder.customer_name} · {processingOrder.customer_email}
                </p>
                <p className="flex items-center gap-2 text-sm font-black text-zinc-900">
                  <Phone size={14} className="shrink-0 text-amber-700" />
                  Payment number: {processingOrder.mobile_money_number}
                </p>
                <p className="text-xs text-zinc-700">
                  {processingOrder.delivery_type === "Home" ? "Home delivery" : "Store pickup"} · {processingOrder.city}
                  {processingOrder.location_desc ? ` · ${processingOrder.location_desc}` : ""}
                </p>
                <div className="border-t border-amber-200 pt-2">
                  <p className="mb-1 text-[9px] font-black uppercase tracking-widest text-zinc-500">Items / combos</p>
                  {processingOrder.order_items.map((item, index) => (
                    <div key={`${item.id}-${index}`} className="text-xs text-zinc-800">
                      <p>
                        {item.name} × {item.quantity} · {formatFullAmount(getOrderItemPayableAmount(item))}
                        {item.complimentary === true && (
                          <span className="ml-2 text-[10px] font-bold text-amber-700">
                            Complimentary · waived {formatFullAmount(item.complimentaryWaivedAmount)}
                          </span>
                        )}
                      </p>
                      {item.needed_by && (
                        <p className="mt-1 text-[10px] font-black text-amber-800">
                          Needed by {formatKampalaDateTime(item.needed_by)} EAT
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isCredit && (
              <div className="bg-purple-50 border border-purple-200 rounded-3xl p-5 mb-6 space-y-2">
                <p className="text-[9px] font-black text-purple-600 uppercase tracking-widest mb-3">Client details · required</p>
                <label className="block text-[9px] font-bold uppercase text-zinc-600">
                  Client full name
                  <input
                    value={creditName}
                    onChange={(event) => setCreditName(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-purple-200 bg-white p-3 text-sm font-semibold text-zinc-900"
                    placeholder="Client full name"
                  />
                </label>
                <label className="block text-[9px] font-bold uppercase text-zinc-600">
                  Client phone
                  <input
                    type="tel"
                    value={creditPhone}
                    onChange={(event) => setCreditPhone(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-purple-200 bg-white p-3 text-sm font-semibold text-zinc-900"
                    placeholder="Phone number"
                  />
                </label>
                <label className="block text-[9px] font-bold uppercase text-zinc-600">
                  Pay-by date or note (optional)
                  <input
                    value={creditPayBy}
                    onChange={(event) => setCreditPayBy(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-purple-200 bg-white p-3 text-sm font-semibold text-zinc-900"
                    placeholder="Date or note"
                  />
                </label>
                <div className="mt-3 border-t border-purple-200 bg-yellow-50 rounded-xl p-3">
                  <p className="text-[9px] font-black text-yellow-600 uppercase tracking-widest text-center">
                    Client name and phone number are required before forwarding
                  </p>
                  <p className="text-[8px] text-purple-600 text-center mt-1">
                    Manager approval is required for the remaining credit balance
                  </p>
                </div>
              </div>
            )}

            {rejecting && (
              <textarea
                value={rejectNote}
                onChange={e => setRejectNote(e.target.value)}
                placeholder="Reason for rejection (optional)..."
                className="w-full bg-white border border-red-300 p-4 rounded-2xl text-black font-bold outline-none resize-none h-20 mb-6"
              />
            )}

            {!rejecting ? (
              <div className="flex flex-col gap-3">
                {isCredit ? (
                  <>
                    <button
                      onClick={() => handleForwardCredit(processingOrder)}
                      disabled={requestingApproval || !creditName.trim() || !creditPhone.trim() || !creditAmountMatchesDue}
                      className={`w-full py-5 rounded-2xl font-black uppercase text-xs flex items-center justify-center gap-2 transition-all
                        ${(!creditName.trim() || !creditPhone.trim() || !creditAmountMatchesDue)
                          ? "bg-zinc-100 text-zinc-400 cursor-not-allowed"
                          : "bg-purple-600 text-white hover:bg-purple-700 active:scale-[0.98]"
                        }`}
                    >
                      {requestingApproval ? "Forwarding…" : <><Send size={14} /> Forward to Manager</>}
                    </button>
                    <button
                      onClick={() => navigateToSection("CREDITS")}
                      className="w-full py-3 bg-purple-50 border border-purple-200 text-purple-600 rounded-2xl font-black uppercase text-[10px] flex items-center justify-center gap-2"
                    >
                      <BookOpen size={13} /> View Credit Ledger
                    </button>
                    <button
                      onClick={() => setRejecting(true)}
                      className="w-full py-3 bg-red-50 border border-red-200 text-red-600 rounded-2xl font-black uppercase text-[10px] flex items-center justify-center gap-2"
                    >
                      <XCircle size={13} /> Reject Credit Request
                    </button>
                    <button onClick={() => setProcessingOrder(null)} className="w-full py-3 text-zinc-500 font-black uppercase text-[10px]">
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex gap-3">
                      <button
                        onClick={() => setRejecting(true)}
                        className="flex-1 py-4 bg-red-50 border border-red-200 text-red-600 rounded-2xl font-black uppercase text-[10px] flex items-center justify-center gap-2"
                      >
                        <XCircle size={14} /> Reject
                      </button>
                      <button
                        onClick={handleFinalConfirm}
                        disabled={!canConfirm || confirming}
                        className={`flex-[2] py-5 rounded-2xl font-black uppercase text-xs transition-all flex items-center justify-center gap-2
                          ${canConfirm && !confirming
                            ? "bg-yellow-500 text-black shadow-xl shadow-yellow-500/20 hover:bg-yellow-600 active:scale-[0.98]"
                            : "bg-zinc-100 text-zinc-400 cursor-not-allowed"}`}
                      >
                        {confirming
                          ? "Processing..."
                          : processingOrder.is_public_order && processingOrder.preparation_status === "NotSent"
                            ? "Confirm Payment & Send to Stations"
                            : "Confirm Payment"}
                      </button>
                    </div>
                    <button
                      onClick={() => { setProcessingOrder(null); setDeliveryOrder(processingOrder); }}
                      className="w-full py-3 bg-orange-50 border border-orange-200 text-orange-600 rounded-2xl font-black uppercase text-[10px] flex items-center justify-center gap-2 hover:bg-orange-100 transition-all"
                    >
                      <Bike size={13} /> Send for Delivery Instead
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="flex gap-3">
                <button
                  onClick={() => setRejecting(false)}
                  className="flex-1 py-4 border border-black/10 text-zinc-500 rounded-2xl font-black uppercase text-[10px]"
                >
                  Back
                </button>
                <button
                  onClick={handleReject}
                  disabled={confirming}
                  className="flex-[2] py-4 bg-red-600 text-white rounded-2xl font-black uppercase text-xs flex items-center justify-center gap-2 hover:bg-red-700 transition-all disabled:opacity-50"
                >
                  <XCircle size={14} /> Confirm Reject
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showReceipt && (
        <ReceiptModal data={selectedSettlement} onClose={() => setShowReceipt(false)} />
      )}

      {showShiftSummary && (
        <ShiftSummaryModal
          data={{
            cash: cashRevenue,
            momo: totalMobileMoney,
            mtn: momoMTN,
            airtel: momoAirtel,
            card: cardRevenue,
            petty: pettyCashOutTotal,
            net: netCashAfterPetty,
            credit: todaySummary?.total_credit || 0,
            gross: grossRevenue,
          }}
          onClose={() => setShowShiftSummary(false)}
          onFinalize={handleFinalizeShift}
          isFinalizing={isFinalizing}
        />
      )}

      {deliveryOrder && !dayClosed && (
        <DeliveryModal
          order={deliveryOrder}
          cashierName={cashierName}
          onClose={() => setDeliveryOrder(null)}
          onCreated={() => {
            setDeliveryOrder(null);
            setDeliveryRefreshKey(k => k + 1);
            navigateToSection("DELIVERIES");
            fetchAll();
          }}
        />
      )}
      <ReceiptPrint receipt={confirmedReceipt} onClose={() => setConfirmedReceipt(null)} />
    </div>
  );
}

// ─── LIVE ORDER CARD (full amounts) ──────────────────────────────────────────
function LiveOrderCard({ order, onConfirm, onDelivery, disabled = false }) {
  const isCredit = order.method === "Credit";
  const awaitingManager = isCredit && order.status === "PendingManagerApproval";
  const paymentLabel = order.is_public_order
    ? order.method
    : isCredit ? "Credit" : "Cashier selection";
  return (
    <div className={`border rounded-[2.5rem] p-4 sm:p-6 transition-all
      ${isCredit
        ? "bg-purple-50 border-purple-200 hover:border-purple-400"
        : "bg-white border-black/10 hover:border-yellow-500/50 shadow-sm"}`}>
      <div className="flex justify-between items-start mb-4 gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-[10px] font-black text-yellow-600 uppercase tracking-widest">
              {order.table_name}
            </span>
            {isCredit && (
              <span className="text-[8px] bg-purple-100 border border-purple-200 text-purple-600 px-2 py-0.5 rounded-lg font-black uppercase">
                Credit
              </span>
            )}
          </div>
          <h3 className="text-base sm:text-lg font-black text-black uppercase tracking-tighter truncate">
            {order.label || `Order #${order.id}`}
          </h3>
          <p className="text-zinc-500 text-[10px] font-bold uppercase mt-1 truncate">
            {order.requested_by} · {timeAgo(order.created_at)}
            {isCredit && order.credit_name && ` · ${order.credit_name}`}
            {isCredit && !order.credit_name && (
              <span className="text-red-500 ml-1">⚠️ Missing client name!</span>
            )}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className={`text-[10px] font-black uppercase tracking-widest mb-1 ${isCredit ? "text-purple-600" : "text-zinc-500"}`}>
            {paymentLabel === "Momo-MTN" ? "MTN" : paymentLabel === "Momo-Airtel" ? "Airtel" : paymentLabel}
          </p>
          <p className="text-base sm:text-xl font-black text-black italic tracking-tighter whitespace-nowrap">
            {order.manual_pour_items?.length && Number(order.amount) === 0
              ? "Price set at cashier"
              : formatFullAmount(order.amount)}
          </p>
        </div>
      </div>
      {order.is_public_order && (
        <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-[9px] font-black uppercase tracking-widest text-amber-700">
            Website order · {order.public_order_ref}
          </p>
          <p className="mt-1 text-xs font-bold text-zinc-800">{order.customer_name} · {order.customer_email}</p>
          <p className="mt-1 flex items-center gap-1 text-xs font-black text-zinc-900">
            <Phone size={12} /> Payment number: {order.mobile_money_number}
          </p>
          <div className="mt-1 text-[11px] text-zinc-700">
            {order.order_items.map((item, index) => (
              <p key={`${item.id}-${index}`}>
                {item.name} × {item.quantity}
                {item.needed_by && (
                  <span className="block font-bold text-amber-800">
                    Needed by {formatKampalaDateTime(item.needed_by)} EAT
                  </span>
                )}
              </p>
            ))}
          </div>
          <p className="mt-2 text-[10px] font-black uppercase tracking-wide text-amber-800">
            {order.preparation_status === "NotSent"
              ? "Verify payment and enter the last 4 transaction ID digits before sending to stations"
              : "Verify payment and enter the last 4 transaction ID digits"}
          </p>
        </div>
      )}
      <div className="flex gap-2">
        {isCredit ? (
          <>
            <button
              onClick={awaitingManager ? undefined : onConfirm}
              disabled={disabled || awaitingManager || !order.credit_name || !order.credit_phone}
              className={`flex-1 py-3 font-black text-[10px] uppercase rounded-xl transition-all flex items-center justify-center gap-2
                ${(awaitingManager || !order.credit_name || !order.credit_phone)
                  ? "bg-zinc-100 text-zinc-400 cursor-not-allowed"
                  : "bg-purple-600 text-white hover:bg-purple-700"
                }`}
            >
              <Send size={13} /> {awaitingManager ? "Awaiting Manager Review" : "Forward to Manager"}
            </button>
            <button
              onClick={onDelivery}
              disabled={disabled}
              className="p-3 bg-zinc-100 border border-black/10 text-zinc-600 rounded-xl hover:bg-orange-100 hover:text-orange-600 hover:border-orange-300 transition-all shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Bike size={16} />
            </button>
          </>
        ) : (
          <>
            <button
              onClick={onConfirm}
              disabled={disabled}
              className="flex-1 py-3 bg-yellow-500 text-black font-black text-[10px] uppercase rounded-xl hover:bg-yellow-600 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {order.is_public_order && order.preparation_status === "NotSent"
                ? "Confirm Payment & Send to Stations"
                : order.is_public_order ? "Confirm Payment" : "Select Payment Method"}
            </button>
            <button
              onClick={onDelivery}
              disabled={disabled}
              className="p-3 bg-zinc-100 border border-black/10 text-zinc-600 rounded-xl hover:bg-orange-100 hover:text-orange-600 hover:border-orange-300 transition-all shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Bike size={16} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── FORWARDED CREDIT CARD ─────────────────────
function ForwardedCreditCard({ order }) {
  return (
    <div className="bg-purple-50 border border-purple-200 rounded-[2.5rem] p-5 flex items-center justify-between gap-4 flex-wrap opacity-70">
      <div className="flex items-center gap-4 min-w-0">
        <div className="p-4 rounded-2xl bg-white border border-purple-200 text-purple-600 shrink-0">
          <BookOpen size={20} />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="font-black text-black italic uppercase text-sm truncate">{order.table_name}</span>
            <span className="text-[9px] bg-purple-100 border border-purple-200 text-purple-600 px-2 py-0.5 rounded-lg font-black uppercase">Credit</span>
            {order.credit_name && <span className="text-[9px] text-zinc-500 font-bold truncate">{order.credit_name}</span>}
          </div>
          <p className="text-[10px] text-zinc-500 font-bold uppercase">
            Forwarded by {order.confirmed_by} · {timeAgo(order.created_at)}
          </p>
        </div>
      </div>
      <div className="text-right shrink-0">
        <p className="text-xl font-black text-purple-600 italic whitespace-nowrap">{formatFullAmount(order.amount)}</p>
        <div className="flex items-center justify-end gap-1 mt-1">
          <Clock size={9} className="text-purple-600 animate-pulse" />
          <span className="text-[9px] text-purple-600 font-black uppercase tracking-widest whitespace-nowrap">Pending Manager</span>
        </div>
      </div>
    </div>
  );
}

// ─── HISTORY CARD ─────────────────────────────────────────────
function HistoryCard({ item, onFiscalize, fiscalizing }) {
  const { color, icon } = methodStyle(item.method);
  const isPartiallySettled = item.status === "PartiallySettled";
  const isConfirmed = item.status === "Confirmed";
  const efrisStatus = getEfrisStatus(item);

  const displayAmount = isPartiallySettled && item.paid_amount
    ? `${formatFullAmount(item.paid_amount)} / ${formatFullAmount(item.amount)}`
    : formatFullAmount(item.amount);

  const statusColor = isPartiallySettled ? "text-yellow-600" : isConfirmed ? "text-emerald-600" : "text-red-600";
  const statusIcon  = isPartiallySettled
    ? <AlertTriangle size={10} className="text-yellow-600" />
    : isConfirmed
    ? <CheckCircle size={10} className="text-emerald-600" />
    : <XCircle size={10} className="text-red-600" />;
  const statusText = isPartiallySettled ? "Partial" : isConfirmed ? "Confirmed" : item.status;

  return (
    <div className={`bg-white border p-5 sm:p-6 rounded-[2.5rem] flex items-center justify-between gap-4 flex-wrap hover:bg-zinc-50 transition-all shadow-sm
      ${isPartiallySettled ? "border-yellow-300 bg-yellow-50/50" : "border-black/10"}`}>
      <div className="flex items-center gap-4 min-w-0">
        <div className={`p-4 rounded-2xl bg-white border ${isPartiallySettled ? "border-yellow-300" : "border-black/10"} shadow-sm ${color} shrink-0`}>
          {React.cloneElement(icon, { size: 20 })}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <h4 className="font-black text-black italic uppercase tracking-tighter truncate">{item.table_name}</h4>
            <span className="text-zinc-400 shrink-0">•</span>
            <span className={`text-[9px] font-black uppercase ${color}`}>
              {item.method === "Momo-MTN" ? "MTN" : item.method === "Momo-Airtel" ? "Airtel" : item.method}
            </span>
            {item.order_type === "delivery" && (
              <span className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-orange-100 border border-orange-200 text-orange-600 text-[9px] font-black uppercase">
                <Bike size={9} /> Delivery
              </span>
            )}
            {isPartiallySettled && (
              <span className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-yellow-100 border border-yellow-200 text-yellow-600 text-[9px] font-black uppercase">
                <AlertTriangle size={9} /> Partial Payment
              </span>
            )}
          </div>
          <p className="text-[10px] text-zinc-500 font-bold uppercase truncate">
            {item.label} · {item.requested_by} · {timeAgo(item.confirmed_at || item.created_at)}
          </p>
          {item.transaction_id && (
            <p className="text-[9px] text-zinc-400 font-mono mt-0.5 truncate">TXN: {item.transaction_id}</p>
          )}
          {Array.isArray(item.payment_details) && item.payment_details.length > 1 && (
            <div className="mt-1 space-y-0.5">
              {item.payment_details.map((payment, index) => (
                <p key={`${payment.method}-${index}`} className="text-[9px] font-semibold text-zinc-500">
                  {payment.method}: {formatFullAmount(payment.amount)}
                  {payment.transaction_id ? ` · TXN ${payment.transaction_id}` : ""}
                </p>
              ))}
            </div>
          )}
          {isPartiallySettled && item.remaining_amount > 0 && (
            <p className="text-[9px] text-yellow-600 font-mono mt-0.5">
              Remaining: {formatFullAmount(item.remaining_amount)}
            </p>
          )}
        </div>
      </div>
      <div className="text-right shrink-0">
        <p className={`text-base sm:text-xl font-black italic tracking-tighter ${color} whitespace-nowrap`}>
          {displayAmount}
        </p>
        <div className="flex items-center justify-end gap-1 mt-1">
          {statusIcon}
          <span className={`text-[8px] font-black uppercase tracking-widest ${statusColor}`}>{statusText}</span>
        </div>
        <div className="mt-2 flex flex-col items-end gap-2">
          {efrisStatus !== "Fiscalized" && (
            <button
              type="button"
              onClick={onFiscalize}
              disabled={fiscalizing}
              className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[9px] font-black uppercase text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {fiscalizing
                ? "Fiscalizing..."
                : efrisStatus === "Failed" || efrisStatus === "Pending"
                  ? "Retry Fiscalization"
                  : "Fiscalize"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── SHIFT SUMMARY MODAL ─────────────────────────────────────
function ShiftSummaryModal({ data, onClose, onFinalize, isFinalizing }) {
  if (!data) return null;
  return (
    <div className="fixed inset-0 z-[500] bg-white/95 backdrop-blur-xl flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white border border-black/10 rounded-[2.5rem] p-8 shadow-2xl animate-in zoom-in-95 duration-300">
        <div className="text-center mb-8">
          <div className="w-12 h-1 bg-yellow-500 mx-auto rounded-full mb-4 opacity-50" />
          <h2 className="text-xl font-black text-black uppercase italic tracking-tight">Shift Review</h2>
          <p className="text-zinc-500 text-[10px] font-bold uppercase tracking-[0.2em] mt-2">Verify totals before closing</p>
        </div>
        <div className="space-y-4 mb-8">
          <SummaryRow label="Total Cash" value={formatFullAmount(data.cash)} />
          <SummaryRow label="Mobile Money" value={formatFullAmount(data.momo)} />
          <SummaryRow label="Card Payments" value={formatFullAmount(data.card)} />
          <SummaryRow label="Petty Cash" value={`-${formatFullAmount(data.petty)}`} color="text-rose-600" />
          <div className="pt-4 mt-4 border-t border-black/10">
            <div className="bg-yellow-500 p-5 rounded-2xl border border-yellow-400 shadow-xl shadow-yellow-500/20">
              <p className="text-[9px] font-black text-black/60 uppercase tracking-widest mb-1">Handover Balance (Cash)</p>
              <p className="text-2xl font-black text-black italic tracking-tighter break-words">{formatFullAmount(data.net)}</p>
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <button
            onClick={onFinalize}
            disabled={isFinalizing}
            className={`w-full py-5 rounded-2xl font-black uppercase text-xs flex items-center justify-center gap-3 transition-all
              ${isFinalizing ? "bg-zinc-100 text-zinc-400" : "bg-red-600 text-white hover:bg-red-700 active:scale-95 shadow-lg shadow-red-600/20"}`}
          >
            {isFinalizing
              ? <><div className="w-4 h-4 border-2 border-black/20 border-t-black rounded-full animate-spin" /><span>Finalizing…</span></>
              : "Finalize & Clear Totals"
            }
          </button>
          <button onClick={onClose} disabled={isFinalizing} className="w-full py-2 text-zinc-500 font-bold uppercase text-[10px] tracking-widest hover:text-zinc-700">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function SummaryRow({ label, value, color = "text-black" }) {
  return (
    <div className="flex justify-between items-center gap-4">
      <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{label}</span>
      <span className={`text-sm font-black italic ${color} break-words text-right`}>{value}</span>
    </div>
  );
}

// ─── RECEIPT MODAL (unchanged) ────────────────────────────────────────────────
function ReceiptModal({ data, onClose }) {
  return (
    <div className="fixed inset-0 z-[500] bg-white/95 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white text-black w-full max-w-sm rounded-[3rem] p-12 font-mono shadow-2xl relative overflow-hidden border border-black/10">
        <div className="absolute top-0 left-0 w-full h-2 bg-yellow-500" />
        <h2 className="text-2xl font-black uppercase text-center mb-2 tracking-tighter">KURAX BISTRO</h2>
        <p className="text-[10px] text-center mb-8 uppercase font-bold text-zinc-500">Official Settlement Voucher</p>
        <div className="space-y-4 border-y border-dashed border-zinc-200 py-8 mb-8">
          <div className="flex justify-between text-xs gap-4">
            <span className="shrink-0">REFERENCE:</span>
            <span className="font-bold break-words text-right">#SETL-{Date.now().toString().slice(-4)}</span>
          </div>
          <div className="flex justify-between text-xs gap-4">
            <span className="shrink-0">RIDER:</span>
            <span className="font-bold uppercase break-words text-right">{data?.name}</span>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <button onClick={() => window.print()} className="w-full py-4 bg-yellow-500 text-black font-black rounded-2xl uppercase italic text-sm flex items-center justify-center gap-3 hover:bg-yellow-600 transition-all">
            <Printer size={18} /> Print Voucher
          </button>
          <button onClick={onClose} className="w-full py-4 text-zinc-500 font-bold uppercase text-[10px] hover:text-zinc-700 transition-all">
            Close Window
          </button>
        </div>
      </div>
    </div>
  );
}