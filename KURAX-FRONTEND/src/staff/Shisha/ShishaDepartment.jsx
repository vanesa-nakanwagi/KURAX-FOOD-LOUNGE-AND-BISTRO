import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import LogoutConfirmDialog from '../components/LogoutConfirmDialog';
import Pagination from '../components/Pagination';
import {
  ArrowLeft, ArrowRight, AlertTriangle, Ban, BellRing, BookOpen, Check, CheckCircle2, ChefHat, ChevronDown, ChevronUp, CircleDollarSign, ClipboardList, Clock3, Crown, Eye, EyeOff, Flame, LayoutGrid, LogOut, Menu, Search, ShoppingCart, Table2, Trash2, User, X, XCircle,
  Download, Package, Plus, RefreshCw, TrendingUp, Users, Wallet,
} from 'lucide-react';
import API_URL from '../../config/api';
import { downloadReportPdf } from '../reportExport';
import ReceiptPrint from '../components/ReceiptPrint';
import kuraxLogo from '../../customer/assets/images/logo.jpeg';
import { EyeOpen, EyeClosed, EnvelopeIcon, LockIcon, ImageCarousel, UnderlineInput } from '../StaffLogin.jsx';
import {
  getOpenStationItems,
  partitionShishaHodOrders,
  partitionShishaOrders,
  partitionShishaPaymentRequests,
  partitionShishaWaiterOrders,
} from './shishaOrderFilters.js';
import { getShishaHomeUrl, getShishaTabFromPath, getShishaTabUrl } from './shishaNavigation.js';
import { readShishaSession } from './shishaSession.js';
import { useData } from '../../customer/components/context/DataContext';
import { notifyStationOrder } from '../../utils/stationAlert';
import CreditSummaryDownloadButton from '../components/CreditSummaryDownloadButton';

const METHODS = [
  ['MTN_MOBILE_MONEY', 'MTN Mobile Money'],
  ['AIRTEL_MONEY', 'Airtel Money'],
  ['CARD', 'Card'],
  ['CASH', 'Cash'],
  ['CREDIT', 'Credit'],
];

async function request(path, token, options = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...options.headers };
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(`${API_URL}/api/shisha${path}`, { ...options, headers, body });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json().catch(() => ({}))
    : await response.text().then(text => (text ? { raw: text } : {})).catch(() => ({}));
  if (!response.ok) {
    const message = data && typeof data === 'object' && (data.error || data.message || data.details)
      ? (data.error || data.message || data.details)
      : 'Shisha request failed.';
    throw new Error(message);
  }
  return data;
}

function readList(data, key, label) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.rows)
      ? data.rows
      : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.results)
            ? data.results
            : Array.isArray(data?.[key])
              ? data[key]
              : null;

  if (!Array.isArray(list)) {
    if (data && typeof data === 'object' && (data.error || data.message || data.details)) {
      throw new Error(data.error || data.message || data.details);
    }
    throw new Error(`Could not load ${label}: unexpected response format.`);
  }
  return list;
}

function money(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

function todayInKampala() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
}

function rangeFor(mode, businessDate = todayInKampala()) {
  const today = businessDate;
  const current = new Date(`${today}T12:00:00Z`);
  if (mode === 'yesterday') {
    current.setUTCDate(current.getUTCDate() - 1);
    const date = current.toISOString().slice(0, 10);
    return [date, date];
  }
  if (mode === 'week') {
    current.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 6) % 7));
    return [current.toISOString().slice(0, 10), today];
  }
  if (mode === 'month') return [`${today.slice(0, 7)}-01`, today];
  return [today, today];
}

function rangeForMonth(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = String(new Date(year, monthNumber, 0).getDate()).padStart(2, '0');
  return [`${month}-01`, `${month}-${lastDay}`];
}

