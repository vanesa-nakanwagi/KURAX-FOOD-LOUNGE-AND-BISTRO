import { useState, useEffect, useCallback } from "react";
import { Plus, Sparkles, X, ZoomIn } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useLocation } from "react-router-dom";
import CartModal from "./cart/CartModal.jsx";
import TopSection from "../common/topSection.jsx";
import FooterGlobal from "../common/footer.jsx";
import { useCart } from "../context/CartContext.jsx";
import axios from "axios";
import { getImageSrc } from "../../../utils/imageHelper.js";
import { getNextMenuPromotionBoundaryDelay, isMenuItemDiscounted } from "../../../utils/menuPromotions.js";
import { formatMenuName } from "../../../utils/menuName.js";
import API_URL from "../../../config/api";
import MenuImageViewer from "./MenuImageViewer.jsx";
import ExpandableDescription from "./ExpandableDescription.jsx";

const MENU_CATEGORIES = ["Modern Dishes", "Local Foods", "Drinks & Cocktails", "Pastries"];

/* =========================
   CONSISTENT MENU CARD COMPONENT
========================= */
export function MenuCard({ item, onOrder, onViewImage, isNew, badgeLabel = "NEW" }) {
  const [imgLoaded, setImgLoaded] = useState(false);
  const imageUrl = getImageSrc(item.image_url);
  const originalPrice = Number(item.website_list_price ?? item.list_price ?? item.price);
  const currentPrice = Number(item.price);
  const hasPromotion = Number.isFinite(originalPrice)
    && Number.isFinite(currentPrice)
    && originalPrice > currentPrice;
  const savingsPercent = hasPromotion ? Math.round((originalPrice - currentPrice) / originalPrice * 100) : 0;

  return (
    <div className="group relative font-outfit flex h-full flex-col bg-white dark:bg-[#0A0A0A] rounded-[1rem] overflow-hidden shadow-[0_10px_30px_-15px_rgba(0,0,0,0.05)] hover:shadow-2xl border border-zinc-100 dark:border-zinc-800/40 transition-all duration-500 hover:-translate-y-2">
      {isNew && (
        <div className="absolute top-4 left-4 z-30">
          <div className="bg-yellow-500 text-black text-[8px]  px-3 py-1 rounded-full shadow-lg flex items-center gap-1 uppercase tracking-widest border border-white/10">
            <Sparkles size={8} /> {badgeLabel}
          </div>
        </div>
      )}
      {hasPromotion && (
        <div className="absolute right-4 top-4 z-30 rounded-full border border-white/80 bg-red-600 px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-white shadow-lg">
          {savingsPercent > 0 ? `Save ${savingsPercent}%` : "Special price"}
        </div>
      )}

      <div className="relative h-52 overflow-hidden bg-zinc-50 dark:bg-[#1a1a1a] shrink-0">
        {!imgLoaded && (
          <div className="absolute inset-0 bg-zinc-100 dark:bg-zinc-800 animate-pulse" />
        )}
        <button type="button" onClick={onViewImage} aria-label={`View full-size image of ${item.name}`} className="group/image relative block h-full w-full cursor-zoom-in text-left">
          <img
            src={imageUrl}
            alt={item.name}
            onLoad={() => setImgLoaded(true)}
            className={`w-full h-full object-cover transition-transform duration-1000 group-hover/image:scale-105 ${
              imgLoaded ? "opacity-100" : "opacity-0"
            }`}
          />
          <span className="absolute bottom-3 right-3 grid h-9 w-9 place-items-center rounded-full bg-black/65 text-white opacity-0 transition group-hover/image:opacity-100 group-focus-visible/image:opacity-100">
            <ZoomIn size={17} />
          </span>
        </button>
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-transparent opacity-30" />
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="text-left">
          <h4 className="h-10 overflow-hidden line-clamp-2 text-lg font-semibold leading-5 tracking-normal text-yellow-700 transition-colors group-hover:text-yellow-700 dark:text-yellow-300 dark:group-hover:text-yellow-200">
            {formatMenuName(item.name)}
          </h4>
          <ExpandableDescription
            description={item.description}
            fallback="A signature dish prepared fresh at Kurax Food Lounge."
            className="h-12 text-zinc-900 dark:text-zinc-400 text-[14px] font-light leading-6"
            buttonClassName="text-xs font-semibold text-yellow-700 underline-offset-2 hover:underline dark:text-yellow-300"
            moreBackgroundClassName="bg-white dark:bg-[#0A0A0A]"
          />
        </div>

        <div className="mt-auto flex items-center justify-between border-t border-zinc-200 pt-3 dark:border-zinc-800/50">
          <button
            onClick={() => onOrder(item)}
            className="group/btn flex shrink-0 items-center gap-1 whitespace-nowrap px-3 py-2.5 bg-yellow-500 hover:bg-yellow-600 text-black text-[10px] uppercase tracking-[0.2em] rounded-xl transition-all duration-300 shadow-md active:scale-95"
          >
            <Plus size={14} strokeWidth={3} className="transition-transform group-hover/btn:rotate-90" />
            Add to Cart
          </button>

          <div className="text-right">
            {hasPromotion && (
              <span className="mb-1 block text-sm font-semibold text-zinc-700 dark:text-zinc-300 line-through decoration-red-600 decoration-2">
                UGX {originalPrice.toLocaleString()}
              </span>
            )}
            {!hasPromotion && (
              <span className="mb-1 block h-5 text-xs font-medium leading-5 text-zinc-900 dark:text-zinc-400">
                UGX
              </span>
            )}
            <span className={`block text-xl tracking-tighter leading-none ${hasPromotion ? "text-red-600 dark:text-red-400" : "text-zinc-900 dark:text-white"}`}>
              {hasPromotion && "UGX "}
              {currentPrice.toLocaleString()}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* =========================
   MAIN MENU COMPONENT
========================= */
export default function Menu() {
  const location = useLocation();
  const requestedCategory = new URLSearchParams(location.search).get("category");
  const [dbMenus, setDbMenus] = useState([]);
  const [filteredMenus, setFilteredMenus] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState(() => (
    MENU_CATEGORIES.includes(requestedCategory) ? requestedCategory : "Modern Dishes"
  ));
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [selectedImage, setSelectedImage] = useState(null);

  const {
    cart, isCartOpen, setIsCartOpen, activeDish, setActiveDish,
    handleAddToCart, handleRemoveFromCart, handleQuantityChange,
    totalAmount, checkoutStep, setCheckoutStep, customerDetails, setCustomerDetails,
  } = useCart();

  useEffect(() => {
    const category = new URLSearchParams(location.search).get("category");
    setSelectedCategory(MENU_CATEGORIES.includes(category) ? category : "Modern Dishes");
    setIsSearching(false);
    setSearchQuery("");
  }, [location.search]);

  // Helper: get effective category for display based on station
  const getEffectiveCategory = (item) => {
    const station = String(item.station ?? '').trim().toLowerCase();
    if (station === 'barista' || station === 'barman') {
      return 'Drinks & Cocktails';
    }
    const category = String(item.category ?? '').trim();
    const knownCategories = {
      'fast foods': 'Modern Dishes',
      'local foods': 'Local Foods',
      'drinks & cocktails': 'Drinks & Cocktails',
      'pastry': 'Pastries',
      'pastries': 'Pastries',
    };
    return knownCategories[category.toLowerCase()] || category;
  };

  // Fetch menus
  useEffect(() => {
    let isCurrent = true;
    let promotionRefreshTimer;

    const fetchMenus = async () => {
      try {
        const res = await axios.get(`${API_URL}/api/menus`);
        if (!isCurrent) return;
        const publishedItems = (Array.isArray(res.data) ? res.data : [])
          .filter((item) => (
            item.is_available !== false &&
            item.website_published === true
          ));
        const refreshDelay = getNextMenuPromotionBoundaryDelay(publishedItems);
        if (refreshDelay !== null) {
          promotionRefreshTimer = window.setTimeout(fetchMenus, refreshDelay);
        }
        setDbMenus(publishedItems
          .map((item) => ({ ...item, price: Number(item.website_price ?? item.price) }))
          .filter((item) => !isMenuItemDiscounted(item)));
      } catch (err) {
        console.error("Fetch Error:", err);
      } finally {
        if (isCurrent) setLoading(false);
      }
    };
    fetchMenus();

    return () => {
      isCurrent = false;
      window.clearTimeout(promotionRefreshTimer);
    };
  }, []);

  // Check for search query on mount and when localStorage changes
  useEffect(() => {
    const checkForSearch = () => {
      if (MENU_CATEGORIES.includes(new URLSearchParams(location.search).get("category"))) {
        localStorage.removeItem("searchQuery");
        return;
      }
      const savedSearch = localStorage.getItem("searchQuery");
      if (savedSearch && savedSearch.trim()) {
        setSearchQuery(savedSearch);
        setIsSearching(true);
        localStorage.removeItem("searchQuery");
      }
    };
    checkForSearch();
    window.addEventListener("storage", checkForSearch);
    return () => window.removeEventListener("storage", checkForSearch);
  }, [location.search]);

  // Listen for custom search event from TopSection
  useEffect(() => {
    const handleGlobalSearch = (event) => {
      const query = event.detail;
      if (query && query.trim()) {
        setSearchQuery(query);
        setIsSearching(true);
        setSelectedCategory(null);
      } else {
        setSearchQuery("");
        setIsSearching(false);
        setSelectedCategory("Modern Dishes");
      }
    };
    window.addEventListener("search", handleGlobalSearch);
    return () => window.removeEventListener("search", handleGlobalSearch);
  }, []);

  // Filter menus based on search or category (using effective category)
  useEffect(() => {
    if (dbMenus.length === 0) return;
    const customerVisibleMenus = dbMenus.filter((item) =>
      String(item.category || '').trim().toLowerCase() !== 'shisha' &&
      String(item.station || '').trim().toLowerCase() !== 'shisha'
    );
    let results = [];
    if (isSearching && searchQuery) {
      const query = searchQuery.toLowerCase().trim();
      results = customerVisibleMenus.filter(
        (item) =>
          String(item.name ?? '').toLowerCase().includes(query) ||
          String(item.description ?? '').toLowerCase().includes(query) ||
          getEffectiveCategory(item).toLowerCase().includes(query)
      );
    } else if (selectedCategory) {
      results = customerVisibleMenus.filter((item) =>
        getEffectiveCategory(item).toLowerCase() === selectedCategory.toLowerCase()
      );
    } else {
      results = customerVisibleMenus.filter((item) =>
        getEffectiveCategory(item).toLowerCase() === "modern dishes"
      );
    }
    setFilteredMenus(results);
  }, [dbMenus, selectedCategory, searchQuery, isSearching]);

  const handleCategoryChange = (cat) => {
    setSelectedCategory(cat);
    setIsSearching(false);
    setSearchQuery("");
  };

  const clearSearch = () => {
    setIsSearching(false);
    setSearchQuery("");
    setSelectedCategory("Modern Dishes");
  };

  return (
    /*
      ─── LAYOUT STRATEGY ────────────────────────────────────────────────────────
      Desktop keeps the header and category tabs outside the scrollable content.
      On mobile the document scrolls normally, allowing the logo, navigation,
      and category tabs to scroll away while TopSection's search row stays sticky.
      ────────────────────────────────────────────────────────────────────────────
    */
    <div className="font-['Outfit'] bg-[#f4f3ef] text-zinc-900 min-h-[100svh] md:h-[100svh] flex flex-col overflow-visible md:overflow-hidden">

      {/* ── 1. TOPSECTION ── */}
      <TopSection searchPlaceholder="Search flavors..." />

      {/* ── 2. CATEGORY TABS ── */}
      {!isSearching && (
        <div className="flex-shrink-0 bg-[#f4f3ef]/95 backdrop-blur-xl border-b border-zinc-200 z-40">
          <div className="w-full flex justify-start sm:justify-center overflow-x-auto no-scrollbar">
            <div className="flex justify-start sm:justify-center gap-4 md:gap-8 lg:gap-16 px-4 md:px-6 py-3 md:py-4 min-w-max mx-0 sm:mx-auto">
              {MENU_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  onClick={() => handleCategoryChange(cat)}
                  className={`relative text-[10px] md:text-[12px] font-bold pb-2 transition-all whitespace-nowrap uppercase tracking-[0.25em] ${
                    selectedCategory === cat
                      ? "text-zinc-900 dark:text-white"
                      : "text-zinc-700 dark:text-zinc-600 hover:text-zinc-500"
                  }`}
                >
                  {cat}
                  {selectedCategory === cat && (
                    <motion.span
                      layoutId="underline"
                      className="absolute bottom-0 left-0 w-full h-[3px] bg-yellow-500 rounded-full"
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── 3. MENU CONTENT ── */}
      <div className="flex-none md:flex-1 overflow-visible md:overflow-y-auto">

        {/* Page header */}
        <header className="max-w-7xl mx-auto px-5 md:px-12 pt-8 pb-4">
          <div className="flex flex-row items-center justify-between gap-4 border-b border-zinc-100 dark:border-zinc-900 pb-8 min-w-0">
            <div className="flex items-center gap-2 md:gap-3 min-w-0 flex-1">
              <div className="w-1.5 h-6 md:h-8 bg-yellow-500 rounded-full flex-shrink-0" />
              <h2 className="text-lg sm:text-2xl md:text-3xl lg:text-5xl font-serif leading-[0.95] tracking-tighter truncate">
                {isSearching ? "Search" : "Explore"}{" "}
                <span className="bg-gradient-to-br from-amber-400 via-yellow-200 to-amber-600 bg-clip-text text-transparent whitespace-nowrap">
                  {isSearching ? "Results" : "Menu"}
                </span>
              </h2>
            </div>
            <div className="text-right shrink-0">
              <p className="hidden sm:block text-[8px] md:text-[9px] uppercase tracking-widest text-zinc-700 leading-tight">
                {isSearching ? "Matching your taste" : `Available in ${selectedCategory}`}
              </p>
              <p className="text-base sm:text-lg md:text-2xl font-semibold leading-none">
                {filteredMenus.length}{" "}
                <span className="text-[8px] sm:text-[10px] font-normal opacity-60">
                  Dishes
                </span>
              </p>
            </div>
          </div>
        </header>

        {/* Menu grid */}
        <main className="max-w-7xl mx-auto px-5 md:px-12 pb-24 md:pb-32">
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 md:gap-8">
              {[...Array(4)].map((_, i) => (
                <div
                  key={i}
                  className="h-64 bg-zinc-100 dark:bg-zinc-900 rounded-[2.5rem] animate-pulse"
                />
              ))}
            </div>
          ) : filteredMenus.length === 0 ? (
            <div className="py-20 text-center border-2 border-dashed border-zinc-100 dark:border-zinc-800 rounded-[2.5rem]">
              <p className="italic text-zinc-400">
                {isSearching
                  ? `No items found matching "${searchQuery}"`
                  : "Our chefs are preparing something new..."}
              </p>
              {isSearching && (
                <button
                  onClick={clearSearch}
                  className="mt-4 text-sm text-yellow-600 hover:text-yellow-700 underline"
                >
                  Browse all menus
                </button>
              )}
            </div>
          ) : (
            <div className="grid auto-rows-fr grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 items-stretch gap-6 md:gap-8">
              {filteredMenus.map((item) => {
                // NEW badge duration: 7 days (168 hours)
                const createdDate = new Date(item.created_at);
                const now = new Date();
                const isNew = (now - createdDate) / (1000 * 60 * 60) <= 168;

                return (
                  <MenuCard
                    key={item.id}
                    item={item}
                    isNew={isNew}
                    onViewImage={() => setSelectedImage({ src: getImageSrc(item.image_url), alt: item.name })}
                    onOrder={(it) => {
                      setActiveDish({
                        ...it,
                        image: getImageSrc(it.image_url),
                        quantity: 1,
                        instructions: "",
                      });
                      setIsCartOpen(true);
                    }}
                  />
                );
              })}
            </div>
          )}
        </main>
        <FooterGlobal />
      </div>

      {/* CART MODAL */}
      {(activeDish || isCartOpen) && (
        <CartModal
          isCartOpen={isCartOpen}
          onClose={() => setIsCartOpen(false)}
          activeDish={activeDish}
          setActiveDish={setActiveDish}
          cart={cart}
          handleAddToCart={handleAddToCart}
          handleRemoveFromCart={handleRemoveFromCart}
          handleQuantityChange={handleQuantityChange}
          totalAmount={totalAmount}
          checkoutStep={checkoutStep}
          setCheckoutStep={setCheckoutStep}
          customerDetails={customerDetails}
          setCustomerDetails={setCustomerDetails}
        />
      )}
      {selectedImage && <MenuImageViewer src={selectedImage.src} alt={selectedImage.alt} onClose={() => setSelectedImage(null)} />}
    </div>
  );
}