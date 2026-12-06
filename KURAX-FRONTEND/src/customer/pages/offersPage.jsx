import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { MenuCard } from "../components/menu/menu.jsx";
import TopSection from "../components/common/topSection.jsx";
import CartModal from "../components/menu/cart/CartModal.jsx";
import MenuImageViewer from "../components/menu/MenuImageViewer.jsx";
import FooterGlobal from "../components/common/footer.jsx";
import { useCart } from "../components/context/CartContext.jsx";
import { getImageSrc } from "../../utils/imageHelper.js";
import { getNextMenuPromotionBoundaryDelay, isMenuItemDiscounted } from "../../utils/menuPromotions.js";
import API_URL from "../../config/api";

function OfferSectionHeading({ eyebrow, title, action, to }) {
  return (
    <header className="mb-8 flex items-center justify-between gap-4 border-b border-zinc-200 pb-6">
      <div className="space-y-2">
        <p className="text-[9px] font-bold uppercase tracking-[0.25em] text-yellow-600">{eyebrow}</p>
        <div className="flex items-center gap-3">
          <div className="h-8 w-1.5 rounded-full bg-yellow-500" />
          <h2 className="font-serif text-2xl tracking-tight sm:text-3xl md:text-4xl">{title}</h2>
        </div>
      </div>
      {action && (
        <Link
          to={to}
          className="flex shrink-0 items-center gap-2 text-[10px] uppercase tracking-widest text-yellow-700 transition-colors hover:text-yellow-500 sm:text-xs"
        >
          {action} <ArrowRight size={16} />
        </Link>
      )}
    </header>
  );
}

function LoadingGrid() {
  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {[...Array(4)].map((_, index) => (
        <div key={index} className="h-80 animate-pulse rounded-2xl bg-zinc-200" />
      ))}
    </div>
  );
}

