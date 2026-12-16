import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import StaffOrderMenu, { getEffectiveCategory } from "./StaffOrderMenu";
import { useData } from "../../../customer/components/context/DataContext";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import { 
  Plus, Trash2, Send, X, RefreshCcw, ArrowLeft,
  ShoppingCart, UtensilsCrossed, Check, CheckCircle, Printer, Search, LayoutGrid, ChevronDown, ChevronUp
} from "lucide-react";
import ThemeToggle from "../../../customer/components/context/ThemeToggle";
import { getImageSrc } from "../../../utils/imageHelper";
import { clearOrderSubmissionKey, getOrderSubmissionKey } from "../../../utils/orderSubmission";
import API_URL from "../../../config/api";

function readSavedCart(key) {
  try {
    const saved = localStorage.getItem(key);
    const cart = saved ? JSON.parse(saved) : [];
    return Array.isArray(cart) ? cart.filter(item => item && typeof item === "object") : [];
  } catch (error) {
    console.error("Unable to restore saved waiter cart:", error);
    return [];
  }
}

export default function NewOrder({ preSelectedTable, onClearSelection, staffRole: staffRoleOverride = "WAITER" }) {
  const { orders = [], setOrders, menus = [], currentUser } = useData() || { setOrders: () => {}, orders: [], menus: [] };
  const { theme } = useTheme();
  const navigate = useNavigate();
  const savedUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("kurax_user") || "null"); }
    catch { return null; }
  }, []);
  const staffUser = currentUser?.id != null ? currentUser : savedUser;
  const staffRole = String(staffRoleOverride || staffUser?.role || "WAITER").toUpperCase();
  const isManagerOrder = staffRole === "MANAGER";
  const mobileHeaderClass = isManagerOrder ? "lg:hidden" : "md:hidden";
  const desktopHeaderClass = isManagerOrder ? "hidden lg:block" : "hidden md:block";
  const stickySearchTopClass = isManagerOrder ? "top-16 lg:top-0" : "top-16 md:top-0";
  const CART_KEY = staffRole === "WAITER" ? "kurax_staff_cart" : `kurax_cart_${staffUser?.id ?? "guest"}`;
  const TABLE_KEY = staffRole === "WAITER" ? "kurax_table_name" : `kurax_table_${staffUser?.id ?? "guest"}`;
  
  // --- 1. STATE ---
  const [tableName, setTableName]           = useState(() => localStorage.getItem(TABLE_KEY) || "");
  const [cart, setCart]                     = useState(() => readSavedCart(CART_KEY));
  const [existingItems, setExistingItems]   = useState([]);
  const [searchQuery, setSearchQuery]       = useState("");
  const [isCartOpen, setIsCartOpen]         = useState(false);
  const [showSuccess, setShowSuccess]       = useState(false);
  const [isSubmitting, setIsSubmitting]     = useState(false);
  const submissionInFlight = useRef(false);
  const [activeCategory, setActiveCategory] = useState("Fast Foods");

  useEffect(() => {
    setCart(readSavedCart(CART_KEY));
    setTableName(localStorage.getItem(TABLE_KEY) || "");
  }, [CART_KEY, TABLE_KEY]);

  // --- 2. BRIDGE ---
  useEffect(() => {
    if (preSelectedTable) {
      setTableName(preSelectedTable.name.toUpperCase());
      const incoming = preSelectedTable.items || [];
      const activeOnly = incoming.filter(
        i => i.voidProcessed !== true && i.status !== "VOIDED"
      );
      setExistingItems(activeOnly);
      setCart([]); // Fresh cart for new additions
      setIsCartOpen(true);
      onClearSelection();
    }
  }, [preSelectedTable, onClearSelection]);

  useEffect(() => {
    if (!tableName) setExistingItems([]);
  }, [tableName]);

  // --- 3. LOCAL STORAGE SYNC ---
  useEffect(() => {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    localStorage.setItem(TABLE_KEY, tableName);
  }, [cart, tableName, CART_KEY, TABLE_KEY]);

  // --- 4. CALCULATIONS ---
  const cartTotal = useMemo(() => 
    cart.reduce((sum, item) => sum + (Number(item.price || 0) * item.quantity), 0)
  , [cart]);

  const activeTables = useMemo(() => [
    ...new Set((orders || [])
      .filter(o => !["Paid", "Cancelled"].includes(o.status))
      .map(o => String(o.tableName ?? "").trim().toUpperCase())
      .filter(Boolean))
  ].filter(Boolean), [orders]);

  const activeMenus = useMemo(() => (menus || []).filter(item => {
    if (!item || typeof item !== "object") return false;
    const itemName = String(item.name ?? "").trim();
    const isLive = String(item.status ?? "").toLowerCase() === 'live' || item.published === true || item.published === 'true' || item.published === 't';
    const itemCategory = getEffectiveCategory(item);
    const activeCat = activeCategory?.toLowerCase().trim() || "";
    const query = searchQuery.trim().toLowerCase();
    const matchesSearch = itemName.toLowerCase().includes(query)
      || itemCategory.toLowerCase().includes(query);
    return isLive && itemName && (Boolean(query) || itemCategory.toLowerCase() === activeCat) && matchesSearch;
  }), [menus, activeCategory, searchQuery]);

  // --- 5. HANDLERS ---
  const handleSelectTable = (name) => setTableName(String(name ?? "").toUpperCase());

  const addToCart = (item) => {
    setCart(prev => {
      const cartKey = String(item.id);
      const existing = prev.find(i => (i.cartKey || i.id) === cartKey);
      if (existing) {
        return prev.map(i => (i.cartKey || i.id) === cartKey ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...prev, { ...item, cartKey, quantity: 1, note: "", status: "Pending" }];
    });
  };

  const updateQuantity = (id, delta) => {
    setCart(prev => prev.map(item =>
      (item.cartKey || item.id) === id ? { ...item, quantity: Math.max(1, item.quantity + delta) } : item
    ));
  };

  const handleProcessOrder = async () => {
    if (submissionInFlight.current) return;
    const normalizedTableName = tableName.trim().toUpperCase();
    if (!normalizedTableName) return alert("Please assign a table name.");
    if (cart.length === 0) return alert("Cart is empty.");
    const staffId = Number(staffUser?.id);
    if (!Number.isInteger(staffId) || staffId <= 0) return alert("Your staff account could not be identified. Sign in again before placing an order.");
    if (!window.confirm("Send this order to the stations? If the connection is slow or reports an error, retry this same order instead of creating another. Duplicate retries are protected.")) return;
    submissionInFlight.current = true;
    setIsSubmitting(true);

    const orderData = {
      staffId,
      staffName: staffUser?.name || staffRole,
      staffRole,
      tableName: normalizedTableName,
      items:     cart,
      total:     cartTotal,
      status:    "Pending",
      sendToStations: true,
    };

    try {
      const submissionKey = getOrderSubmissionKey(staffId, orderData);
      const response = await fetch(`${API_URL}/api/orders`, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffUser?.token || ''}`,
        },
        body:    JSON.stringify({ ...orderData, submissionKey }),
      });

      const data = await response.json();

      if (response.ok) {
        setOrders(prev => [data, ...prev]);
        setIsCartOpen(false);
        setShowSuccess(true);
        setCart([]);
        setTableName("");
        setExistingItems([]);
        localStorage.removeItem(CART_KEY);
        localStorage.removeItem(TABLE_KEY);
        clearOrderSubmissionKey(staffId, submissionKey);
      } else {
        alert(`${data.error || "Order failed."} If the order may have reached the stations, retry this same order rather than creating another.`);
      }
    } catch (error) {
      console.error("Order submission failed:", error);
      alert("Network error while sending the order. Retry this same order; do not create another order.");
    } finally {
      submissionInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className={`flex h-full min-h-0 flex-col font-[Outfit] overflow-hidden transition-colors duration-500 ${
      theme === 'dark' ? 'bg-black text-white' : 'bg-gray-50 text-black'
    }`}>
      
      <CartModal 
        isOpen={isCartOpen}
        onClose={() => setIsCartOpen(false)}
        cart={cart}
        existingItems={existingItems}
        updateQuantity={updateQuantity}
        updateNote={(id, note) => setCart(prev => prev.map(i => (i.cartKey || i.id) === id ? { ...i, note } : i))}
        removeFromCart={(id) => setCart(prev => prev.filter(i => (i.cartKey || i.id) !== id))}
        clearCart={() => { if (window.confirm("Clear new items?")) setCart([]); }}
        tableName={tableName}
        handleSelectTable={handleSelectTable}
        cartTotal={cartTotal}
        handleProcessOrder={handleProcessOrder}
        isSubmitting={isSubmitting}
        activeTables={activeTables}
        theme={theme}
      />

      <SuccessOrderModal isOpen={showSuccess} onClose={() => setShowSuccess(false)} theme={theme} />

      <div className="flex-1 flex flex-col overflow-hidden">
        {/* --- DYNAMIC HEADER --- */}
        <div className={`${desktopHeaderClass} p-4 sm:p-6 border-b ${theme === 'dark' ? 'bg-black/80 border-white/5' : 'bg-white border-black/5'}`}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 mb-4 sm:mb-6">
            <div className="flex items-center gap-4">
              {/* Conditional Arrow: Only shows if coming from a pre-selected table action */}
              {preSelectedTable && (
                <button 
                  onClick={() => navigate(-1)}
                  className={`p-2.5 rounded-2xl transition-all active:scale-90 animate-in fade-in slide-in-from-left duration-300 ${
                    theme === 'dark' ? 'bg-zinc-900 text-zinc-400 hover:text-white' : 'bg-zinc-100 text-zinc-600'
                  }`}
                >
                  <ArrowLeft size={22} />
                </button>
              )}
              
              <div className="flex items-center gap-3">
                <div className="w-1.5 h-8 bg-yellow-500 rounded-full" />
                <h2 className="text-xl sm:text-3xl font-light text-yellow-900 uppercase tracking-[0.16em] sm:tracking-widest leading-none">Explore Menu</h2>
              </div>
            </div>

            {tableName && (
              <div className="max-w-full bg-yellow-500/10 border border-yellow-500/20 px-3 sm:px-4 py-2 rounded-2xl flex items-center gap-3 animate-in fade-in slide-in-from-right">
                <div className="flex flex-col min-w-0">
                  <span className="text-[8px] font-black uppercase text-yellow-600 tracking-widest">Active Table</span>
                  <span className="text-sm font-black text-yellow-500 truncate">{tableName.trim()}</span>
                </div>
                <button onClick={() => { setTableName(""); setExistingItems([]); }} className="text-yellow-500 hover:text-white">
                  <X size={14}/>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 w-full">
            <div className="relative flex-grow">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500" size={18} />
              <input
                type="text" aria-label="Search all menu categories" placeholder="Search all menu categories..." value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={`w-full border-none rounded-2xl py-3 sm:py-4 pl-12 pr-12 text-sm font-bold outline-none transition-all ${
                  theme === 'dark' ? 'bg-zinc-900 text-white focus:ring-1 ring-yellow-500/50' : 'bg-zinc-100 text-zinc-900 focus:ring-1 ring-yellow-500'
                }`}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear menu search"
                  onClick={() => setSearchQuery("")}
                  className={`absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-2 transition-colors ${
                    theme === 'dark' ? 'text-zinc-400 hover:bg-zinc-800 hover:text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900'
                  }`}
                >
                  <X size={16} />
                </button>
              )}
            </div>
           

            <div className="relative flex items-center justify-center ml-2">
              <button 
                onClick={() => setIsCartOpen(true)}
                className={`p-3 rounded-full transition-all active:scale-95 hover:scale-105 ${
                  theme === 'dark' ? 'bg-zinc-900 text-white' : 'bg-yellow-400 text-black'
                }`}
              >
                <ShoppingCart size={24} />
              </button>
              {cart.length > 0 && (
                <span className="absolute -top-1 -right-1 bg-yellow-500 text-black text-[10px] font-black w-5 h-5 rounded-full flex items-center justify-center shadow-md animate-in zoom-in duration-200">
                  {cart.reduce((s, i) => s + i.quantity, 0)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6 pt-4 sm:pt-6 pb-24 md:pb-6 custom-scrollbar">
          <div className={`${mobileHeaderClass} border-b px-1 pb-4 ${theme === 'dark' ? 'border-white/5' : 'border-black/5'}`}>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {preSelectedTable && (
                  <button
                    onClick={() => navigate(-1)}
                    className={`shrink-0 rounded-2xl p-2.5 transition-all active:scale-90 ${
                      theme === 'dark' ? 'bg-zinc-900 text-zinc-400 hover:text-white' : 'bg-zinc-100 text-zinc-600'
                    }`}
                  >
                    <ArrowLeft size={20} />
                  </button>
                )}
                <div className="h-7 w-1.5 shrink-0 rounded-full bg-yellow-500" />
                <h2 className="truncate text-lg font-light uppercase tracking-[0.12em] text-yellow-900">
                  Explore Menu
                </h2>
              </div>
              {tableName && (
                <div className="flex max-w-[45%] min-w-0 items-center gap-2 rounded-xl border border-yellow-500/20 bg-yellow-500/10 px-2 py-1.5">
                  <div className="min-w-0">
                    <span className="block text-[8px] font-black uppercase tracking-widest text-yellow-600">Active Table</span>
                    <span className="block truncate text-xs font-black text-yellow-500">{tableName.trim()}</span>
                  </div>
                  <button
                    onClick={() => { setTableName(""); setExistingItems([]); }}
                    className="shrink-0 text-yellow-500 hover:text-white"
                    aria-label="Clear active table"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className={`${mobileHeaderClass} sticky ${stickySearchTopClass} z-30 -mx-4 border-b px-4 pb-3 pt-3 ${
            theme === 'dark' ? 'border-white/5 bg-black' : 'border-black/5 bg-gray-50'
          }`}>
            <div className="flex items-center gap-3">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500" size={18} />
                <input
                  type="text"
                  aria-label="Search all menu categories"
                  placeholder="Search all menu categories..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className={`w-full rounded-2xl border-none py-3 pl-12 pr-12 text-sm font-bold outline-none transition-all ${
                    theme === 'dark' ? 'bg-zinc-900 text-white focus:ring-1 ring-yellow-500/50' : 'bg-zinc-100 text-zinc-900 focus:ring-1 ring-yellow-500'
                  }`}
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear menu search"
                    onClick={() => setSearchQuery("")}
                    className={`absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-2 transition-colors ${
                      theme === 'dark' ? 'text-zinc-400 hover:bg-zinc-800 hover:text-white' : 'text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900'
                    }`}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
              <div className="relative flex shrink-0 items-center justify-center">
                <button
                  onClick={() => setIsCartOpen(true)}
                  className={`rounded-full p-3 transition-all active:scale-95 hover:scale-105 ${
                    theme === 'dark' ? 'bg-zinc-900 text-white' : 'bg-yellow-400 text-black'
                  }`}
                  aria-label="Open cart"
                >
                  <ShoppingCart size={22} />
                </button>
                {cart.length > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-yellow-500 text-[10px] font-black text-black shadow-md">
                    {cart.reduce((s, i) => s + i.quantity, 0)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <StaffOrderMenu 
            onAddItem={addToCart} 
            searchQuery={searchQuery}
            activeCategory={activeCategory}
            setActiveCategory={setActiveCategory}
            items={activeMenus} 
          />
        </div>
      </div>
    </div>
  );
}

// ... CartModal and SuccessOrderModal remain identical to previous versions ...

// ─── CART MODAL ───────────────────────────────────────────────────────────────
function CartModal({ 
  isOpen, onClose, cart, existingItems = [], updateQuantity, updateNote,
  removeFromCart, clearCart, tableName, handleSelectTable, cartTotal,
  handleProcessOrder, isSubmitting, activeTables, theme,
}) {
  const [tableInput, setTableInput]     = useState(tableName || "");
  const [showDropdown, setShowDropdown] = useState(false);
  const [showExisting, setShowExisting] = useState(true);

  React.useEffect(() => {
    setTableInput(tableName || "");
  }, [tableName, isOpen]);

  if (!isOpen) return null;

  const isDark = theme === "dark";

  const suggestions = activeTables.filter(t =>
    String(t).toLowerCase().includes(tableInput.toLowerCase()) && tableInput.length > 0
  );

  const handleInputChange = (val) => {
    setTableInput(val);
    setShowDropdown(true);
    handleSelectTable(val.toUpperCase());
  };

  const handlePickSuggestion = (t) => {
    setTableInput(t);
    setShowDropdown(false);
    handleSelectTable(t);
  };

  const handleClear = () => {
    setTableInput("");
    setShowDropdown(false);
    handleSelectTable("");
  };

  // Compute existing items total for display
  const existingTotal = existingItems.reduce(
    (sum, i) => sum + Number(i.price || 0) * Number(i.quantity || 1), 0
  );

  return (
    <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center bg-black/90 backdrop-blur-md">
      <div className={`w-full sm:max-w-lg h-[95dvh] sm:h-[90vh] flex flex-col 
        rounded-t-[2.5rem] sm:rounded-[2.5rem] shadow-2xl overflow-hidden
        ${isDark ? "bg-zinc-900 border border-white/10 text-white" : "bg-white text-zinc-900"}`}>

        {/* ── HEADER ── */}
        <div className={`shrink-0 px-5 pt-5 pb-4 border-b ${isDark ? "border-white/5" : "border-black/5"}`}>
          <div className="w-10 h-1 rounded-full bg-zinc-600 mx-auto mb-4 sm:hidden" />

          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-black uppercase italic text-yellow-500 tracking-tighter leading-none">
                {existingItems.length > 0 ? "Add to Order" : "Current Order"}
              </h2>
              {cart.length > 0 && (
                <span className="w-6 h-6 rounded-full bg-yellow-500 text-black text-[10px] font-black flex items-center justify-center">
                  {cart.reduce((s, i) => s + i.quantity, 0)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {cart.length > 0 && (
                <button
                  onClick={clearCart}
                  className="flex items-center gap-1.5 text-[10px] font-black px-3 py-2 rounded-xl border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 transition-all"
                >
                  <RefreshCcw size={11} /> Reset
                </button>
              )}
              <button
                onClick={onClose}
                className={`w-9 h-9 rounded-xl flex items-center justify-center transition-all
                  ${isDark ? "bg-white/5 hover:bg-white/10" : "bg-zinc-100 hover:bg-zinc-200"}`}
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* ── TABLE INPUT ── */}
          <div className="relative">
            <label className="text-[9px] font-black uppercase tracking-widest text-zinc-500 ml-1 mb-1.5 block">
              Table Name or Number
            </label>
            <div className={`flex items-center gap-3 px-4 py-3 rounded-2xl border-2 transition-all
              ${tableInput
                ? "border-yellow-500 bg-yellow-500/5"
                : isDark ? "bg-black/40 border-white/10" : "bg-zinc-50 border-black/8"}`}>
              <UtensilsCrossed size={15} className={tableInput ? "text-yellow-500" : "text-zinc-500"} />
              <input
                type="text"
                placeholder="Type e.g. TABLE 5, VIP, ROOFTOP, WALK-IN..."
                value={tableInput}
                onChange={(e) => handleInputChange(e.target.value)}
                onFocus={() => setShowDropdown(true)}
                onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
                className="min-w-0 w-full bg-transparent outline-none flex-1 text-sm font-black uppercase tracking-wide placeholder:text-zinc-500 placeholder:font-medium placeholder:normal-case"
              />
              {tableInput ? (
                <button onClick={handleClear} className="text-zinc-500 hover:text-rose-400 transition-colors shrink-0">
                  <X size={14} />
                </button>
              ) : (
                <Search size={14} className="text-zinc-600 shrink-0" />
              )}
            </div>

            {showDropdown && suggestions.length > 0 && (
              <div className={`absolute top-full left-0 right-0 z-[310] mt-2 rounded-2xl shadow-2xl border overflow-hidden
                ${isDark ? "bg-zinc-800 border-white/10" : "bg-white border-black/10 shadow-xl"}`}>
                <p className={`px-4 pt-3 pb-1 text-[9px] font-black uppercase tracking-widest
                  ${isDark ? "text-zinc-500" : "text-zinc-400"}`}>
                  Existing Tables — tap to select
                </p>
                <div className="max-h-44 overflow-y-auto pb-2">
                  {suggestions.map(t => (
                    <button
                      key={t}
                      onMouseDown={() => handlePickSuggestion(t)}
                      className="w-full text-left px-4 py-3 text-xs font-black uppercase tracking-widest transition-colors flex items-center gap-3 hover:bg-yellow-500 hover:text-black group"
                    >
                      <span className="w-2 h-2 rounded-full bg-emerald-500 group-hover:bg-black transition-colors" />
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <p className={`text-[10px] mt-1.5 ml-1 font-bold transition-colors flex items-center gap-1
              ${tableInput ? "text-yellow-500" : isDark ? "text-zinc-600" : "text-zinc-400"}`}>
              {tableInput && <CheckCircle size={10} className="shrink-0" />}
              {tableInput ? `Sending to: ${tableInput.toUpperCase()}` : "Type any name — existing table or new"}
            </p>
          </div>
        </div>

        {/* ── SCROLL AREA ── */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 space-y-3">

          {/* ── EXISTING ITEMS (read-only context) ── */}
          {existingItems.length > 0 && (
            <div className={`rounded-2xl border overflow-hidden ${
              isDark ? "border-white/5 bg-black/20" : "border-black/5 bg-zinc-50"
            }`}>
              {/* Section header — toggleable */}
              <button
                onClick={() => setShowExisting(p => !p)}
                className={`w-full flex items-center justify-between px-4 py-3 text-left transition-all ${
                  isDark ? "hover:bg-white/5" : "hover:bg-zinc-100"
                }`}
              >
                <div className="flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500">
                    Already on {tableInput || "this table"}
                  </span>
                  <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-md ${
                    isDark ? "bg-white/5 text-zinc-400" : "bg-zinc-200 text-zinc-500"
                  }`}>
                    {existingItems.length} item{existingItems.length !== 1 ? "s" : ""}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-black text-emerald-500">
                    UGX {existingTotal.toLocaleString()}
                  </span>
                  {showExisting ? <ChevronUp size={12} className="text-zinc-500"/> : <ChevronDown size={12} className="text-zinc-500"/>}
                </div>
              </button>

              {/* Existing items list */}
              {showExisting && (
                <div className={`border-t divide-y ${
                  isDark ? "border-white/5 divide-white/5" : "border-black/5 divide-black/5"
                }`}>
                  {existingItems.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between px-4 py-2.5 opacity-70">
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-black truncate ${isDark ? "text-white" : "text-zinc-800"}`}>
                          {item.name}
                        </p>
                        <p className="text-[10px] text-zinc-500 font-bold">
                          ×{item.quantity || 1}
                        </p>
                      </div>
                      <span className="text-[11px] font-black text-zinc-400 shrink-0 ml-3">
                        UGX {(Number(item.price || 0) * Number(item.quantity || 1)).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── DIVIDER when adding to existing table ── */}
          {existingItems.length > 0 && (
            <div className="flex items-center gap-3 py-1">
              <div className={`flex-1 h-px ${isDark ? "bg-white/10" : "bg-black/8"}`} />
              <span className="text-[9px] font-black uppercase tracking-widest text-yellow-500">
                + Adding New Items
              </span>
              <div className={`flex-1 h-px ${isDark ? "bg-white/10" : "bg-black/8"}`} />
            </div>
          )}

          {/* ── NEW CART ITEMS ── */}
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 opacity-20 py-10">
              <LayoutGrid size={52} className="text-zinc-500" />
              <p className="italic font-black uppercase text-xs tracking-widest">
                {existingItems.length > 0 ? "Tap menu items to add more" : "Cart is empty"}
              </p>
            </div>
          ) : (
            cart.map((item) => (
              <div key={item.cartKey || item.id} className={`rounded-2xl border overflow-hidden
                ${isDark ? "bg-black/40 border-white/5" : "bg-zinc-50 border-black/5"}`}>
                <div className="flex gap-3 p-3">
                  <img
                    src={getImageSrc(item.image_url)}
                    className="w-16 h-16 rounded-xl object-cover shrink-0 shadow"
                    alt={item.name}
                    onError={(e) => e.target.src = "https://via.placeholder.com/150"}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="font-black uppercase text-sm tracking-tight leading-tight truncate">
                        {item.name}
                      </h4>
                      <button
                        onClick={() => removeFromCart(item.cartKey || item.id)}
                        className="shrink-0 w-7 h-7 rounded-lg bg-rose-500/10 flex items-center justify-center hover:bg-rose-500/20 transition-all"
                      >
                        <Trash2 size={13} className="text-rose-500" />
                      </button>
                    </div>
                    <p className="text-[11px] font-black text-yellow-500 mt-0.5">
                      UGX {(Number(item.price || 0) * item.quantity).toLocaleString()}
                    </p>
                    {item.serving_type && (
                      <p className="mt-1 text-[10px] font-black uppercase tracking-wider text-zinc-500">
                        {item.serving_type === 'shot' ? 'Shot' : 'Wine glass'} · {item.serving_volume_ml} ml
                      </p>
                    )}
                    <div className="flex items-center gap-2 mt-2">
                      <div className={`flex items-center rounded-xl overflow-hidden border
                        ${isDark ? "border-white/10 bg-black/30" : "border-black/8 bg-white"}`}>
                        <button
                          onClick={() => updateQuantity(item.cartKey || item.id, -1)}
                          className="w-9 h-9 flex items-center justify-center hover:bg-yellow-500 hover:text-black transition-all font-black text-xl leading-none"
                        >−</button>
                        <span className="w-8 text-center text-sm font-black">{item.quantity}</span>
                        <button
                          onClick={() => updateQuantity(item.cartKey || item.id, 1)}
                          className="w-9 h-9 flex items-center justify-center hover:bg-yellow-500 hover:text-black transition-all font-black text-xl leading-none"
                        >+</button>
                      </div>
                      <span className="text-[10px] text-zinc-500 font-bold">
                        × UGX {Number(item.price || 0).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="px-3 pb-3">
                  <textarea
                    rows={2}
                    placeholder="Kitchen note (e.g. no onions, extra spicy)..."
                    value={item.note || ""}
                    onChange={(e) => updateNote(item.cartKey || item.id, e.target.value)}
                    onFocus={e => e.currentTarget.scrollIntoView({ block: "nearest" })}
                    className={`w-full min-h-11 resize-y text-xs py-2.5 px-3.5 rounded-xl border bg-transparent outline-none italic transition-all
                      ${isDark
                        ? "border-white/5 focus:border-yellow-500/40 placeholder:text-zinc-600"
                        : "border-black/8 focus:border-yellow-500 placeholder:text-zinc-400"}`}
                  />
                </div>
              </div>
            ))
          )}
        </div>

        {/* ── FOOTER ── */}
        <div className={`shrink-0 border-t px-4 py-4 space-y-3
          ${isDark ? "bg-black/60 border-white/5" : "bg-zinc-50 border-black/5"}`}>

          <div className="flex items-center justify-between">
            <div>
              <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest">
                {existingItems.length > 0 ? "New Items Total" : "Order Total"}
              </p>
              <p className="text-2xl font-black text-yellow-500 leading-tight">
                UGX {cartTotal.toLocaleString()}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest">New Items</p>
              <p className="text-2xl font-black leading-tight">
                {cart.reduce((s, i) => s + i.quantity, 0)}
              </p>
            </div>
          </div>

          <button
            onClick={cart.length === 0 ? onClose : handleProcessOrder}
            disabled={!tableInput.trim() || isSubmitting}
            className={`w-full py-4 font-black rounded-2xl flex items-center justify-center gap-3
              uppercase tracking-widest text-sm transition-all active:scale-[0.98]
              ${tableInput.trim()
                ? "bg-yellow-500 text-black shadow-lg shadow-yellow-500/20 hover:bg-yellow-400"
                : "bg-zinc-800 text-zinc-600 cursor-not-allowed"}`}
          >
            <Send size={18} />
            {isSubmitting
              ? "Sending order to stations..."
              : !tableInput.trim()
              ? "Enter a Table Name First"
              : cart.length === 0
                ? "Add Items to Order"
                : `Send to Stations · ${tableInput.trim().toUpperCase()}`}
          </button>
          {cart.length > 0 && (
            <p className="text-center text-[10px] font-semibold text-amber-700 dark:text-amber-400">
              If sending is slow or interrupted, retry this same order. Do not create a second order.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── SUCCESS MODAL ────────────────────────────────────────────────────────────
function SuccessOrderModal({ isOpen, onClose, theme }) {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-[400] flex items-center justify-center p-4 bg-black/95 backdrop-blur-xl animate-in fade-in duration-500">
      <div className={`w-full max-w-md rounded-[3.5rem] p-12 text-center shadow-2xl ${
        theme === 'dark' ? 'bg-zinc-900 border border-white/10' : 'bg-white'
      }`}>
        <div className="w-24 h-24 bg-emerald-500 rounded-full flex items-center justify-center text-white mx-auto mb-8 shadow-xl shadow-emerald-500/30">
          <Check size={48} strokeWidth={4} />
        </div>
        <h2 className="text-3xl font-black uppercase italic tracking-tighter mb-4">Transmission Successful</h2>
        <p className="text-zinc-500 text-sm mb-10 font-bold uppercase tracking-widest">Kitchen & Bar tickets generated</p>
        <div className="space-y-4">
          <button
            onClick={() => window.print()}
            className="w-full py-5 bg-zinc-900 text-white dark:bg-white dark:text-black rounded-2xl font-black uppercase text-xs flex items-center justify-center gap-3 hover:opacity-90 transition-opacity"
          >
            <Printer size={20} /> Print Duplicate Voucher
          </button>
          <button
            onClick={onClose}
            className="w-full py-5 text-yellow-500 font-black uppercase text-xs tracking-widest hover:bg-yellow-500/5 rounded-2xl transition-colors"
          >
            Return to Menu
          </button>
        </div>
      </div>
    </div>
  );
}