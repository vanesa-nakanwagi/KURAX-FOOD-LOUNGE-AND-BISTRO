import React, { useState, useEffect, useCallback } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { 
  Lock, ShieldCheck, RefreshCcw, Clock, AlertTriangle,
  Menu as MenuIcon, Zap, Bell, CreditCard 
} from "lucide-react"; 

// Component Imports
import NewOrder           from "../../waiter/components/NewOrder";
import PerformanceDashboard      from "./PerformanceDashboard";
import TargetSettings     from "./TargetSettings"; 
import Sidebar            from "./Sidebar"; 
import ShiftReportModal   from "./ShiftModal";
import LiveOrderStatus    from "./LiveOrderStatus";
import LiveTableGrid      from "./LiveTableGrid"; 
import PerformanceReports from "./PerformanceReports";
import ManagerCreditPanel from "./ManagerCreditPanel";
import OrderHistory from "./ManageTables";
import ReconciliationViewer from "../../Accountant/sections/ReconciliationViewer";
import StaffSalesPerformance from "../../components/StaffSalesPerformance";
import DepartmentHod from "../../DepartmentHod";
import AccountingAuditTrail from "../../components/AccountingAuditTrail";
import ShishaSalesReports from "../../Shisha/ShishaSalesReports";
import ComplimentaryItemsReport from "../../Accountant/ComplimentaryItemsReport";
import LiveAudit from "../../Accountant/sections/LiveAudit";
import useOrderPermission from "../../hooks/useOrderPermission";

import { useTheme } from "../../../customer/components/context/ThemeContext";
import { useData }  from "../../../customer/components/context/DataContext";
import API_URL      from "../../../config/api";
import { getValidStaffSession } from "../../utils/staffSession";

