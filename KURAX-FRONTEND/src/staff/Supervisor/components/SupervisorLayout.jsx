import React, { useState, useEffect } from "react";
import { Navigate, useLocation, useNavigate, Outlet } from "react-router-dom";
import { Lock, ShieldCheck, RefreshCcw, LayoutGrid, Menu as MenuIcon, Zap, Bell } from "lucide-react";
import { BarChart3, ClipboardList, Clock, History, Target } from "lucide-react";
import { Flame } from "lucide-react";

import NewOrder from "../../waiter/components/NewOrder";
import PerformanceDashboard from "./PerformanceDashboard";
import LiveOrderStatus from "./LiveOrderStatus";
import Sidebar from "./Sidebar";
import StaffTargets from "./StaffTargets";
import OrderHistory from "./ManageTables";

import { useTheme } from "../../../customer/components/context/ThemeContext";
import { useData } from "../../../customer/components/context/DataContext";
import API_URL from "../../../config/api";
import StaffSalesPerformance from "../../components/StaffSalesPerformance";
import ShishaSalesReports from "../../Shisha/ShishaSalesReports";
import useOrderPermission from "../../hooks/useOrderPermission";
import { getValidStaffSession } from "../../utils/staffSession";

// ── MENU CONFIGURATION (Shift Removed) ──────────────────────────────────────
const SUPERVISOR_MENU = [
  { id: "order",   label: "Take Order",        path: "/supervisor/take-order", icon: ClipboardList },
  { id: "manage",  label: "Manage Order",       path: "/supervisor/manage-order", icon: History },
  { id: "tables",  label: "Manage Table",       path: "/supervisor/manage-table", icon: LayoutGrid },
  { id: "status",  label: "View Order Status",  path: "/supervisor/view-order-status", icon: Clock },
  { id: "targets", label: "Staff Targets",      path: "/supervisor/staff-targets", icon: Target },
  { id: "performance", label: "Staff Performance", path: "/supervisor/staff-performance", icon: BarChart3 },
  { id: "shisha-sales", label: "Shisha Sales",  path: "/supervisor/shisha-sales", icon: Flame },
];