function Button({ children, onClick, disabled, tone = 'dark', type = 'button', className = '' }) {
  const toneClass = tone === 'accent'
    ? 'bg-amber-400 text-zinc-950 hover:bg-amber-300'
    : tone === 'quiet'
      ? 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
      : 'bg-zinc-900 text-white hover:bg-zinc-700';
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${toneClass} ${className}`}>
      {children}
    </button>
  );
}

function Field({ label, ...props }) {
  return (
    <label className="grid gap-1.5 text-xs font-semibold text-zinc-600">
      {label}
      <input {...props} className="min-w-0 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-sm font-medium text-zinc-900 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100" />
    </label>
  );
}

export default function ShishaDepartment({ requiredRole = null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { setCurrentUser, businessDate: activeBusinessDate } = useData();
  const reportBusinessDate = activeBusinessDate || todayInKampala();
  const reportBusinessDateRef = useRef(reportBusinessDate);
  const [session, setSession] = useState(readShishaSession);
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [touchedEmail, setTouchedEmail] = useState(false);
  const [touchedPin, setTouchedPin] = useState(false);
  const [orderQueueFilter, setOrderQueueFilter] = useState('incoming');
  const [waiterOrderFilter, setWaiterOrderFilter] = useState('live');
  const [tableViewFilter, setTableViewFilter] = useState('all');
  const [packages, setPackages] = useState([]);
  const [packageSearch, setPackageSearch] = useState('');
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [selectedPackageImage, setSelectedPackageImage] = useState(null);
  const [orders, setOrders] = useState([]);
  const seenShishaOrderIds = useRef(null);
  const [tableSearch, setTableSearch] = useState('');
  const [staff, setStaff] = useState([]);
  const [paymentRequests, setPaymentRequests] = useState([]);
  const [performance, setPerformance] = useState(null);
  const [creditSummaryRecords, setCreditSummaryRecords] = useState([]);
  const [creditSummaryPeriod, setCreditSummaryPeriod] = useState('day');
  const [creditSummaryDate, setCreditSummaryDate] = useState(reportBusinessDate);
  const [creditSummaryMonth, setCreditSummaryMonth] = useState(reportBusinessDate.slice(0, 7));
  const [receipt, setReceipt] = useState(null);
  const [voidRequests, setVoidRequests] = useState([]);
  const [report, setReport] = useState(null);
  const reportRequestSequence = useRef(0);
  const [productionHistory, setProductionHistory] = useState({ records: [], totals: {} });
  const [productionScope, setProductionScope] = useState('mine');
  const [productionMode, setProductionMode] = useState('today');
  const [productionFrom, setProductionFrom] = useState(todayInKampala);
  const [productionTo, setProductionTo] = useState(todayInKampala);
  const [reportMode, setReportMode] = useState('today');
  const [reportMonth, setReportMonth] = useState(() => reportBusinessDate.slice(0, 7));
  const [reportFrom, setReportFrom] = useState(reportBusinessDate);
  const [reportTo, setReportTo] = useState(reportBusinessDate);
  const [cart, setCart] = useState([]);
  const [table, setTable] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [paymentInputs, setPaymentInputs] = useState({});
  const [packageForm, setPackageForm] = useState(null);
  const [staffForm, setStaffForm] = useState({ name: '', email: '', pin: '', role: 'SHISHA_WAITER' });
  const [showStaffPin, setShowStaffPin] = useState(false);
  const [editingStaffId, setEditingStaffId] = useState(null);
  const [staffEditPin, setStaffEditPin] = useState('');
  const [showStaffEditPin, setShowStaffEditPin] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const previousDate = reportBusinessDateRef.current;
    if (previousDate === reportBusinessDate) return;
    reportBusinessDateRef.current = reportBusinessDate;

    if (reportMode === 'today' || reportMode === 'yesterday' || reportMode === 'week' || reportMode === 'month') {
      const [from, to] = rangeFor(reportMode, reportBusinessDate);
      setReportFrom(from);
      setReportTo(to);
    } else if (reportMode === 'specific-month' && reportMonth === previousDate.slice(0, 7)) {
      const nextMonth = reportBusinessDate.slice(0, 7);
      setReportMonth(nextMonth);
      const [from, to] = rangeForMonth(nextMonth);
      setReportFrom(from);
      setReportTo(to);
    }
  }, [reportBusinessDate, reportMode, reportMonth]);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);

  useEffect(() => {
    setIsMobileNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!isMobileNavOpen) return undefined;
    const closeOnEscape = event => {
      if (event.key === 'Escape') setIsMobileNavOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isMobileNavOpen]);

  useEffect(() => {
    const refreshSession = () => setSession(() => readShishaSession());
    window.addEventListener('kurax:staff-session-changed', refreshSession);
    return () => window.removeEventListener('kurax:staff-session-changed', refreshSession);
  }, []);

  useEffect(() => {
    if (!selectedPackageImage) return undefined;
    const closeOnEscape = event => {
      if (event.key === 'Escape') setSelectedPackageImage(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [selectedPackageImage]);

  useEffect(() => {
    if (!isCartOpen) return undefined;
    const closeOnEscape = event => {
      if (event.key === 'Escape') setIsCartOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isCartOpen]);

  const role = String(session?.role || '').toUpperCase();
  const routeRoleMismatch = Boolean(session?.token && requiredRole && role !== requiredRole);
  const loginAudience = requiredRole === 'SHISHA_CHEF'
    ? 'Shisha Mixer'
    : requiredRole === 'SHISHA_WAITER'
      ? 'Shisha Waiter'
      : 'Shisha Department';
  const isHod = role === 'SHISHA_HOD';
  const isWaiter = role === 'SHISHA_WAITER';
  const isChef = role === 'SHISHA_CHEF';
  const isDirector = role === 'DIRECTOR';
  const canReport = isHod || ['DIRECTOR', 'MANAGER', 'ACCOUNTANT'].includes(role);
  const isSidebarNav = isHod || isWaiter;
  const searchedOrders = isHod
    ? orders.filter(order => String(order.table_id ?? '').toLowerCase().includes(tableSearch.trim().toLowerCase()))
    : orders;
  const orderGroups = partitionShishaOrders(searchedOrders);
  const hodOrderGroups = partitionShishaHodOrders(orders);
  const paymentRequestGroups = partitionShishaPaymentRequests(paymentRequests);
  const waiterOrderGroups = partitionShishaWaiterOrders(orders);
  const creditSummaryCredits = creditSummaryRecords.filter(credit => {
    const businessDate = String(credit.business_date || '').slice(0, 10);
    return creditSummaryPeriod === 'month'
      ? businessDate.slice(0, 7) === creditSummaryMonth
      : businessDate === creditSummaryDate;
  });
  const visibleOrders = isWaiter
    ? waiterOrderGroups[waiterOrderFilter]
    : isHod
      ? orderQueueFilter === 'fully-paid' ? orderGroups.fullyPaid : orderGroups.incoming
      : orders;
  const emptyOrdersMessage = isWaiter
    ? {
      live: 'No live Shisha orders.',
      served: 'No served Shisha orders.',
      paid: 'No paid Shisha orders.',
      credit: 'No Shisha credit orders.',
    }[waiterOrderFilter]
    : isHod
      ? orderQueueFilter === 'fully-paid'
        ? 'No fully paid Shisha orders.'
        : tableSearch.trim()
          ? `No Shisha orders found for table "${tableSearch.trim()}".`
          : 'No incoming Shisha orders.'
      : 'No Shisha orders yet.';
  const emailError = touchedEmail && !email.trim()
    ? 'Email is required'
    : touchedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      ? 'Enter a valid email address'
      : '';
  const pinError = touchedPin && !pin.trim()
    ? 'PIN is required'
    : touchedPin && !/^\d{4,8}$/.test(pin)
      ? 'PIN must be 4-8 digits'
      : '';
  const navItems = isHod
    ? [['station', 'Open station', ClipboardList], ['production', 'Production history', ChefHat], ['voids', 'Voids', Ban], ['packages', 'Packages', Package], ['payments', 'Pending Payments', Wallet], ['credit-ledger', 'Credit Ledger', CircleDollarSign], ['closed-orders', 'Closed Orders', Check], ['view-tables', 'View Tables', LayoutGrid], ['team', 'Team', Users], ['reports', 'Reports', CircleDollarSign]]
    : isWaiter
      ? [['take-order', 'Take order', Plus], ['my-orders', 'My orders', ClipboardList], ['performance-hub', 'Performance Hub', TrendingUp]]
      : isChef
      ? [['production', 'Production history', ClipboardList]]
        : canReport
          ? [['production', 'Production history', ClipboardList], ['reports', 'Reports', CircleDollarSign], ...(isDirector ? [['setup', 'HOD access', Users]] : [])]
          : [];
  const navBadgeCounts = {
    station: orderGroups.incoming.length + orderGroups.fullyPaid.length,
    voids: voidRequests.length,
    payments: paymentRequestGroups.pending.length,
    'credit-ledger': paymentRequestGroups.credit.length,
    'closed-orders': hodOrderGroups.closed.length,
    'view-tables': new Set(orders.map(order => String(order.table_id ?? '').trim().toLowerCase()).filter(Boolean)).size,
  };
  const navBadgeLabel = (key, label) => {
    const count = navBadgeCounts[key] || 0;
    if (!count) return label;
    const countLabel = key === 'station'
      ? 'open orders'
      : key === 'closed-orders'
        ? 'closed orders'
        : key === 'view-tables'
          ? 'tables'
          : key === 'credit-ledger'
            ? 'credits'
          : 'pending';
    return `${label}, ${count} ${countLabel}`;
  };

  const pathTab = getShishaTabFromPath(location.pathname, role);
  const legacyTab = new URLSearchParams(location.search).get('tab');
  const tab = navItems.some(([key]) => key === pathTab)
    ? pathTab
    : navItems.some(([key]) => key === legacyTab)
      ? legacyTab
      : navItems[0]?.[0] || '';
  const isPaymentDetailPath = isHod && /^\/shisha\/payments\/\d+\/?$/.test(location.pathname);

  useEffect(() => {
    if (!session?.token || routeRoleMismatch || !tab) return;
    const canonicalUrl = getShishaTabUrl(role, tab);
    if (!isPaymentDetailPath && (location.pathname !== canonicalUrl || location.search)) {
      navigate(canonicalUrl, { replace: true });
    }
  }, [isPaymentDetailPath, location.pathname, location.search, navigate, role, routeRoleMismatch, session?.token, tab]);

  function navigateToTab(nextTab) {
    if (!navItems.some(([key]) => key === nextTab)) {
      throw new Error(`Tab ${nextTab} is not available for the current Shisha role.`);
    }
    const destination = getShishaTabUrl(role, nextTab);
    if (location.pathname !== destination || location.search) navigate(destination);
  }

  async function loadData() {
    if (!session?.token) return;
    const requests = [];
    if (isHod || isWaiter) requests.push(
      request('/packages', session.token).then(data => setPackages(readList(data, 'packages', 'Shisha packages')))
    );
    if (isHod || isWaiter) {
      requests.push(request('/orders', session.token).then(orderRows => {
        if (!Array.isArray(orderRows)) throw new Error('Shisha order response was invalid.');
        if (isHod) {
          const knownIds = seenShishaOrderIds.current;
          orderRows.forEach(order => {
            if (knownIds && order.id != null && !knownIds.has(String(order.id))) {
              notifyStationOrder({
                ticketId: order.id,
                station: 'shisha',
                title: 'New Shisha Order',
                body: `Shisha order ${order.reference || order.id} requires attention.`,
              });
            }
          });
          seenShishaOrderIds.current = new Set([
            ...(knownIds || []),
            ...orderRows.filter(order => order.id != null).map(order => String(order.id)),
          ]);
        }
        setOrders(orderRows);
      }));
    }
    if (isHod) {
      requests.push(
        request('/staff', session.token).then(data => setStaff(readList(data, 'staff', 'Shisha staff'))),
        request('/void-requests', session.token).then(data => setVoidRequests(readList(data, 'void_requests', 'Shisha void requests'))),
        request('/payments', session.token).then(setPaymentRequests)
      );
    }
    if (canReport) {
      const query = new URLSearchParams({ from: reportFrom, to: reportTo });
      const requestSequence = ++reportRequestSequence.current;
      requests.push(request(`/reports?${query}`, session.token).then(data => {
        if (requestSequence === reportRequestSequence.current) setReport(data);
      }));
    }
    if (tab === 'performance-hub' && isWaiter) {
      requests.push(
        request('/performance', session.token).then(setPerformance),
        request('/credit-summary', session.token).then(data => {
          setCreditSummaryRecords(readList(data, 'credits', 'Shisha credit summary'));
        })
      );
    }
    if (tab === 'production' && (isChef || isHod || canReport)) {
      const query = new URLSearchParams({ from: productionFrom, to: productionTo });
      if (isHod && productionScope === 'mine' && !session.id) {
        requests.push(Promise.reject(new Error('Could not identify your Shisha HOD account for an individual production report.')));
      } else {
        if (isHod && productionScope === 'mine') query.set('staff_id', String(session.id));
        requests.push(request(`/production/history?${query}`, session.token).then(setProductionHistory));
      }
    }
    const results = await Promise.allSettled(requests);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) setError(failed.reason.message);
    else setError('');
  }

  useEffect(() => {
    if (!session?.token) return undefined;
    loadData();
    const timer = window.setInterval(loadData, 12000);
    return () => window.clearInterval(timer);
  }, [session?.token, role, reportFrom, reportTo, tab, productionFrom, productionTo, productionScope]);

  useEffect(() => {
    if (!session?.token || (!isHod && !isChef)) return undefined;
    const station = isHod ? 'shisha' : 'mixer';
    const handleStationOrder = event => {
      if (!event.detail?.stations?.includes(station)) return;
      const orderId = event.detail.order_id;
      if (orderId === null || orderId === undefined) return;

      notifyStationOrder({
        ticketId: event.detail.ticket_id ?? orderId,
        station,
        title: `New ${station === 'mixer' ? 'Mixer' : 'Shisha'} Order`,
        body: `Order #${orderId} requires attention.`,
      });
    };
    window.addEventListener('kurax:station-order-created', handleStationOrder);
    return () => window.removeEventListener('kurax:station-order-created', handleStationOrder);
  }, [session?.token, isHod, isChef]);

  async function runAction(action, success) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await action();
      setMessage(typeof success === 'function' ? success(result) : success);
      await loadData();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function signIn(event) {
    event.preventDefault();
    setTouchedEmail(true);
    setTouchedPin(true);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{4,8}$/.test(pin) || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_URL}/api/shisha/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, pin }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Sign in failed.');
      if (requiredRole && String(data.user?.role || '').toUpperCase() !== requiredRole) {
        throw new Error(`This route is for ${loginAudience} accounts.`);
      }
      const next = { ...data.user, token: data.token, scope: 'shisha' };
      localStorage.setItem('kurax_shisha_session', JSON.stringify(next));
      setSession(next);
      window.dispatchEvent(new Event('kurax:staff-session-changed'));
      setPin('');
      navigate(getShishaHomeUrl(next.role), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    setShowLogoutDialog(true);
  }

  function confirmLogout() {
    setShowLogoutDialog(false);
    localStorage.removeItem('kurax_shisha_session');
    localStorage.removeItem('kurax_user');
    localStorage.removeItem('user');
    setCurrentUser(null);
    setSession(null);
    window.dispatchEvent(new Event('kurax:staff-session-changed'));
    navigate('/shisha', { replace: true });
  }

  function updateCart(product, quantity) {
    const productName = product.name
      || product.package_name
      || packages.find(item => String(item.id) === String(product.id))?.name
      || 'Shisha package';
    setCart(current => {
      const existing = current.find(item => item.id === product.id);
      if (quantity < 1) return current.filter(item => item.id !== product.id);
      if (existing) return current.map(item => item.id === product.id
        ? { ...item, name: item.name || productName, quantity }
        : item);
      return [...current, { ...product, name: productName, quantity }];
    });
  }

  async function submitOrder(event) {
    event.preventDefault();
    if (!cart.length) return setError('Add a package before submitting the order.');
    const submitted = await runAction(async () => {
      const result = await request('/orders', session.token, {
        method: 'POST', body: {
          table_id: table,
          notes: orderNotes,
          items: cart.map(item => ({ package_id: item.id, quantity: item.quantity })),
        },
      });
      setCart([]);
      setTable('');
      setOrderNotes('');
      navigateToTab('my-orders');
      return result;
    }, result => result?.reused_existing_order
      ? `Items added to open Shisha order ${result.reference} and sent to the station.`
      : `New Shisha order ${result.reference} sent to the station.`);
    if (submitted) setIsCartOpen(false);
  }

  function savePackage(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    data.set('published', String(form.elements.published.checked));
    data.set('is_available', String(form.elements.is_available.checked));
    runAction(async () => {
      const editing = packageForm?.id;
      await request(editing ? `/packages/${editing}` : '/packages', session.token, {
        method: editing ? 'PUT' : 'POST', body: data,
      });
      setPackageForm(null);
    }, 'Package saved.');
  }

  function saveStaff(event) {
    event.preventDefault();
    runAction(async () => {
      const result = await request('/staff', session.token, { method: 'POST', body: staffForm });
      setStaffForm({ name: '', email: '', pin: '', role: 'SHISHA_WAITER' });
      setShowStaffPin(false);
      return result;
    }, 'Shisha account created and PIN emailed.');
  }

  function editStaffPin(person) {
    setEditingStaffId(current => current === person.id ? null : person.id);
    setStaffEditPin('');
    setShowStaffEditPin(false);
  }

  function saveStaffPin(event, person) {
    event.preventDefault();
    const pinToSave = staffEditPin.trim();
    if (!/^\d{4,8}$/.test(pinToSave)) {
      setError('PIN must be 4-8 digits.');
      return;
    }
    runAction(async () => {
      await request(`/staff/${person.id}`, session.token, {
        method: 'PATCH',
        body: { pin: pinToSave },
      });
      setEditingStaffId(null);
      setStaffEditPin('');
      setShowStaffEditPin(false);
      return `PIN updated for ${person.name}.`;
    }, result => result);
  }

  function chooseReportMode(mode) {
    setReportMode(mode);
    if (mode !== 'custom') {
      const [from, to] = mode === 'specific-month'
        ? rangeForMonth(reportMonth)
        : rangeFor(mode, reportBusinessDate);
      setReportFrom(from);
      setReportTo(to);
    }
  }

  function chooseProductionMode(mode) {
    setProductionMode(mode);
    if (mode !== 'custom') {
      const [start, end] = rangeFor(mode);
      setProductionFrom(start);
      setProductionTo(end);
    }
  }

  function downloadProductionCsv() {
    const rows = productionHistory.records || [];
    const columns = ['Order', 'Table', 'Staff', 'Item', 'Notes', 'Quantity', 'Completed quantity', 'Status', 'Claimed at', 'Started at', 'Completed at'];
    const csv = [columns, ...rows.map(item => [
      item.order_id, item.table_id, item.staff_name, item.item_name, item.notes, item.quantity,
      item.completed_quantity, item.status, item.claimed_at, item.started_at, item.completed_at,
    ])].map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `shisha-production-${isHod ? `${productionScope}-` : ''}${productionFrom}-to-${productionTo}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function downloadProductionPdf() {
    const rows = productionHistory.records || [];
    downloadReportPdf({
      filename: `shisha-production-${isHod ? `${productionScope}-` : ''}${productionFrom}-to-${productionTo}.pdf`,
      title: isHod && productionScope === 'mine' ? 'My claimed Shisha production history' : 'Shisha staff production history',
      from: productionFrom,
      to: productionTo,
      periodText: `Period: ${productionFrom} to ${productionTo} · ${isHod && productionScope === 'team' ? 'All Shisha staff' : `Staff: ${session?.name || 'Staff'}`}`,
      companyName: 'Kurax Food Lounge & Bistro',
      sections: [
        {
          title: 'Production records',
          columns: ['Order / table', 'Staff', 'Item', 'Notes', 'Qty', 'Completed', 'Status', 'Claimed'],
          rows: rows.map(item => [
            `${item.order_id} · ${item.table_id}`,
            item.staff_name || 'Former staff',
            item.item_name,
            item.notes || '-',
            item.quantity,
            item.completed_quantity,
            item.status,
            item.claimed_at ? new Date(item.claimed_at).toLocaleString() : '-',
          ]),
        },
        {
          title: 'Totals',
          columns: ['Metric', 'Count'],
          rows: [
            ['Orders handled', productionHistory.totals?.orders_handled || 0],
            ['Items claimed', productionHistory.totals?.items_claimed || 0],
            ['Items started', productionHistory.totals?.items_started || 0],
            ['Items completed', productionHistory.totals?.items_completed || 0],
            ['Quantity claimed', productionHistory.totals?.quantity_claimed || 0],
            ['Quantity completed', productionHistory.totals?.quantity_completed || 0],
          ],
        },
      ],
    });
  }

  function downloadShishaReport() {
    if (!report || report.from !== reportFrom || report.to !== reportTo) return;
    const summary = report.summary || {};
    downloadReportPdf({
      filename: `shisha-report-${reportFrom}-to-${reportTo}.pdf`,
      title: 'Shisha Sales & Finance Report',
      from: report.from,
      to: report.to,
      sections: [
        {
          title: 'Summary',
          columns: ['Metric', 'Value'],
          rows: [
            ['Orders', summary.total_orders ?? 0],
            ['Total sales', money(summary.total_sales)],
            ['Gross sales before voids', money(summary.gross_sales)],
            ['Approved voids', `${money(summary.voided_total)} · ${summary.voided_quantity || 0} items`],
            ['Collected', money(summary.amount_collected)],
            ['Credit payments received', money(summary.credit_payments_received)],
            ['Outstanding', money(summary.total_outstanding)],
            ['Partially paid amount', money(summary.partially_paid_amount)],
            ['Partially paid orders', summary.partially_paid_orders ?? 0],
            ['Fully settled orders', summary.fully_settled_orders ?? 0],
          ],
        },
        {
          title: 'Sales by Shisha waiter',
          columns: ['Waiter', 'Orders', 'Net sales', 'Voided', 'Gross sales', 'Collected', 'Outstanding'],
          rows: (report.by_waiter || []).map(row => [row.waiter_name, row.total_orders, money(row.total_sales), money(row.voided_total), money(row.gross_sales), money(row.amount_collected), money(row.outstanding)]),
        },
        {
          title: 'Sales by Shisha mixer and HOD',
          columns: ['Staff', 'Role', 'Orders', 'Net sales', 'Voided', 'Gross sales'],
          rows: (report.by_mixer || []).map(row => [
            row.mixer_name,
            row.handler_role === 'SHISHA_HOD' ? 'HOD' : 'Mixer',
            row.total_orders,
            money(row.total_sales),
            money(row.voided_total),
            money(row.gross_sales),
          ]),
        },
        {
          title: 'Approved voids by item',
          columns: ['Item', 'Quantity voided', 'Amount voided'],
          rows: (report.by_voided_item || []).map(row => [row.item_name, row.quantity, money(row.amount)]),
        },
        {
          title: 'Collected by payment method',
          columns: ['Payment method', 'Confirmed payments', 'Amount'],
          rows: (report.by_payment_method || []).map(row => [row.payment_method, row.payment_count, money(row.amount)]),
        },
        {
          title: 'Credit payment settlements',
          columns: ['Date', 'Order', 'Client', 'Phone', 'Waiter', 'Method', 'Amount', 'Reference'],
          rows: (report.credit_payments || []).map(row => [
            row.confirmed_at ? new Date(row.confirmed_at).toLocaleString() : '-',
            row.reference,
            row.client_name || '-',
            row.client_phone || '-',
            row.waiter_name || '-',
            row.payment_method,
            money(row.amount),
            row.transaction_id || '-',
          ]),
        },
      ],
    });
  }

  const activePackages = packages.filter(item => item.published && item.is_available);
  const filteredPackages = activePackages.filter(item => {
    const query = packageSearch.trim().toLowerCase();
    return !query || `${item.name || ''} ${item.description || ''}`.toLowerCase().includes(query);
  });
  const totalInCart = cart.reduce((sum, item) => sum + Number(item.price) * item.quantity, 0);

  if (!session?.token) {
    return (
      <div className="h-screen flex overflow-hidden font-[Outfit]">
        <div className="relative flex h-full w-full flex-col overflow-y-auto bg-white px-6 py-6 sm:px-10 xl:w-[42%] xl:px-14">
          <div className="pointer-events-none absolute bottom-0 right-0 h-64 w-64 rounded-full bg-amber-400/8 blur-[100px]" />
          <div className="relative z-10 mb-4 flex flex-col items-center text-center">
            <img src={kuraxLogo} alt="Kurax" className="mb-2 h-16 w-auto object-contain" />
            <h1 className="text-lg font-black uppercase tracking-widest text-black">Kurax Food</h1>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-black">Lounge &amp; Bistro</p>
            <p className="mt-1 text-[11px] font-medium tracking-wide text-zinc-700">Luxury Dining &amp; Rooftop Vibes</p>
          </div>

          <div className="relative z-10 mx-auto flex w-full max-w-sm flex-1 flex-col justify-center">
            <div className="mb-6">
              <p className="text-xs font-black uppercase tracking-[0.2em] text-amber-700">{loginAudience} · Staff Login</p>
              <h2 className="mt-2 text-2xl font-black tracking-tight text-black">Welcome back</h2>
              <p className="mt-1 text-sm font-medium text-zinc-700">Sign in to access the {loginAudience} workspace.</p>
            </div>

            {error && <div className="mb-4 flex items-center gap-2 border-l-2 border-red-500 bg-red-50 px-3 py-2"><p role="alert" className="text-[11px] font-bold uppercase tracking-widest text-red-600">{error}</p></div>}

            <form onSubmit={signIn} className="space-y-2">
              <UnderlineInput
                id="shisha-email"
                type="email"
                value={email}
                onChange={event => setEmail(event.target.value)}
                onBlur={() => setTouchedEmail(true)}
                icon={EnvelopeIcon}
                label="Email"
                error={emailError}
                touched={touchedEmail}
                disabled={busy}
              />
              <UnderlineInput
                id="shisha-pin"
                type={showPin ? 'text' : 'password'}
                value={pin}
                onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))}
                onBlur={() => setTouchedPin(true)}
                icon={LockIcon}
                label="PIN"
                error={pinError}
                touched={touchedPin}
                disabled={busy}
                maxLength={8}
                rightElement={<button type="button" onClick={() => setShowPin(value => !value)} className="text-gray-400 transition-colors hover:text-amber-600" tabIndex={-1}>{showPin ? <EyeClosed /> : <EyeOpen />}</button>}
              />
              <div className="flex items-center justify-between pb-2 pt-2">
                <span className="cursor-default text-xs text-gray-400">Forgot PIN?</span>
                <a href="mailto:admin@kurax.com" className="text-xs font-semibold text-amber-600 transition-colors hover:text-amber-700">Contact Admin</a>
              </div>
              <button type="submit" disabled={busy} className="group relative mt-2 w-full overflow-hidden py-3 text-xs font-black uppercase tracking-[0.35em] transition-all duration-300 disabled:cursor-not-allowed disabled:opacity-60" style={{ background: busy ? 'rgba(180,130,0,0.15)' : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' }}>
                {!busy && <div className="absolute inset-0 -translate-x-full skew-x-12 bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-full" />}
                <span className={`relative flex items-center justify-center gap-2 ${busy ? 'text-amber-700' : 'text-black'}`}>
                  {busy ? <><svg className="h-4 w-4 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>Authenticating</> : <>Sign in to {loginAudience}<ArrowRight size={14} /></>}
                </span>
              </button>
            </form>
          </div>

          <div className="relative z-10 mt-2 flex flex-col items-center gap-2 text-center"><p className="text-[10px] font-medium uppercase tracking-widest text-zinc-700">© 2026 Kurax Lounge &amp; Bistro</p><button type="button" onClick={() => navigate('/shisha', { replace: true })} className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 transition hover:text-amber-800"><ArrowLeft size={14} /> Back to shisha login</button></div>
        </div>
        <div className="relative hidden h-full flex-1 lg:block"><ImageCarousel /></div>
      </div>
    );
  }

  if (routeRoleMismatch) {
    return <Navigate to={getShishaHomeUrl(role)} replace />;
  }

  return (
    <>
      <LogoutConfirmDialog
        open={showLogoutDialog}
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutDialog(false)}
      />
      <main className="min-h-screen w-full min-w-0 bg-[#f4f3ef] text-zinc-900">
      {isSidebarNav && (
        <>
          <div className="fixed left-0 right-0 top-0 z-[60] flex h-16 items-center justify-between bg-transparent px-4 sm:px-6 md:hidden">
            <button
              type="button"
              onClick={() => setIsMobileNavOpen(true)}
              aria-expanded={isMobileNavOpen}
              aria-controls="shisha-mobile-navigation"
              aria-label="Open Shisha navigation"
              className="rounded-xl bg-amber-400 p-2.5 text-zinc-950 shadow-lg transition-all active:scale-90"
            >
              <Menu size={20} strokeWidth={3} />
            </button>
            <div className="flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-emerald-600 backdrop-blur-md">
              <span className="h-1.5 w-1.5 animate-ping rounded-full bg-emerald-500" />
              <span className="text-[9px] font-black uppercase leading-none tracking-widest">Online</span>
            </div>
          </div>

          <div
            className={`fixed inset-0 z-[65] bg-black/80 backdrop-blur-sm transition-opacity duration-500 md:hidden ${isMobileNavOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
            onClick={() => setIsMobileNavOpen(false)}
          />

          <aside
            id="shisha-mobile-navigation"
            className={`fixed inset-y-0 left-0 z-[70] flex h-dvh min-h-0 w-72 max-w-[85vw] transform flex-col border-r border-zinc-200 bg-white shadow-2xl transition-all duration-500 ease-in-out md:hidden ${isMobileNavOpen ? 'translate-x-0' : '-translate-x-full'}`}
          >
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <img src={kuraxLogo} alt="Kurax" className="h-10 w-10 shrink-0 rounded-xl border border-amber-400/40 object-cover" />
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-black uppercase leading-none tracking-tight text-zinc-900">KURAX SHISHA</p>
                  <p className="mt-1 text-[8px] font-bold uppercase tracking-widest text-amber-700">Department panel</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileNavOpen(false)}
                aria-label="Close Shisha navigation"
                className="rounded-xl p-2 text-zinc-500 transition hover:bg-zinc-100"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mx-4 mb-2 mt-5 flex items-center gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-400 text-base font-black text-zinc-950">
                {session.name?.trim()?.[0]?.toUpperCase() || 'S'}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-black uppercase leading-none text-zinc-900">{session.name}</p>
                <p className="mt-1 text-[9px] font-bold uppercase tracking-widest text-zinc-500">{role.replaceAll('_', ' ')}</p>
              </div>
            </div>

            <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-4 py-3" aria-label="Shisha mobile workspace">
              {navItems.map(([key, label, Icon]) => (
                <NavLink
                  key={key}
                  to={getShishaTabUrl(role, key)}
                  end
                  onClick={() => setIsMobileNavOpen(false)}
                  aria-label={navBadgeLabel(key, label)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-sm font-bold transition-all ${tab === key ? 'bg-amber-400 text-zinc-950 shadow-sm shadow-amber-500/20' : 'text-zinc-600 hover:bg-zinc-100'}`}
                >
                  <Icon size={18} className={tab === key ? 'text-zinc-950' : 'text-amber-600'} />
                  <span className="truncate">{label}</span>
                  {navBadgeCounts[key] > 0 && (
                    <span className="ml-auto shrink-0 rounded-full bg-yellow-300 px-1.5 py-0.5 text-[8px] font-black text-zinc-950">
                      {navBadgeCounts[key] > 99 ? '99+' : navBadgeCounts[key]}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>

            <div className="shrink-0 border-t border-zinc-200 px-4 pb-6 pt-3">
              <button
                type="button"
                onClick={() => {
                  setIsMobileNavOpen(false);
                  signOut();
                }}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-sm font-bold text-zinc-500 transition hover:bg-zinc-100 hover:text-red-600"
              >
                <LogOut size={18} /> Sign out
              </button>
            </div>
          </aside>
        </>
      )}
      {isSidebarNav && (
        <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-gray-200 bg-white md:flex">
          <div className="flex items-center gap-3 border-b border-gray-200 p-5">
            <img src={kuraxLogo} alt="Kurax" className="h-10 w-10 shrink-0 rounded-xl border border-yellow-500/30 object-cover" />
            <div className="min-w-0">
              <p className="truncate text-[11px] font-black uppercase leading-none tracking-tighter text-gray-900">KURAX FOOD LOUNGE</p>
              <p className="mt-1 text-[8px] font-bold uppercase tracking-widest text-yellow-600">SHISHA DEPARTMENT</p>
            </div>
          </div>
          <div className="mx-3 mb-2 mt-4 flex items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 px-3 py-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-yellow-500 text-base font-black text-black">
              {session.name?.trim()?.[0]?.toUpperCase() || 'S'}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-black text-gray-900">{session.name}</p>
              <p className="mt-0.5 text-[9px] font-bold uppercase tracking-widest text-gray-500">{role.replaceAll('_', ' ')}</p>
            </div>
          </div>
          <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3" aria-label="Shisha HOD navigation">
            {navItems.map(([key, label, Icon]) => (
              <NavLink
                key={key}
                to={getShishaTabUrl(role, key)}
                end
                aria-label={navBadgeLabel(key, label)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-sm font-bold transition-all ${tab === key ? 'bg-yellow-500 text-black shadow-sm shadow-yellow-500/20' : 'text-gray-600 hover:bg-gray-100'}`}
              >
                <Icon size={18} className={tab === key ? 'text-black' : 'text-yellow-500'} />
                <span className="truncate">{label}</span>
                {navBadgeCounts[key] > 0 && (
                  <span className={`ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[8px] font-black ${tab === key ? 'bg-black text-yellow-500' : 'bg-yellow-500 text-black'}`}>
                    {navBadgeCounts[key] > 9 ? '9+' : navBadgeCounts[key]}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="border-t border-gray-200 px-3 pb-5 pt-3">
            <button
              type="button"
              onClick={signOut}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-sm font-bold text-gray-500 transition-all hover:bg-gray-100 hover:text-red-600"
            >
              <LogOut size={18} /> Sign out
            </button>
          </div>
        </aside>
      )}
      <header className="sticky top-0 z-40 border-b border-zinc-200 bg-white/90 pt-16 backdrop-blur-md md:ml-64 md:pt-0">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-3 px-3 py-4 sm:gap-4 sm:px-5 md:px-8">
          <div className="flex min-w-0 items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-zinc-900 text-amber-300"><Flame size={21} /></span><div className="min-w-0"><p className="text-xs font-black uppercase tracking-[0.18em]">Kurax · Internal</p><p className="text-xs text-zinc-500">Shisha Department</p></div></div>
          <div className="flex max-w-full flex-wrap items-center gap-2 sm:gap-3"><span className="hidden text-right sm:block"><span className="block text-sm font-bold">{session.name}</span><span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">{role.replaceAll('_', ' ')}</span></span><Button tone="quiet" onClick={loadData} className="min-h-10 px-2.5 text-xs sm:px-3.5 sm:text-sm"><RefreshCw size={15} /> Refresh</Button><Button tone="quiet" onClick={signOut} className="min-h-10 px-2.5 text-xs sm:px-3.5 sm:text-sm"><LogOut size={15} /> Sign out</Button></div>
        </div>
      </header>
      <div className="mx-auto min-w-0 max-w-[1440px] px-3 py-5 sm:px-5 md:ml-64 md:px-8 md:py-8">
        <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-amber-700">{isHod ? 'Department control' : isWaiter ? 'Floor service' : isChef ? 'Preparation station' : 'Management visibility'}</p><h1 className="mt-1 text-2xl font-black tracking-tight sm:text-3xl">{isHod ? 'Shisha station' : isWaiter ? 'Shisha Waiter' : isChef ? 'Mixer orders' : 'Shisha sales'}</h1></div>
          <div className="text-xs font-medium text-zinc-500">Separate from restaurant orders and cashiering</div>
        </div>

        <div>
          <nav
            id="shisha-workspace-navigation"
            className={`mb-6 ${isSidebarNav
              ? 'hidden'
              : 'flex gap-1 overflow-x-auto border-b border-zinc-200'}`}
            aria-label="Shisha workspace"
          >
            {navItems.map(([key, label, Icon]) => (
              <NavLink
                key={key}
                to={getShishaTabUrl(role, key)}
                end
                onClick={() => setIsMobileNavOpen(false)}
                aria-label={navBadgeLabel(key, label)}
                className={`flex items-center gap-2 text-sm font-bold transition ${isSidebarNav
                  ? `w-full rounded-lg border-l-4 px-3 py-3 text-left ${tab === key ? 'border-amber-600 bg-amber-50 text-zinc-950' : 'border-transparent text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900'}`
                  : `shrink-0 border-b-2 px-4 py-3 ${tab === key ? 'border-amber-600 text-zinc-950' : 'border-transparent text-zinc-500 hover:text-zinc-900'}`}
                `}
              >
                <Icon size={16} />{label}
                {navBadgeCounts[key] > 0 && <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-yellow-300 px-1.5 py-0.5 text-[10px] font-black leading-none text-zinc-950">{navBadgeCounts[key] > 99 ? '99+' : navBadgeCounts[key]}</span>}
              </NavLink>
            ))}
          </nav>

          <div className="min-w-0">
            {(error || message) && <div className={`mb-5 flex min-w-0 items-start justify-between gap-3 rounded-lg border px-3 py-3 text-sm sm:px-4 ${error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`} role="status"><span className="min-w-0 break-words">{error || message}</span><button onClick={() => { setError(''); setMessage(''); }} aria-label="Dismiss" className="shrink-0 font-bold">×</button></div>}

        {tab === 'take-order' && isWaiter && (
          <div className="min-w-0">
            <section className="min-w-0">
              <div className="mb-3 flex flex-col items-start justify-between gap-1 sm:flex-row sm:items-end sm:gap-3">
                <div><h2 className="text-lg font-black">Available packages</h2><p className="text-sm text-zinc-500">Only published Shisha products appear here.</p></div>
                <span className="shrink-0 text-xs font-semibold text-zinc-500">{activePackages.length} available</span>
              </div>
              <div className="mb-3 flex w-full max-w-[440px] items-center gap-3">
                <label className="relative min-w-0 flex-1">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="search"
                    aria-label="Search Shisha packages"
                    placeholder="Search packages..."
                    value={packageSearch}
                    onChange={event => setPackageSearch(event.target.value)}
                    className="w-full rounded-lg border border-zinc-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setIsCartOpen(true)}
                  aria-label={`Open order cart, ${cart.reduce((sum, item) => sum + item.quantity, 0)} items`}
                  className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-400 text-zinc-950 transition hover:bg-amber-300"
                >
                  <ShoppingCart size={21} />
                  {cart.length > 0 && (
                    <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-zinc-900 px-1 text-[10px] font-black text-white">
                      {cart.reduce((sum, item) => sum + item.quantity, 0)}
                    </span>
                  )}
                </button>
              </div>
              {filteredPackages.length ? (
                <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
                  {filteredPackages.map(product => {
                    const item = cart.find(entry => entry.id === product.id);
                    return (
                      <article key={product.id} className="min-w-0 overflow-hidden rounded-xl border border-zinc-200 bg-white">
                        {product.image_url ? (
                          <button
                            type="button"
                            onClick={() => setSelectedPackageImage({ src: `${API_URL}${product.image_url}`, name: product.name })}
                            aria-label={`View image for ${product.name}`}
                            className="block h-40 w-full cursor-zoom-in overflow-hidden sm:h-48 lg:h-64"
                          >
                            <img src={`${API_URL}${product.image_url}`} alt={product.name} className="h-full w-full object-cover" />
                          </button>
                        ) : (
                          <div className="grid h-40 place-items-center bg-[#e6e0d4] text-amber-800 sm:h-48 lg:h-64"><Flame size={32} /></div>
                        )}
                        <div className="p-4">
                          <div className="flex items-start justify-between gap-2 sm:gap-3"><h3 className="min-w-0 flex-1 break-words font-bold">{product.name}</h3><span className="shrink-0 whitespace-nowrap text-sm font-black text-amber-800">{money(product.price)}</span></div>
                          <p className="mt-1 min-h-10 text-xs leading-5 text-zinc-500">{product.description || 'Shisha package'}</p>
                          <div className="mt-3 flex items-center justify-between"><span className="text-xs font-semibold text-zinc-500">Quantity</span><div className="flex items-center gap-2 sm:gap-3"><button type="button" onClick={() => updateCart(product, (item?.quantity || 0) - 1)} className="h-8 w-8 shrink-0 rounded-md border border-zinc-200 font-bold">−</button><span className="w-4 text-center text-sm font-bold">{item?.quantity || 0}</span><button type="button" onClick={() => updateCart(product, (item?.quantity || 0) + 1)} className="h-8 w-8 shrink-0 rounded-md bg-zinc-900 text-white font-bold">+</button></div></div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <Empty text={activePackages.length ? `No packages match "${packageSearch.trim()}".` : 'No published packages are currently available.'} />
              )}
            </section>
          </div>
        )}

        {tab === 'performance-hub' && isWaiter && (
          <PerformanceHubPanel
            performance={performance}
            creditSummaryCredits={creditSummaryCredits}
            creditSummaryPeriod={creditSummaryPeriod}
            setCreditSummaryPeriod={setCreditSummaryPeriod}
            creditSummaryDate={creditSummaryDate}
            setCreditSummaryDate={setCreditSummaryDate}
            creditSummaryMonth={creditSummaryMonth}
            setCreditSummaryMonth={setCreditSummaryMonth}
            businessDate={reportBusinessDate}
            staffName={session.name}
          />
        )}

        {(tab === 'station' || tab === 'my-orders') && (isHod || isWaiter || isChef) && (
          <section className="min-w-0">
            {isWaiter && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-black">Your Shisha orders</h2>
                <div className="inline-flex flex-wrap gap-1 rounded-full bg-zinc-100 p-1" role="group" aria-label="Shisha waiter order status">
                  {[
                    ['live', 'Live', waiterOrderGroups.live.length, 'bg-amber-400 text-zinc-950'],
                    ['served', 'Served', waiterOrderGroups.served.length, 'bg-blue-600 text-white'],
                    ['paid', 'Paid', waiterOrderGroups.paid.length, 'bg-emerald-600 text-white'],
                    ['credit', 'Credit', waiterOrderGroups.credit.length, 'bg-purple-600 text-white'],
                  ].map(([key, label, count, activeStyle]) => {
                    const isActive = waiterOrderFilter === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setWaiterOrderFilter(key)}
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${isActive ? `${activeStyle} shadow-sm` : 'text-zinc-500 hover:text-zinc-900'}`}
                      >
                        {label}
                        {count > 0 && <span className={`text-[10px] ${isActive ? 'opacity-80' : 'opacity-70'}`}>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                {!isWaiter && <h2 className="text-lg font-black">{isHod ? 'My Production' : 'My assigned production'}</h2>}
                <p className="text-sm text-zinc-500">Updates automatically every 12 seconds.</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {isHod && <label className="relative block w-full sm:w-48"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" /><input aria-label="Search tables" type="search" placeholder="Search table..." value={tableSearch} onChange={event => setTableSearch(event.target.value)} className="w-full min-w-0 rounded-lg border border-zinc-200 bg-white py-2 pl-9 pr-3 text-sm" /></label>}
                {isHod ? (
                  <div className="inline-flex rounded-full bg-zinc-100 p-1" role="group" aria-label="Filter Shisha orders">
                    {[
                      ['incoming', 'Incoming', orderGroups.incoming.length],
                      ['fully-paid', 'Fully Paid', orderGroups.fullyPaid.length],
                    ].map(([key, label, count]) => (
                      <button key={key} type="button" aria-pressed={orderQueueFilter === key} onClick={() => setOrderQueueFilter(key)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition ${orderQueueFilter === key ? 'bg-white text-zinc-950 shadow-sm' : 'text-zinc-500 hover:text-zinc-900'}`}>
                        {label}<span className="text-[10px] opacity-70">{count}</span>
                      </button>
                    ))}
                  </div>
                ) : <span className="rounded-full bg-zinc-200 px-3 py-1 text-xs font-bold">{visibleOrders.length} orders</span>}
              </div>
            </div>
            {visibleOrders.length ? <div className={isWaiter
              ? 'grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
              : 'grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-4'}>{visibleOrders.map(order => isWaiter
              ? <ShishaWaiterOrderCard key={order.id} order={order} token={session.token} runAction={runAction} busy={busy} />
              : <OrderCard key={order.id} order={order} role={role} staffId={session.id} token={session.token} runAction={runAction} refreshData={loadData} busy={busy} />)}</div> : <Empty text={emptyOrdersMessage} />}
          </section>
        )}

        {tab === 'production' && (isChef || isHod || canReport) && (
          <section className="rounded-xl border border-zinc-200 bg-white p-5">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
              <div><h2 className="text-lg font-black">{isHod ? productionScope === 'mine' ? 'My claimed production history' : 'All Shisha production history' : isChef ? 'My production history' : 'Staff production history'}</h2><p className="text-sm text-zinc-500">{isHod ? productionScope === 'mine' ? 'Only Shisha work claimed by your HOD account is included.' : 'Production history claimed by all Shisha staff.' : 'Shisha production records, separate from restaurant station data.'}</p></div>
              <div className="flex flex-wrap gap-2">
                {['today', 'yesterday', 'week', 'month', 'custom'].map(mode => <button key={mode} onClick={() => chooseProductionMode(mode)} className={`rounded-lg px-3 py-2 text-xs font-bold capitalize ${productionMode === mode ? 'bg-zinc-900 text-white' : 'border border-zinc-200 text-zinc-600'}`}>{mode === 'week' ? 'This week' : mode === 'month' ? 'This month' : mode}</button>)}
                {isHod && <>
                  <button type="button" onClick={() => setProductionScope('mine')} aria-pressed={productionScope === 'mine'} className={`rounded-lg border px-3 py-2 text-xs font-bold ${productionScope === 'mine' ? 'border-zinc-900 bg-zinc-900 text-white' : 'text-zinc-600'}`}>My claimed work</button>
                  <button type="button" onClick={() => setProductionScope('team')} aria-pressed={productionScope === 'team'} className={`rounded-lg border px-3 py-2 text-xs font-bold ${productionScope === 'team' ? 'border-zinc-900 bg-zinc-900 text-white' : 'text-zinc-600'}`}>All Shisha staff</button>
                </>}
                <button onClick={() => loadData()} className="rounded-lg border px-3 py-2 text-xs font-bold">Apply</button>
                <Button tone="quiet" disabled={!productionHistory.records?.length} onClick={downloadProductionPdf}><Download size={14} /> PDF</Button>
                <Button tone="quiet" disabled={!productionHistory.records?.length} onClick={downloadProductionCsv}><Download size={14} /> CSV</Button>
              </div>
            </div>
            {productionMode === 'custom' && <div className="mb-4 flex flex-wrap gap-3"><Field label="From" type="date" value={productionFrom} onChange={event => setProductionFrom(event.target.value)} /><Field label="To" type="date" value={productionTo} onChange={event => setProductionTo(event.target.value)} /></div>}
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Orders handled <b className="block text-lg">{productionHistory.totals?.orders_handled || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items claimed <b className="block text-lg">{productionHistory.totals?.items_claimed || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items started <b className="block text-lg">{productionHistory.totals?.items_started || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items completed <b className="block text-lg">{productionHistory.totals?.items_completed || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Quantity claimed <b className="block text-lg">{productionHistory.totals?.quantity_claimed || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Quantity completed <b className="block text-lg">{productionHistory.totals?.quantity_completed || 0}</b></p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {(productionHistory.records || []).map(item => (
                <article key={item.work_id} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-black uppercase tracking-wide text-amber-800">Order #{item.order_id} · Table {item.table_id || '-'}</p>
                      <h3 className="mt-1 font-black">{item.item_name}</h3>
                    </div>
                    <span className="shrink-0 rounded-full bg-zinc-100 px-2.5 py-1 text-[10px] font-black uppercase">{item.status}</span>
                  </div>
                  {item.notes && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-zinc-600">{item.notes}</p>}
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <p className="rounded-lg bg-zinc-50 p-2">Quantity <b className="mt-1 block text-base">{item.quantity}</b></p>
                    <p className="rounded-lg bg-zinc-50 p-2">Completed <b className="mt-1 block text-base">{item.completed_quantity}</b></p>
                  </div>
                  <p className="mt-3 text-xs font-semibold text-zinc-600">{item.staff_name || 'Former staff'}</p>
                  <p className="mt-1 text-[10px] text-zinc-500">Claimed {item.claimed_at ? new Date(item.claimed_at).toLocaleString() : '-'}</p>
                </article>
              ))}
              {!productionHistory.records?.length && <p className="col-span-full py-6 text-sm text-zinc-500">No Shisha production work was claimed in this period.</p>}
            </div>
          </section>
        )}

        {tab === 'voids' && isHod && <VoidRequestsPanel requests={voidRequests} token={session.token} runAction={runAction} busy={busy} />}
        {tab === 'packages' && isHod && (
          <section><div className="mb-4 flex items-end justify-between"><div><h2 className="text-lg font-black">Package catalogue</h2><p className="text-sm text-zinc-500">Internal products. Publishing never makes a package public.</p></div><Button tone="accent" onClick={() => setPackageForm({ name: '', description: '', price: '', published: false, is_available: true })}><Plus size={16} /> New package</Button></div>
            {packageForm && <form onSubmit={savePackage} className="mb-5 grid gap-4 rounded-xl border border-amber-200 bg-amber-50/70 p-5 md:grid-cols-2"><Field name="name" label="Package name" defaultValue={packageForm.name} required /><Field name="price" label="Price (UGX)" type="number" min="0" step="1" defaultValue={packageForm.price} required /><label className="grid gap-1.5 text-xs font-semibold text-zinc-600">Description<textarea name="description" rows="2" defaultValue={packageForm.description} className="rounded-lg border border-zinc-200 px-3 py-2 text-sm" /></label><label className="grid gap-1.5 text-xs font-semibold text-zinc-600">Package image<input name="image" type="file" accept="image/png,image/jpeg,image/webp" className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm" /></label><div className="flex flex-wrap gap-5 text-sm"><label className="flex items-center gap-2"><input name="published" type="checkbox" defaultChecked={packageForm.published} /> Published for Shisha staff</label><label className="flex items-center gap-2"><input name="is_available" type="checkbox" defaultChecked={packageForm.is_available} /> Available</label></div><div className="flex gap-2 md:col-span-2"><Button type="submit" tone="accent" disabled={busy}>Save package</Button><Button tone="quiet" onClick={() => setPackageForm(null)}>Cancel</Button></div></form>}
            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white"><div className="grid grid-cols-[1fr_auto_auto] gap-4 border-b border-zinc-100 px-4 py-3 text-[10px] font-black uppercase tracking-widest text-zinc-400"><span>Package</span><span>Price</span><span>Visibility</span></div>{packages.map(product => <div key={product.id} className="grid grid-cols-[1fr_auto_auto] items-center gap-4 border-b border-zinc-100 px-4 py-4 last:border-0"><div><p className="font-bold">{product.name}</p><p className="text-xs text-zinc-500">{product.description || 'No description'} · internal only</p></div><span className="text-sm font-semibold">{money(product.price)}</span><div className="flex items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${product.published && product.is_available ? 'bg-emerald-100 text-emerald-800' : 'bg-zinc-100 text-zinc-600'}`}>{product.published && product.is_available ? 'Live internally' : 'Hidden'}</span><button onClick={() => setPackageForm(product)} className="text-xs font-bold text-amber-800 underline">Edit</button></div></div>)}{!packages.length && <Empty text="Create your first package." />}</div>
          </section>
        )}

        {tab === 'payments' && isHod && <PaymentPanel requests={paymentRequests} queueRequests={paymentRequestGroups.pending} orders={orders} token={session.token} inputs={paymentInputs} setInputs={setPaymentInputs} runAction={runAction} busy={busy} confirmedBy={session.name} setReceipt={setReceipt} />}

        {tab === 'credit-ledger' && isHod && (
          <CreditLedgerPanel
            requests={paymentRequestGroups.credit}
            onSelect={id => navigate(`/shisha/payments/${id}?from=credit-ledger`)}
          />
        )}

        {tab === 'closed-orders' && isHod && <ClosedOrdersPanel orders={hodOrderGroups.closed} />}

        {tab === 'view-tables' && isHod && (
          <TablesOverviewPanel
            groups={hodOrderGroups}
            filter={tableViewFilter}
            setFilter={setTableViewFilter}
            onRefresh={loadData}
          />
        )}

        {tab === 'team' && isHod && (
          <section className="grid gap-5 xl:grid-cols-[340px_1fr]"><form onSubmit={saveStaff} className="h-fit rounded-xl border border-zinc-200 bg-white p-5"><h2 className="text-lg font-black">Add Shisha staff</h2><p className="mb-4 mt-1 text-sm text-zinc-500">Separate department login and PIN.</p><div className="grid gap-3"><Field label="Full name" value={staffForm.name} onChange={event => setStaffForm({ ...staffForm, name: event.target.value })} required /><Field label="Email" type="email" value={staffForm.email} onChange={event => setStaffForm({ ...staffForm, email: event.target.value })} required /><label className="grid gap-1.5 text-xs font-semibold text-zinc-600">4-8 digit PIN<div className="flex gap-2"><input type={showStaffPin ? 'text' : 'password'} inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8} value={staffForm.pin} onChange={event => setStaffForm({ ...staffForm, pin: event.target.value.replace(/\\D/g, '') })} required className="min-w-0 flex-1 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm outline-none focus:border-amber-500" /><button type="button" title="Generate 4-digit PIN" aria-label="Generate 4-digit PIN" onClick={() => { const values = new Uint32Array(1); window.crypto.getRandomValues(values); setStaffForm({ ...staffForm, pin: String(1000 + (values[0] % 9000)) }); setShowStaffPin(true); }} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-zinc-200 text-zinc-600 hover:bg-zinc-50"><RefreshCw size={15} /></button><button type="button" title={showStaffPin ? 'Hide PIN' : 'Show PIN'} aria-label={showStaffPin ? 'Hide PIN' : 'Show PIN'} onClick={() => setShowStaffPin(!showStaffPin)} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-zinc-200 text-zinc-600 hover:bg-zinc-50">{showStaffPin ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label><label className="grid gap-1.5 text-xs font-semibold text-zinc-600">Role<select value={staffForm.role} onChange={event => setStaffForm({ ...staffForm, role: event.target.value })} className="rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-sm"><option value="SHISHA_WAITER">Shisha Waiter</option><option value="SHISHA_CHEF">Shisha Chef / Mixer</option></select></label><Button type="submit" tone="accent" disabled={busy}><Plus size={16} /> Create account</Button></div></form>
            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
              <div className="border-b border-zinc-100 px-5 py-4"><h2 className="font-black">Department accounts</h2></div>
              {staff.map(person => (
                <div key={person.id} className="border-b border-zinc-100 px-5 py-4 last:border-0">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-bold">{person.name}</p>
                      <p className="text-xs text-zinc-500">{person.email} · {person.role.replaceAll('_', ' ')}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className={`text-xs font-bold ${person.is_active ? 'text-emerald-700' : 'text-zinc-400'}`}>{person.is_active ? 'Active' : 'Inactive'}</span>
                      {person.role !== 'SHISHA_HOD' && <>
                        <button disabled={busy} onClick={() => editStaffPin(person)} className="text-xs font-bold text-amber-800 underline">{editingStaffId === person.id ? 'Cancel PIN edit' : 'Edit PIN'}</button>
                        <button disabled={busy} onClick={() => runAction(() => request(`/staff/${person.id}`, session.token, { method: 'PATCH', body: { is_active: !person.is_active } }), 'Account updated.')} className="text-xs font-bold text-amber-800 underline">{person.is_active ? 'Deactivate' : 'Activate'}</button>
                      </>}
                    </div>
                  </div>
                  {editingStaffId === person.id && (
                    <form onSubmit={event => saveStaffPin(event, person)} className="mt-4 flex flex-wrap items-end gap-3">
                      <label className="grid gap-1.5 text-xs font-semibold text-zinc-600">
                        New 4-8 digit PIN
                        <input
                          type={showStaffEditPin ? 'text' : 'password'}
                          inputMode="numeric"
                          pattern="[0-9]{4,8}"
                          maxLength={8}
                          value={staffEditPin}
                          onChange={event => setStaffEditPin(event.target.value.replace(/\D/g, ''))}
                          required
                          className="w-44 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm outline-none focus:border-amber-500"
                        />
                      </label>
                      <Button type="button" tone="quiet" disabled={busy} onClick={() => {
                        const values = new Uint32Array(1);
                        window.crypto.getRandomValues(values);
                        setStaffEditPin(String(1000 + (values[0] % 9000)));
                        setShowStaffEditPin(true);
                      }}><RefreshCw size={15} /> Generate PIN</Button>
                      <Button type="button" tone="quiet" disabled={busy || !staffEditPin} onClick={() => setShowStaffEditPin(value => !value)}>
                        {showStaffEditPin ? <EyeOff size={15} /> : <Eye size={15} />} {showStaffEditPin ? 'Hide' : 'Show'}
                      </Button>
                      <Button type="submit" tone="accent" disabled={busy || !staffEditPin}>Update PIN</Button>
                    </form>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'setup' && isDirector && <section className="max-w-2xl rounded-xl border border-zinc-200 bg-white p-6"><h2 className="text-xl font-black">Establish Shisha HOD access</h2><p className="my-2 text-sm text-zinc-500">Create the initial department administrator. The HOD will manage waiter and mixer accounts.</p><form onSubmit={saveStaff} className="mt-5 grid gap-4 sm:grid-cols-2"><Field label="Full name" value={staffForm.name} onChange={event => setStaffForm({ ...staffForm, name: event.target.value, role: 'SHISHA_HOD' })} required /><Field label="Email" type="email" value={staffForm.email} onChange={event => setStaffForm({ ...staffForm, email: event.target.value, role: 'SHISHA_HOD' })} required /><Field label="4-8 digit PIN" inputMode="numeric" pattern="[0-9]{4,8}" value={staffForm.pin} onChange={event => setStaffForm({ ...staffForm, pin: event.target.value, role: 'SHISHA_HOD' })} required /><div className="flex items-end"><Button type="submit" tone="accent" disabled={busy}>Create HOD account <ArrowRight size={16} /></Button></div></form></section>}

        {tab === 'reports' && canReport && <ReportsPanel report={report} mode={reportMode} setMode={chooseReportMode} from={reportFrom} to={reportTo} setFrom={setReportFrom} setTo={setReportTo} reportMonth={reportMonth} setReportMonth={value => { if (!value) return; setReportMonth(value); const [from, to] = rangeForMonth(value); setReportFrom(from); setReportTo(to); }} onDownload={downloadShishaReport} />}
          </div>
        </div>
      </div>
      </main>
      {isCartOpen && isWaiter && tab === 'take-order' && (
        <div
          className="fixed inset-0 z-[1400] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
          onClick={() => setIsCartOpen(false)}
          role="presentation"
        >
          <form
            onSubmit={submitOrder}
            onClick={event => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shisha-cart-title"
            className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-100 px-4 py-4 sm:px-5">
              <div>
                <h2 id="shisha-cart-title" className="text-lg font-black">Your order</h2>
                <p className="text-xs text-zinc-500">{cart.reduce((sum, item) => sum + item.quantity, 0)} items</p>
              </div>
              <button
                type="button"
                onClick={() => setIsCartOpen(false)}
                aria-label="Close order cart"
                className="grid h-9 w-9 place-items-center rounded-lg bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
              >
                <X size={18} />
              </button>
            </div>
            <div className="grid gap-4 overflow-y-auto p-4 sm:p-5">
              <Field label="Table number" value={table} onChange={event => setTable(event.target.value)} placeholder="e.g. 5" required />
              <p className="-mt-2 text-xs text-zinc-500">
                Items join your open, unpaid Shisha order for this table today. Served or payment-requested orders start a new ticket.
              </p>
              <label className="grid gap-1.5 text-xs font-semibold text-zinc-600">
                Order notes
                <textarea
                  value={orderNotes}
                  onChange={event => setOrderNotes(event.target.value)}
                  rows="3"
                  className="rounded-lg border border-zinc-200 px-3 py-2.5 text-sm font-medium outline-none focus:border-amber-500"
                  placeholder="Optional preparation notes"
                />
              </label>
              <div className="border-t border-zinc-100 pt-3">
                {cart.length ? (
                  <div className="space-y-3">
                    {cart.map(item => {
                      const itemName = item.name
                        || item.package_name
                        || packages.find(product => String(product.id) === String(item.id))?.name
                        || 'Shisha package';
                      return (
                        <div key={item.id} className="flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <p className="break-words text-sm font-bold text-zinc-900">{itemName}</p>
                              <button
                                type="button"
                                onClick={() => updateCart(item, 0)}
                                aria-label={`Remove ${itemName} from cart`}
                                title="Remove from cart"
                                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-rose-50 text-rose-600 transition hover:bg-rose-100"
                              >
                                <Trash2 size={15} />
                              </button>
                            </div>
                            <p className="text-xs text-zinc-500">{money(Number(item.price) * item.quantity)}</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={() => updateCart(item, item.quantity - 1)}
                              aria-label={`Decrease ${itemName} quantity`}
                              className="grid h-8 w-8 place-items-center rounded-md border border-zinc-200 font-bold"
                            >−</button>
                            <span className="w-4 text-center text-sm font-bold">{item.quantity}</span>
                            <button
                              type="button"
                              onClick={() => updateCart(item, item.quantity + 1)}
                              aria-label={`Increase ${itemName} quantity`}
                              className="grid h-8 w-8 place-items-center rounded-md bg-zinc-900 font-bold text-white"
                            >+</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="py-3 text-sm text-zinc-400">Your order is empty.</p>
                )}
              </div>
            </div>
            <div className="shrink-0 border-t border-zinc-100 bg-white p-4 sm:p-5">
              <div className="mb-4 flex justify-between font-black">
                <span>Total</span>
                <span>{money(totalInCart)}</span>
              </div>
              <button
                type="submit"
                disabled={busy || !cart.length}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-400 px-4 py-3 text-sm font-bold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Send to station <ArrowRight size={16} />
              </button>
            </div>
          </form>
        </div>
      )}
      <ReceiptPrint receipt={receipt} onClose={() => setReceipt(null)} />
      {selectedPackageImage && (
        <div
          className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/90 p-4"
          onClick={() => setSelectedPackageImage(null)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedPackageImage.name} image preview`}
            className="relative flex max-h-full max-w-full items-center justify-center"
            onClick={event => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSelectedPackageImage(null)}
              aria-label="Close image preview"
              className="absolute -right-2 -top-2 z-10 rounded-full bg-white p-2 text-zinc-900 shadow-lg sm:right-0 sm:top-0 sm:m-3"
            >
              <X size={20} />
            </button>
            <img src={selectedPackageImage.src} alt={selectedPackageImage.name} className="max-h-[90vh] max-w-[94vw] object-contain" />
          </div>
        </div>
      )}
    </>
  );
}

function Empty({ text }) {
  return <div className="rounded-xl border border-dashed border-zinc-300 bg-white/60 px-5 py-14 text-center text-sm font-medium text-zinc-500">{text}</div>;
}

function OrderCard({ order, role, staffId, token, runAction, refreshData, busy }) {
  const [history, setHistory] = useState(null);
  const [claimPin, setClaimPin] = useState('');
  const [claimingItemId, setClaimingItemId] = useState(null);
  const [orderClaimPin, setOrderClaimPin] = useState('');
  const doPost = (endpoint, body, message) => runAction(() => request(endpoint, token, { method: 'POST', body }), message);
  const claimOrder = async event => {
    event.preventDefault();
    const claimed = await doPost(`/orders/${order.id}/claim`, { pin: orderClaimPin }, 'PIN verified. Order claimed.');
    if (claimed) setOrderClaimPin('');
  };
  const hasAnyClaimedWork = (order.items || []).some(item => item.production_staff_id);
  const openStationItems = getOpenStationItems(order);
  const canClaimStationItem = ['SHISHA_HOD', 'SHISHA_CHEF'].includes(role);
  const itemsAwaitingNotification = openStationItems.filter(item => {
    const status = String(item.production_status || '').toLowerCase();
    const notificationStatus = String(item.notification_status || '').toLowerCase();
    return Boolean(item.production_work_id)
      && ['claimed', 'preparing', 'completed'].includes(status)
      && !item.notified_at
      && !['sent', 'sending'].includes(notificationStatus);
  });
  const notifyWaiterItem = async item => {
    const status = String(item.production_status || '').toLowerCase();
    if (status === 'claimed') {
      await request(`/production/work/${item.production_work_id}/status`, token, {
        method: 'PATCH',
        body: { status: 'Preparing' },
      });
    }
    if (['claimed', 'preparing'].includes(status)) {
      await request(`/production/work/${item.production_work_id}/status`, token, {
        method: 'PATCH',
        body: { status: 'Completed' },
      });
    }
    return request(`/production/work/${item.production_work_id}/notify`, token, {
      method: 'POST',
      body: {},
    });
  };
  const notifyWaiter = item => runAction(async () => {
    try {
      return await notifyWaiterItem(item);
    } catch (error) {
      await refreshData();
      throw error;
    }
  }, 'The Shisha item was marked ready and the waiter was notified.');
  const notifyAllWaiters = () => runAction(async () => {
    let notifiedCount = 0;
    const failures = [];
    for (const item of itemsAwaitingNotification) {
      try {
        await notifyWaiterItem(item);
        notifiedCount += 1;
      } catch (notifyError) {
        failures.push(`${item.name || 'Item'}: ${notifyError.message}`);
      }
    }
    if (failures.length) {
      await refreshData();
      throw new Error(`Notified ${notifiedCount} of ${itemsAwaitingNotification.length} items. ${failures.join('; ')}`);
    }
    return notifiedCount;
  }, count => `Waiter notified for all ${count} Shisha items.`);
  const displayedItems = canClaimStationItem ? openStationItems : (order.items || []);
  const total = money(order.total_amount);
  return (
    <article className="min-w-0 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="break-words text-xs font-black uppercase tracking-widest text-amber-800">{order.reference || `SH-${String(order.id).padStart(4, '0')}`} · Table {order.table_id}</p><h3 className="mt-1 break-words text-xl font-black">{total}</h3></div><span className="max-w-full rounded-full bg-zinc-100 px-3 py-1 text-[10px] font-black uppercase tracking-wider">{String(order.order_status).replaceAll('_', ' ')}</span></div>
      <div className="my-4 space-y-3 border-y border-zinc-100 py-3">
        {role === 'SHISHA_HOD' && itemsAwaitingNotification.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-xs font-bold text-emerald-900">
              Notify the waiter for all {itemsAwaitingNotification.length} items
            </p>
            <Button tone="dark" disabled={busy} onClick={notifyAllWaiters}>
              <BellRing size={14} /> {busy ? 'Notifying…' : 'Notify all'}
            </Button>
          </div>
        )}
        {displayedItems.map((item, index) => {
        const approvedQuantity = Number(item.approved_void_quantity || 0);
        const pendingQuantity = Number(item.pending_void_quantity || 0);
        return <div key={item.id || index} className="border-b border-zinc-100 pb-3 last:border-0 last:pb-0">
          <div className="flex min-w-0 flex-wrap justify-between gap-1 text-sm"><span className="min-w-0 flex-1 break-words">{item.quantity} × {item.name}</span><span className="shrink-0 font-semibold">{money(item.line_total)}</span></div>
          {item.production_status && <p className="mt-1 text-xs text-zinc-500">
            {item.production_status === 'Completed' ? 'Ready' : item.production_status}
            {item.production_staff_name ? ` · ${item.production_staff_name}` : ' · Unclaimed'}
            {item.claimed_at ? ` · Claimed ${new Date(item.claimed_at).toLocaleString()}` : ''}
          </p>}
          {canClaimStationItem && item.production_status === 'Unclaimed' && claimingItemId === item.id && (
            <form onSubmit={async event => {
              event.preventDefault();
              const succeeded = await runAction(
                () => request(`/production/work/${item.production_work_id}/claim`, token, {
                  method: 'POST',
                  body: { pin: claimPin },
                }),
                `${item.name} claimed by you.`
              );
              if (succeeded) {
                setClaimingItemId(null);
                setClaimPin('');
              }
            }} className="mt-2 flex flex-wrap items-center gap-2">
              <input aria-label={`Your Shisha PIN for ${item.name}`} type="password" inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8} required value={claimPin} onChange={event => setClaimPin(event.target.value.replace(/\D/g, ''))} placeholder="Your Shisha PIN" className="w-32 rounded-md border border-zinc-200 px-2 py-1.5 text-xs tracking-widest" />
              <Button type="submit" tone="accent" disabled={busy}>Verify PIN</Button>
              <Button type="button" tone="quiet" disabled={busy} onClick={() => { setClaimingItemId(null); setClaimPin(''); }}>Cancel</Button>
            </form>
          )}
          {canClaimStationItem && item.production_status === 'Unclaimed' && claimingItemId !== item.id && (
            <div className="mt-2"><Button tone="quiet" disabled={busy} onClick={() => setClaimingItemId(item.id)}>Claim item</Button></div>
          )}
          {role === 'SHISHA_HOD' && ['Claimed', 'Preparing', 'Completed'].includes(item.production_status) && !item.notified_at && (
            <div className="mt-2"><Button tone="dark" disabled={busy} onClick={() => notifyWaiter(item)}>Notify waiter</Button></div>
          )}
          {role === 'SHISHA_HOD' && item.notified_at && <p className="mt-1 text-xs font-semibold text-emerald-700">Waiter notified</p>}
          {(approvedQuantity > 0 || pendingQuantity > 0) && <p className="mt-1 text-xs text-zinc-500">{approvedQuantity > 0 && `${approvedQuantity} approved void`}{approvedQuantity > 0 && pendingQuantity > 0 ? ' · ' : ''}{pendingQuantity > 0 && `${pendingQuantity} pending approval`}</p>}
        </div>;
      })}
      </div>
      <div className="grid min-w-0 gap-1 break-words text-xs text-zinc-500"><span>Waiter: {order.waiter_name}</span>{order.chef_name && <span>Mixer: {order.chef_name}</span>}{order.notes && <span>Note: {order.notes}</span>}<span>Payment: {String(order.payment_status).replaceAll('_', ' ')} · paid {money(order.amount_paid)} · due {money(order.outstanding_amount)}</span></div>
      <div className="mt-4 flex flex-wrap gap-2">
        {role === 'SHISHA_CHEF' && ((order.order_status === 'PENDING' && !order.assigned_chef_id && !hasAnyClaimedWork) || (order.order_status === 'ASSIGNED' && Number(order.assigned_chef_id) === Number(staffId))) && <form onSubmit={claimOrder} className="flex flex-wrap items-center gap-2"><input aria-label={`Mixer PIN to claim order ${order.reference || order.id}`} type="password" inputMode="numeric" pattern="[0-9]{4,8}" minLength={4} maxLength={8} required value={orderClaimPin} onChange={event => setOrderClaimPin(event.target.value.replace(/\D/g, ''))} placeholder="Mixer PIN" disabled={busy} className="w-32 rounded-lg border border-zinc-200 px-3 py-2 text-sm tracking-widest disabled:opacity-50" /><Button type="submit" tone="accent" disabled={busy}>Verify PIN</Button></form>}
        {role === 'SHISHA_CHEF' && ['ASSIGNED', 'PREPARING'].includes(order.order_status) && Number(order.assigned_chef_id) === Number(staffId) && <Button tone="accent" disabled={busy} onClick={() => doPost(`/orders/${order.id}/ready`, {}, result => result.notification_sent ? 'Shisha waiter notified; order marked ready.' : 'Order marked ready, but the waiter push was not delivered. Check that their device notifications are enabled.')}>Notify Shisha waiter</Button>}
        <button onClick={async () => { try { setHistory(await request(`/orders/${order.id}/history`, token)); } catch { setHistory([]); } }} className="px-2 text-xs font-bold text-zinc-500 underline">History</button>
      </div>
      {history && <div className="mt-4 border-t border-zinc-100 pt-3">{history.map(item => <p key={item.id} className="py-1 text-xs text-zinc-500"><strong className="text-zinc-800">{item.to_status.replaceAll('_', ' ')}</strong> · {item.actor_name} · {new Date(item.created_at).toLocaleString()}{item.notes ? ` · ${item.notes}` : ''}</p>)}</div>}
    </article>
  );
}

function ShishaWaiterOrderCard({ order, token, runAction, busy }) {
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState(null);
  const [voidReasons, setVoidReasons] = useState({});
  const [voidingItemId, setVoidingItemId] = useState(null);
  const orderItems = order.items || [];
  const items = orderItems.flatMap(item => {
    const units = Array.isArray(item.unit_payment_data) && item.unit_payment_data.length
      ? item.unit_payment_data
      : Array.from({ length: Math.max(0, Number(item.quantity) || 0) }, (_, index) => ({
        unit_index: index + 1,
        paid_amount: 0,
        amount_due: Number(item.unit_price) || 0,
        has_pending_payment_request: false,
        has_credit_request: false,
        approved_void: index < Number(item.approved_void_quantity || 0),
        pending_void: index >= Number(item.approved_void_quantity || 0)
          && index < Number(item.approved_void_quantity || 0) + Number(item.pending_void_quantity || 0),
      }));
    return units.map(unit => ({
      ...item,
      ...unit,
      unit_key: `${item.id}-${unit.unit_index}`,
      order_line_quantity: Number(item.quantity) || 0,
      quantity: 1,
    }));
  });
  const voidingItem = items.find(item => item.unit_key === voidingItemId) || null;
  const itemCount = items.reduce((total, item) => (
    total + (item.approved_void ? 0 : 1)
  ), 0);
  const status = order.payment_status === 'FULLY_PAID'
    ? 'PAID'
    : String(order.order_status || 'PENDING').replaceAll('_', ' ');
  const statusClass = order.payment_status === 'FULLY_PAID'
    ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600'
    : order.has_credit_request
      ? 'bg-purple-500/10 border-purple-500/20 text-purple-600'
      : order.has_pending_payment_request
        ? 'bg-yellow-500/10 border-yellow-500/20 text-yellow-600'
        : order.order_status === 'READY'
          ? 'bg-yellow-400/10 border-yellow-400/30 text-yellow-900'
          : order.order_status === 'SERVED'
            ? 'bg-blue-500/10 border-blue-500/20 text-blue-500'
            : 'bg-zinc-500/10 border-zinc-500/20 text-zinc-600';
  const cardStateClass = items.some(item => item.pending_void)
    ? 'border-orange-500/30 shadow-lg shadow-orange-500/5'
    : order.has_pending_payment_request
      ? 'border-yellow-500/30 shadow-lg shadow-yellow-500/5'
      : 'border-black/5 shadow-sm';
  const doPost = (endpoint, body, message) => runAction(
    () => request(endpoint, token, { method: 'POST', body }),
    message
  );
  const requestUnitPayment = item => doPost(`/orders/${order.id}/payment-request`, {
    item_id: item.id,
    unit_index: item.unit_index,
  }, result => result.notification_sent
    ? `Payment request for ${item.name}, unit ${item.unit_index}, sent to the Shisha HOD.`
    : result.notification_no_recipients
      ? 'Payment request saved, but no Shisha HOD device is registered with notifications enabled.'
      : 'Payment request saved, but the Shisha HOD push could not be delivered.');

  return (
    <article className={`mb-4 min-w-0 overflow-hidden rounded-xl border bg-white transition-all duration-300 sm:rounded-2xl ${cardStateClass}`}>
      <div className="px-3 pb-2 pt-3 sm:px-4 sm:pb-3 sm:pt-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium uppercase text-yellow-900 sm:text-base">
              {order.reference || `SH-${String(order.id).padStart(4, '0')}`} · Table {order.table_id}
            </p>
            <p className="text-[9px] font-bold text-zinc-900 sm:text-[10px]">
              {itemCount} items · {money(order.outstanding_amount)} due
            </p>
          </div>
          <span className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[9px] font-black uppercase sm:rounded-xl sm:px-2.5 sm:text-[10px] ${statusClass}`}>
            <span className="hidden h-1 w-1 rounded-full bg-current sm:inline-block" />
            {status}
          </span>
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(current => !current)}
          className="mt-3 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-50 py-2 text-[10px] font-black uppercase tracking-wide text-yellow-900 transition-all sm:rounded-xl sm:tracking-widest"
        >
          <ClipboardList size={14} /> {expanded ? 'Hide Items' : 'View Items'}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {expanded && (
        <div className="space-y-2 border-t border-black/5 px-3 pb-3 pt-3 sm:px-4">
          <div className="mb-2 flex items-center gap-2">
            <CircleDollarSign size={10} className="text-yellow-500" />
            <p className="text-[9px] font-black uppercase tracking-wide text-yellow-700 sm:text-[10px] sm:tracking-widest">
              Each unit can be sent to the HOD for payment or requested for void
            </p>
          </div>
          {items.map(item => {
            const quantity = 1;
            const approvedQuantity = item.approved_void ? 1 : 0;
            const pendingQuantity = item.pending_void ? 1 : 0;
            const availableQuantity = Math.max(0, quantity - approvedQuantity - pendingQuantity);
            const reason = voidReasons[item.unit_key] || '';
            const isServed = ['SERVED', 'PAYMENT_PENDING', 'PARTIALLY_PAID', 'OUTSTANDING', 'FULLY_PAID']
              .includes(String(order.order_status || '').toUpperCase());
            const paymentAmount = Math.min(Number(item.amount_due || 0), Number(order.outstanding_amount || 0));
            const hasOrderLevelBlock = order.has_order_credit_request ?? order.has_credit_request;
            const hasOrderLevelPending = order.has_order_pending_payment_request ?? order.has_pending_payment_request;
            const canRequestVoid = availableQuantity > 0
              && Number(order.outstanding_amount) > 0
              && Number(item.paid_amount || 0) <= 0
              && !item.has_pending_payment_request
              && !item.has_credit_request;
            const canRequestPayment = isServed
              && paymentAmount > 0
              && !item.has_pending_payment_request
              && !item.has_credit_request
              && !item.approved_void
              && !item.pending_void
              && !hasOrderLevelBlock
              && !hasOrderLevelPending;

            return (
              <div key={item.unit_key} className="rounded-lg bg-zinc-50 p-2 sm:rounded-xl sm:p-3">
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-xs font-semibold leading-snug text-yellow-900 sm:text-sm">
                      {item.name}
                    </p>
                    <p className="text-[10px] font-bold text-zinc-600 sm:text-xs">
                      Unit {item.unit_index} of {item.order_line_quantity}
                    </p>
                    {item.production_status && (
                      <p className="mt-0.5 break-words text-[9px] font-bold uppercase tracking-wide text-zinc-500 sm:text-[10px]">
                        {item.production_status === 'Completed' ? 'Ready' : item.production_status}
                        {item.production_staff_name ? ` · ${item.production_staff_name}` : ''}
                        {item.claimed_at ? ` · Claimed ${new Date(item.claimed_at).toLocaleString()}` : ''}
                      </p>
                    )}
                    {isServed && (
                      <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-blue-500/10 px-2 py-1 text-[9px] font-black uppercase text-blue-500 sm:text-[10px]">
                        <Check size={10} /> Served
                      </span>
                    )}
                    {(approvedQuantity > 0 || pendingQuantity > 0) && (
                      <p className="mt-1 text-[10px] text-zinc-500">
                        {approvedQuantity > 0 ? 'Void approved' : 'Void awaiting HOD approval'}
                      </p>
                    )}
                    {item.has_pending_payment_request && (
                      <p className="mt-1 text-[10px] font-bold text-yellow-800">Payment request awaiting HOD</p>
                    )}
                    {item.has_credit_request && (
                      <p className="mt-1 text-[10px] font-bold text-amber-800">Credit outstanding with HOD</p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-[10px] font-bold text-zinc-700 sm:text-xs">
                      {money(item.unit_price)}
                    </span>
                    <div className="flex items-center gap-1">
                      {canRequestPayment && (
                        <button
                          type="button"
                          aria-label={`Send payment request for ${item.name}, unit ${item.unit_index}`}
                          title="Send this unit to the HOD for payment"
                          disabled={busy}
                          onClick={() => requestUnitPayment(item)}
                          className="grid h-10 w-10 place-items-center rounded-lg bg-yellow-500/15 text-yellow-800 transition hover:bg-yellow-500/25 disabled:opacity-50"
                        >
                          <CircleDollarSign size={16} />
                        </button>
                      )}
                      {canRequestVoid && (
                        <button
                          type="button"
                          aria-label={`Request void for ${item.name}, unit ${item.unit_index}`}
                          aria-expanded={voidingItemId === item.unit_key}
                          title="Request void for this unit"
                          onClick={() => setVoidingItemId(current => current === item.unit_key ? null : item.unit_key)}
                          className="grid h-10 w-10 place-items-center rounded-lg bg-red-500/10 text-red-500 transition hover:bg-red-500/20"
                        >
                          <AlertTriangle size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {voidingItem && (
        <div
          className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setVoidingItemId(null)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby={`void-request-title-${order.id}-${voidingItem.unit_key}`}
            onClick={event => event.stopPropagation()}
            onSubmit={async event => {
              event.preventDefault();
              const reason = voidReasons[voidingItem.unit_key] || '';
              const submitted = await doPost(`/orders/${order.id}/void-requests`, {
                item_id: voidingItem.id,
                unit_index: voidingItem.unit_index,
                quantity: 1,
                reason,
              }, result => result.notification_sent
                ? 'Void request sent to the Shisha HOD.'
                : result.notification_no_recipients
                  ? 'Void request saved, but no Shisha HOD device is registered with notifications enabled.'
                  : 'Void request saved, but the Shisha HOD push could not be delivered.');
              if (submitted) {
                setVoidingItemId(null);
                setVoidReasons(current => {
                  const next = { ...current };
                  delete next[voidingItem.unit_key];
                  return next;
                });
              }
            }}
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl sm:p-6"
          >
            <h2
              id={`void-request-title-${order.id}-${voidingItem.unit_key}`}
              className="text-lg font-black text-zinc-900"
            >
              Request item void
            </h2>
            <p className="mt-1 text-sm text-zinc-600">
              {voidingItem.name} · Unit {voidingItem.unit_index} of {voidingItem.order_line_quantity}
            </p>
            <label className="mt-4 grid gap-1.5 text-xs font-semibold text-zinc-600">
              Reason for void
              <textarea
                autoFocus
                aria-label={`Void reason for ${voidingItem.name}, unit ${voidingItem.unit_index}`}
                required
                maxLength={500}
                rows={4}
                value={voidReasons[voidingItem.unit_key] || ''}
                onChange={event => setVoidReasons(current => ({
                  ...current,
                  [voidingItem.unit_key]: event.target.value,
                }))}
                placeholder="Enter the reason for this void request"
                className="w-full resize-y rounded-lg border border-zinc-200 px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button tone="quiet" onClick={() => setVoidingItemId(null)}>Cancel</Button>
              <Button type="submit" disabled={busy}><Ban size={14} /> Request void</Button>
            </div>
          </form>
        </div>
      )}

      <div className="border-t border-black/5 px-3 pb-3 pt-2 sm:px-4 sm:pb-4">
        <div className="flex flex-col gap-2">
          <div className="grid gap-1 break-words text-[10px] text-zinc-500 sm:text-xs">
            <span>Waiter: {order.waiter_name}</span>
            <span>Payment: {String(order.payment_status).replaceAll('_', ' ')} · paid {money(order.amount_paid)} · due {money(order.outstanding_amount)}</span>
          </div>
          {order.order_status === 'READY' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => doPost(`/orders/${order.id}/serve`, {}, 'Order marked served.')}
              className="min-h-10 w-full rounded-lg bg-emerald-500/10 py-2 text-[10px] font-black uppercase tracking-wide text-emerald-600 transition-all hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50 sm:rounded-xl sm:tracking-widest"
            >
              Serve order
            </button>
          )}
          {order.has_credit_request && Number(order.outstanding_amount) > 0 && (
            <p className="text-[10px] font-semibold text-amber-800 sm:text-xs">
              Credit details are with the Shisha HOD for settlement.
            </p>
          )}
          {order.has_pending_payment_request && (
            <div className="flex min-h-10 w-full items-center justify-center rounded-lg border border-yellow-500/30 bg-yellow-500/20 px-2 py-2 text-center text-[9px] font-black uppercase tracking-wide text-yellow-700 sm:rounded-xl sm:text-[10px] sm:tracking-widest">
              One or more payment requests are awaiting HOD confirmation
            </div>
          )}
          <button
            type="button"
            onClick={async () => {
              await runAction(async () => {
                const data = await request(`/orders/${order.id}/history`, token);
                setHistory(data);
                return data;
              }, '');
            }}
            disabled={busy}
            className="min-h-10 w-fit px-2 text-[10px] font-bold text-zinc-500 underline sm:text-xs"
          >
            History
          </button>
        </div>
        {history && (
          <div className="mt-3 border-t border-black/5 pt-2">
            {history.map(item => (
              <p key={item.id} className="break-words py-1 text-[10px] text-zinc-500 sm:text-xs">
                <strong className="text-zinc-800">{item.to_status.replaceAll('_', ' ')}</strong>
                {' · '}{item.actor_name} · {new Date(item.created_at).toLocaleString()}
                {item.notes ? ` · ${item.notes}` : ''}
              </p>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

function VoidRequestsPanel({ requests, token, runAction, busy }) {
  return (
    <section className="min-w-0">
      <div className="mb-4"><h2 className="text-lg font-black">Void requests</h2><p className="text-sm text-zinc-500">Review waiter requests before any Shisha item is voided or deducted from the order.</p></div>
      {requests.length ? <div className="grid min-w-0 gap-3 lg:grid-cols-2">{requests.map(item => <article key={item.id} className="min-w-0 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="break-words text-xs font-black uppercase tracking-widest text-amber-800">{item.reference} · Table {item.table_id}</p><h3 className="mt-1 break-words text-lg font-black">{item.package_name}</h3></div><span className="shrink-0 rounded-full bg-amber-100 px-3 py-1 text-[10px] font-black uppercase text-amber-900">Pending</span></div>
        <p className="mt-2 text-sm text-zinc-600">
          {item.order_item_unit ? `Unit ${item.order_item_unit} · ` : ''}{item.quantity} × {money(item.unit_price)} = <strong>{money(item.amount)}</strong>
        </p>
        <p className="mt-1 break-words text-xs text-zinc-500">Requested by {item.waiter_name} · Order balance {money(item.outstanding_amount)}</p>
        <p className="mt-3 rounded-lg bg-zinc-50 p-3 text-sm">{item.reason}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button tone="accent" disabled={busy} onClick={() => runAction(() => request(`/void-requests/${item.id}/approve`, token, { method: 'POST', body: {} }), result => result.notification_sent
            ? 'Void approved; waiter notified. Order balance and reports updated.'
            : result.notification_no_recipients
              ? 'Void approved, but no waiter device is registered with notifications enabled.'
              : 'Void approved, but the waiter push could not be delivered.')}>Approve void</Button>
          <Button tone="quiet" disabled={busy} onClick={() => runAction(() => request(`/void-requests/${item.id}/reject`, token, { method: 'POST', body: {} }), result => result.notification_sent
            ? 'Void request rejected; waiter notified.'
            : result.notification_no_recipients
              ? 'Void request rejected, but no waiter device is registered with notifications enabled.'
              : 'Void request rejected, but the waiter push could not be delivered.')}>Reject</Button>
        </div>
      </article>)}</div> : <Empty text="No Shisha void requests are awaiting approval." />}
    </section>
  );
}

function PaymentPanel({ requests, queueRequests, orders, token, inputs, setInputs, runAction, busy, confirmedBy, setReceipt }) {
  const navigate = useNavigate();
  const location = useLocation();
  const detailRequestId = location.pathname.match(/\/payments\/(\d+)\/?$/)?.[1] || null;
  const returnToCreditLedger = new URLSearchParams(location.search).get('from') === 'credit-ledger';
  const returnPath = returnToCreditLedger ? '/shisha/credit-ledger' : '/shisha/payments';
  const selectedRequest = detailRequestId
    ? requests.find(item => String(item.id) === detailRequestId)
    : null;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const totalPages = Math.max(1, Math.ceil(queueRequests.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleRequests = selectedRequest
    ? [selectedRequest]
    : queueRequests.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  if (detailRequestId && !selectedRequest) {
    return (
      <section className="space-y-6">
        <div>
          <h2 className="text-2xl font-black uppercase tracking-tighter text-black">Confirm Payment</h2>
          <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">Payment request details</p>
        </div>
        <Empty text={requests.length ? 'This payment request is no longer available.' : 'Loading payment request…'} />
        <Button tone="quiet" onClick={() => navigate(returnPath)}><ArrowLeft size={15} /> Back to {returnToCreditLedger ? 'credit ledger' : 'pending payments'}</Button>
      </section>
    );
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black uppercase tracking-tighter text-black">{selectedRequest ? 'Confirm Payment' : 'Live Payment Queue'}</h2>
          <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">
            {selectedRequest ? 'Select payment method and record the payment' : 'Shisha items waiting for HOD payment confirmation'}
          </p>
        </div>
        {selectedRequest && <Button tone="quiet" onClick={() => navigate(returnPath)}><ArrowLeft size={15} /> Back to {returnToCreditLedger ? 'credit ledger' : 'pending payments'}</Button>}
      </div>
      {selectedRequest || queueRequests.length ? <>
        <div className="space-y-4">{visibleRequests.map(item => {
        const isCredit = item.payment_method === 'CREDIT' || item.status === 'OUTSTANDING';
        const pending = item.status === 'PENDING';
        const requestBalance = isCredit ? Number(item.credit_balance ?? item.amount) : Number(item.amount);
        const due = Math.min(Number(item.outstanding_amount ?? item.amount), requestBalance);
        if (!selectedRequest) {
          return (
            <PendingPaymentQueueCard
              key={item.id}
              item={item}
              isCredit={isCredit}
              pending={pending}
              onConfirm={() => navigate(`/shisha/payments/${item.id}`)}
            />
          );
        }
        const initialMethod = isCredit
          ? 'CASH'
          : ['CASH', 'CARD', 'MTN_MOBILE_MONEY', 'AIRTEL_MONEY'].includes(item.payment_method)
            ? item.payment_method
            : '';
        const input = inputs[item.id] || {
          payment_lines: [{ method: initialMethod, amount: String(due), transaction_id: '' }],
          credit_name: '',
          credit_phone: '',
          expected_payment_date: '',
        };
        const lines = input.payment_lines || [];
        const creditLine = pending ? lines.find(line => line.method === 'CREDIT') : null;
        const dueCents = Math.round(due * 100);
        const totalCents = lines.reduce((total, line) => (
          total + Math.round((Number(line.amount) || 0) * 100)
        ), 0);
        const usedMethods = lines.map(line => line.method).filter(Boolean);
        const uniqueMethods = new Set(usedMethods).size === usedMethods.length;
        const validLines = lines.length > 0
          && lines.length <= 4
          && uniqueMethods
          && lines.every(line => {
            const amountCents = Math.round(Number(line.amount) * 100);
            return (pending ? METHODS.some(([method]) => method === line.method) : METHODS.some(([method]) => method === line.method && method !== 'CREDIT'))
              && Number.isSafeInteger(amountCents)
              && amountCents > 0
              && (!['MTN_MOBILE_MONEY', 'AIRTEL_MONEY'].includes(line.method) || /^\d{4}$/.test(String(line.transaction_id || '').trim()));
          })
          && totalCents <= dueCents
          && (isCredit || (lines.length === 1 && !creditLine) || totalCents === dueCents)
          && (!creditLine || (
            input.credit_name.trim()
            && input.credit_phone.trim()
            && input.credit_name.trim().length <= 120
            && input.credit_phone.trim().length <= 40
          ));
        const update = patch => setInputs(current => ({
          ...current,
          [item.id]: { ...input, ...patch },
        }));
        const updateLine = (index, patch) => update({
          payment_lines: lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line),
        });
        const addLine = () => {
          if (lines.length < 4) {
            update({ payment_lines: [...lines, { method: '', amount: '', transaction_id: '' }] });
          }
        };
        const removeLine = index => update({
          payment_lines: lines.filter((_, lineIndex) => lineIndex !== index),
        });
        const settle = async () => {
          const paymentLines = lines.map(line => ({
            method: line.method,
            amount: Number(line.amount),
            transaction_id: String(line.transaction_id || '').trim() || null,
          }));
          const result = await request(isCredit ? `/orders/${item.order_id}/payments` : `/payments/${item.id}/confirm`, token, {
            method: 'POST',
            body: isCredit
              ? { payment_request_id: item.id, payment_lines: paymentLines }
              : {
                payment_lines: paymentLines,
                credit_info: creditLine ? {
                  client_name: input.credit_name.trim(),
                  client_phone: input.credit_phone.trim(),
                  expected_payment_date: input.expected_payment_date || null,
                } : undefined,
              },
          });
          const order = orders.find(candidate => Number(candidate.id) === Number(item.shisha_order_id));
          if (Number(result.amount_received) > 0) {
            setReceipt({
              reference: item.reference,
              date: new Date().toISOString(),
              table: item.table_id,
              staff: item.waiter_name,
              items: item.order_item_id
                ? [{
                  name: `${item.item_name || 'Shisha item'}${item.order_item_unit ? ` (Unit ${item.order_item_unit})` : ''}`,
                  quantity: 1,
                  total: item.amount,
                }]
                : (order?.items || []).map(line => ({
                name: line.name,
                quantity: line.quantity,
                total: line.line_total,
              })),
              total: item.order_item_id ? item.amount : item.total_amount,
              amountReceived: result.amount_received,
              amountPaid: item.order_item_id ? result.amount_received : result.amount_paid,
              balance: item.order_item_id
                ? Math.max(0, Number(item.amount) - Number(result.amount_received))
                : result.outstanding_amount,
              paymentMethod: result.payment_method,
              transactionId: paymentLines.map(line => line.transaction_id).filter(Boolean).join(', '),
              confirmedBy,
            });
          }
          setInputs(current => {
            const next = { ...current };
            delete next[item.id];
            return next;
          });
          return result;
        };
        return <article key={item.id} className={`border rounded-[2.5rem] p-4 sm:p-6 transition-all ${isCredit ? 'bg-purple-50 border-purple-200 hover:border-purple-400' : 'bg-white border-black/10 hover:border-yellow-500/50 shadow-sm'}`}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-yellow-600">Table {item.table_id}</span>
                <span className={`rounded-lg border px-2 py-1 text-[9px] font-black uppercase ${pending ? 'border-amber-200 bg-amber-100 text-amber-800' : isCredit ? 'border-purple-200 bg-purple-100 text-purple-700' : 'border-emerald-200 bg-emerald-100 text-emerald-700'}`}>{item.status}</span>
              </div>
              <h3 className="break-words text-base font-black uppercase tracking-tighter text-black sm:text-lg">{item.reference}{item.item_name ? ` · ${item.item_name}` : ''}</h3>
              <p className="mt-1 break-words text-[10px] font-bold uppercase text-zinc-500">{item.waiter_name}{item.created_at ? ` · ${new Date(item.created_at).toLocaleString()}` : ''}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className={`mb-1 text-[10px] font-black uppercase tracking-widest ${isCredit ? 'text-purple-600' : 'text-zinc-500'}`}>
                {pending && item.payment_method === 'PENDING' ? 'HOD selection' : item.payment_method.replaceAll('_', ' ')}
              </p>
              <p className="break-words text-base font-black italic tracking-tighter text-black sm:whitespace-nowrap sm:text-xl">{money(item.amount)}</p>
            </div>
          </div>
          {item.order_item_unit && <p className="mb-2 text-sm font-semibold text-yellow-900">Item unit {item.order_item_unit}</p>}
          {isCredit && <p className="mb-2 text-sm font-semibold text-zinc-700">Client: {item.client_name || 'Not recorded'}{item.client_phone ? ` · ${item.client_phone}` : ''}</p>}
          {isCredit && item.expected_payment_date && <p className="mb-2 text-xs text-zinc-500">Expected payment: {item.expected_payment_date}</p>}
          <p className="mb-4 break-words text-xs text-zinc-500">Order paid {money(item.amount_paid)} · Order balance {money(item.outstanding_amount)} · Request balance {money(due)}</p>
          {(pending || (isCredit && Number(item.outstanding_amount) > 0)) && <div className="space-y-3">
            <div className="space-y-3 rounded-2xl border border-black/10 bg-zinc-50 p-3 sm:p-4">
              {lines.map((line, index) => {
              const methodsUsedElsewhere = new Set(lines.filter((_, lineIndex) => lineIndex !== index).map(other => other.method));
              const availableMethods = METHODS.filter(([method]) => (
                (!isCredit || method !== 'CREDIT')
                && (!methodsUsedElsewhere.has(method) || method === line.method)
              ));
              const needsTransactionId = ['MTN_MOBILE_MONEY', 'AIRTEL_MONEY'].includes(line.method);
              return <div key={`${item.id}-payment-${index}`} className="grid gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-3 sm:grid-cols-[1fr_1fr_auto]">
                <label className="grid gap-1.5 text-xs font-semibold text-zinc-600">Method
                  <select value={line.method} onChange={event => updateLine(index, { method: event.target.value, transaction_id: '' })} className="rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-sm">
                    <option value="">Select method</option>
                    {availableMethods.map(([method, label]) => <option key={method} value={method}>{label}</option>)}
                  </select>
                </label>
                <Field label="Amount (UGX)" type="number" min="0.01" max={due} step="0.01" value={line.amount} onChange={event => updateLine(index, { amount: event.target.value })} />
                {lines.length > 1 && <button type="button" onClick={() => removeLine(index)} aria-label="Remove payment line" className="self-end rounded-lg border border-red-200 p-2 text-red-700"><Trash2 size={16} /></button>}
                {needsTransactionId && <Field label="Last 4 digits of transaction ID" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" placeholder="4 digits" value={line.transaction_id} onChange={event => updateLine(index, { transaction_id: event.target.value.replace(/\D/g, '').slice(0, 4) })} required />}
              </div>;
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button tone="quiet" disabled={busy || lines.length >= 4} onClick={addLine}><Plus size={15} /> Add payment method</Button>
              <p className={`text-xs font-bold ${totalCents === dueCents ? 'text-emerald-700' : totalCents > dueCents ? 'text-rose-700' : 'text-amber-800'}`}>
                Allocated {money(totalCents / 100)} of {money(due)}
              </p>
            </div>
            {creditLine && <div className="grid gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:grid-cols-2">
              <Field label="Client full name" value={input.credit_name} maxLength={120} onChange={event => update({ credit_name: event.target.value })} required />
              <Field label="Client phone number" type="tel" value={input.credit_phone} maxLength={40} onChange={event => update({ credit_phone: event.target.value })} required />
              <Field label="Expected payment date (optional)" type="date" value={input.expected_payment_date} onChange={event => update({ expected_payment_date: event.target.value })} />
            </div>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-zinc-500">{isCredit ? 'Partial repayments are allowed. Enter the amount received, up to the remaining credit balance.' : creditLine ? 'The credit line is assigned to the remaining balance.' : lines.length > 1 ? 'Split amounts must match the full outstanding balance.' : 'A single method can record a partial payment.'}</p>
              <Button
                tone="accent"
                className="rounded-xl px-5 py-3 text-[10px] font-black uppercase tracking-wide"
                disabled={busy || !validLines}
                onClick={async () => {
                  const completed = await runAction(settle, creditLine ? 'Payment and credit allocation recorded.' : isCredit ? 'Credit settlement recorded.' : 'Payment confirmed.');
                  if (completed) navigate(returnPath);
                }}
              >
                {creditLine ? 'Record payment split' : isCredit ? 'Record payment' : 'Confirm payment'}
              </Button>
            </div>
          </div>}
        </article>;
        })}</div>
        {!selectedRequest && queueRequests.length > pageSize && <Pagination
          page={currentPage}
          pageSize={pageSize}
          totalRecords={queueRequests.length}
          onPageChange={setPage}
          onPageSizeChange={size => {
            setPageSize(size);
            setPage(1);
          }}
        />}
      </> : <Empty text="No payment requests to review." />}
    </section>
  );
}

function CreditLedgerPanel({ requests, onSelect }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const totalPages = Math.max(1, Math.ceil(requests.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleRequests = requests.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-black uppercase tracking-tighter text-black">Credit Ledger</h2>
        <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">
          Shisha items and tables with an outstanding credit balance
        </p>
      </div>
      {requests.length ? <>
        <div className="space-y-4">
          {visibleRequests.map(item => {
            const creditAmount = Number(item.amount) || 0;
            const balance = Number(item.credit_balance ?? item.amount) || 0;
            return (
              <article key={item.id} className="rounded-[2.5rem] border border-purple-200 bg-purple-50 p-4 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-purple-700">Table {item.table_id}</span>
                      <span className="rounded-lg border border-purple-200 bg-white px-2 py-1 text-[9px] font-black uppercase text-purple-700">
                        Outstanding credit
                      </span>
                    </div>
                    <h3 className="break-words text-base font-black uppercase tracking-tighter text-black sm:text-lg">
                      {item.reference}{item.item_name ? ` · ${item.item_name}` : ' · Table credit'}
                    </h3>
                    <p className="mt-1 break-words text-[10px] font-bold uppercase text-zinc-500">
                      {item.waiter_name}{item.created_at ? ` · ${new Date(item.created_at).toLocaleString()}` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-black uppercase tracking-widest text-purple-700">Balance due</p>
                    <p className="break-words text-lg font-black italic tracking-tighter text-black sm:whitespace-nowrap sm:text-xl">{money(balance)}</p>
                  </div>
                </div>
                <div className="mb-4 grid gap-2 rounded-2xl border border-purple-100 bg-white/80 p-3 text-xs sm:grid-cols-2">
                  <p><span className="font-bold text-zinc-500">Credit amount:</span> {money(creditAmount)}</p>
                  <p><span className="font-bold text-zinc-500">Repaid:</span> {money(Math.max(0, creditAmount - balance))}</p>
                  <p className="break-words"><span className="font-bold text-zinc-500">Client:</span> {item.client_name || 'Not recorded'}</p>
                  <p className="break-words"><span className="font-bold text-zinc-500">Phone:</span> {item.client_phone || 'Not recorded'}</p>
                  {item.expected_payment_date && (
                    <p className="sm:col-span-2"><span className="font-bold text-zinc-500">Expected payment:</span> {item.expected_payment_date}</p>
                  )}
                  {item.order_item_unit && (
                    <p className="sm:col-span-2"><span className="font-bold text-zinc-500">Item unit:</span> {item.order_item_unit}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className="w-full rounded-xl bg-purple-600 py-3 text-[10px] font-black uppercase text-white transition-colors hover:bg-purple-700"
                >
                  Record repayment
                </button>
              </article>
            );
          })}
        </div>
        {requests.length > pageSize && <Pagination
          page={currentPage}
          pageSize={pageSize}
          totalRecords={requests.length}
          onPageChange={setPage}
          onPageSizeChange={size => {
            setPageSize(size);
            setPage(1);
          }}
        />}
      </> : <Empty text="No outstanding Shisha credits." />}
    </section>
  );
}

function PendingPaymentQueueCard({ item, isCredit, pending, onConfirm }) {
  const requestBalance = isCredit
    ? Number(item.credit_balance ?? item.amount)
    : Math.min(Number(item.outstanding_amount ?? item.amount), Number(item.amount));

  return (
    <article className={`min-w-0 rounded-[2.5rem] border p-4 transition-all sm:p-6 ${isCredit ? 'border-purple-200 bg-purple-50 hover:border-purple-400' : 'border-black/10 bg-white shadow-sm hover:border-yellow-500/50'}`}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-yellow-600">Table {item.table_id}</span>
            <span className={`rounded-lg border px-2 py-1 text-[9px] font-black uppercase ${pending ? 'border-amber-200 bg-amber-100 text-amber-800' : 'border-purple-200 bg-purple-100 text-purple-700'}`}>{item.status}</span>
          </div>
          <h3 className="break-words text-base font-black uppercase tracking-tighter text-black sm:text-lg">
            {item.reference}{item.item_name ? ` · ${item.item_name}` : ''}
          </h3>
          <p className="mt-1 break-words text-[10px] font-bold uppercase text-zinc-500">
            {item.waiter_name}{item.created_at ? ` · ${new Date(item.created_at).toLocaleString()}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`mb-1 text-[10px] font-black uppercase tracking-widest ${isCredit ? 'text-purple-600' : 'text-zinc-500'}`}>
            {pending && item.payment_method === 'PENDING' ? 'HOD selection' : item.payment_method.replaceAll('_', ' ')}
          </p>
          <p className="break-words text-base font-black italic tracking-tighter text-black sm:whitespace-nowrap sm:text-xl">{money(item.amount)}</p>
        </div>
      </div>
      {item.order_item_unit && <p className="mb-2 text-sm font-semibold text-yellow-900">Item unit {item.order_item_unit}</p>}
      {isCredit && <p className="mb-2 break-words text-sm font-semibold text-zinc-700">Client: {item.client_name || 'Not recorded'}{item.client_phone ? ` · ${item.client_phone}` : ''}</p>}
      <p className="mb-4 break-words text-xs text-zinc-500">Order paid {money(item.amount_paid)} · Order balance {money(item.outstanding_amount)} · Request balance {money(requestBalance)}</p>
      <button
        type="button"
        onClick={onConfirm}
        className={`${isCredit ? 'bg-purple-600 text-white hover:bg-purple-700' : 'bg-yellow-500 text-black hover:bg-yellow-600'} w-full rounded-xl py-3 text-[10px] font-black uppercase transition-all`}
      >
        {isCredit ? 'Record Credit Payment' : 'Confirm Payment'}
      </button>
    </article>
  );
}

function ClosedOrdersPanel({ orders }) {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-black uppercase tracking-tighter text-black">Closed Orders</h2>
        <p className="mt-1 text-[11px] font-bold uppercase tracking-widest text-zinc-500">Orders with confirmed full payment</p>
      </div>
      <ShishaHodOrderList orders={orders} category="closed" emptyText="No fully paid Shisha orders." />
    </section>
  );
}

function getShishaTableOrderStatus(order) {
  const paymentStatus = String(order?.payment_status || '').toUpperCase();
  if (paymentStatus === 'FULLY_PAID') return 'Closed';
  if (order?.has_credit_request === true || paymentStatus === 'OUTSTANDING') return 'Credit';
  return 'Open';
}

function getShishaTableItemStatus(item, order) {
  const quantity = Math.max(1, Number(item?.quantity) || 1);
  const approvedVoidQuantity = Number(item?.approved_void_quantity) || 0;
  if (approvedVoidQuantity >= quantity) return 'Voided';

  const units = Array.isArray(item?.unit_payment_data) ? item.unit_payment_data : [];
  const activeUnits = units.filter(unit => unit?.approved_void !== true);
  if (units.length && !activeUnits.length) return 'Voided';
  if (activeUnits.length && activeUnits.every(unit => Number(unit?.amount_due) <= 0)) return 'Paid';
  if (activeUnits.some(unit => unit?.has_credit_request === true)) return 'Credited';
  if (activeUnits.some(unit => {
    const due = Number(unit?.amount_due);
    const price = Number(item?.unit_price);
    return due > 0 && price > 0 && due < price;
  })) return 'Partially paid';

  const paymentStatus = String(order?.payment_status || '').toUpperCase();
  if (paymentStatus === 'FULLY_PAID') return 'Paid';
  if (paymentStatus === 'OUTSTANDING' || order?.has_credit_request === true) return 'Credited';
  if (paymentStatus === 'PARTIALLY_PAID') return 'Partially paid';
  return 'Unpaid';
}

function shishaTableStatusClass(status) {
  if (status === 'Open' || status === 'Awaiting payment') return 'bg-yellow-500 text-black';
  if (status === 'Closed' || status === 'Paid') return 'bg-green-500 text-white';
  if (status === 'Credit' || status === 'Credited') return 'bg-purple-500 text-white';
  if (status === 'Partially paid') return 'bg-orange-500 text-white';
  if (status === 'Unpaid') return 'bg-gray-500 text-white';
  return 'bg-red-500 text-white';
}

function TablesOverviewPanel({ groups, filter, setFilter, onRefresh }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [refreshing, setRefreshing] = useState(false);

  const tableCards = useMemo(() => {
    const tableMap = new Map();
    const allOrders = [...groups.open, ...groups.closed, ...groups.credit];

    allOrders.forEach(order => {
      const name = String(order.table_id || '').trim() || 'Unassigned';
      const key = name.toLocaleLowerCase();
      if (!tableMap.has(key)) {
        tableMap.set(key, { id: key, name, orders: [], staffNames: [] });
      }
      const table = tableMap.get(key);
      table.orders.push(order);
      if (order.waiter_name && !table.staffNames.includes(order.waiter_name)) {
        table.staffNames.push(order.waiter_name);
      }
    });

    return Array.from(tableMap.values()).map(table => {
      const orderStatuses = table.orders.map(getShishaTableOrderStatus);
      const hasOutstandingCredits = orderStatuses.includes('Credit');
      const hasOpenOrders = orderStatuses.includes('Open');
      const hasVoided = table.orders.some(order => (order.items || []).some(item => (
        Number(item.approved_void_quantity || 0) > 0
      )));
      const orderBalance = order => Math.max(0, Number(order.outstanding_amount) || 0);

      return {
        ...table,
        orders: table.orders.sort((left, right) => new Date(right.created_at || 0) - new Date(left.created_at || 0)),
        hasOutstandingCredits,
        hasOpenOrders,
        hasVoided,
        isClosed: !hasOutstandingCredits && !hasOpenOrders,
        total: table.orders.reduce((sum, order) => sum + (Number(order.total_amount) || 0), 0),
        paid: table.orders.reduce((sum, order) => sum + (Number(order.amount_paid) || 0), 0),
        balance: table.orders.reduce((sum, order) => sum + orderBalance(order), 0),
        creditBalance: table.orders.reduce((sum, order) => (
          getShishaTableOrderStatus(order) === 'Credit' ? sum + orderBalance(order) : sum
        ), 0),
        openBalance: table.orders.reduce((sum, order) => (
          getShishaTableOrderStatus(order) === 'Open' ? sum + orderBalance(order) : sum
        ), 0),
      };
    }).sort((left, right) => (
      new Date(right.orders[0]?.created_at || 0) - new Date(left.orders[0]?.created_at || 0)
    ));
  }, [groups]);

  const counts = useMemo(() => ({
    all: tableCards.length,
    open: tableCards.filter(table => table.hasOpenOrders).length,
    closed: tableCards.filter(table => table.isClosed).length,
    credit: tableCards.filter(table => table.hasOutstandingCredits).length,
    voided: tableCards.filter(table => table.hasVoided).length,
  }), [tableCards]);
  const filters = [
    ['all', 'All', Table2],
    ['open', 'Open', Clock3],
    ['closed', 'Closed', CheckCircle2],
    ['credit', 'Credits', BookOpen],
    ['voided', 'Voided', XCircle],
  ];
  const query = search.trim().toLowerCase();
  const filteredTables = tableCards.filter(table => {
    const matchesFilter = filter === 'all'
      || (filter === 'open' && table.hasOpenOrders)
      || (filter === 'closed' && table.isClosed)
      || (filter === 'credit' && table.hasOutstandingCredits)
      || (filter === 'voided' && table.hasVoided);
    const matchesSearch = !query
      || table.name.toLowerCase().includes(query)
      || table.staffNames.some(name => name.toLowerCase().includes(query));
    return matchesFilter && matchesSearch;
  });
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filteredTables.length / pageSize)));
  const visibleTables = filteredTables.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <section className="space-y-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Table2 size={20} className="text-yellow-600" />
            <h1 className="text-xl font-black uppercase tracking-tight text-zinc-900">View Tables</h1>
          </div>
          <p className="mt-1 text-xs text-zinc-500">Read-only Shisha table and payment history.</p>
        </div>
        <button
          type="button"
          onClick={async () => {
            setRefreshing(true);
            try {
              await onRefresh();
            } finally {
              setRefreshing(false);
            }
          }}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[10px] font-black uppercase tracking-wide text-zinc-700 hover:border-yellow-400 disabled:opacity-50"
        >
          <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {filters.map(([key, label, Icon]) => (
            <button
              type="button"
              key={key}
              onClick={() => {
                setFilter(key);
                setPage(1);
              }}
              aria-pressed={filter === key}
              className={`flex min-h-[30px] shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-[10px] font-black uppercase transition-all ${
                filter === key ? 'bg-yellow-500 text-black shadow-sm' : 'border border-gray-200 bg-white text-gray-700'
              }`}
            >
              <Icon size={11} />
              <span>{label}</span>
              <span className={`ml-0.5 rounded-full px-1.5 py-px text-[9px] ${filter === key ? 'bg-black/20' : 'bg-gray-100'}`}>
                {counts[key]}
              </span>
            </button>
          ))}
        </div>
        <div className="relative">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={event => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search table or Shisha waiter"
            className="w-full rounded-xl border border-gray-200 bg-white py-2 pl-8 pr-3 text-[13px] font-medium outline-none transition-all focus:border-yellow-500"
          />
        </div>
      </div>

      {visibleTables.length ? <>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visibleTables.map(table => <ShishaTableCard key={table.id} table={table} />)}
        </div>
        <Pagination
          page={currentPage}
          pageSize={pageSize}
          totalRecords={filteredTables.length}
          onPageChange={setPage}
          onPageSizeChange={size => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </> : (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-white py-16 text-center">
          {filter === 'voided'
            ? <XCircle size={28} className="mx-auto text-red-400" />
            : filter === 'open'
              ? <Clock3 size={28} className="mx-auto text-amber-500" />
              : <CheckCircle2 size={28} className="mx-auto text-zinc-400" />}
          <p className="mt-3 text-xs font-black uppercase tracking-widest text-zinc-500">No matching tables</p>
          <p className="mt-1 text-[10px] text-zinc-400">Try another status filter or search term.</p>
        </div>
      )}
    </section>
  );
}

function ShishaTableCard({ table }) {
  const status = table.hasOutstandingCredits ? 'Credit' : table.hasOpenOrders ? 'Open' : 'Closed';
  const statusIcon = status === 'Credit'
    ? <BookOpen size={9} />
    : status === 'Closed'
      ? <CheckCircle2 size={9} />
      : <Clock3 size={9} />;

  return (
    <article className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition-all hover:shadow-md">
      <div className="mb-3 flex items-start justify-between gap-2 border-b border-gray-200/20 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <Crown size={16} className="shrink-0 text-yellow-500" />
          <h2 className="truncate text-base font-black uppercase text-yellow-500">{table.name}</h2>
        </div>
        <span className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[9px] font-black uppercase ${shishaTableStatusClass(status)}`}>
          {statusIcon}{status}
        </span>
      </div>

      <div className="mb-3 flex items-center justify-between text-xs">
        <div className="flex items-center gap-1 text-gray-500"><User size={12} /><span>Waiter:</span></div>
        <span className="max-w-[150px] truncate text-right font-medium text-gray-800">
          {table.staffNames.length ? table.staffNames.join(', ') : 'Staff assignment unavailable'}
        </span>
      </div>

      <div className="mb-3 rounded-lg bg-gray-100/10 p-2">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase text-gray-500">Payment Summary</span>
          <span className="text-[11px] text-gray-500">
            Items: {table.orders.reduce((count, order) => count + (order.items || []).length, 0)}
            <span className="mx-1">|</span>
            Paid: <span className="font-bold text-yellow-500">{money(table.paid)}</span>
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 text-[11px]">
          <div className="text-gray-600">Total: <span className="font-bold text-gray-800">{money(table.total)}</span></div>
          <div className={table.openBalance > 0 ? 'text-orange-600' : 'text-gray-600'}>Unpaid: <span className="font-bold">{money(table.openBalance)}</span></div>
          <div className={table.creditBalance > 0 ? 'text-purple-600' : 'text-gray-600'}>Credit: <span className="font-bold">{money(table.creditBalance)}</span></div>
          <div className="text-green-600">Paid: <span className="font-bold">{money(table.paid)}</span></div>
        </div>
      </div>

      <div className="space-y-3">
        {table.orders.map(order => {
          const orderStatus = getShishaTableOrderStatus(order);
          return (
            <section key={order.id} className="rounded-xl border border-gray-200/70 bg-gray-50/80 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-gray-200/70 pb-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-black uppercase text-gray-700">Order #{order.id}</span>
                  <span className={`rounded-full px-2 py-1 text-[9px] font-black uppercase ${shishaTableStatusClass(orderStatus)}`}>
                    {orderStatus}
                  </span>
                </div>
                <span className="text-[9px] font-medium text-gray-500">
                  {order.created_at ? new Date(order.created_at).toLocaleString() : 'Date unavailable'}
                </span>
              </div>
              {(order.items || []).length ? (
                <div className="space-y-2">
                  {order.items.map((item, index) => {
                    const itemStatus = getShishaTableItemStatus(item, order);
                    return (
                      <div
                        key={`${order.id}-${item.id || index}`}
                        className={`flex items-start justify-between gap-3 rounded px-1.5 py-1.5 ${
                          itemStatus === 'Voided' ? 'bg-gray-500/5' : itemStatus === 'Paid' ? 'bg-green-500/5' : itemStatus === 'Credited' ? 'bg-purple-500/5' : 'bg-orange-500/5'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className={`truncate text-xs font-bold ${itemStatus === 'Voided' ? 'text-gray-400 line-through' : 'text-gray-800'}`}>
                            {item.name || 'Item'} <span className="font-medium text-gray-500">× {item.quantity || 1}</span>
                          </p>
                          <span className={`mt-1 inline-block rounded-full px-2 py-1 text-[9px] font-black uppercase ${shishaTableStatusClass(itemStatus)}`}>
                            {itemStatus}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] font-black text-gray-700">{money(item.line_total)}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-gray-500">No item details recorded · {money(order.total_amount)}</p>
              )}
            </section>
          );
        })}
      </div>
    </article>
  );
}