function OffersCatalog({ discountsOnly = false }) {
  const [discounts, setDiscounts] = useState([]);
  const [combos, setCombos] = useState([]);
  const [discountsLoading, setDiscountsLoading] = useState(true);
  const [combosLoading, setCombosLoading] = useState(!discountsOnly);
  const [discountsError, setDiscountsError] = useState(false);
  const [combosError, setCombosError] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedImage, setSelectedImage] = useState(null);
  const {
    cart,
    isCartOpen,
    setIsCartOpen,
    activeDish,
    setActiveDish,
    handleAddToCart,
    handleRemoveFromCart,
    handleQuantityChange,
    totalAmount,
    checkoutStep,
    setCheckoutStep,
    customerDetails,
    setCustomerDetails,
  } = useCart();

  useEffect(() => {
    let isCurrent = true;
    let promotionRefreshTimer;

    const fetchDiscounts = async () => {
      try {
        const { data } = await axios.get(`${API_URL}/api/menus`);
        if (!isCurrent) return;
        const availableMenus = (Array.isArray(data) ? data : [])
          .filter((item) => item.website_published === true && item.is_available !== false)
          .map((item) => ({ ...item, price: Number(item.website_price ?? item.price) }));
        const refreshDelay = getNextMenuPromotionBoundaryDelay(availableMenus);
        if (refreshDelay !== null) {
          promotionRefreshTimer = window.setTimeout(fetchDiscounts, refreshDelay);
        }
        setDiscounts(availableMenus.filter(isMenuItemDiscounted));
        setDiscountsError(false);
      } catch (error) {
        console.error("Discounted menu fetch error:", error);
        if (isCurrent) setDiscountsError(true);
      } finally {
        if (isCurrent) setDiscountsLoading(false);
      }
    };
    fetchDiscounts();

    if (!discountsOnly) {
      axios.get(`${API_URL}/api/combos`)
        .then(({ data }) => {
          if (!isCurrent) return;
          const publishedCombos = (Array.isArray(data) ? data : [])
            .filter((combo) => combo.website_published === true && combo.is_available !== false)
            .map((combo) => {
              const websitePrice = Number(combo.website_price ?? combo.price);
              const websiteListPrice = Number(combo.regular_total ?? websitePrice) + Number(combo.website_extra_fee || 0);
              return {
                ...combo,
                price: websitePrice,
                website_list_price: websiteListPrice,
                promotion_active: websiteListPrice > websitePrice,
                id: `combo-${combo.id}`,
                combo_id: combo.id,
                type: "combo",
              };
            });
          setCombos(publishedCombos);
        })
        .catch((error) => {
          console.error("Combo fetch error:", error);
          if (isCurrent) setCombosError(true);
        })
        .finally(() => {
          if (isCurrent) setCombosLoading(false);
        });
    }

    return () => {
      isCurrent = false;
      window.clearTimeout(promotionRefreshTimer);
    };
  }, [discountsOnly]);

  useEffect(() => {
    const handleSearch = (event) => setSearchQuery(event.detail || "");
    window.addEventListener("search", handleSearch);
    return () => window.removeEventListener("search", handleSearch);
  }, []);

  const filterByQuery = (item) => {
    const query = searchQuery.trim().toLowerCase();
    return !query || [item.name, item.description, item.category]
      .some((value) => String(value || "").toLowerCase().includes(query));
  };
  const visibleDiscounts = useMemo(
    () => discounts.filter(filterByQuery),
    [discounts, searchQuery]
  );
  const visibleCombos = useMemo(
    () => combos.filter(filterByQuery),
    [combos, searchQuery]
  );

  const handleOrder = (item) => {
    setActiveDish({ ...item, image: getImageSrc(item.image_url), quantity: 1, instructions: "" });
    setIsCartOpen(true);
  };

  const renderGrid = (items, badgeLabel) => (
    <div className="grid grid-cols-1 items-stretch gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <MenuCard
          key={item.id}
          item={item}
          isNew
          badgeLabel={badgeLabel}
          onOrder={handleOrder}
          onViewImage={() => setSelectedImage({ src: getImageSrc(item.image_url), alt: item.name })}
        />
      ))}
    </div>
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#f4f3ef] font-['Outfit'] text-zinc-900">
      <TopSection searchPlaceholder={discountsOnly ? "Search discounts..." : "Search offers..."} />
      <main className="mx-auto w-full max-w-7xl flex-1 px-5 py-10 md:px-12 md:py-14">
        <div className="mb-12 border-b border-zinc-200 pb-8">
          <p className="mb-2 text-[9px] font-bold uppercase tracking-[0.3em] text-yellow-600">
            {discountsOnly ? "Limited-time savings" : "Find something special"}
          </p>
          <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">
            Our{" "}
            <span className="bg-gradient-to-br from-amber-400 via-yellow-500 to-amber-600 bg-clip-text text-transparent">
              {discountsOnly ? "Discounts" : "Offers"}
            </span>
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-6 text-zinc-600">
            {discountsOnly
              ? "Explore every dish currently available at a special price."
              : "Discover special prices on our dishes and curated combinations made for sharing."}
          </p>
        </div>

        <section className="mb-16">
          {!discountsOnly && (
            <OfferSectionHeading
              eyebrow="Limited-time savings"
              title="Our Discounts"
              action="View Our Discounts"
              to="/discounts"
            />
          )}
          {discountsLoading ? (
            <LoadingGrid />
          ) : discountsError ? (
            <p role="status" className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-600">
              Discounts are temporarily unavailable. Please try again shortly.
            </p>
          ) : visibleDiscounts.length ? (
            renderGrid(discountsOnly ? visibleDiscounts : visibleDiscounts.slice(0, 4), "Special offer")
          ) : (
            <p className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-600">
              {searchQuery ? "No discounts match your search." : "No discounted dishes are available right now."}
            </p>
          )}
        </section>

        {!discountsOnly && (
          <section>
            <OfferSectionHeading
              eyebrow="Made to share"
              title="Our Combos"
              action="View Our Combos"
              to="/combos"
            />
            {combosLoading ? (
              <LoadingGrid />
            ) : combosError ? (
              <p role="status" className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-600">
                Combos are temporarily unavailable. Please try again shortly.
              </p>
            ) : visibleCombos.length ? (
              renderGrid(visibleCombos, "Combo")
            ) : (
              <p className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-600">
                {searchQuery ? "No combos match your search." : "Our chefs are preparing new combos."}
              </p>
            )}
          </section>
        )}
      </main>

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
      {selectedImage && (
        <MenuImageViewer
          src={selectedImage.src}
          alt={selectedImage.alt}
          onClose={() => setSelectedImage(null)}
        />
      )}
      <FooterGlobal />
    </div>
  );
}

export default function OffersPage() {
  return <OffersCatalog />;
}

export function DiscountsPage() {
  return <OffersCatalog discountsOnly />;
}