export default function SupervisorLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [openMenuRequest, setOpenMenuRequest] = useState(0);
  const [selectedTableData, setSelectedTableData] = useState(null);

  const { theme } = useTheme();
  const { currentUser } = useData();
  const isGranted = useOrderPermission(currentUser);
  const isDark = theme === "dark";

  const savedUser = getValidStaffSession("SUPERVISOR");
  const activeTab = SUPERVISOR_MENU.find(item => item.path === location.pathname)?.id || "order";
  
  const currentStaffName = currentUser?.name || savedUser?.name || "Supervisor";

  // ── Tab → content map ─────────────────────────────────────────────────────
  const renderContent = () => {
    switch (activeTab) {
      case "order":
        if (!isGranted) return <LockedView name={currentStaffName} role="Supervisor" />;
        return (
          <NewOrder
            staffRole="SUPERVISOR"
            preSelectedTable={selectedTableData}
            onClearSelection={() => setSelectedTableData(null)}
          />
        );
      case "status":
        return <LiveOrderStatus />;
      case "targets":
        return <StaffTargets />;
      case "performance":
        return <StaffSalesPerformance role="SUPERVISOR" />;
      case "shisha-sales":
        return <ShishaSalesReports dark={isDark} />;
      case "manage":
        return <PerformanceDashboard />;
         case "tables":
        return (
          <OrderHistory
            onAddItems={(order) => {
              setSelectedTableData({ name: order.tableName, items: order.items || [] });
              navigate("/supervisor/take-order");
              setIsMobileMenuOpen(true);
              setOpenMenuRequest(request => request + 1);
            }}
          />
        );
      default:
        return isGranted ? <NewOrder staffRole="SUPERVISOR" /> : <LockedView name={currentStaffName} role="Supervisor" />;
    }
  };

  if (!savedUser) return <Navigate to="/staff/login" replace />;

  return (
    <div className={`flex h-[100dvh] w-full font-[Outfit] overflow-hidden transition-colors duration-500 ${
      isDark ? "bg-black text-slate-100" : "bg-zinc-50 text-zinc-900"
    }`}>

      {/* ── Mobile hamburger ───────────────────────────────────────────────── */}
      <div className="lg:hidden fixed top-0 left-0 right-0 h-16 flex items-center px-6 z-[60] bg-transparent">
        <button
          onClick={() => {
            setIsMobileMenuOpen(true);
            setOpenMenuRequest(request => request + 1);
          }}
          className="p-2.5 bg-yellow-500 text-black rounded-xl shadow-lg active:scale-90 transition-all"
        >
          <MenuIcon size={20} strokeWidth={3} />
        </button>
      </div>

      {/* ── Mobile backdrop ────────────────────────────────────────────────── */}
      <div
        className={`fixed inset-0 bg-black/80 backdrop-blur-sm z-[65] lg:hidden transition-opacity duration-500 ${
          isMobileMenuOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
        onClick={() => setIsMobileMenuOpen(false)}
      />

      {/* ── Sidebar ────────────────────────────────────────────────────────── */}
      <aside className={`fixed inset-y-0 left-0 z-[70] w-64 max-w-[85vw] transform lg:relative lg:max-w-none lg:translate-x-0 transition-all duration-500 ease-in-out ${
        isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"
      }`}>
        <Sidebar
          openMenuRequest={openMenuRequest}
          onNavigate={() => setIsMobileMenuOpen(false)}
          menuItems={SUPERVISOR_MENU}
        />
      </aside>

      {/* ── Main content ───────────────────────────────────────────────────── */}
      <main className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">

        {/* Status Badge */}
        <div className="absolute right-3 top-20 z-50 lg:right-6 lg:top-6">
          <div className={`flex items-center gap-2 rounded-full border-2 px-3 py-2 backdrop-blur-md shadow-xl transition-all lg:px-4 ${
            isGranted
              ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-500"
              : "bg-rose-500/10 border-rose-500/20 text-rose-500 animate-pulse"
          }`}>
            <div className={`w-1.5 h-1.5 rounded-full ${isGranted ? "bg-emerald-500 animate-ping" : "bg-rose-500"}`} />
            <span className="text-[9px] font-black uppercase tracking-widest leading-none">
              {isGranted ? "Online" : "Restricted"}
            </span>
          </div>
        </div>

        <div className={`flex min-h-0 min-w-0 w-full max-w-full flex-1 flex-col overflow-x-hidden pb-10 ${
          activeTab === "order" ? "" : "pt-16 lg:pt-0"
        }`}>
          {renderContent()}
          <Outlet />
        </div>
      </main>
    </div>
  );
}

// ── LockedView ───────────────────────────────────────────────────────────────
function LockedView({ name, role }) {
  const { currentUser } = useData();
  const [requestSent, setRequestSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState('');

  useEffect(() => {
    if (!currentUser?.id || !currentUser?.token) return undefined;
    let active = true;
    const checkRequest = async () => {
      try {
        const response = await fetch(`${API_URL}/api/staff/permission/${currentUser.id}`, {
          headers: { Authorization: `Bearer ${currentUser.token}` },
        });
        if (!response.ok) return;
        const result = await response.json();
        if (active) setRequestSent(result.is_requesting === true);
      } catch (error) {
        if (active) console.error('Order permission status check failed:', error);
      }
    };
    checkRequest();
    const timer = setInterval(checkRequest, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [currentUser?.id, currentUser?.token]);

  const handleRequest = async () => {
    setLoading(true);
    setRequestError('');
    try {
      const res = await fetch(`${API_URL}/api/staff/request-permission`, {
        method:  "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentUser?.token || ''}`,
        },
        body: JSON.stringify({}),
      });
      const result = await res.json().catch(() => ({}));
      if (res.ok) {
        setRequestSent(true);
      } else setRequestError(result.error || 'Could not send your request.');
    } catch (err) {
      console.error('Order permission request failed:', err);
      setRequestError('Could not reach the server. Please try again.');
    }
    finally { setLoading(false); }
  };

  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[75vh] p-8 text-center animate-in fade-in duration-700">
      <div className="relative mb-8">
        <div className={`w-28 h-28 rounded-[2.5rem] flex items-center justify-center border-2 transition-all duration-700 rotate-6 ${
          requestSent ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-500" : "bg-yellow-500/10 border-yellow-500/20 text-yellow-500"
        }`}>
          {requestSent ? <ShieldCheck size={48} /> : <Lock size={48} />}
        </div>
        <div className="absolute -top-1 -right-1 p-2.5 rounded-2xl bg-black border border-white/10">
          <Zap className={requestSent ? "text-emerald-500" : "text-yellow-500"} size={20} />
        </div>
      </div>
      <div className="space-y-2 mb-10">
        <h2 className="text-3xl font-black uppercase italic tracking-tighter">
          {requestSent ? "Request Sent" : "Order Access Needed"}
        </h2>
        <p className="text-zinc-500 max-w-[300px] mx-auto text-[10px] font-bold uppercase tracking-[0.2em] leading-relaxed opacity-60">
          {requestSent
            ? "Your request is pending. Resend the alert if the Director has not received it."
            : `Hey ${name?.split(" ")[0]}, ask the Director to approve your access before taking orders.`}
        </p>
      </div>
      <div className="flex flex-col gap-4 w-full max-w-[280px]">
        {!requestSent ? (
          <button
            onClick={handleRequest} disabled={loading}
            className="px-6 py-5 bg-yellow-500 text-black rounded-3xl text-[10px] font-black uppercase tracking-widest shadow-2xl active:scale-95 transition-all flex items-center justify-center gap-3"
          >
            {loading ? <RefreshCcw size={16} className="animate-spin" /> : <Bell size={16} />}
            Request access
          </button>
        ) : (
          <>
            <div role="status" className="px-6 py-5 bg-emerald-500/10 text-emerald-500 border-2 border-emerald-500/20 rounded-3xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2">
              <Clock size={14} /> Waiting for Director approval
            </div>
            <button
              onClick={handleRequest}
              disabled={loading}
              className="px-6 py-3 bg-zinc-800 text-zinc-200 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Sending alert..." : "Resend notification"}
            </button>
          </>
        )}
        {requestError && <p role="alert" className="text-xs font-semibold text-rose-400">{requestError}</p>}
      </div>
    </div>
  );
}