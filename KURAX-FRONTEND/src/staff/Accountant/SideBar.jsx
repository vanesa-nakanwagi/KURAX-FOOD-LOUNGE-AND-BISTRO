import React, { useState, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Receipt, Calculator, CheckCircle2, FileText, X, LogOut,
  RotateCcw, BookOpen, Sparkles, Menu, CircleDollarSign, Settings,
  BarChart3, Boxes, Flame,
} from "lucide-react";
import logo from "../../customer/assets/images/logo.jpeg";
import { useTheme } from "../../customer/components/context/ThemeContext";
import { useData } from "../../customer/components/context/DataContext";
import LogoutConfirmDialog from "../components/LogoutConfirmDialog";
import { getAccountantSectionUrl } from "./accountantNavigation";

const DESKTOP_MENU_ITEMS = [
  { key: "DASHBOARD",         label: "Dashboard",           icon: Receipt },
  { key: "PHYSICAL_COUNT",    label: "Physical Finances",  icon: Calculator },
  { key: "LIVE_AUDIT",        label: "Live Audit",         icon: CheckCircle2 },
  { key: "CREDITS",           label: "Credits",            icon: BookOpen },
  { key: "DEPARTMENT_REPORTS", label: "Department Reports", icon: CircleDollarSign },
  { key: "SHISHA_SALES",      label: "Shisha Sales",       icon: Flame },
  { key: "MENU_PROFITABILITY", label: "Menu Profitability", icon: BarChart3 },
  { key: "REPORTS",           label: "Accounting",         icon: FileText },
  { key: "INVENTORY",         label: "Inventory Management", icon: Boxes },
  { key: "STAFF_PERFORMANCE", label: "Staff Sales Performance", icon: BarChart3 },
  { key: "SYSTEM_CONFIGURATION", label: "System Configuration", icon: Settings },
  { key: "END_OF_SHIFT",      label: "End of Shift",       icon: RotateCcw },
];

// Bottom navigation items for mobile (only Live Audit and Credits)
const BOTTOM_NAV_ITEMS = [
  { key: "LIVE_AUDIT", label: "Audit", icon: CheckCircle2 },
  { key: "CREDITS",    label: "Credits", icon: BookOpen },
];

// Drawer menu items – includes Reports (all except bottom nav items)
const DRAWER_MENU_ITEMS = DESKTOP_MENU_ITEMS.filter(
  item => !BOTTOM_NAV_ITEMS.some(nav => nav.key === item.key)
);

