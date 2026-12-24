import { Routes, Route, Navigate, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import ScrollToHash from "./customer/components/home/ScrollToHash";
import { lazy, Suspense, useState, useEffect, useRef } from "react";
import { useData } from "./customer/components/context/DataContext";
import SEO from "./customer/components/common/SEO.jsx";
import { getValidStaffSession } from "./staff/utils/staffSession";
import { CASHIER_SESSION_KEY, readCashierSession } from "./staff/cashier/cashierApi";
// Public Pages
const HomePage = lazy(() => import("./customer/pages/HomePage.jsx"));
const MenusPage = lazy(() => import("./customer/pages/menuPage.jsx"));
const OffersPage = lazy(() => import("./customer/pages/offersPage.jsx"));
const DiscountsPage = lazy(() => import("./customer/pages/offersPage.jsx").then(module => ({ default: module.DiscountsPage })));
const CombosPage = lazy(() => import("./customer/pages/combosPage.jsx"));
const EventsPage = lazy(() => import("./customer/pages/eventsPage.jsx"));
const ReservationsPage = lazy(() => import("./customer/components/reservations/Reservations.jsx"));

// Staff & Admin Routes
const WaiterRoutes = lazy(() => import("./staff/routes/WaiterRoutes"));
const ContentCreatorRoutes = lazy(() => import("./staff/routes/ContentCreatorRoutes.jsx"));
const KitchenRoutes = lazy(() => import("./staff/routes/KitchenRoutes"));
const CashierRoutes = lazy(() => import("./staff/routes/CashierRoutes.jsx"));
const DirectorRoutes = lazy(() => import("./staff/routes/DirectorRoutes.jsx"));
const AccountantRoutes = lazy(() => import("./staff/routes/AccountantRoutes.jsx"));
const ManagerRoutes = lazy(() => import("./staff/routes/ManagerRoutes.jsx"));
const BarmanRoutes = lazy(() => import("./staff/routes/BarmanRoutes"));
const BaristaRoutes = lazy(() => import("./staff/routes/BaristaRoutes"));
const ShishaDepartment = lazy(() => import("./staff/Shisha/ShishaDepartment.jsx"));
const SupervisorRoutes = lazy(() => import("./staff/routes/SupervisorRoutes"));
const StaffRoutes = lazy(() => import("./staff/routes/StaffLoginRoutes"));
const StaffNotificationControl = lazy(() => import('./staff/components/StaffNotificationControl.jsx'));

function LegacyWaiterRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={{ pathname: "/waiter/take-order", search: location.search, hash: location.hash }}
      state={location.state}
      replace
    />
  );
}

function InternalStaffNotifications() {
  const { pathname } = useLocation();
  const isShisha = pathname.startsWith('/shisha');
  const isStaffRoute = /^\/(waiter|director|cashier|staff\/(waiter|manager)|supervisor|accountant|kitchen|barman|barista|shisha)(\/|$)/.test(pathname);
  return isStaffRoute ? (
    <Suspense fallback={null}>
      <StaffNotificationControl key={isShisha ? 'shisha' : 'restaurant'} isShisha={isShisha} />
    </Suspense>
  ) : null;
}

function GlobalBusinessDateNotice() {
  const { pathname } = useLocation();
  const { businessDate, businessDateMode } = useData();
  const isShisha = pathname.startsWith("/shisha");
  const isStaffRoute = /^\/(waiter|director|cashier|staff\/(waiter|manager)|supervisor|accountant|kitchen|barman|barista|content-creator)(\/|$)/.test(pathname);
  if (!isStaffRoute || isShisha || businessDateMode !== "HISTORICAL") return null;

  return (
    <div role="status" className="sticky top-0 z-[70] border-b border-amber-300 bg-amber-100 px-3 py-2 text-center text-xs font-bold text-amber-950">
      HISTORICAL BUSINESS DATE: {businessDate}. New business records use this date; actual posting times remain unchanged.
    </div>
  );
}

