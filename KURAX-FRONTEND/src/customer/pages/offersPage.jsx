import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { MenuCard } from "../components/menu/menu.jsx";
import TopSection from "../components/common/topSection.jsx";
import CartModal from "../components/menu/cart/CartModal.jsx";
import MenuImageViewer from "../components/menu/MenuImageViewer.jsx";
import FooterGlobal from "../components/common/footer.jsx";
import { useCart } from "../components/context/CartContext.jsx";
import { getImageSrc } from "../../utils/imageHelper.js";
import { getNextMenuPromotionBoundaryDelay, isMenuItemDiscounted } from "../../utils/menuPromotions.js";
import API_URL from "../../config/api";

function OfferSectionHeading({ eyebrow, title }) {
  return (
    <header className="mb-8 border-b border-zinc-200 pb-6">
      <div className="space-y-2">
        <p className="text-[9px] font-bold uppercase tracking-[0.25em] text-yellow-600">{eyebrow}</p>
        <div className="flex items-center gap-3">
          <div className="h-8 w-1.5 rounded-full bg-yellow-500" />
          <h2 className="font-serif text-2xl tracking-tight sm:text-3xl md:text-4xl">{title}</h2>
        </div>
      </div>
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
  const visibleOffers = useMemo(() => {
    if (discountsOnly) return visibleDiscounts;

    const offers = [];
    const itemCount = Math.max(visibleDiscounts.length, visibleCombos.length);
    for (let index = 0; index < itemCount; index += 1) {
      if (visibleDiscounts[index]) offers.push(visibleDiscounts[index]);
      if (visibleCombos[index]) offers.push(visibleCombos[index]);
    }
    return offers;
  }, [discountsOnly, visibleDiscounts, visibleCombos]);

  const handleOrder = (item) => {
    setActiveDish({ ...item, image: getImageSrc(item.image_url), quantity: 1, instructions: "" });
    setIsCartOpen(true);
  };

  const renderGrid = (items) => (
    <div className="grid grid-cols-1 items-stretch gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <MenuCard
          key={item.id}
          item={item}
          isNew
          badgeLabel={item.type === "combo" ? "Combo" : "Special offer"}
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
        <section>
          <OfferSectionHeading
            eyebrow={discountsOnly ? "Limited-time savings" : "Discounts and combos"}
            title={discountsOnly ? "Our Discounts" : "Our Offers"}
          />
          {discountsLoading || (!discountsOnly && combosLoading) ? (
            <LoadingGrid />
          ) : (
            <>
              {discountsError && (
                <p role="status" className="mb-4 rounded-2xl border border-dashed border-zinc-300 py-4 text-center text-sm text-zinc-600">
                  Discounts are temporarily unavailable. Please try again shortly.
                </p>
              )}
              {!discountsOnly && combosError && (
                <p role="status" className="mb-4 rounded-2xl border border-dashed border-zinc-300 py-4 text-center text-sm text-zinc-600">
                  Combos are temporarily unavailable. Please try again shortly.
                </p>
              )}
              {visibleOffers.length ? (
                renderGrid(visibleOffers)
              ) : (
                <p className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-600">
                  {searchQuery
                    ? `No ${discountsOnly ? "discounts" : "offers"} match your search.`
                    : discountsOnly
                      ? "No discounted dishes are available right now."
                      : "No offers are available right now."}
                </p>
              )}
            </>
          )}
        </section>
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
