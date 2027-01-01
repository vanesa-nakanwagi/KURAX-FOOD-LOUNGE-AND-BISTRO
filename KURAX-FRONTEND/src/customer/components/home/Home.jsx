import { useEffect, useState } from "react";
import { useNavigate, Link, useLocation } from "react-router-dom";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import axios from "axios";
import { 
  ArrowDown, ArrowRight, Calendar, Truck, Clock, CreditCard
} from "lucide-react";

// Existing Utils & Components
import { getImageSrc } from "../../../utils/imageHelper.js";
import { getNextMenuPromotionBoundaryDelay, isMenuItemDiscounted } from "../../../utils/menuPromotions.js";
import Navbar from "./Navbar.jsx";
import API_URL from "../../../config/api";
import { useCart } from "../context/CartContext.jsx";
import CartModal from "../menu/cart/CartModal.jsx";
import MenuImageViewer from "../menu/MenuImageViewer.jsx";
import { MenuCard } from "../menu/menu.jsx";
import BookingModal from "../events/BookingModal.jsx";
import EventCard from "../events/EventCard.jsx";
import FooterGlobal from "../common/footer.jsx";
import VisitUs from "./visitUs.jsx";
import About from "./about.jsx";
import Reserve from "./reserveHome.jsx";
import Services from "./services.jsx";

// Local Hero Assets
import hero1 from "../../assets/images/kurax8.jpg";
import hero12 from "../../assets/images/hero4.png";
import hero3 from "../../assets/images/kurax9.png";
import rice from "../../assets/images/rice.jpg";
import hero from "../../assets/images/hero.png";

// Delivery imageF
import deliveryImg from "../../assets/images/delivery.jpg";

// Chef carousel images
import chefImg1 from "../../assets/images/chef.jpg";
import chefImg2 from "../../assets/images/waiter1.jpg";
import chefImg3 from "../../assets/images/hero17.jpg";
import chefImg4 from "../../assets/images/chef1.jpeg";
import chefImg5 from "../../assets/images/waiter1.jpeg";


const heroImages = [hero1, hero12, hero3, hero];

// Animation Variants
const fadeInUp = {
  hidden: { opacity: 0, y: 40 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.8, ease: "easeOut" } }
};

const staggerContainer = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.2 } }
};

