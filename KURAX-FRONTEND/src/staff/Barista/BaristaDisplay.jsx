import React, { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useData } from "../../customer/components/context/DataContext";
import LogoutConfirmDialog from "../components/LogoutConfirmDialog";
import ProductionPanel from "../components/ProductionPanel";
import useClaimedProduction from "../components/useClaimedProduction";
import { getDrinkStationLabel } from "../../utils/menuStation.js";
import { notifyStationOrder, playSynthBang, unlockStationAudio } from "../../utils/stationAlert";
import { groupIncompleteStationTickets } from "../../utils/stationTicketGrouping.js";
import {
  Clock, CheckCircle, Coffee, Play,
  AlertCircle, Search, RotateCcw, Trophy, Bean,
  Power
} from "lucide-react";
import API_URL from "../../config/api";

function formatMoney(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

// ─── SHIFT SUMMARY MODAL ─────────────────────────────────────────────────────
function ShiftSummaryModal({ stats, onConfirm, onClose }) {
  return (
    <div className="fixed inset-0 z-[400] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white border border-zinc-200 w-full max-w-sm rounded-xl p-6 text-center shadow-2xl text-zinc-900">
        <div className="w-16 h-16 bg-amber-500/10 text-amber-700 rounded-full flex items-center justify-center mx-auto mb-4">
          <Trophy size={32}/>
        </div>
        <h2 className="text-xl font-black uppercase italic mb-1">Shift Recap</h2>
        <p className="text-[10px] text-zinc-500 uppercase tracking-widest mb-6 font-bold">End of Barista Shift</p>

        <div className="grid grid-cols-2 gap-4 mb-6">
          <div className="bg-zinc-50 p-5 rounded-lg border border-zinc-200">
            <p className="text-[9px] font-black text-zinc-500 uppercase mb-1">Dockets</p>
            <p className="text-3xl font-black">{stats.totalOrders}</p>
          </div>
          <div className="bg-zinc-50 p-5 rounded-lg border border-zinc-200">
            <p className="text-[9px] font-black text-zinc-500 uppercase mb-1">Cups</p>
            <p className="text-3xl font-black">{stats.totalBrewed}</p>
          </div>
        </div>

        {/* Per-barista breakdown from DB */}
        {stats.baristas && stats.baristas.length > 0 && (
          <div className="mb-6 text-left space-y-2">
            <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-3">Barista Breakdown</p>
            {stats.baristas.map(b => (
              <div key={b.barista} className="flex items-center justify-between bg-zinc-50 px-4 py-2.5 rounded-lg border border-zinc-200">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-full bg-amber-500/10 text-amber-700 flex items-center justify-center text-[9px] font-black">
                    {b.barista[0]}
                  </div>
                  <span className="font-black text-xs text-white uppercase">{b.barista}</span>
                </div>
                <span className="text-[10px] font-black text-amber-700">
                  {b.drinks_made} drink{Number(b.drinks_made) !== 1 ? "s" : ""}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="space-y-3">
          <button onClick={onConfirm}
            className="w-full py-4 bg-amber-400 text-zinc-950 font-black rounded-lg uppercase text-xs shadow-sm active:scale-95 transition-all">
            Clear Feed &amp; End Shift
          </button>
          <button onClick={onClose} className="w-full py-4 text-zinc-500 font-bold uppercase tracking-widest text-[9px]">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── ORDER CARD ───────────────────────────────────────────────────────────────
function OrderCard({ order, onUpdateStatus, isProductionWorker, onProductionStatus, updatingWorkId }) {
  const minutesAgo  = Math.floor((Date.now() - new Date(order.timestamp || order.created_at)) / 60000);
  const orderTotal = (order.items || []).reduce((total, item) => total + Number(item.price || item.unit_price || 0) * Number(item.quantity || 1), 0);
  const isCompleted = ["Served","Paid","Closed","Credit","Mixed"].includes(order.status);
  const isReady     = order.status === "Ready";
  const isPreparing = order.status === "Preparing";
  const isDelayed   = minutesAgo >= 12 && !isReady && !isCompleted;

  const headerBg = isCompleted || isReady ? "bg-zinc-50" : isDelayed ? "bg-rose-50" : "bg-zinc-50";

  return (
    <div className={`flex flex-col rounded-xl border bg-white transition-all duration-300 h-[460px] overflow-hidden shadow-sm
      ${isCompleted ? "opacity-35 grayscale border-transparent"
        : isReady   ? "opacity-60 grayscale border-transparent"
        : isDelayed ? "border-rose-300"
        : "border-zinc-200"}`}>

      {/* Header */}
      <div className={`p-4 shrink-0 ${headerBg} border-b border-zinc-100`}>
        <div className="flex justify-between items-start mb-2">
          <div><p className="text-xs font-black uppercase tracking-widest text-amber-800">
            {order.orderIds?.length > 1 ? `Orders #${order.orderIds.join(", #")}` : `Order #${order.id}`} · Table {order.table_name || order.tableName}
          </p><h2 className="mt-1 text-xl font-black text-zinc-900">{formatMoney(orderTotal)}</h2></div>
          {isCompleted ? (
            <span className="text-[9px] font-black px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 uppercase tracking-widest border border-emerald-500/20 flex items-center gap-1">
              <CheckCircle size={10} /> Collected
            </span>
          ) : (
            <span className={`text-sm font-black italic flex items-center gap-1.5 px-3 py-1 rounded-full
              ${isDelayed ? "bg-rose-100 text-rose-800" : "bg-white border border-zinc-200 text-zinc-600"}`}>
              <Clock size={12}/> {minutesAgo}m
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-[10px] font-black uppercase text-zinc-500">
            {order.groupTickets?.length > 1 ? "Multiple orders" : order.staff_name || order.waiterName || "Staff"}
          </p>
          <span className={`rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${isCompleted ? 'bg-emerald-100 text-emerald-800' : isPreparing ? 'bg-amber-100 text-amber-900' : isReady ? 'bg-zinc-100 text-zinc-600' : 'bg-zinc-100 text-zinc-600'}`}>{order.status}</span>
          {isDelayed && (
            <span className="ml-auto flex items-center gap-1 text-[9px] font-black text-white/70 uppercase">
              <AlertCircle size={10}/> Delayed
            </span>
          )}
        </div>
      </div>

      {/* Items */}
      <div className="p-5 flex-grow overflow-y-auto space-y-3 custom-scrollbar">
        {order.items.map((item, idx) => {
          const stationLabel = getDrinkStationLabel(item);
          return (
            <div key={idx} className="border-b border-zinc-100 pb-3 last:border-0">
              <div className="flex justify-between items-start gap-3">
                <div className="flex items-start gap-2 flex-1 min-w-0">
                  <span className="bg-amber-400 text-zinc-950 text-[10px] font-black px-1.5 py-0.5 rounded leading-none shrink-0 mt-0.5">
                    {item.quantity}x
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <p className={`font-black text-sm uppercase leading-tight ${isReady || isCompleted ? "line-through text-zinc-400" : "text-zinc-900"}`}>{item.name}</p>
                        {stationLabel && (
                          <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-amber-800">
                            {stationLabel}
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-zinc-600">{formatMoney(Number(item.price || item.unit_price || 0) * Number(item.quantity || 1))}</span>
                    </div>
                    {item.note && (
                      <p className="text-[10px] text-amber-800 italic font-bold mt-1 bg-amber-50 p-1.5 rounded-lg">
                        "{item.note}"
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer actions */}
      {!isProductionWorker && <div className="p-4 bg-zinc-50 border-t border-zinc-100 shrink-0">
        {isCompleted ? (
          <div className="py-3 flex items-center justify-center gap-2">
            <CheckCircle size={13} className="text-emerald-500"/>
            <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Served &amp; Collected</p>
          </div>
        ) : !isProductionWorker && order.status === "Pending" ? (
          <button onClick={() => onUpdateStatus(order.id, order._ticketId, "Preparing", order.groupTickets)}
            className="w-full py-3 bg-amber-400 text-zinc-950 font-black rounded-lg flex items-center justify-center gap-2 text-[11px] uppercase active:scale-95 transition-all shadow-sm">
            <Bean size={16}/> Start Brewing
          </button>
        ) : !isProductionWorker && isPreparing ? (
          <button onClick={() => onUpdateStatus(order.id, order._ticketId, "Ready", order.groupTickets)}
            className="w-full py-3 bg-emerald-600 text-white font-black rounded-lg flex items-center justify-center gap-2 text-[11px] uppercase active:scale-95 transition-all shadow-sm">
            <CheckCircle size={16}/> Order Ready — Notify Waiter
          </button>
        ) : !isProductionWorker && isReady ? (
          <button onClick={() => onUpdateStatus(order.id, order._ticketId, "Preparing", order.groupTickets)}
            className="w-full py-3 bg-white text-zinc-600 border border-zinc-200 font-black rounded-lg flex items-center justify-center gap-2 text-[11px] uppercase active:scale-95 transition-all">
            <RotateCcw size={14}/> Return to Queue
          </button>
        ) : null}
      </div>}
    </div>
  );
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
export default function BaristaDisplay() {
  const { orders = [], setOrders, refreshData, setCurrentUser } = useData() || {};
  const navigate = useNavigate();

  const savedUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("kurax_user") || "{}"); }
    catch { return {}; }
  }, []);
  const baristaName     = savedUser.name || "Head Barista";
  const isProductionWorker = String(savedUser.role || '').toUpperCase() === 'BARISTA';
  const {
    items: claimedWork,
    error: claimedWorkError,
    message: claimedWorkMessage,
  } = useClaimedProduction('barista', savedUser, false);
  const claimedWorkByOrder = useMemo(() => {
    const workByOrder = new Map();
    claimedWork.forEach(item => {
      if (item.status === 'Completed') return;
      const work = workByOrder.get(Number(item.order_id)) || new Map();
      work.set(Number(item.item_index), item);
      workByOrder.set(Number(item.order_id), work);
    });
    return workByOrder;
  }, [claimedWork]);
  const baristaInitials = baristaName.split(" ").map(n => n[0]).join("").toUpperCase().slice(0, 2);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);
  const handleLogout    = () => setShowLogoutDialog(true);
  const confirmLogout   = () => {
    setShowLogoutDialog(false);
    localStorage.removeItem("kurax_user");
    setCurrentUser(null);
    window.dispatchEvent(new Event("kurax:staff-session-changed"));
    navigate("/staff/login", { replace: true });
  };

  const [audioEnabled,  setAudioEnabled]  = useState(false);
  const [showProduction, setShowProduction] = useState(isProductionWorker);
  const [searchQuery,   setSearchQuery]   = useState("");
  const [showSummary,   setShowSummary]   = useState(false);
  const [shiftStats,    setShiftStats]    = useState({ totalOrders: 0, totalBrewed: 0, baristas: [] });
  const [ticketUpdateError, setTicketUpdateError] = useState("");

  // ── Ticket map: orderId → barista_tickets.id (ref — no render needed) ──────
  const ticketMapRef = useRef({});
  const seenTicketOrderIdsRef = useRef(new Set());
  const hasLoadedTicketSnapshotRef = useRef(false);

  // ── Seen order IDs — stored as plain number[] so React diffs it correctly ───
  const [seenOrderIds, setSeenOrderIds] = useState([]);

  // ── On mount: load today's barista tickets from DB ────────────────────────
  useEffect(() => {
    let mounted = true;
    const loadTickets = async (orderId = null) => {
      try {
        const query = new URLSearchParams({ active: 'true' });
        if (orderId) query.set('order_id', String(orderId));
        const res = await fetch(`${API_URL}/api/barista/tickets?${query}`);
        if (res.ok) {
          const rows = await res.json();
          if (!mounted) return;
          rows.forEach(ticket => {
            const ticketOrderId = String(ticket.order_id);
            if (hasLoadedTicketSnapshotRef.current && !seenTicketOrderIdsRef.current.has(ticketOrderId)) {
              notifyStationOrder({
                ticketId: ticket.order_id,
                station: 'barista',
                title: 'New Barista Order',
                body: `Order #${ticket.order_id} requires preparation.`,
              });
            }
            seenTicketOrderIdsRef.current.add(ticketOrderId);
          });
          hasLoadedTicketSnapshotRef.current = true;
          ticketMapRef.current = Object.fromEntries(rows.map(ticket => [ticket.order_id, ticket.id]));
          setSeenOrderIds(rows.map(ticket => Number(ticket.order_id)));
        }
      } catch (e) { console.error("Load barista tickets:", e); }
    };
    const handleStationOrder = event => {
      if (!event.detail?.stations?.includes('barista')) return;
      const orderId = event.detail.order_id;
      if (orderId !== null && orderId !== undefined) {
        notifyStationOrder({
          ticketId: event.detail.ticket_id ?? orderId,
          station: 'barista',
          title: 'New Barista Order',
          body: `Order #${orderId} requires preparation.`,
        });
      }
      if (isProductionWorker) return;
      loadTickets(event.detail.order_id);
      refreshData?.();
    };
    window.addEventListener('kurax:station-order-created', handleStationOrder);
    let timer;
    if (!isProductionWorker) {
      loadTickets();
      timer = setInterval(loadTickets, 10000);
    }
    return () => {
      mounted = false;
      if (timer) clearInterval(timer);
      window.removeEventListener('kurax:station-order-created', handleStationOrder);
    };
  }, [isProductionWorker, refreshData]);

  // ── Filter helpers — FIXED: ONLY station === 'barista' ─────────────────────
  const isBaristaItem = (item) =>
    item.station?.toLowerCase() === "barista";
  const isVisibleBaristaItem = item => isBaristaItem(item);

  const filteredOrders = useMemo(() => {
    const active    = ["Pending", "Preparing"];
    const completed = ["Ready", "Served", "Paid", "Closed", "Credit", "Mixed"];
    const seenSet   = new Set(seenOrderIds); // convert array → Set inside memo for O(1) lookup

    return groupIncompleteStationTickets((orders || [])
      .filter(order => {
        if (isProductionWorker) return false;
        if (order.clearedByBarista) return false;
        if (!seenSet.has(Number(order.id))) return false;
        if (isProductionWorker && !claimedWorkByOrder.has(Number(order.id))) return false;
        if (!(order.items || []).some((item, index) => isVisibleBaristaItem(item)
          && (!isProductionWorker || claimedWorkByOrder.get(Number(order.id))?.has(Number(item?._orderItemIndex ?? index))))) return false;
        const baristaStatus = order.barista_ticket_status || "Pending";

        // Always show orders currently active at the barista station
        if (active.includes(baristaStatus)) return true;

        // Show completed orders that were already logged as barista tickets today
        if (completed.includes(baristaStatus) && seenSet.has(Number(order.id))) return true;

        return false;
      })
      .filter(order => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (order.table_name || order.tableName || "").toLowerCase().includes(q) ||
               String(order.id).includes(q);
      })
      .map(order => {
        const claimedItems = claimedWorkByOrder.get(Number(order.id)) || new Map();
        return {
          ...order,
          status: order.barista_ticket_status || "Pending",
          _ticketId: ticketMapRef.current[order.id] || null,
          items: (order.items || [])
            .map((item, index) => ({ ...item, _productionItemIndex: Number(item?._orderItemIndex ?? index) }))
            .filter((item, index) => isVisibleBaristaItem(item)
              && (!isProductionWorker || claimedItems.has(item._productionItemIndex)))
            .map(item => ({
              ...item,
              productionWork: isProductionWorker
                ? claimedItems.get(item._productionItemIndex)
                : null,
            })),
        };
      })
      .sort((a, b) => {
        const p  = { Pending: 0, Preparing: 1, Ready: 2 };
        const aP = p[a.status] ?? 10;
        const bP = p[b.status] ?? 10;
        if (aP !== bP) return aP - bP;
        return new Date(b.timestamp || b.created_at) - new Date(a.timestamp || a.created_at);
      }), { orderIdField: "id", ticketIdField: "_ticketId" });
  }, [orders, searchQuery, seenOrderIds, isVisibleBaristaItem, isProductionWorker, claimedWorkByOrder]);

  // ── Update status ─────────────────────────────────────────────────────────
  const updateStatus = useCallback(async (orderId, ticketId, newStatus, groupTickets = []) => {
    setTicketUpdateError("");
    const members = groupTickets.length ? groupTickets : [{
      id: orderId,
      _ticketId: ticketId,
      status: orders.find(order => Number(order.id) === Number(orderId))?.barista_ticket_status || "Pending",
    }];
    const targets = members.filter(member => (
      newStatus === "Preparing"
        ? ["Pending", "Ready"].includes(member.status)
        : newStatus === "Ready"
          ? member.status === "Preparing"
          : true
    ));
    const targetIds = new Set(targets.map(member => Number(member.id)));
    setOrders(prev => prev.map(order => targetIds.has(Number(order.id))
      ? { ...order, barista_ticket_status: newStatus }
      : order));
    try {
      const failures = await Promise.all(targets.map(async member => {
        const tId = member._ticketId || ticketMapRef.current[member.id];
        if (!tId) return `Order #${member.id}: ticket is not available`;
        try {
          const response = await fetch(`${API_URL}/api/barista/tickets/${tId}/status`, {
            method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${savedUser.token || ""}` },
            body: JSON.stringify({ status: newStatus }),
          });
          return response.ok ? null : `Order #${member.id}: ticket update failed`;
        } catch (error) {
          return `Order #${member.id}: ${error.message}`;
        }
      }));
      const failedOrders = failures.filter(Boolean);
      if (failedOrders.length) throw new Error(failedOrders.join("; "));
      refreshData?.();
    } catch (err) {
      console.error("Status update failed:", err);
      setTicketUpdateError(err.message);
      refreshData?.();
    }
  }, [orders, setOrders, refreshData, savedUser.token]);

  // ── End Shift ─────────────────────────────────────────────────────────────
  const handleShiftReset = async () => {
    let baristas = [];
    try {
      const res = await fetch(`${API_URL}/api/barista/tickets/summary`);
      if (res.ok) { const d = await res.json(); baristas = d.baristas || []; }
    } catch {}
    const cupCount = filteredOrders.reduce((s, o) => s + o.items.length, 0);
    setShiftStats({ totalOrders: filteredOrders.length, totalBrewed: cupCount, baristas });
    setShowSummary(true);
  };

  const confirmEndShift = async () => {
    try {
      await fetch(`${API_URL}/api/barista/clear-shift`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleared_by: baristaName }),
      });
    } catch (err) { console.error("Clear barista shift:", err); }

    setOrders(prev => prev.map(order => {
      const isActive = ["Pending","Preparing","Ready"].includes(order.barista_ticket_status || "Pending") &&
        seenOrderIds.includes(Number(order.id)) && (order.items || []).some(isVisibleBaristaItem);
      return isActive ? { ...order, clearedByBarista: true } : order;
    }));

    setShowSummary(false);
    setSeenOrderIds([]);
  };

  const pendingCount   = filteredOrders.filter(o => o.status === "Pending").length;
  const preparingCount = filteredOrders.filter(o => o.status === "Preparing").length;
  const readyCount     = orders.filter(order => seenOrderIds.includes(Number(order.id)) &&
    order.barista_ticket_status === "Ready" && (order.items || []).some(isVisibleBaristaItem)).length;

  return (
    <div className="h-screen bg-[#f4f3ef] p-3 md:p-5 overflow-hidden flex flex-col font-[Outfit] relative text-zinc-900">
      <LogoutConfirmDialog
        open={showLogoutDialog}
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutDialog(false)}
      />
      {showProduction && <ProductionPanel station="barista" user={savedUser} onClose={isProductionWorker ? confirmLogout : () => setShowProduction(false)} />}
      {claimedWorkError && isProductionWorker && <p role="alert" className="fixed left-4 top-4 z-40 rounded-lg bg-rose-100 px-4 py-2 text-xs font-bold text-rose-800">{claimedWorkError}</p>}
      {claimedWorkMessage && isProductionWorker && <p role="status" className="fixed left-4 top-14 z-40 rounded-lg bg-emerald-100 px-4 py-2 text-xs font-bold text-emerald-900">{claimedWorkMessage}</p>}

      {/* ── AUDIO GATE ── */}
      {!audioEnabled && !isProductionWorker && (
        <div className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-xl flex items-center justify-center p-6 text-center">
          <div className="space-y-6">
            <div className="w-24 h-24 bg-amber-500/10 rounded-full flex items-center justify-center mx-auto">
              <Coffee size={48} className="text-amber-700 animate-pulse"/>
            </div>
            <div>
              <h2 className="text-2xl font-black uppercase italic tracking-tighter text-white">Barista Station</h2>
              <p className="text-zinc-500 text-xs font-bold uppercase tracking-widest mt-1">Kurax Lounge &amp; Bistro</p>
            </div>
            <button onClick={async () => {
              const unlocked = await unlockStationAudio();
              if (unlocked) playSynthBang({ repeat: 1, gain: 1.4 });
              setAudioEnabled(true);
            }}
              className="bg-amber-400 text-zinc-950 px-8 py-4 rounded-lg font-black uppercase hover:bg-amber-300 transition-colors flex items-center gap-3 mx-auto shadow-sm active:scale-95">
              <Play fill="currentColor" size={20}/> Open Barista Station
            </button>
          </div>
        </div>
      )}

      {showSummary && (
        <ShiftSummaryModal stats={shiftStats} onConfirm={confirmEndShift} onClose={() => setShowSummary(false)}/>
      )}
      <button onClick={() => setShowProduction(true)} className="fixed bottom-5 right-5 z-30 rounded-full bg-zinc-900 px-5 py-3 text-xs font-black uppercase tracking-wide text-white shadow-xl hover:bg-zinc-700">
        My Production
      </button>

      {/* ── HEADER ── */}
      <header className="flex flex-col lg:flex-row justify-between items-center mb-4 bg-white p-4 lg:px-6 rounded-xl border border-zinc-200 shadow-sm gap-3 shrink-0">
        <div className="flex items-center gap-4 w-full lg:w-auto">
          <div className="w-12 h-12 bg-zinc-900 rounded-xl flex items-center justify-center text-amber-300 font-black text-lg shrink-0">
            {baristaInitials}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-black uppercase tracking-tight leading-none truncate text-zinc-900">{baristaName}</h1>
            <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mt-0.5">Active Barista Session</p>
          </div>
        </div>

        {/* Live stats */}
        <div className="flex items-center gap-2 flex-wrap justify-center">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-100 border border-zinc-200 text-[10px] font-black uppercase">
            <span className="w-2 h-2 rounded-full bg-zinc-400"/>
            <span className="text-zinc-400">{pendingCount} Pending</span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-[10px] font-black uppercase">
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse"/>
            <span className="text-amber-800">{preparingCount} Brewing</span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-black uppercase">
            <span className="w-2 h-2 rounded-full bg-emerald-400"/>
            <span className="text-emerald-400">{readyCount} Ready</span>
          </div>
        </div>

        {/* Search + controls */}
        <div className="flex items-center gap-2 w-full lg:w-auto">
          <div className="relative flex-1 lg:w-56">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" size={14}/>
            <input type="text" placeholder="Search table..." value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full bg-white border border-zinc-200 rounded-lg py-2.5 pl-9 pr-4 text-xs font-bold text-zinc-900 outline-none focus:border-amber-500 transition-all"/>
          </div>
          <button onClick={handleShiftReset}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-white border border-zinc-200 text-zinc-600 hover:bg-zinc-50 transition-all text-[10px] font-black uppercase shrink-0">
            <RotateCcw size={13}/> End Shift
          </button>
          <button onClick={handleLogout}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-rose-500/10 border border-rose-500/20 text-rose-500 hover:bg-rose-500 hover:text-white transition-all text-[10px] font-black uppercase italic shrink-0">
            <Power size={13}/> Out
          </button>
        </div>
      </header>

      {/* ── ORDERS GRID ── */}
      {ticketUpdateError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-800">{ticketUpdateError}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 overflow-y-auto pb-16 custom-scrollbar flex-1">
        {filteredOrders.length === 0 ? (
          <div className="col-span-full flex flex-col items-center justify-center py-32 opacity-20">
            <Coffee size={60} className="mb-4"/>
            <p className="text-sm font-black uppercase tracking-[0.3em]">{isProductionWorker ? "Station tickets are managed by the Barista HOD" : "Bar is Clear"}</p>
            {isProductionWorker && <button type="button" onClick={() => setShowProduction(true)} className="mt-4 rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white">View my production history</button>}
          </div>
        ) : (
          filteredOrders.map(order => (
            <OrderCard
              key={order.id}
              order={order}
              onUpdateStatus={updateStatus}
              isProductionWorker={savedUser.role === 'BARISTA'}
            />
          ))
        )}
      </div>
    </div>
  );
}