export default function ManagerLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [openMenuRequest, setOpenMenuRequest] = useState(0);
  const [selectedTableData, setSelectedTableData] = useState(null);
  const [isArchiving,      setIsArchiving]      = useState(false);
  const [voidRequests, setVoidRequests] = useState([]);
  const [voidRequestsLoading, setVoidRequestsLoading] = useState(false);
  const [voidHistory, setVoidHistory] = useState([]);
  const [voidHistoryLoading, setVoidHistoryLoading] = useState(false);
  const [voidActionError, setVoidActionError] = useState("");
  
  const { theme } = useTheme();
  const { currentUser } = useData();
  const isGranted = useOrderPermission(currentUser);
  const isDark = theme === 'dark';
  const savedUser = getValidStaffSession("MANAGER");
  const tabPaths = {
    target: "/staff/manager/dashboard",
    order: "/staff/manager/take-order",
    history: "/staff/manager/performance-hub",
    manage: "/staff/manager/manage-table",
    "live-audit": "/staff/manager/live-audit",
    tables: "/staff/manager/all-floor",
    status: "/staff/manager/order-status",
    reconciliation: "/staff/manager/payment-reconciliation",
    reports: "/staff/manager/staff-performance",
    "department-reports": "/staff/manager/department-reports",
    complimentary: "/staff/manager/complimentary-items",
    "shisha-sales": "/staff/manager/shisha-sales",
    "audit-trail": "/staff/manager/audit-trail",
  };
  const activeTab = Object.keys(tabPaths).find(tab => tabPaths[tab] === location.pathname) || "target";

  const currentStaffId   = currentUser?.id   || savedUser?.id;
  const currentStaffName = currentUser?.name || savedUser?.name || "Manager";
  const staffToken = currentUser?.token || savedUser?.token;

  const loadVoidRequests = useCallback(async () => {
    setVoidRequestsLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/orders/void-requests`, {
        headers: staffToken ? { Authorization: `Bearer ${staffToken}` } : {},
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not load void requests.");
      setVoidRequests(await response.json());
    } catch (error) {
      console.error("Manager void requests:", error);
      setVoidActionError(error.message || "Could not load void requests.");
    } finally {
      setVoidRequestsLoading(false);
    }
  }, [staffToken]);

  const loadVoidHistory = useCallback(async () => {
    setVoidHistoryLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/orders/void-requests/history`, {
        headers: staffToken ? { Authorization: `Bearer ${staffToken}` } : {},
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not load void history.");
      setVoidHistory(await response.json());
    } catch (error) {
      console.error("Manager void history:", error);
      setVoidActionError(error.message || "Could not load void history.");
    } finally {
      setVoidHistoryLoading(false);
    }
  }, [staffToken]);

  const refreshVoidAudit = useCallback(() => {
    setVoidActionError("");
    loadVoidRequests();
    loadVoidHistory();
  }, [loadVoidRequests, loadVoidHistory]);

  useEffect(() => {
    refreshVoidAudit();
    const intervalId = setInterval(refreshVoidAudit, 15000);
    return () => clearInterval(intervalId);
  }, [refreshVoidAudit]);

  const decideVoidRequest = async (id, decision) => {
    setVoidActionError("");
    try {
      const response = await fetch(`${API_URL}/api/orders/void-requests/${id}/${decision}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(staffToken ? { Authorization: `Bearer ${staffToken}` } : {}),
        },
      });
      if (!response.ok) throw new Error((await response.json()).error || `Could not ${decision} void request.`);
      await Promise.all([loadVoidRequests(), loadVoidHistory()]);
    } catch (error) {
      console.error(`Manager void ${decision}:`, error);
      setVoidActionError(error.message || `Could not ${decision} void request.`);
    }
  };

  const handleFinalizeShift = async () => {
    if (isArchiving) return;
    setIsArchiving(true);
    try {
      const res = await fetch(`${API_URL}/api/waiter/end-shift`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          waiter_id:   currentStaffId,
          waiter_name: currentStaffName,
          role:        "MANAGER",
          orderCount:  0, 
        }),
      });
      if (res.ok) {
        setIsShiftModalOpen(false);
        alert("Shift archived successfully.");
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`Failed to archive shift: ${err.error || "Unknown error"}`);
      }
    } catch (err) {
      console.error("End shift error:", err);
      alert("Network error — please try again.");
    } finally {
      setIsArchiving(false);
    }
  };

  // Main Content Switcher - FIXED: Don't pass theme prop to ManagerCreditPanel
  const renderContent = () => {
    switch (activeTab) {
      case "reconciliation": return <ReconciliationViewer userName={currentStaffName} dark={isDark} onlyReconciliation />;
      case "order": 
        if (!isGranted) return <LockedView name={currentStaffName} role={currentUser?.role} theme={theme} />;
        return (
          <NewOrder
            staffRole="MANAGER"
            preSelectedTable={selectedTableData}
            onClearSelection={() => setSelectedTableData(null)}
          />
        );
      case "status":  return <LiveOrderStatus />;
      case "live-audit": return (
        <div className="space-y-3">
          {voidActionError && (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
              <AlertTriangle size={16} className="mr-2 inline" />{voidActionError}
            </p>
          )}
          <LiveAudit
            voidRequests={voidRequests}
            voidRequestsLoading={voidRequestsLoading}
            voidHistory={voidHistory}
            voidHistoryLoading={voidHistoryLoading}
            approveVoid={(id) => decideVoidRequest(id, "approve")}
            rejectVoid={(id) => decideVoidRequest(id, "reject")}
            loadVoidRequests={loadVoidRequests}
            loadVoidHistory={loadVoidHistory}
            isDark={isDark}
          />
        </div>
      );
      case "tables":  return <LiveTableGrid />; 
      case "target":  return <TargetSettings />;
      case "history": return <PerformanceDashboard />;
      case "manage": return <OrderHistory onAddItems={(order) => {
        setSelectedTableData({
          name: order.tableName,
          items: order.tableItems || order.items || [],
        });
        navigate("/staff/manager/take-order");
      }} />;
      case "reports": return <StaffSalesPerformance role="MANAGER" />;
      case "department-reports": return <DepartmentHod department="all" embedded />;
      case "complimentary": return <ComplimentaryItemsReport />;
      case "shisha-sales": return <ShishaSalesReports dark={isDark} />;
        case "audit-trail": return <AccountingAuditTrail dark={isDark} />;
      case "credits": return <ManagerCreditPanel managerName={currentStaffName} />; // REMOVED theme prop
      default:        return isGranted
        ? <NewOrder staffRole="MANAGER" />
        : <LockedView name={currentStaffName} role={currentUser?.role} theme={theme} />;
    }
  };

  if (!savedUser) return <Navigate to="/staff/login" replace />;

  return (
    <div className={`flex h-[100dvh] w-full font-[Outfit] overflow-hidden transition-colors duration-500 ${
      isDark ? 'bg-zinc-950 text-slate-100' : 'bg-zinc-50 text-zinc-900'
    }`}>
      
      {/* 1. MOBILE HEADER BAR */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-[60] flex h-16 items-center justify-between px-4 bg-transparent sm:px-6">
        <button 
          onClick={() => {
            setIsMobileMenuOpen(true);
            setOpenMenuRequest(request => request + 1);
          }}
          className="p-2.5 bg-yellow-500 text-black rounded-xl shadow-lg active:scale-90 transition-all"
        >
          <MenuIcon size={20} strokeWidth={3} />
        </button>
        <div className={`flex items-center gap-2 rounded-full border px-3 py-2 backdrop-blur-md ${
          isGranted
            ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-500'
            : 'bg-rose-500/10 border-rose-500/20 text-rose-500'
        }`}>
          <div className={`h-1.5 w-1.5 rounded-full ${isGranted ? 'bg-emerald-500 animate-ping' : 'bg-rose-500'}`} />
          <span className="text-[9px] font-black uppercase tracking-widest leading-none">
            {isGranted ? 'Online' : 'Restricted'}
          </span>
        </div>
      </div>

      {/* 2. SIDEBAR DRAWER (Mobile Overlay) */}
      <div 
        className={`fixed inset-0 bg-black/80 backdrop-blur-sm z-[65] lg:hidden transition-opacity duration-500 ${
          isMobileMenuOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
        onClick={() => setIsMobileMenuOpen(false)}
      />

      {/* 3. ASIDE (Sidebar Container) */}
      <aside className={`fixed inset-y-0 left-0 z-[70] w-72 max-w-[85vw] transform lg:relative lg:h-full lg:max-w-none lg:shrink-0 lg:translate-x-0 transition-all duration-500 ease-in-out border-r ${
        isMobileMenuOpen ? "translate-x-0" : "-translate-x-full"
      } ${isDark ? 'bg-zinc-950 border-white/5' : 'bg-white border-black/5'}`}>
        <Sidebar
          onNavigate={() => setIsMobileMenuOpen(false)}
          voidCount={voidRequests.length}
          openMenuRequest={openMenuRequest}
        />
      </aside>

      {/* 4. MAIN CONTENT AREA */}
      <main className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto transition-all duration-500 ${
        isDark ? 'bg-[#0c0c0c]' : 'bg-zinc-50'
      }`}>
        
        {/* AUTHORIZATION BADGE */}
        <div className="absolute right-6 top-6 z-50 hidden lg:block">
           <div className={`flex items-center gap-2 rounded-full border-2 px-3 py-2 backdrop-blur-md shadow-xl transition-all lg:px-4 ${
             isGranted 
             ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-500' 
             : 'bg-rose-500/10 border-rose-500/20 text-rose-500 animate-pulse'
           }`}>
             <div className={`w-1.5 h-1.5 rounded-full ${isGranted ? 'bg-emerald-500 animate-ping' : 'bg-rose-500'}`} />
             <span className="text-[9px] font-black uppercase tracking-widest leading-none">
               {isGranted ? 'Online' : 'Restricted'}
             </span>
           </div>
        </div>

        {/* Dynamic Content Wrapper */}
        <div className={`flex min-h-0 min-w-0 w-full max-w-full flex-1 flex-col overflow-x-hidden ${
          activeTab === "order"
            ? ""
            : "px-3 pb-6 pt-16 sm:px-4 sm:pb-8 sm:pt-20 lg:pb-10 lg:pt-10"
        }`}>
          {renderContent()}
          <Outlet />
        </div>
      </main>

      {/* Shift Archive Modal */}
      <ShiftReportModal
        isOpen={isShiftModalOpen}
        onClose={() => setIsShiftModalOpen(false)}
        onConfirm={handleFinalizeShift}
        isArchiving={isArchiving}
        staffId={currentStaffId}
        managerName={currentStaffName}
        theme={theme}
      />
    </div>
  );
}

/**
 * LockedView: Shown when a manager isn't granted 'taking orders' permission.
 */
function LockedView({ name, role, theme }) {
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
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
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
          requestSent ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-500' : 'bg-yellow-500/10 border-yellow-500/20 text-yellow-500'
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
            : `Hey ${name?.split(' ')[0]}, ask the Director to approve your access before taking orders.`}
        </p>
      </div>

      <div className="flex flex-col gap-4 w-full max-w-[280px]">
        {!requestSent ? (
          <button 
            onClick={handleRequest}
            disabled={loading}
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