// ========== DELIVERY SECTION ==========
function DeliverySection() {
  const navigate = useNavigate();
  const location = useLocation();

  const fadeInUpLocal = {
    hidden: { opacity: 0, y: 40 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.7, ease: 'easeOut' } }
  };
  const staggerChildrenLocal = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.15 } }
  };

  return (
    <section className="py-20 md:py-24 px-6 bg-[#f4f3ef] border-b border-zinc-200">
      <div className="max-w-7xl mx-auto">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={staggerChildrenLocal}
          className="grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12 items-center"
        >
          {/* Image side */}
          <motion.div variants={fadeInUpLocal} className="mobile-motion-stable relative flex justify-center">
            <img
              src={deliveryImg}
              alt="Kurax food delivery"
              width={2400}
              height={3404}
              loading="lazy"
              className="w-full max-w-md object-cover transition-transform duration-700 group-hover:scale-105"
              style={{ borderRadius: 0 }}
            />
          </motion.div>

          {/* Text side */}
          <motion.div variants={staggerChildrenLocal} className="space-y-4">
            <motion.div variants={fadeInUpLocal} className="mobile-motion-stable">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">
                Fast & Fresh
              </span>
            </motion.div>

            <motion.div variants={fadeInUpLocal} className="mobile-motion-stable flex items-center gap-3">
              <div className="w-1 h-10 md:h-12 bg-yellow-500 rounded-full" />
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-serif leading-[1.1] tracking-tight">
                Delivery from{' '}
                <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                  Kurax
                </span>
              </h2>
            </motion.div>

            <motion.p variants={fadeInUpLocal} className="mobile-motion-stable text-zinc-600 text-base md:text-lg leading-relaxed">
              Savor your favorite gourmet dishes wherever you are. Our delivery service
              brings the same luxury, quality, and attention to detail straight to your door.
              Fast, reliable, and available daily.
            </motion.p>

            <motion.div variants={staggerChildrenLocal} className="grid grid-cols-1 sm:grid-cols-3 gap-4 py-2">
              {[
                { icon: Truck, label: 'Quick delivery' },
                { icon: Clock, label: '30‑45 min' },
                { icon: CreditCard, label: 'Secure payment' }
              ].map((item, idx) => (
                <motion.div key={idx} variants={fadeInUpLocal} className="mobile-motion-stable flex items-center gap-2 text-zinc-700">
                  <item.icon size={18} className="text-yellow-600" />
                  <span className="text-sm font-medium">{item.label}</span>
                </motion.div>
              ))}
            </motion.div>

            <motion.div variants={fadeInUpLocal} className="mobile-motion-stable pt-6">
              <button 
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => navigate("/menus")}
                className="relative overflow-hidden group inline-flex items-center gap-3 px-6 md:px-12 py-4 bg-yellow-400 text-black uppercase tracking-[0.2em] text-xs sm:text-sm rounded-none shadow-lg hover:bg-yellow-500 transition-all duration-500"
              >
                <div className="absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-1000 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
                Order for Delivery
                <ArrowRight className="w-5 h-5 transition-transform group-hover:translate-x-2" />
              </button>
            </motion.div>
          </motion.div>
        </motion.div>
      </div>
    </section>
  );
}
// ========== CHEF SECTION (stabilized height, smooth crossfade, no dots) ==========
function ChefSection() {
  const [chefIndex, setChefIndex] = useState(0);
  const chefImages = [chefImg1,chefImg4, chefImg2, chefImg5, chefImg3 ];

  useEffect(() => {
    const interval = setInterval(() => {
      setChefIndex((prev) => (prev + 1) % chefImages.length);
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const fadeInUpLocal = {
    hidden: { opacity: 0, y: 40 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.7, ease: 'easeOut' } }
  };
  const staggerChildrenLocal = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.15 } }
  };

  return (
    <section className="py-20 md:py-24 px-6 bg-[#f4f3ef] border-b border-zinc-200">
      <div className="max-w-7xl mx-auto">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={staggerChildrenLocal}
          className="grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12 items-center"
        >
          {/* Text side (left) */}
          <motion.div variants={staggerChildrenLocal} className="order-2 lg:order-1 space-y-5">
            <motion.div variants={fadeInUpLocal} className="mobile-motion-stable">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">
                Our Philosophy
              </span>
            </motion.div>

            <motion.div variants={fadeInUpLocal} className="mobile-motion-stable flex items-center gap-3">
              <div className="w-1 h-10 md:h-12 bg-yellow-500 rounded-full" />
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-serif leading-[1.1] tracking-tight">
                Crafted by{' '}
                <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                  Masters
                </span>
              </h2>
            </motion.div>

            <motion.p variants={fadeInUpLocal} className="mobile-motion-stable text-zinc-600 text-base md:text-lg leading-relaxed">
              Behind every dish is a story of passion, precision, and artistry. Our
              executive chef and team bring years of culinary excellence, using only the
              finest ingredients to create an unforgettable fine‑dining experience.
            </motion.p>

          </motion.div>

          {/* Image side (right) – FIXED HEIGHT to prevent layout shift */}
          <motion.div variants={fadeInUpLocal} className="mobile-motion-stable order-1 lg:order-2 relative flex justify-center">
            <div className="relative w-full max-w-md h-96 md:h-[500px]">
              <AnimatePresence mode="wait">
                <motion.img
                  key={chefIndex}
                  src={chefImages[chefIndex]}
                  alt="Kurax chef"
                  loading="lazy"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.8, ease: "easeInOut" }}
                  className="absolute inset-0 w-full h-full object-cover"
                  style={{ borderRadius: 0 }}
                />
              </AnimatePresence>
            </div>
          </motion.div>
        </motion.div>
      </div>
    </section>
  );
}
// ========== MAIN HOME COMPONENT ==========
export default function Home() {
  const [current, setCurrent] = useState(0);
  const [dbMenus, setDbMenus] = useState([]);
  const [dbDiscounts, setDbDiscounts] = useState([]);
  const [dbCombos, setDbCombos] = useState([]);
  const [selectedImage, setSelectedImage] = useState(null);
  const [dbEvents, setDbEvents] = useState([]);
  const [loadingMenus, setLoadingMenus] = useState(true);
  const [loadingCombos, setLoadingCombos] = useState(true);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedEventTitle, setSelectedEventTitle] = useState("");
  const prefersReducedMotion = useReducedMotion();
  
  const navigate = useNavigate();
  const {
    cart, isCartOpen, setIsCartOpen, activeDish, setActiveDish,
    handleAddToCart, handleRemoveFromCart, handleQuantityChange,
    totalAmount, checkoutStep, setCheckoutStep, customerDetails, setCustomerDetails,
  } = useCart();

  const heroContentVariants = {
    hidden: { opacity: prefersReducedMotion ? 1 : 0 },
    visible: {
      opacity: 1,
      transition: {
        delayChildren: prefersReducedMotion ? 0 : 0.3,
        staggerChildren: prefersReducedMotion ? 0 : 0.16,
      },
    },
  };
  const heroContentItemVariants = {
    hidden: { opacity: prefersReducedMotion ? 1 : 0 },
    visible: {
      opacity: 1,
      transition: { duration: prefersReducedMotion ? 0 : 0.7, ease: "easeOut" },
    },
  };

  useEffect(() => {
    const targetId = decodeURIComponent(location.hash.slice(1));
    if (!targetId) return undefined;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.hash]);

  useEffect(() => {
    let isCurrent = true;
    let promotionRefreshTimer;

    const fetchRecentData = async () => {
        const [menuResult, comboResult, eventResult] = await Promise.allSettled([
          axios.get(`${API_URL}/api/menus`),
          axios.get(`${API_URL}/api/combos`),
          axios.get(`${API_URL}/api/events`)
      ]);
      if (!isCurrent) return;

      if (menuResult.status === 'fulfilled') {
        const menuItems = Array.isArray(menuResult.value.data) ? menuResult.value.data : [];
        const availableMenus = menuItems
          .filter(item => item.website_published === true && item.is_available !== false)
          .map(item => ({ ...item, price: Number(item.website_price ?? item.price) }));
        const refreshDelay = getNextMenuPromotionBoundaryDelay(availableMenus);
        if (refreshDelay !== null) {
          promotionRefreshTimer = window.setTimeout(fetchRecentData, refreshDelay);
        }
        setDbDiscounts(availableMenus
          .filter(isMenuItemDiscounted)
          .slice(0, 2));
        setDbMenus(availableMenus
          .filter(item => !isMenuItemDiscounted(item))
          .slice(0, 4));
      } else {
        console.error("❌ MENU FETCH ERROR:", menuResult.reason);
      }

      if (comboResult.status === 'fulfilled') {
        const combos = Array.isArray(comboResult.value.data) ? comboResult.value.data : [];
        setDbCombos(combos.filter(combo =>
          combo.website_published === true &&
          combo.is_available !== false
        ).map(combo => {
          const price = Number(combo.website_price ?? combo.price);
          const websiteListPrice = Number(combo.regular_total ?? price) + Number(combo.website_extra_fee || 0);
          return {
            ...combo,
            price,
            website_list_price: websiteListPrice,
            promotion_active: websiteListPrice > price,
          };
        }).slice(0, 4));
      } else {
        console.error("❌ COMBO FETCH ERROR:", comboResult.reason);
      }

      if (eventResult.status === 'fulfilled') {
        const events = Array.isArray(eventResult.value.data) ? eventResult.value.data : [];
        setDbEvents(events.filter(event => event.status === 'live').slice(0, 4));
      } else {
        console.error("❌ EVENT FETCH ERROR:", eventResult.reason);
      }

      setLoadingMenus(false);
      setLoadingCombos(false);
      setLoadingEvents(false);
    };
    fetchRecentData();

    const interval = setInterval(() => {
      setCurrent((prev) => (prev + 1) % heroImages.length);
    }, 5000);
    return () => {
      isCurrent = false;
      clearInterval(interval);
      window.clearTimeout(promotionRefreshTimer);
    };
  }, []);

  const handleOrder = (item) => {
    setActiveDish({ ...item, image: getImageSrc(item.image_url), quantity: 1 });
    setIsCartOpen(true);
  };

  return (
    <main className="bg-[#f4f3ef] text-black font-['Outfit'] overflow-x-clip">
      <Navbar />

      {/* Hero Section */}
      <section id="hero" className="relative min-h-[100svh] w-full flex items-center bg-black overflow-hidden">
        <motion.div
          className="absolute inset-0 z-0"
          animate={{ scale: prefersReducedMotion ? 1 : [1, 1.1, 1] }}
          transition={{
            scale: {
              duration: prefersReducedMotion ? 0 : 14,
              ease: "easeInOut",
              times: [0, 0.5, 1],
              repeat: prefersReducedMotion ? 0 : Infinity,
            },
          }}
          style={{ transformOrigin: "center center" }}
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={current}
              initial={prefersReducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 1.5 }}
              className="absolute inset-0 bg-center bg-cover"
              style={{ backgroundImage: `url(${heroImages[current]})` }}
            >
              <div className="absolute inset-0 bg-gradient-to-r from-black via-black/40 to-transparent" />
            </motion.div>
          </AnimatePresence>
        </motion.div>

        <div className="relative z-10 max-w-7xl mx-auto px-6 md:px-12 w-full pt-24 md:pt-32">
          <motion.div
            variants={heroContentVariants}
            initial="hidden"
            animate="visible"
            className="max-w-2xl space-y-6 md:space-y-8"
          >
            <motion.div variants={heroContentItemVariants}>
              <h1 className="text-4xl md:text-7xl font-serif font-medium leading-[1.05] text-white">
                Experience <br />
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-yellow-200 via-yellow-500 to-yellow-800">
                  Luxury
                </span> <br />
                Redefined
              </h1>
            </motion.div>
            
            <motion.p variants={heroContentItemVariants} className="text-zinc-300 text-sm md:text-xl font-light max-w-lg leading-relaxed">
              Indulge in a world where fine dining meets the art of relaxation. 
              Kurax is your ultimate sanctuary for gourmet cuisine.
            </motion.p>
            
            <motion.div variants={heroContentItemVariants} className="flex flex-wrap gap-5 pt-4">
              <button onClick={() => navigate("/reservations")} className="px-6 md:px-10 py-4 bg-yellow-600 text-black uppercase tracking-widest rounded-sm hover:bg-yellow-500 transition-colors shadow-lg min-w-[140px] text-xs sm:text-sm">
                Book a Table
              </button>
              <button onClick={() => navigate("/menus")} className="px-6 md:px-10 py-4 border border-white/40 text-white uppercase tracking-widest hover:bg-white hover:text-black transition-all rounded-sm min-w-[140px] text-xs sm:text-sm">
                Explore Menu
              </button>
            </motion.div>
          </motion.div>
        </div>
        <button
          type="button"
          aria-label="View more content"
          onClick={() => document.getElementById("menus")?.scrollIntoView({ behavior: "smooth" })}
          className="md:hidden absolute bottom-5 left-1/2 z-20 -translate-x-1/2 rounded-full bg-neutral-950/60 p-2.5 text-[#eab308] ring-1 ring-[#eab308]/40 motion-safe:animate-bounce"
        >
          <ArrowDown aria-hidden="true" size={20} strokeWidth={2.5} />
        </button>
      </section>

      {/* Our Offers Section */}
      {/*
      <section id="offers" className="scroll-mt-24 py-20 md:py-24 px-6 bg-[#f4f3ef] border-b border-zinc-200">
        <div className="max-w-7xl mx-auto px-5 md:px-12">
          <header className="flex flex-row items-center justify-between mb-12 gap-4">
            <div className="space-y-2 flex-1">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">Something special for the table</span>
              <div className="flex items-center gap-2 md:gap-3">
                <div className="w-1.5 h-6 md:h-8 bg-yellow-500 rounded-full" />
                <h2 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-serif leading-[0.85] tracking-tighter">
                  Our{" "}
                  <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                    Offers
                  </span>
                </h2>
              </div>
            </div>
            <Link to="/offers" className="text-yellow-600 uppercase tracking-widest text-[10px] sm:text-sm flex items-center gap-2 group shrink-0">
              View Our Offers <ArrowRight size={16} className="group-hover:translate-x-2 transition-transform" />
            </Link>
          </header>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 items-start gap-6 md:gap-8">
            {loadingMenus || loadingCombos ? (
              [...Array(4)].map((_, index) => <div key={index} className="h-[400px] bg-zinc-100 rounded-3xl animate-pulse" />)
            ) : (
              <>
                {dbDiscounts.map(item => (
                  <HomeMenuCard
                    key={`discount-${item.id}`}
                    item={item}
                    badge="Special offer"
                    onOrder={handleOrder}
                    onViewImage={() => setSelectedImage({ src: getImageSrc(item.image_url), alt: item.name })}
                  />
                ))}
                {dbCombos.slice(0, 2).map(combo => {
                  const comboItem = { ...combo, id: `combo-${combo.id}`, combo_id: combo.id, type: "combo" };
                  return (
                    <HomeMenuCard
                      key={comboItem.id}
                      item={comboItem}
                      badge="Combo"
                      onOrder={handleOrder}
                      onViewImage={() => setSelectedImage({ src: getImageSrc(combo.image_url), alt: combo.name })}
                    />
                  );
                })}
                {dbDiscounts.length === 0 && dbCombos.length === 0 && (
                  <p className="col-span-full py-8 text-center italic text-zinc-500">New offers are coming soon.</p>
                )}
              </>
            )}
          </div>
        </div>
      </section>
      */}

      {/* Signature Dishes Section */}
      <section id="menus" className="py-20 md:py-24 px-6 bg-[#f4f3ef] border-b border-zinc-200">
        <motion.div 
          className="max-w-7xl mx-auto px-5 md:px-12"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
        >
          <motion.header variants={fadeInUp} className="mobile-motion-stable flex flex-row items-center justify-between mb-16 gap-4">
            <div className="space-y-2 flex-1">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">Signature dishes</span>
              <div className="flex items-center gap-2 md:gap-3">
                <div className="w-1.5 h-6 md:h-8 bg-yellow-500 rounded-full" />
                <h2 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-serif leading-[0.85] tracking-tighter">
                  Signature{" "}
                  <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                    Dishes
                  </span>
                </h2>
              </div>
            </div>
            <Link to="/menus" className="text-yellow-600 uppercase tracking-widest text-[10px] sm:text-sm flex items-center gap-2 group shrink-0">
              View Menu <ArrowRight size={16} className="group-hover:translate-x-2 transition-transform" />
            </Link>
          </motion.header>
          
          <motion.div variants={staggerContainer} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 items-start gap-6 md:gap-8">
            {loadingMenus ? (
              [...Array(4)].map((_, i) => <div key={i} className="h-[400px] bg-zinc-100 rounded-3xl animate-pulse" />)
            ) : (
              dbMenus.map((item) => (
                <HomeMenuCard
                  key={item.id}
                  item={item}
                  badge={item.promotion_active === true || item.promotion_active === 'true' ? "Special offer" : "New"}
                  onOrder={handleOrder}
                  onViewImage={() => setSelectedImage({ src: getImageSrc(item.image_url), alt: item.name })}
                />
              ))
            )}
          </motion.div>
        </motion.div>
      </section>

      <section id="offers" className="pt-8 pb-8 px-6 bg-[#f4f3ef] border-b border-zinc-200">
        <motion.div
          className="max-w-7xl mx-auto px-5 md:px-12"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
        >
          <motion.header variants={fadeInUp} className="mobile-motion-stable mb-16 flex flex-row items-center justify-between gap-4">
            <div className="space-y-2 flex-1">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">Something special for the table</span>
              <div className="flex items-center gap-2 md:gap-3">
                <div className="w-1.5 h-6 md:h-8 bg-yellow-500 rounded-full" />
                <h2 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-serif leading-[0.85] tracking-tighter">
                  Our{" "}
                  <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                    Special Offers
                  </span>
                </h2>
              </div>
            </div>
          </motion.header>

          <motion.div variants={staggerContainer} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 items-start gap-6 md:gap-8">
            {loadingMenus || loadingCombos ? (
              [...Array(4)].map((_, index) => (
                <div key={index} className="h-[400px] bg-zinc-100 rounded-3xl animate-pulse" />
              ))
            ) : dbDiscounts.length > 0 || dbCombos.length > 0 ? (
              <>
                {dbDiscounts.slice(0, 2).map((item) => (
                  <HomeMenuCard
                    key={`discount-${item.id}`}
                    item={item}
                    badge="Special offer"
                    onOrder={handleOrder}
                    onViewImage={() => setSelectedImage({ src: getImageSrc(item.image_url), alt: item.name })}
                  />
                ))}
                {dbCombos.slice(0, 2).map((combo) => {
                  const comboItem = {
                    ...combo,
                    id: `combo-${combo.id}`,
                    combo_id: combo.id,
                    type: 'combo',
                  };
                  return (
                    <HomeMenuCard
                      key={comboItem.id}
                      item={comboItem}
                      badge="Combo"
                      onOrder={handleOrder}
                      onViewImage={() => setSelectedImage({ src: getImageSrc(combo.image_url), alt: combo.name })}
                    />
                  );
                })}
              </>
            ) : (
              <p className="col-span-full py-12 text-center italic text-zinc-500">
                New offers are coming soon.
              </p>
            )}
          </motion.div>

          <Link
            to="/offers"
            className="mt-8 inline-flex items-center gap-3 bg-yellow-400 px-6 py-4 text-xs uppercase tracking-[0.2em] text-black transition-colors hover:bg-yellow-500 sm:text-sm"
          >
            View Offers <ArrowRight size={18} />
          </Link>
        </motion.div>
      </section>

      {/* Upcoming Events Section */}
      <section id="events" className="scroll-mt-24 py-20 md:py-24 px-6 bg-[#f4f3ef] relative overflow-hidden">
        <motion.div 
          className="max-w-7xl mx-auto relative z-10"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
        >
          <motion.header 
            variants={fadeInUp} 
            className="mobile-motion-stable flex flex-row items-center justify-between mb-16 gap-4"
          >
            <div className="space-y-2 flex-1">
              <span className="text-yellow-600 font-bold uppercase tracking-[0.3em] text-xs">
                Kurax Experiences
              </span>
              <div className="flex items-center gap-2 md:gap-3">
                <div className="w-1.5 h-6 md:h-8 bg-yellow-500 rounded-full" />
                <h2 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-serif leading-[0.85] tracking-tighter">
                  Upcoming{" "}
                  <span className="bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
                    Schedule
                  </span>
                </h2>
              </div>
            </div>
            
            <Link 
              to="/events" 
              className="text-yellow-600 uppercase tracking-widest text-[10px] sm:text-sm flex items-center gap-2 group shrink-0"
            >
              View Events 
              <ArrowRight size={16} className="group-hover:translate-x-2 transition-transform" />
            </Link>
          </motion.header>
          
          <motion.div variants={staggerContainer} className="grid auto-rows-fr grid-cols-1 xl:grid-cols-2 gap-10">
            {loadingEvents ? (
              [1, 2, 3, 4].map(n => (
                <div key={n} className="h-96 bg-zinc-200/50 rounded-[2.5rem] animate-pulse" />
              ))
            ) : (
              dbEvents.map(event => (
               <EventCard 
  key={event.id}
  event={{...event, image: getImageSrc(event.image_url)}} 
  onBook={() => {
    setSelectedEventTitle(event.title);
    setIsModalOpen(true);
  }} 
/>
              ))
            )}
          </motion.div>
        </motion.div>
      </section>

      {/* New Sections */}
      <DeliverySection />
      <ChefSection />

      <div id="services" className="scroll-mt-24"><Services /></div>
      <div id="about" className="scroll-mt-24"><About /></div>
      <div id="reservations" className="scroll-mt-24"><Reserve /></div>
      <div id="visit" className="scroll-mt-24"><VisitUs /></div>
      <div id="contact" className="scroll-mt-24"><FooterGlobal /></div>

      {/* Modals */}
      <CartModal 
        isCartOpen={isCartOpen} onClose={() => setIsCartOpen(false)} 
        activeDish={activeDish} setActiveDish={setActiveDish} 
        cart={cart} handleAddToCart={handleAddToCart} 
        handleRemoveFromCart={handleRemoveFromCart} handleQuantityChange={handleQuantityChange} 
        totalAmount={totalAmount} checkoutStep={checkoutStep} 
        setCheckoutStep={setCheckoutStep} customerDetails={customerDetails} setCustomerDetails={customerDetails} 
      />
      
      {isModalOpen && (
        <BookingModal 
          show={isModalOpen} 
          onClose={() => setIsModalOpen(false)} 
          eventTitle={selectedEventTitle} 
        />
      )}
      {selectedImage && <MenuImageViewer src={selectedImage.src} alt={selectedImage.alt} onClose={() => setSelectedImage(null)} />}
    </main>
  );
}

// Menu Card Helper
function HomeMenuCard({ item, onOrder, onViewImage, badge = "New" }) {
  return (
    <motion.div variants={fadeInUp} className="mobile-motion-stable">
      <MenuCard
        item={item}
        onOrder={onOrder}
        onViewImage={onViewImage}
        isNew
        badgeLabel={badge}
      />
    </motion.div>
  );
}