export default function SideBar({ 
  activeSection, 
  isOpen, 
  setIsOpen, 
  isDark = false,
  voidCount = 0,
  creditCount = 0,
  historicalMode = false,
}) {
  const { theme } = useTheme();
  const { currentUser, setCurrentUser } = useData();
  const location = useLocation();
  const navigate = useNavigate();
  const [isMobile, setIsMobile] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);

  const dark = isDark || theme === "dark";
  const visibleMenuItems = historicalMode
    ? DESKTOP_MENU_ITEMS.filter(item => ["DASHBOARD", "INVENTORY", "REPORTS", "STAFF_PERFORMANCE", "DEPARTMENT_REPORTS", "SHISHA_SALES", "MENU_PROFITABILITY", "SYSTEM_CONFIGURATION"].includes(item.key))
    : DESKTOP_MENU_ITEMS;
  const visibleDrawerItems = visibleMenuItems.filter(item => !BOTTOM_NAV_ITEMS.some(nav => nav.key === item.key));
  const visibleBottomItems = historicalMode
    ? [{ key: "DASHBOARD", label: "History", icon: Receipt }, { key: "REPORTS", label: "Accounting", icon: FileText }]
    : BOTTOM_NAV_ITEMS;
  const fullName = currentUser?.name || "Accountant";
  const firstName = fullName.split(" ")[0];

  useEffect(() => {
    const checkScreenSize = () => setIsMobile(window.innerWidth < 768);
    checkScreenSize();
    window.addEventListener("resize", checkScreenSize);
    return () => window.removeEventListener("resize", checkScreenSize);
  }, []);

  const handleLogout = () => {
    setShowLogoutDialog(true);
  };

  const confirmLogout = () => {
    setShowLogoutDialog(false);
    localStorage.removeItem('user');
    localStorage.removeItem('kurax_user');
    setCurrentUser(null);
    window.dispatchEvent(new Event('kurax:staff-session-changed'));
    navigate('/staff/login', { replace: true });
  };

  const handleNavigation = (key) => {
    if (historicalMode && !["DASHBOARD", "INVENTORY", "REPORTS", "STAFF_PERFORMANCE", "DEPARTMENT_REPORTS", "SHISHA_SALES", "MENU_PROFITABILITY", "SYSTEM_CONFIGURATION"].includes(key)) return;
    const destination = getAccountantSectionUrl(key);
    if (location.pathname !== destination) navigate(destination);
    setIsOpen(false);
  };

  const NavButton = ({ item, showLabel = true, onClick, isActive, badge }) => {
    const Icon = item.icon;
    return (
      <button
        onClick={onClick}
        className={`
          w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold transition-all
          ${showLabel ? "justify-start" : "justify-center"}
          ${isActive
            ? "bg-yellow-500 text-black shadow-sm shadow-yellow-500/20"
            : dark
              ? "text-zinc-500 hover:bg-white/5 hover:text-white"
              : "text-gray-600 hover:bg-gray-100"
          }
        `}
      >
        <Icon size={18} className={isActive ? "text-black" : "text-yellow-500"} />
        {showLabel && <span className="truncate">{item.label}</span>}
        {badge !== null && badge > 0 && (
          <span className={`ml-auto px-1.5 py-0.5 rounded-full text-[8px] font-black shrink-0
            ${isActive ? "bg-black text-yellow-500" : "bg-yellow-500 text-black"}`}>
            {badge > 9 ? "9+" : badge}
          </span>
        )}
      </button>
    );
  };

  // ========== MOBILE VIEW ==========
  if (isMobile) {
    return (
      <>
        <LogoutConfirmDialog open={showLogoutDialog} onConfirm={confirmLogout} onCancel={() => setShowLogoutDialog(false)} />
        {/* Floating menu button */}
        <button
          onClick={() => setIsOpen(!isOpen)}
          className={`fixed top-4 right-4 z-50 p-2 rounded-xl transition-all ${
            dark
              ? "bg-zinc-900/90 backdrop-blur-md border border-white/10 text-white"
              : "bg-white/90 backdrop-blur-md border border-gray-200 text-gray-700 shadow-sm"
          }`}
        >
          {isOpen ? <X size={20} /> : <Menu size={20} />}
        </button>

        {/* Mobile Drawer */}
        <div className={`fixed inset-0 z-40 transition-all duration-300 ${isOpen ? "visible" : "invisible"}`}>
          <div
            className={`absolute inset-0 transition-opacity duration-300 ${isOpen ? "opacity-100 bg-black/70 backdrop-blur-sm" : "opacity-0"}`}
            onClick={() => setIsOpen(false)}
          />
          <div
            className={`absolute right-0 top-0 h-dvh w-72 min-h-0 transition-transform duration-300 flex flex-col shadow-2xl
              ${isOpen ? "translate-x-0" : "translate-x-full"}
              ${dark ? "bg-zinc-950 border-l border-white/5" : "bg-white border-l border-gray-200"}`}
          >
            <div className={`flex items-center gap-3 p-5 border-b ${dark ? "border-white/5" : "border-gray-200"}`}>
              <img src={logo} alt="Kurax" className="w-10 h-10 rounded-xl object-cover border border-yellow-500/30" />
              <div>
                <p className={`text-[11px] font-black uppercase tracking-tighter leading-none
                  ${dark ? "text-white" : "text-gray-900"}`}>KURAX FOOD LOUNGE</p>
                <p className={`text-[8px] font-bold uppercase tracking-widest mt-0.5
                  ${dark ? "text-yellow-500" : "text-yellow-600"}`}>ACCOUNTANT PANEL</p>
              </div>
            </div>

            <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 space-y-1">
              {visibleDrawerItems.map((item) => {
                let badge = null;
                if (item.key === "LIVE_AUDIT") badge = voidCount;
                if (item.key === "CREDITS") badge = creditCount;
                return (
                  <NavButton
                    key={item.key}
                    item={item}
                    showLabel={true}
                    isActive={activeSection === item.key}
                    onClick={() => { handleNavigation(item.key); setIsOpen(false); }}
                    badge={badge}
                  />
                );
              })}
            </nav>

            <div className={`shrink-0 p-4 border-t ${dark ? "border-white/5" : "border-gray-200"}`}>
              <button
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-xl text-sm font-bold text-gray-500 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-white/5"
              >
                <LogOut size={18} /> Logout
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Navigation Bar */}
        <div
          className={`fixed bottom-0 left-0 right-0 z-30 flex justify-around items-center px-3 py-2 border-t backdrop-blur-lg
            ${dark ? "bg-zinc-950/95 border-white/10" : "bg-white/95 border-gray-200 shadow-lg"}`}
          style={{ paddingBottom: "env(safe-area-inset-bottom, 6px)" }}
        >
          {visibleBottomItems.map((item) => {
            const isActive = activeSection === item.key;
            const Icon = item.icon;
            let badge = null;
            if (item.key === "LIVE_AUDIT") badge = voidCount;
            if (item.key === "CREDITS") badge = creditCount;
            return (
              <button
                key={item.key}
                onClick={() => handleNavigation(item.key)}
                className={`relative flex-1 flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-all
                  ${isActive
                    ? "bg-yellow-500 text-black"
                    : dark
                      ? "text-zinc-500 hover:text-white"
                      : "text-gray-600 hover:text-gray-900"
                  }`}
              >
                <Icon size={20} className={isActive ? "text-black" : "text-yellow-500"} />
                <span className="text-[8px] font-black uppercase tracking-wide">{item.label}</span>
                {badge > 0 && (
                  <span className={`absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full text-[8px] font-black flex items-center justify-center
                    ${isActive ? "bg-black text-yellow-500" : "bg-yellow-500 text-black"}`}>
                    {badge > 9 ? "9+" : badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="pb-20" />
      </>
    );
  }

  // ========== DESKTOP VIEW ==========
  return (
    <>
      <LogoutConfirmDialog open={showLogoutDialog} onConfirm={confirmLogout} onCancel={() => setShowLogoutDialog(false)} />
      <div
        className={`w-64 h-dvh min-h-0 flex flex-col border-r transition-colors duration-300
          ${dark ? "bg-zinc-950 border-white/5" : "bg-white border-gray-200"}`}
      >
      <div className={`flex items-center gap-3 p-5 border-b ${dark ? "border-white/5" : "border-gray-200"}`}>
        <img src={logo} alt="Kurax" className="w-10 h-10 rounded-xl object-cover border border-yellow-500/30 shrink-0" />
        <div className="min-w-0">
          <p className={`text-[11px] font-black uppercase tracking-tighter leading-none truncate
            ${dark ? "text-white" : "text-gray-900"}`}>
            KURAX FOOD LOUNGE
          </p>
          <p className={`text-[8px] font-bold uppercase tracking-widest mt-0.5
            ${dark ? "text-yellow-500" : "text-yellow-600"}`}>
            ACCOUNTANT PANEL
          </p>
        </div>
      </div>

      <nav className="flex-1 min-h-0 px-3 py-4 space-y-1 overflow-y-auto overscroll-contain">
        {visibleMenuItems.map((item) => {
          let badge = null;
          if (item.key === "LIVE_AUDIT") badge = voidCount;
          if (item.key === "CREDITS") badge = creditCount;
          return (
            <NavButton
              key={item.key}
              item={item}
              showLabel={true}
              isActive={activeSection === item.key}
              onClick={() => handleNavigation(item.key)}
              badge={badge}
            />
          );
        })}
      </nav>

      <div className={`shrink-0 px-3 pb-5 pt-3 border-t ${dark ? "border-white/5" : "border-gray-200"}`}>
        <button
          onClick={handleLogout}
          className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold transition-all text-gray-500 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-white/5"
        >
          <LogOut size={18} />
          Logout
        </button>
      </div>
    </div>
    </>
  );
}