function ShishaHodOrderList({ orders, category, emptyText }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const totalPages = Math.max(1, Math.ceil(orders.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleOrders = orders.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  if (!orders.length) return <Empty text={emptyText} />;
  return (
    <div className="space-y-4">
      {visibleOrders.map(order => (
        <ShishaHodOrderCard key={order.id} order={order} category={category || (
          String(order.payment_status || '').toUpperCase() === 'FULLY_PAID'
            ? 'closed'
            : order.has_credit_request || String(order.payment_status || '').toUpperCase() === 'OUTSTANDING'
              ? 'credit'
              : 'open'
        )} />
      ))}
      {orders.length > pageSize && (
        <Pagination
          page={currentPage}
          pageSize={pageSize}
          totalRecords={orders.length}
          onPageChange={setPage}
          onPageSizeChange={size => {
            setPageSize(size);
            setPage(1);
          }}
        />
      )}
    </div>
  );
}

function ShishaHodOrderCard({ order, category }) {
  const status = category === 'closed'
    ? 'Closed · Paid'
    : category === 'credit'
      ? 'Credit · Outstanding'
      : 'Open';
  const statusClass = category === 'closed'
    ? 'border-emerald-200 bg-emerald-100 text-emerald-800'
    : category === 'credit'
      ? 'border-purple-200 bg-purple-100 text-purple-800'
      : 'border-amber-200 bg-amber-100 text-amber-800';

  return (
    <article className={`min-w-0 rounded-[2.5rem] border p-4 shadow-sm sm:p-6 ${category === 'credit' ? 'border-purple-200 bg-purple-50' : 'border-black/10 bg-white'}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-black uppercase tracking-widest text-yellow-600">Table {order.table_id || '—'}</p>
          <h3 className="mt-1 break-words text-base font-black uppercase tracking-tighter text-black sm:text-lg">
            {order.reference || `SH-${String(order.id).padStart(4, '0')}`}
          </h3>
          <p className="mt-1 text-[10px] font-bold uppercase text-zinc-500">
            {order.waiter_name || 'Shisha waiter'}
            {order.created_at && ` · ${new Date(order.created_at).toLocaleString()}`}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <span className={`inline-flex rounded-lg border px-2 py-1 text-[9px] font-black uppercase ${statusClass}`}>{status}</span>
          <p className="mt-2 break-words text-base font-black italic tracking-tighter text-black sm:whitespace-nowrap sm:text-xl">{money(order.total_amount)}</p>
        </div>
      </div>
      {Array.isArray(order.items) && order.items.length > 0 && (
        <div className="mb-4 space-y-2 border-y border-zinc-100 py-3">
          {order.items.map((item, index) => (
            <div key={item.id || index} className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-1 text-sm">
              <span className="min-w-0 flex-1 break-words">{item.quantity} × {item.name}</span>
              <span className="shrink-0 font-semibold">{money(item.line_total)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-2 text-xs text-zinc-600 sm:grid-cols-3">
        <p className="rounded-xl bg-zinc-50 p-3">Payment status<b className="mt-1 block text-sm text-zinc-900">{String(order.payment_status || 'UNPAID').replaceAll('_', ' ')}</b></p>
        <p className="rounded-xl bg-zinc-50 p-3">Paid<b className="mt-1 block text-sm text-zinc-900">{money(order.amount_paid)}</b></p>
        <p className="rounded-xl bg-zinc-50 p-3">Balance<b className="mt-1 block text-sm text-zinc-900">{money(order.outstanding_amount)}</b></p>
      </div>
    </article>
  );
}

function ReportsPanel({ report, mode, setMode, from, to, setFrom, setTo, reportMonth, setReportMonth, onDownload }) {
  const summary = report?.summary || {};
  const stats = [
    ['Orders', summary.total_orders, ClipboardList],
    ['Total sales', money(summary.total_sales), CircleDollarSign],
    ['Gross sales before voids', money(summary.gross_sales), CircleDollarSign],
    ['Approved voids', `${money(summary.voided_total)} · ${summary.voided_quantity || 0} items`, Ban],
    ['Collected', money(summary.amount_collected), Wallet],
    ['Credit received', money(summary.credit_payments_received), Wallet],
    ['Outstanding', money(summary.total_outstanding), CircleDollarSign],
    ['Partially paid', `${money(summary.partially_paid_amount)} · ${summary.partially_paid_orders || 0} orders`, ClipboardList],
    ['Fully settled', summary.fully_settled_orders, Check],
  ];
  return (
    <section><div className="mb-5 flex flex-col justify-between gap-4 lg:flex-row lg:items-end"><div><h2 className="text-lg font-black">Shisha sales & finance</h2><p className="text-sm text-zinc-500">Shisha department totals only; restaurant cashier data is not included.</p><p className="mt-1 text-xs font-semibold text-zinc-500">Report period: {report?.from || from} to {report?.to || to}</p></div><div className="flex flex-wrap gap-2">{[['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['month', 'This month'], ['specific-month', 'Select month'], ['custom', 'Custom']].map(([value, label]) => <button key={value} onClick={() => setMode(value)} className={`rounded-lg px-3 py-2 text-xs font-bold ${mode === value ? 'bg-zinc-900 text-white' : 'border border-zinc-200 bg-white text-zinc-600'}`}>{label}</button>)}<button type="button" onClick={onDownload} disabled={!report || report.from !== from || report.to !== to} className="inline-flex items-center gap-2 rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"><Download size={15} /> Download PDF</button></div></div>
      {mode === 'specific-month' && <div className="mb-4 max-w-xs"><Field label="Report month" type="month" value={reportMonth} onChange={event => setReportMonth(event.target.value)} /></div>}
      {mode === 'custom' && <div className="mb-4 flex flex-wrap gap-3"><Field label="From" type="date" value={from} onChange={event => setFrom(event.target.value)} /><Field label="To" type="date" value={to} onChange={event => setTo(event.target.value)} /></div>}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{stats.map(([label, value, Icon]) => <article key={label} className="rounded-xl border border-zinc-200 bg-white p-4"><div className="flex items-center justify-between"><span className="text-xs font-bold uppercase tracking-wider text-zinc-500">{label}</span><Icon size={16} className="text-amber-700" /></div><p className="mt-3 text-2xl font-black">{value ?? 0}</p></article>)}</div>
      <div className="grid gap-5 xl:grid-cols-2"><div className="overflow-hidden rounded-xl border border-zinc-200 bg-white"><div className="border-b border-zinc-100 px-4 py-4"><h3 className="font-black">Sales by Shisha waiter</h3><p className="text-xs text-zinc-500">Collected amounts are based on payments received in the selected date range.</p></div>{(report?.by_waiter || []).map(row => <div key={row.waiter_id} className="grid grid-cols-[1fr_auto] gap-3 border-b border-zinc-100 px-4 py-3 last:border-0"><div><p className="text-sm font-bold">{row.waiter_name}</p><p className="text-xs text-zinc-500">{row.total_orders} orders · {money(row.amount_collected)} collected · {money(row.voided_total)} voided</p></div><p className="text-sm font-black">{money(row.total_sales)}</p></div>)}{!report?.by_waiter?.length && <p className="px-4 py-8 text-center text-sm text-zinc-400">No orders in this date range.</p>}</div>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white"><div className="border-b border-zinc-100 px-4 py-4"><h3 className="font-black">Collected by payment method</h3></div>{(report?.by_payment_method || []).map(row => <div key={row.payment_method} className="grid grid-cols-[1fr_auto] gap-3 border-b border-zinc-100 px-4 py-3 last:border-0"><div><p className="text-sm font-bold">{row.payment_method.replaceAll('_', ' ')}</p><p className="text-xs text-zinc-500">{row.payment_count} confirmed payments</p></div><p className="text-sm font-black">{money(row.amount)}</p></div>)}{!report?.by_payment_method?.length && <p className="px-4 py-8 text-center text-sm text-zinc-400">No confirmed payments in this date range.</p>}</div>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white"><div className="border-b border-zinc-100 px-4 py-4"><h3 className="font-black">Approved voids by item</h3></div>{(report?.by_voided_item || []).map(row => <div key={row.item_name} className="grid grid-cols-[1fr_auto] gap-3 border-b border-zinc-100 px-4 py-3 last:border-0"><div><p className="text-sm font-bold">{row.item_name}</p><p className="text-xs text-zinc-500">{row.quantity} units voided</p></div><p className="text-sm font-black">{money(row.amount)}</p></div>)}{!report?.by_voided_item?.length && <p className="px-4 py-8 text-center text-sm text-zinc-400">No approved voids in this date range.</p>}</div>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white xl:col-span-2"><div className="border-b border-zinc-100 px-4 py-4"><h3 className="font-black">Credit payments received</h3><p className="text-xs text-zinc-500">Each full or partial credit payment is listed by its receipt date.</p></div><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-zinc-50 text-xs font-bold text-zinc-500">        <tr>{['Date', 'Order', 'Client', 'Phone', 'Waiter', 'Method', 'Amount', 'Reference'].map(label => <th key={label} className="px-4 py-3">{label}</th>)}</tr></thead><tbody>{(report?.credit_payments || []).map(payment => <tr key={payment.payment_id} className="border-t border-zinc-100"><td className="px-4 py-3">{new Date(payment.confirmed_at).toLocaleString()}</td><td className="px-4 py-3 font-semibold">{payment.reference}</td><td className="px-4 py-3">{payment.client_name || '-'}</td><td className="px-4 py-3">{payment.client_phone || '-'}</td><td className="px-4 py-3">{payment.waiter_name || '-'}</td><td className="px-4 py-3">{payment.payment_method.replaceAll('_', ' ')}</td><td className="px-4 py-3 font-semibold">{money(payment.amount)}</td><td className="px-4 py-3">{payment.transaction_id || '-'}</td></tr>)}{!report?.credit_payments?.length && <tr><td colSpan={8} className="px-4 py-8 text-center text-sm text-zinc-400">No credit payments in this date range.</td></tr>}</tbody></table></div>
      </div>
    </section>
  );
}

function PerformanceHubPanel({
  performance,
  creditSummaryCredits,
  creditSummaryPeriod,
  setCreditSummaryPeriod,
  creditSummaryDate,
  setCreditSummaryDate,
  creditSummaryMonth,
  setCreditSummaryMonth,
  businessDate,
  staffName,
}) {
  const daily = performance?.daily || {};
  const monthly = performance?.monthly || {};
  const credit = performance?.credit || {};
  const periods = [
    { title: 'Today', date: performance?.business_date, totals: daily },
    { title: 'Month to date', date: performance?.month_start && performance?.business_date ? `${performance.month_start} to ${performance.business_date}` : null, totals: monthly },
  ];

  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-lg font-black">Performance Hub</h2>
        <p className="text-sm text-zinc-500">Your Shisha sales and payments, based on the active business day.</p>
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        {periods.map(({ title, date, totals }) => (
          <article key={title} className="rounded-xl border border-zinc-200 bg-white p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className="font-black">{title}</h3>
              <span className="text-xs font-semibold text-zinc-500">{date || 'Loading...'}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <PerformanceMetric label="Orders" value={totals.order_count || 0} />
              <PerformanceMetric label="Sales" value={money(totals.sales)} />
              <PerformanceMetric label="Collected" value={money(totals.collected)} />
            </div>
          </article>
        ))}
      </div>
      <article className="rounded-xl border border-purple-200 bg-purple-50 p-5">
        <div className="mb-4">
          <h3 className="font-black text-purple-950">Credit summary</h3>
          <p className="text-sm text-purple-800">Open credit assigned to you remains here until it is settled. Download a detailed PDF for a business date or month.</p>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <PerformanceMetric label="Outstanding credit" value={money(credit.outstanding_amount)} />
          <PerformanceMetric label="Open credit accounts" value={credit.outstanding_count || 0} />
          <PerformanceMetric label="Credit received today" value={money(daily.credit_received)} />
          <PerformanceMetric label="Credit received this month" value={money(monthly.credit_received)} />
        </div>
        <div className="mt-4 rounded-lg bg-purple-800 p-3">
          <div className="mb-2 flex gap-1">
            {['day', 'month'].map(period => (
              <button
                key={period}
                type="button"
                aria-pressed={creditSummaryPeriod === period}
                onClick={() => setCreditSummaryPeriod(period)}
                className={`rounded-md px-2 py-1 text-[9px] font-bold uppercase ${creditSummaryPeriod === period ? 'bg-white text-purple-800' : 'bg-white/10 text-white/75'}`}
              >
                {period}
              </button>
            ))}
          </div>
          <input
            aria-label={`Shisha credit summary ${creditSummaryPeriod}`}
            type={creditSummaryPeriod === 'month' ? 'month' : 'date'}
            value={creditSummaryPeriod === 'month' ? creditSummaryMonth : creditSummaryDate}
            max={creditSummaryPeriod === 'month' ? businessDate.slice(0, 7) : businessDate}
            onChange={event => creditSummaryPeriod === 'month'
              ? setCreditSummaryMonth(event.target.value)
              : setCreditSummaryDate(event.target.value)}
            className="mb-2 block w-full min-w-0 rounded-lg border border-white/25 bg-white/10 px-2 py-1 text-[10px] font-bold text-white [color-scheme:dark]"
          />
          <CreditSummaryDownloadButton
            credits={creditSummaryCredits}
            staffName={staffName}
            period={creditSummaryPeriod}
            periodValue={creditSummaryPeriod === 'month' ? creditSummaryMonth : creditSummaryDate}
          />
        </div>
      </article>
    </section>
  );
}

function PerformanceMetric({ label, value }) {
  return (
    <div className="rounded-lg border border-zinc-100 bg-white p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{label}</p>
      <p className="mt-1 break-words text-lg font-black text-zinc-950">{value}</p>
    </div>
  );
}