function getSessionExpiry(storageKey) {
  const storedSession = localStorage.getItem(storageKey);
  if (!storedSession) return null;

  try {
    const { token } = JSON.parse(storedSession);
    const payload = token?.split('.')[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(window.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    const expiresAt = Number(claims.exp) * 1000;
    return Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null;
  } catch {
    return null;
  }
}

function SessionExpiryHandler() {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let timer;

    function checkSessionExpiry() {
      window.clearTimeout(timer);
      let nextExpiry = Infinity;
      let staffSessionExpired = false;
      let sessionExpired = false;

      for (const storageKey of ['kurax_user', 'kurax_cashier_session', 'kurax_shisha_session']) {
        const expiresAt = getSessionExpiry(storageKey);
        if (expiresAt === null) continue;

        if (expiresAt <= Date.now()) {
          sessionExpired = true;
          localStorage.removeItem(storageKey);
          if (storageKey === 'kurax_user') {
            staffSessionExpired = true;
          } else if (storageKey === 'kurax_cashier_session' && /^\/cashier(?:\/|$)/.test(pathname)) {
            staffSessionExpired = true;
          }
        } else {
          nextExpiry = Math.min(nextExpiry, expiresAt);
        }
      }

      const onStaffRoute = pathname === '/waiter' || pathname.startsWith('/waiter/')
        || (pathname.startsWith('/staff/') && !/^\/staff\/login(?:\/|$)/.test(pathname))
        || /^\/(director|cashier|supervisor|accountant|kitchen|barman|barista|content-creator)(\/|$)/.test(pathname);
      if (staffSessionExpired && onStaffRoute) {
        navigate('/staff/login', { replace: true });
      }

      if (nextExpiry !== Infinity) {
        timer = window.setTimeout(checkSessionExpiry, Math.max(0, nextExpiry - Date.now()));
      }
      if (sessionExpired) {
        window.setTimeout(() => window.dispatchEvent(new Event('kurax:staff-session-changed')), 0);
      }
    }

    function handleStorageChange() {
      window.dispatchEvent(new Event('kurax:staff-session-changed'));
      checkSessionExpiry();
    }

    checkSessionExpiry();
    window.addEventListener('kurax:staff-session-changed', checkSessionExpiry);
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('focus', checkSessionExpiry);
    document.addEventListener('visibilitychange', checkSessionExpiry);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('kurax:staff-session-changed', checkSessionExpiry);
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('focus', checkSessionExpiry);
      document.removeEventListener('visibilitychange', checkSessionExpiry);
    };
  }, [navigate, pathname]);

  return null;
}

function StaffPanelExitPrompt() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const { setCurrentUser } = useData();
  const previousLocationRef = useRef(location);

  useEffect(() => {
    const previousLocation = previousLocationRef.current;
    previousLocationRef.current = location;

    const panelPaths = ['/waiter', '/supervisor', '/staff/manager', '/kitchen', '/barman', '/barista', '/cashier', '/accountant', '/director', '/shisha'];
    const wasInCashierPanel = previousLocation.pathname === '/cashier' || previousLocation.pathname.startsWith('/cashier/');
    const wasInShishaPanel = previousLocation.pathname === '/shisha' || previousLocation.pathname.startsWith('/shisha/');
    const wasInPanel = panelPaths.some(path =>
      previousLocation.pathname === path || previousLocation.pathname.startsWith(`${path}/`)
    );
    const isInPanel = panelPaths.some(path =>
      location.pathname === path || location.pathname.startsWith(`${path}/`)
    );
    const staffSession = getValidStaffSession();
    const shishaSession = getValidStaffSession(undefined, 'kurax_shisha_session');
    const shishaStaffRoles = ['SHISHA_HOD', 'SHISHA_WAITER', 'SHISHA_CHEF'];
    const validShishaStaffSession = shishaStaffRoles.includes(String(shishaSession?.role || '').toUpperCase())
      ? shishaSession
      : null;
    const validSession = wasInCashierPanel
      ? getValidStaffSession('CASHIER') || getValidStaffSession('CASHIER', CASHIER_SESSION_KEY)
      : wasInShishaPanel
        ? getValidStaffSession(undefined, 'kurax_shisha_session') || validShishaStaffSession
        : staffSession;
    if (navigationType !== 'POP' || !wasInPanel || isInPanel || !validSession) return;

    const shouldLogout = window.confirm('Are you sure you want to log out? Press OK to log out, or Cancel to stay in the panel.');
    if (!shouldLogout) {
      navigate(previousLocation);
      return;
    }

    localStorage.removeItem('user');
    if (wasInShishaPanel) {
      localStorage.removeItem('kurax_shisha_session');
      localStorage.removeItem('kurax_user');
    } else if (wasInCashierPanel) {
      const cashierSession = readCashierSession();
      localStorage.removeItem(CASHIER_SESSION_KEY);
      try {
        const staffSession = JSON.parse(localStorage.getItem('kurax_user') || 'null');
        if (
          staffSession?.role?.toUpperCase() === 'CASHIER' &&
          (!cashierSession?.id || String(staffSession.id) === String(cashierSession.id))
        ) {
          localStorage.removeItem('kurax_user');
        }
      } catch (error) {
        console.error('Unable to clear cashier session:', error);
      }
    } else {
      localStorage.removeItem('kurax_user');
    }
    setCurrentUser(null);
    window.dispatchEvent(new Event('kurax:staff-session-changed'));
    navigate(wasInShishaPanel ? '/shisha' : '/staff/login', { replace: true });
  }, [location, navigationType, navigate, setCurrentUser]);

  return null;
}

