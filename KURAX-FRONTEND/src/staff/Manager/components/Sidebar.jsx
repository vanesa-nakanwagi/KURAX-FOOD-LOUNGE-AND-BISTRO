import React, { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  ClipboardList,
  LayoutDashboard,
  BarChart3,
  LogOut,
  Clock,
  ChevronLeft,
  ChevronRight,
  Menu,
  X,
  History,
  Table,
  WalletCards,
  CircleDollarSign,
  Flame,
  Gift,
  CheckCircle2,
} from "lucide-react";
import logo from "../../../customer/assets/images/logo.jpeg";
import { useData } from "../../../customer/components/context/DataContext";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import LogoutConfirmDialog from "../../components/LogoutConfirmDialog";

const NAV_ITEMS = [
  { id: "target", label: "Dashboard", path: "/staff/manager/dashboard", short: "Home", icon: LayoutDashboard },
  { id: "order", label: "Take Order", path: "/staff/manager/take-order", short: "Order", icon: ClipboardList },
  { id: "history", label: "Performance Hub", path: "/staff/manager/performance-hub", short: "Performance", icon: History },
  { id: "manage", label: "Manage Table", path: "/staff/manager/manage-table", short: "Table", icon: Table },
  { id: "live-audit", label: "Live Audit", path: "/staff/manager/live-audit", short: "Audit", icon: CheckCircle2 },
  { id: "tables", label: "All Floor", path: "/staff/manager/all-floor", short: "Floor", icon: LayoutDashboard },
  { id: "status", label: "Order Status", path: "/staff/manager/order-status", short: "Status", icon: Clock },
  { id: "reconciliation", label: "Payment Reconciliation", path: "/staff/manager/payment-reconciliation", short: "Reconcile", icon: WalletCards },
  { id: "reports", label: "Staff Performance", path: "/staff/manager/staff-performance", short: "Reports", icon: BarChart3 },
  { id: "department-reports", label: "Department Reports", path: "/staff/manager/department-reports", short: "Dept. Sales", icon: CircleDollarSign },
  { id: "complimentary", label: "Complimentary Items", path: "/staff/manager/complimentary-items", short: "Complimentary", icon: Gift },
  { id: "shisha-sales", label: "Shisha Sales", path: "/staff/manager/shisha-sales", short: "Shisha", icon: Flame },
  { id: "audit-trail", label: "Audit Trail", path: "/staff/manager/audit-trail", short: "Audit", icon: ClipboardList },
];

