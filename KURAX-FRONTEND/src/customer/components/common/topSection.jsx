import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence, useScroll, useTransform } from "framer-motion";
import { Search, ShoppingCart } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import OffersNavLink from "./OffersNavLink";
import { useCart } from "../context/CartContext";
import logo from "../../assets/images/logo.jpeg";

// Debounce utility
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

const navLinks = [
  { name: "Home", path: "/" },
  { name: "Our Offers", path: "/offers" },
  { name: "Menus", path: "/menus" },
  { name: "Pastries", path: "/menus?category=Pastries" },
  { name: "Events", path: "/events" },
];

export default function TopSection({ searchPlaceholder, showSearch = true }) {
  const { cart, setIsCartOpen } = useCart();
  const { scrollY } = useScroll();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const isNavLinkActive = (path) => {
    if (path.includes("?")) return `${location.pathname}${location.search}` === path;
    return location.pathname === path && !location.search;
  };

  // Simple shadow intensity
  const headerShadow = useTransform(
    scrollY,
    [0, 80],
    ["0 1px 0 rgba(0,0,0,0.05)", "0 4px 20px rgba(0,0,0,0.1)"]
  );

  // Debounced search
  const debouncedSearch = useCallback(
    debounce((query) => {
      if (query.trim()) {
        if (!["/menus", "/events", "/offers", "/discounts", "/combos"].includes(location.pathname)) {
          navigate("/menus");
        } else {
          window.dispatchEvent(new CustomEvent("search", { detail: query }));
        }
      } else {
        window.dispatchEvent(new CustomEvent("search", { detail: "" }));
      }
    }, 300),
    [location.pathname, navigate]
  );

  const handleSearchChange = (e) => {
    const query = e.target.value;
    setSearchQuery(query);
    debouncedSearch(query);
  };

  const handleKeyPress = (e) => {
    if (e.key === "Enter" && searchQuery.trim()) {
      if (!["/menus", "/events", "/offers", "/discounts", "/combos"].includes(location.pathname)) {
        navigate("/menus");
      } else {
        window.dispatchEvent(new CustomEvent("search", { detail: searchQuery }));
      }
    }
  };

  return (
    <>
      <div className="md:hidden bg-white font-['Outfit']">
        <div
          className="max-w-7xl mx-auto flex items-center gap-4 px-6 py-4"
          onClick={() => navigate("/")}
        >
          <img
            src={logo}
            alt="Kurax Logo"
            className="w-14 h-14 shrink-0 rounded-full object-cover border-2 border-yellow-500/30"
          />
          <div className="min-w-0">
            <h1 className="text-xl font-medium tracking-tight text-gray-900">
              KURAX FOOD{" "}
              <Link
                to="/staff/login"
                aria-label="Staff login"
                onClick={(event) => event.stopPropagation()}
                className="cursor-default text-inherit no-underline hover:no-underline focus-visible:outline focus-visible:outline-1"
              >
                LOUNGE
              </Link>{" "}
              &amp; BISTRO
            </h1>
            <p className="text-[10px] uppercase tracking-[0.4em] font-bold text-yellow-600">
              Luxury Dining &amp; Rooftop Vibes
            </p>
          </div>
        </div>
      </div>

      <div className="md:hidden sticky top-0 z-50 border-b border-gray-100 bg-white font-['Outfit'] shadow-sm">
        <div className="max-w-7xl mx-auto flex items-center gap-3 px-6 py-2">
          {showSearch && (
            <div className="relative min-w-0 flex-1">
              <div className="absolute left-3 top-1/2 -translate-y-1/2 text-yellow-500">
                <Search size={18} strokeWidth={2} />
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={handleSearchChange}
                onKeyPress={handleKeyPress}
                placeholder={searchPlaceholder || "Search menus, events..."}
                className="w-full min-w-0 rounded-full border border-gray-200 bg-white text-sm pl-10 pr-4 py-2.5 text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-yellow-500/30 focus:border-yellow-500 transition-all"
              />
            </div>
          )}
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setIsCartOpen(true)}
            className="relative h-11 w-11 shrink-0 rounded-full bg-yellow-500 flex items-center justify-center shadow-md hover:bg-yellow-600 transition-all"
          >
            <ShoppingCart size={20} className="text-black" />
            <AnimatePresence>
              {cart.length > 0 && (
                <motion.span
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  exit={{ scale: 0 }}
                  className="absolute -top-1 -right-1 bg-black text-yellow-500 text-[10px] font-black min-w-[20px] h-[20px] rounded-full flex items-center justify-center border-2 border-yellow-500"
                >
                  {cart.length}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      </div>

      <nav className="md:hidden flex flex-nowrap justify-start items-center gap-2 px-3 py-4 overflow-x-auto no-scrollbar bg-white">
        {navLinks.map((link) => link.name === "Our Offers" ? (
          <OffersNavLink key={link.name} />
        ) : (
          <Link
            key={link.name}
            to={link.path}
            className="relative group shrink-0 text-[11px] transition-colors whitespace-nowrap font-medium text-gray-700 hover:text-yellow-600"
          >
            {link.name}
            <span
              className="absolute -bottom-1 left-0 h-[2px] bg-yellow-500 transition-all duration-200"
              style={{ width: isNavLinkActive(link.path) ? "100%" : "0%" }}
            />
          </Link>
        ))}
      </nav>

      {/* Sticky Header – solid white, no transparency */}
      <motion.header
        style={{ boxShadow: headerShadow }}
        className="hidden md:block sticky top-0 w-full z-50 bg-white border-b border-gray-100 font-['Outfit']"
      >
        {/* Scroll progress bar */}
        <motion.div
          className="absolute bottom-0 left-0 h-[2px] bg-gradient-to-r from-yellow-500 to-yellow-600"
          style={{
            scaleX: useTransform(scrollY, [0, 1000], [0, 1]),
            originX: 0,
          }}
        />

        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center md:justify-between px-6 py-4 gap-4 md:gap-0">
          {/* Logo */}
          <div
            className="flex items-center gap-4 flex-shrink-0 group cursor-pointer"
            onClick={() => navigate("/")}
          >
            <div className="relative">
              <img
                src={logo}
                alt="Kurax Logo"
                className="w-14 h-14 rounded-full object-cover border-2 border-yellow-500/30 group-hover:border-yellow-500 transition-colors duration-300"
              />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-outfit font-medium tracking-tight text-gray-900">
                KURAX FOOD{" "}
                <Link
                  to="/staff/login"
                  aria-label="Staff login"
                  onClick={(event) => event.stopPropagation()}
                  className="cursor-default text-inherit no-underline hover:no-underline focus-visible:outline focus-visible:outline-1"
                >
                  LOUNGE
                </Link>{" "}
                &amp; BISTRO
              </h1>
              <p className="text-[10px] uppercase tracking-[0.4em] font-bold text-yellow-600">
                Luxury Dining & Rooftop Vibes
              </p>
            </div>
          </div>

          {/* Search + Cart */}
          <div className="w-full md:w-auto flex flex-wrap items-center gap-4">
            {/* Search bar */}
            {showSearch && (
              <div className="relative group flex-1 min-w-0 md:w-80">
                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-yellow-500">
                  <Search size={18} strokeWidth={2} />
                </div>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={handleSearchChange}
                  onKeyPress={handleKeyPress}
                  placeholder={searchPlaceholder || "Search menus, events..."}
                  className="w-full min-w-0 rounded-full border border-gray-200 bg-white text-sm pl-10 pr-4 py-2.5 text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-yellow-500/30 focus:border-yellow-500 transition-all"
                />
              </div>
            )}

            {/* Cart button */}
            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => setIsCartOpen(true)}
              className="relative w-11 h-11 rounded-full bg-yellow-500 flex items-center justify-center shadow-md hover:bg-yellow-600 transition-all"
            >
              <ShoppingCart size={20} className="text-black" />
              <AnimatePresence>
                {cart.length > 0 && (
                  <motion.span
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    exit={{ scale: 0 }}
                    className="absolute -top-1 -right-1 bg-black text-yellow-500 text-[10px] font-black min-w-[20px] h-[20px] rounded-full flex items-center justify-center border-2 border-yellow-500"
                  >
                    {cart.length}
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>

        {/* Navigation links – border line removed */}
        <nav className="flex flex-nowrap justify-start sm:justify-center items-center gap-2 sm:gap-6 py-4 px-3 overflow-x-auto no-scrollbar">
          {navLinks.map((link) => link.name === "Our Offers" ? (
            <OffersNavLink key={link.name} />
          ) : (
            <Link
              key={link.name}
              to={link.path}
              className="relative group shrink-0 text-[11px] sm:text-[15px] transition-colors whitespace-nowrap font-medium text-gray-700 hover:text-yellow-600"
            >
              {link.name}
              <span
                className="absolute -bottom-1 left-0 h-[2px] bg-yellow-500 transition-all duration-200"
                style={{ width: isNavLinkActive(link.path) ? "100%" : "0%" }}
              />
            </Link>
          ))}
        </nav>
      </motion.header>
    </>
  );
}