//  PWA Install Prompt Component
function PWAInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    // Check if app is already installed (standalone mode on mobile)
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches;
    if (isStandalone) {
      setIsInstalled(true);
      return;
    }

    // Listen for beforeinstallprompt event
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setShowPrompt(true);
      console.log('✅ PWA installation prompt ready');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    // Check if app was installed
    window.addEventListener('appinstalled', () => {
      setIsInstalled(true);
      setShowPrompt(false);
      setDeferredPrompt(null);
      console.log('✅ Kurax app installed successfully!');
    });

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    
    console.log(`User ${outcome} the installation`);
    setDeferredPrompt(null);
    setShowPrompt(false);
  };

  const handleDismiss = () => {
    setShowPrompt(false);
    // Don't show again for 7 days
    localStorage.setItem('pwa_prompt_dismissed', Date.now().toString());
  };

  // Don't show if:
  // - Already installed as app
  // - User dismissed in last 7 days
  // - On desktop (optional)
  const dismissedTime = localStorage.getItem('pwa_prompt_dismissed');
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const shouldNotShow = isInstalled || (dismissedTime && (Date.now() - parseInt(dismissedTime) < sevenDaysMs));

  if (!showPrompt || shouldNotShow) return null;

  return (
    <div className="fixed bottom-4 left-4 right-4 md:left-auto md:right-4 md:max-w-sm z-[1000] animate-in slide-in-from-bottom-5 duration-300">
      <div className="bg-gradient-to-r from-yellow-500 to-yellow-600 rounded-2xl p-4 shadow-2xl border border-white/20">
        <div className="flex items-start gap-3">
          <div className="p-2 bg-black/20 rounded-xl">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="black" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </div>
          <div className="flex-1">
            <p className="text-black font-black text-sm uppercase tracking-tighter">Install Kurax App</p>
            <p className="text-black/70 text-[10px] mt-0.5">Install on your home screen for quick access</p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleInstall}
              className="px-4 py-2 bg-black text-yellow-500 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-black/80 transition-all"
            >
              Install
            </button>
            <button
              onClick={handleDismiss}
              className="p-2 bg-black/20 rounded-xl text-black/60 hover:text-black transition-all"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

//  Register Service Worker
function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then(registration => {
          console.log(' Service Worker registered:', registration.scope);
        })
        .catch(error => {
          console.error(' Service Worker registration failed:', error);
        });
    });
  }
}

export default function App() {
  // Register service worker on app mount
  useEffect(() => {
    registerServiceWorker();
  }, []);

  return (
    <>
      <SEO />
      <ScrollToHash />
      <SessionExpiryHandler />
      <StaffPanelExitPrompt />
      <GlobalBusinessDateNotice />
      <Suspense fallback={<div className="min-h-screen bg-[#f4f3ef]" />}>
        <Routes>
          {/* --- PUBLIC CUSTOMER PAGES --- */}
          <Route path="/" element={<HomePage />} />
          <Route path="/offers" element={<OffersPage />} />
          <Route path="/discounts" element={<DiscountsPage />} />
          <Route path="/menus" element={<MenusPage />} />
          <Route path="/combos" element={<CombosPage />} />
          <Route path="/events" element={<EventsPage />} />
          <Route path="/reservations" element={<ReservationsPage />} />
          {/* --- STAFF DIRECT URL ACCESS --- */}
          <Route path="/staff/login/*" element={<StaffRoutes />} />

          {/* --- ROLE-BASED STAFF ROUTES --- */}
          <Route path="/waiter/*" element={<WaiterRoutes />} />
          <Route path="/staff/waiter/*" element={<LegacyWaiterRedirect />} />
          <Route path="/director/*" element={<DirectorRoutes />} />
          <Route path="/cashier/*" element={<CashierRoutes />} />
          <Route path="/staff/manager/*" element={<ManagerRoutes />} />
          <Route path="/supervisor/*" element={<SupervisorRoutes />} />
          <Route path="/accountant/*" element={<AccountantRoutes />} />
          <Route path="/kitchen/*" element={<KitchenRoutes />} />
          <Route path="/barman/*" element={<BarmanRoutes />} />
          <Route path="/barista/*" element={<BaristaRoutes />} />
          <Route path="/shisha/mixer/*" element={<ShishaDepartment requiredRole="SHISHA_CHEF" />} />
          <Route path="/shisha/waiter/*" element={<ShishaDepartment requiredRole="SHISHA_WAITER" />} />
          <Route path="/shisha/*" element={<ShishaDepartment />} />
          <Route path="/content-creator/*" element={<ContentCreatorRoutes />} />

          {/* --- FALLBACKS --- */}
          <Route
            path="*"
            element={
              <div className="h-screen bg-black flex flex-col items-center justify-center text-white font-[Outfit]">
                <h1 className="text-4xl font-black italic text-yellow-500">404</h1>
                <p className="opacity-50 uppercase tracking-widest text-xs mt-2">Page Not Found</p>
                <button 
                  onClick={() => window.location.href = '/'}
                  className="mt-6 px-6 py-2 border border-white/10 rounded-full text-[10px] font-black uppercase hover:bg-white/5"
                >
                  Back to Kurax
                </button>
              </div>
            }
          />
        </Routes>
      </Suspense>
      
      {/*  PWA Install Prompt - Shows on all pages */}
      <PWAInstallPrompt />
      <InternalStaffNotifications />
    </>
  );
}