export default function ManagerSidebar({ debtorCount = 0, voidCount = 0, openMenuRequest = 0, onNavigate }) {
  const { theme } = useTheme();
  const { currentUser, setCurrentUser } = useData();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);

  useEffect(() => {
    if (openMenuRequest > 0) setMobileOpen(true);
  }, [openMenuRequest]);

  const isDark = theme === "dark";
  const fullName = currentUser?.name || "Manager";
  const firstName = fullName.split(" ")[0];

  const handleLogout = () => {
    setShowLogoutDialog(true);
  };

  const confirmLogout = () => {
    setShowLogoutDialog(false);
    localStorage.removeItem("kurax_user");
    localStorage.removeItem("user");
    setCurrentUser(null);
    navigate("/staff/login", { replace: true });
  };

  const NavBtn = ({ item, showLabel = true }) => {
    const Icon = item.icon;
    const badgeCount = item.id === "tables"
      ? debtorCount
      : item.id === "live-audit"
        ? voidCount
        : 0;
    const hasBadge = badgeCount > 0;

    return (
      <NavLink
        to={item.path}
        end
        onClick={() => {
          setMobileOpen(false);
          onNavigate?.();
        }}
        className={({ isActive }) => `
          w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold transition-all
          ${showLabel ? "justify-start" : "justify-center"}
          ${
            isActive
              ? "bg-yellow-500 text-black shadow-sm shadow-yellow-500/20"
              : isDark
              ? "text-zinc-500 hover:bg-white/5 hover:text-white"
              : "text-gray-600 hover:bg-gray-100"
          }
        `}
      >
        {({ isActive }) => (
          <>
            <Icon size={18} className={isActive ? "text-black" : "text-yellow-500"} />
            {showLabel && <span className="truncate">{item.label}</span>}
            {hasBadge && (
              <span
                className={`ml-auto px-1.5 py-0.5 rounded-full text-[8px] font-black shrink-0
                  ${isActive ? "bg-black text-yellow-500" : "bg-rose-500 text-white"}`}
              >
                {badgeCount}
              </span>
            )}
          </>
        )}
      </NavLink>
    );
  };

  const DesktopSidebar = () => (
    <div
      className={`hidden md:flex flex-col h-full min-h-0 w-full transition-all duration-300
        ${isDark ? "bg-zinc-950" : "bg-white border-r border-gray-200"}`}
    >
      {/* Logo area – now matches Director exactly */}
      <div
        className={`flex items-center border-b px-4 py-4 gap-3 min-h-[72px]
          ${isDark ? "border-white/5" : "border-gray-200"}`}
      >
        <img
          src={logo}
          alt="Kurax"
          className="w-10 h-10 rounded-xl object-cover border border-yellow-500/30 shrink-0"
        />
        {!collapsed && (
          <div className="min-w-0">
            <p
              className={`text-[11px] font-black uppercase tracking-tighter leading-none truncate
                ${isDark ? "text-white" : "text-gray-900"}`}
            >
              KURAX FOOD LOUNGE
            </p>
            <p
              className={`text-[8px] font-bold uppercase tracking-widest mt-0.5
                ${isDark ? "text-yellow-500" : "text-yellow-600"}`}
            >
              MANAGEMENT PANEL
            </p>
          </div>
        )}
        <button
          onClick={() => setCollapsed((p) => !p)}
          className={`ml-auto p-1.5 rounded-xl transition-all shrink-0
            ${isDark ? "hover:bg-white/5 text-zinc-500" : "hover:bg-gray-100 text-gray-400"}`}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
      </div>

      

      {/* Navigation */}
      <nav className="flex-1 min-h-0 px-3 py-4 space-y-1 overflow-y-auto overscroll-contain">
        {NAV_ITEMS.map((item) => (
          <NavBtn key={item.id} item={item} showLabel={!collapsed} />
        ))}
      </nav>

      {/* Logout */}
      <div className={`shrink-0 px-3 pb-5 pt-3 border-t ${isDark ? "border-white/5" : "border-gray-200"}`}>
        <button
          onClick={handleLogout}
          className={`
            w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold transition-all
            ${collapsed ? "justify-center" : ""}
            text-gray-500 hover:text-red-600 hover:bg-gray-100
          `}
        >
          <LogOut size={18} />
          {!collapsed && "Logout"}
        </button>
      </div>
    </div>
  );

  const MobileNav = () => (
    <>
      {/* Overlay & Slide-out sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside
            className={`relative z-10 w-72 h-dvh min-h-0 flex flex-col shadow-2xl
              ${isDark ? "bg-zinc-950" : "bg-white border-r border-gray-200"}`}
          >
            <div
              className={`flex items-center justify-between px-5 py-4 border-b
                ${isDark ? "border-white/5" : "border-gray-200"}`}
            >
              <div className="flex items-center gap-3">
                <img
                  src={logo}
                  alt="Kurax"
                  className="w-10 h-10 rounded-xl object-cover border border-yellow-500/30"
                />
                <div>
                  <p className="text-[11px] font-black uppercase tracking-tighter leading-none text-gray-900 dark:text-white">
                    KURAX FOOD LOUNGE
                  </p>
                  <p className="text-[8px] font-bold uppercase tracking-widest mt-0.5 text-yellow-600 dark:text-yellow-500">
                    MANAGEMENT PANEL
                  </p>
                </div>
              </div>
              <button
                onClick={() => setMobileOpen(false)}
                className="p-2 rounded-xl text-gray-400 hover:bg-gray-100 dark:text-zinc-500 dark:hover:bg-white/5"
              >
                <X size={16} />
              </button>
            </div>

            {/* Mobile user pill */}
            <div
              className={`mx-4 mt-5 mb-2 px-4 py-3 rounded-xl border flex items-center gap-3
                ${isDark ? "bg-zinc-900 border-white/5" : "bg-gray-50 border-gray-200"}`}
            >
              <div className="w-9 h-9 rounded-lg bg-yellow-500 flex items-center justify-center font-black text-black text-base shrink-0">
                {fullName[0]}
              </div>
              <div>
                <p className="text-sm font-black uppercase leading-none text-gray-900 dark:text-white">
                  {fullName}
                </p>
                <div className="flex items-center gap-1.5 mt-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                  <p className="text-[9px] font-bold text-gray-500 uppercase tracking-widest">
                    Active
                  </p>
                </div>
              </div>
            </div>

            <nav className="flex-1 min-h-0 px-4 py-3 space-y-1 overflow-y-auto overscroll-contain">
              {NAV_ITEMS.map((item) => (
                <NavBtn key={item.id} item={item} showLabel={true} />
              ))}
            </nav>

            <div className={`shrink-0 px-4 pb-6 pt-3 border-t ${isDark ? "border-white/5" : "border-gray-200"}`}>
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold text-gray-500 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-white/5"
              >
                <LogOut size={18} /> Logout
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Bottom tab bar (mobile) – unchanged but uses consistent icon/color */}
      <nav
        className={`fixed bottom-0 inset-x-0 z-40 border-t flex items-center justify-around px-1 py-1 md:hidden
          ${isDark ? "bg-zinc-950/95 backdrop-blur-xl border-white/5" : "bg-white/95 backdrop-blur-xl border-gray-200"}`}
        style={{ paddingBottom: "env(safe-area-inset-bottom, 6px)" }}
      >
        {NAV_ITEMS.slice(0, 5).map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.id}
              to={item.path}
              end
              onClick={() => {
                setMobileOpen(false);
                onNavigate?.();
              }}
              className={({ isActive }) => `flex flex-col items-center gap-0.5 px-2 py-2 rounded-xl flex-1 transition-all
                ${isActive ? "text-yellow-500" : isDark ? "text-zinc-600" : "text-gray-400"}`}
            >
              {({ isActive }) => (
                <>
                  <Icon size={20} className={isActive ? "scale-110" : ""} />
                  <span className="text-[8px] font-black uppercase tracking-wide">{item.short}</span>
                </>
              )}
            </NavLink>
          );
        })}
        <button
          onClick={() => setMobileOpen(true)}
          className={`flex flex-col items-center gap-0.5 px-2 py-2 rounded-xl flex-1
            ${isDark ? "text-zinc-600" : "text-gray-400"}`}
        >
          <Menu size={20} />
          <span className="text-[8px] font-black uppercase tracking-wide">More</span>
        </button>
      </nav>
    </>
  );

  return (
    <>
      <LogoutConfirmDialog
        open={showLogoutDialog}
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutDialog(false)}
      />
      <DesktopSidebar />
      <MobileNav />
    </>
  );
}