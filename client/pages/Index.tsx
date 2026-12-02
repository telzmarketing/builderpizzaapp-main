import { useState, useEffect, useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Menu, Search, ChevronRight, ChevronLeft, X, ShoppingCart, Bell, User, Tag, Gift, Heart, UtensilsCrossed, Plus, Check, Star } from "lucide-react";

import { useApp } from "@/context/AppContext";
import { categoriesApi, getProductLandingUrl, homeCatalogApi, isAssetUrl, resolveAssetUrl, resolveOptimizedAssetUrl, rouletteApi, type ApiProductCategory } from "@/lib/api";
import { ALL_PRODUCTS_CATEGORY, getConfiguredHomeCatalogCategories, getHomeCatalogCategories, productMatchesConfiguredHomeCategory, productMatchesHomeCategory, type HomeCatalogCategory } from "@/lib/homeCatalog";
import BottomNav from "@/components/BottomNav";
import MoschettieriLogo from "@/components/MoschettieriLogo";
import StoreStatusBanner from "@/components/StoreStatusBanner";
import CategorySeal from "@/components/CategorySeal";
import BestSellerSeal from "@/components/BestSellerSeal";
import { getProductCardAction } from "@/lib/productCardAction";
import { trackEvent } from "@/lib/tracking";
import PwaInstallButton from "@/components/PwaInstallButton";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { roulettePromotionConfig, roulettePopupStorage, roulettePromotionImageValid } from "@/lib/roulettePromotion";
import type { ApiRoulettePromotionConfig } from "@/lib/api";

const PIZZA_FALLBACKS = ["🍕", "🫓", "🧀", "🍅", "🌶️", "🍖", "🍄", "🫒", "🔥", "🥩", "🌿", "🫑"];

export default function Home() {
  const navigate = useNavigate();
  const { products, productsLoaded, productsError, retryProducts, campaignBanners, siteContent, loyaltySettings, addToCart } = useApp();
  const { sectionSubtitle, sectionTitle, bannerRotationInterval } = siteContent.home;
  const rotationInterval = (bannerRotationInterval ?? 5) * 1000;
  const [activeCategory, setActiveCategory] = useState<HomeCatalogCategory>("");
  const [carouselPosition, setCarouselPosition] = useState(0);
  const [clickedPizza, setClickedPizza] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [activeBannerIndex, setActiveBannerIndex] = useState(0);
  const [catalogCategories, setCatalogCategories] = useState<ApiProductCategory[]>([]);
  const [roulettePopup, setRoulettePopup] = useState(false);
  const [roulettePromotion, setRoulettePromotion] = useState<{ id: string; config: ApiRoulettePromotionConfig } | null>(null);
  const [failedRouletteImage, setFailedRouletteImage] = useState("");
  const rouletteShown = useRef(false);
  const rouletteReadyAt = useRef(0);

  // Home catalog config
  const [homeConfig, setHomeConfig] = useState<{
    mode: string;
    selectedCategories: string[];
    selectedProductIds: string[];
    showPromotions: boolean;
    showPromotionsLink: boolean;
  }>({ mode: "all", selectedCategories: [], selectedProductIds: [], showPromotions: true, showPromotionsLink: true });

  useEffect(() => {
    homeCatalogApi.get().then((config) => {
      try {
        setHomeConfig({
          mode: config.mode,
          selectedCategories: JSON.parse(config.selected_categories || "[]"),
          selectedProductIds: JSON.parse(config.selected_product_ids || "[]"),
          showPromotions: config.show_promotions !== false,
          showPromotionsLink: config.show_promotions_link !== false,
        });
      } catch { /* use defaults on parse error */ }
    }).catch(() => { /* use defaults if backend unavailable */ });
  }, []);

  useEffect(() => {
    categoriesApi.list(true)
      .then(setCatalogCategories)
      .catch(() => setCatalogCategories([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const enteredAt = Date.now();
    rouletteApi.active().then((campaign) => {
      if (cancelled) return;
      const config = roulettePromotionConfig(campaign);
      if (!config.enabled) return;
      rouletteReadyAt.current = enteredAt + config.popup_delay_seconds * 1000;
      setRoulettePromotion({ id: campaign.id, config });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!roulettePromotion?.config.popup_enabled || menuOpen || searchOpen || rouletteShown.current) return;
    const preference = roulettePopupStorage(roulettePromotion.id, roulettePromotion.config.popup_frequency_policy);
    const alreadyShown = () => {
      try { return preference && window[preference.storage].getItem(preference.key) === preference.value; }
      catch { return false; }
    };
    if (alreadyShown()) return;
    const timer = setTimeout(() => {
      if (rouletteShown.current || alreadyShown()) return;
      rouletteShown.current = true;
      try { if (preference) window[preference.storage].setItem(preference.key, preference.value); } catch { /* Keep working when browser storage is unavailable. */ }
      setRoulettePopup(true);
    }, Math.max(0, rouletteReadyAt.current - Date.now()));
    return () => clearTimeout(timer);
  }, [roulettePromotion, menuOpen, searchOpen]);

  const rouletteConfig = roulettePromotion?.config;
  const rouletteImage = rouletteConfig?.image_url && roulettePromotionImageValid(rouletteConfig.image_url) && failedRouletteImage !== rouletteConfig.image_url ? resolveAssetUrl(rouletteConfig.image_url) : "";

  const todayDay = new Date().getDay(); // 0=Dom … 6=Sáb
  const now = new Date();
  const activeBanners = campaignBanners.filter((c) => {
    if (c.status !== "active" || !c.published) return false;
    if (c.start_at && new Date(c.start_at) > now) return false;
    if (c.end_at && new Date(c.end_at) < now) return false;
    if (!c.active_days) return true;
    return c.active_days.split(",").map(Number).includes(todayDay);
  });
  const displayBanner = activeBanners[activeBannerIndex % Math.max(1, activeBanners.length)];

  // Banner auto-rotation
  useEffect(() => {
    if (activeBanners.length <= 1 || rotationInterval <= 0) return;
    const timer = setInterval(() => {
      setActiveBannerIndex((prev) => (prev + 1) % activeBanners.length);
    }, rotationInterval);
    return () => clearInterval(timer);
  }, [activeBanners.length, rotationInterval]);

  const filteredProducts = searchQuery.trim()
    ? products.filter((p) =>
        p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.description?.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];
  // (search always spans full product list, not filtered by homeConfig — intentional)

  // Apply home catalog config filter on top of all active products.
  const catalogProducts = useMemo(() => {
    if (homeConfig.mode === "categories" && homeConfig.selectedCategories.length > 0) {
      return products.filter((product) => homeConfig.selectedCategories.some((selectedCategory) => (
        productMatchesConfiguredHomeCategory(product, selectedCategory, catalogCategories)
      )));
    }
    if (homeConfig.mode === "products" && homeConfig.selectedProductIds.length > 0) {
      return products.filter(p => homeConfig.selectedProductIds.includes(p.id));
    }
    return products;
  }, [products, homeConfig, catalogCategories]);

  const effectiveCategories = useMemo(() => {
    if (homeConfig.mode === "categories" && homeConfig.selectedCategories.length > 0) {
      return getConfiguredHomeCatalogCategories(catalogProducts, catalogCategories, homeConfig.selectedCategories);
    }
    return getHomeCatalogCategories(catalogProducts, catalogCategories);
  }, [catalogProducts, catalogCategories, homeConfig]);

  const matchesDisplayedCategory = (product: typeof products[number], category: HomeCatalogCategory) => (
    homeConfig.mode === "categories" && homeConfig.selectedCategories.length > 0 && typeof category === "string"
      ? productMatchesConfiguredHomeCategory(product, category, catalogCategories)
      : productMatchesHomeCategory(product, category, catalogCategories)
  );

  useEffect(() => {
    if (effectiveCategories.length === 0) {
      if (activeCategory !== "") {
        setActiveCategory("");
      }
      return;
    }

    if (effectiveCategories.length > 0 && !effectiveCategories.includes(activeCategory)) {
      setActiveCategory(effectiveCategories[0]);
    }
  }, [activeCategory, effectiveCategories]);

  const categoryProducts =
    activeCategory
      ? catalogProducts.filter((p) => p.active && matchesDisplayedCategory(p, activeCategory))
      : [];

  const categoryCounts = useMemo(() => (
    effectiveCategories.map<{ category: HomeCatalogCategory; count: number }>((category) => ({
      category,
      count: catalogProducts.filter((p) => p.active && matchesDisplayedCategory(p, category)).length,
    }))
  ), [catalogProducts, effectiveCategories, catalogCategories]);

  useEffect(() => {
    if (!productsLoaded || catalogProducts.length === 0 || categoryProducts.length > 0) return;
    const firstCategoryWithProducts = categoryCounts.find((item) => item.count > 0)?.category;
    if (firstCategoryWithProducts && firstCategoryWithProducts !== activeCategory) {
      setActiveCategory(firstCategoryWithProducts);
    }
  }, [activeCategory, catalogProducts.length, categoryCounts, categoryProducts.length, productsLoaded]);

  const { home, media } = siteContent;

  const handleNext = () => {
    setCarouselPosition((prev) => (prev + 1) % Math.max(1, categoryProducts.length));
  };

  const handlePrev = () => {
    setCarouselPosition((prev) => (prev - 1 + Math.max(1, categoryProducts.length)) % Math.max(1, categoryProducts.length));
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    setTouchStartX(e.touches[0].clientX);
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX === null) return;
    const diff = touchStartX - e.changedTouches[0].clientX;
    if (Math.abs(diff) > 40) {
      e.preventDefault();
      diff > 0 ? handleNext() : handlePrev();
    }
    setTouchStartX(null);
  };

  const handlePizzaClick = (productId: string) => {
    setClickedPizza(productId);
    setTimeout(() => {
      const product = products.find((item) => item.id === productId);
      navigate(product ? getProductLandingUrl(product) : `/product/${productId}`);
    }, 300);
  };

  const handleQuickAdd = (event: React.MouseEvent, product: typeof products[number]) => {
    event.stopPropagation();
    if (product.inventory_available === false) return;
    if (getProductCardAction(product) === "configure") {
      navigate(getProductLandingUrl(product));
      return;
    }
    const unitPrice = product.current_price ?? product.price;
    addToCart(product, 1, "", [], [{ productId: product.id, name: product.name, price: unitPrice, icon: product.icon || "🍕" }], 1, unitPrice);
    trackEvent("add_to_cart", unitPrice, { product_id: product.id, source: "home-card" });
    setJustAdded(product.id);
    window.setTimeout(() => setJustAdded((current) => current === product.id ? null : current), 1500);
  };

  const getPizzaIndex = (offset: number) => {
    const len = Math.max(1, categoryProducts.length);
    return (carouselPosition + offset + len) % len;
  };

  const getIcon = (icon: string | undefined, index: number, product?: typeof products[number]) => {
    if (product?.product_type === "esfiha" && (!icon || icon === "🍕")) return "🫓";
    if (icon) return icon;
    const productText = [product?.name, product?.category, product?.subcategory, product?.product_type]
      .filter(Boolean).join(" ").toLowerCase();
    if (productText.includes("esfiha")) return "🫓";
    if (product?.product_type === "drink") return "🥤";
    return PIZZA_FALLBACKS[index % PIZZA_FALLBACKS.length];
  };

  const renderIcon = (
    icon: string | undefined,
    index: number,
    size: "sm" | "md" | "lg" = "md",
    options: { loading?: "eager" | "lazy"; fetchPriority?: "high" | "low" | "auto" } = {},
    product?: typeof products[number],
  ) => {
    const resolved = getIcon(icon, index, product);
    const isImage = isAssetUrl(resolved);
    const textCls = size === "lg" ? "text-5xl pizza-spin" : "text-4xl pizza-spin";
    const dimension = size === "lg" ? 176 : size === "sm" ? 64 : 96;
    return isImage
      ? (
        <img
          src={resolveOptimizedAssetUrl(resolved, dimension * 2)}
          alt=""
          className="w-full h-full object-contain pizza-spin"
          width={dimension}
          height={dimension}
          loading={options.loading ?? "lazy"}
          decoding="async"
          fetchPriority={options.fetchPriority ?? "auto"}
        />
      )
      : <span className={textCls}>{resolved}</span>;
  };

  const prevPizza = categoryProducts.length > 0 ? categoryProducts[getPizzaIndex(-1)] : undefined;
  const currentPizza = categoryProducts.length > 0 ? categoryProducts[getPizzaIndex(0)] : undefined;
  const nextPizza = categoryProducts.length > 0 ? categoryProducts[getPizzaIndex(1)] : undefined;
  const isCatalogLoading = !productsLoaded && products.length === 0;

  useEffect(() => { setCarouselPosition(0); }, [activeCategory]);

  // Auto-rotate carousel every 4 seconds on mobile
  useEffect(() => {
    if (categoryProducts.length <= 1) return;
    const timer = setInterval(() => {
      setCarouselPosition((prev) => (prev + 1) % categoryProducts.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [categoryProducts.length, activeCategory]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-surface-01 to-surface-00">
      {rouletteConfig && <Dialog open={roulettePopup} onOpenChange={setRoulettePopup}><DialogContent className="max-w-sm overflow-hidden rounded-3xl border-gold/40 bg-brand-dark p-0 text-center text-cream"><div>{rouletteImage && <img src={rouletteImage} alt="" className="aspect-video w-full object-cover" onError={() => setFailedRouletteImage(rouletteConfig.image_url)} />}<div className="p-6"><Gift className="mx-auto mb-3 text-gold" size={40} /><DialogTitle className="text-2xl font-black">{rouletteConfig.title}</DialogTitle><DialogDescription className="mt-2 whitespace-pre-line text-sm text-stone">{rouletteConfig.text}</DialogDescription><Link to="/roleta" onClick={() => setRoulettePopup(false)} className="mt-5 block w-full rounded-full bg-gold px-4 py-3 font-black text-black">{rouletteConfig.cta_label}</Link><button onClick={() => setRoulettePopup(false)} className="mt-3 text-sm text-stone hover:text-cream">Agora não</button></div></div></DialogContent></Dialog>}
      {/* Search Overlay */}
      {searchOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex flex-col">
          <div className="bg-brand-dark px-4 py-3 flex items-center gap-3">
            <button onClick={() => { setSearchOpen(false); setSearchQuery(""); }} className="text-stone hover:text-cream transition-colors">
              <X size={24} />
            </button>
            <input
              autoFocus
              type="text"
              placeholder="Buscar pizza, massa, burger..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 bg-surface-02 text-cream placeholder-stone rounded-xl px-4 py-2 outline-none focus:ring-2 focus:ring-gold"
            />
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4">
            {searchQuery.trim() === "" ? (
              <p className="text-stone text-center mt-8">Digite para buscar produtos</p>
            ) : filteredProducts.length === 0 ? (
              <p className="text-stone text-center mt-8">Nenhum produto encontrado</p>
            ) : (
              <div className="space-y-3">
                {filteredProducts.map((product) => (
                  <button
                    key={product.id}
                    onClick={() => { setSearchOpen(false); setSearchQuery(""); navigate(getProductLandingUrl(product)); }}
                    className="w-full bg-surface-02 rounded-xl p-4 flex items-center gap-4 hover:bg-surface-03 transition-colors text-left"
                  >
                    <div className="w-12 h-12 rounded-xl bg-surface-03 flex items-center justify-center overflow-hidden flex-shrink-0">
                      {renderIcon(product.icon, 0, "sm", { loading: "lazy", fetchPriority: "low" }, product)}
                    </div>
                    <div className="flex-1">
                      <p className="text-cream font-semibold">{product.name}</p>
                      <p className="text-stone text-sm line-clamp-1">{product.description}</p>
                    </div>
                    <p className="text-gold font-bold">R$ {(product.current_price ?? product.price).toFixed(2)}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Drawer overlay */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/60" onClick={() => setMenuOpen(false)} />
          <div className="relative w-72 bg-brand-dark h-full flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5 border-b border-surface-02">
              <button onClick={() => { setMenuOpen(false); navigate("/"); }} aria-label="Ir para a home da loja">
                <MoschettieriLogo className="text-cream text-base scale-[1.31] origin-center" />
              </button>
              <button onClick={() => setMenuOpen(false)} className="text-stone hover:text-cream transition-colors">
                <X size={24} />
              </button>
            </div>
            <nav className="flex-1 px-4 py-6 space-y-1">
              {[
                { icon: <UtensilsCrossed size={20} />, label: "Cardápio", path: "/cardapio" },
                { icon: <Tag size={20} />, label: "Promoções", path: "/promocoes" },
                { icon: <Gift size={20} />, label: "Roleta da Sorte", path: "/roleta" },
                { icon: <ShoppingCart size={20} />, label: "Carrinho", path: "/cart" },
                { icon: <Bell size={20} />, label: "Meus Pedidos", path: "/pedidos" },
                { icon: <Tag size={20} />, label: "Cupons", path: "/cupons" },
                { icon: <Star size={20} />, label: "Avaliações de clientes", path: "/avaliacoes" },
                ...(loyaltySettings.enabled ? [{ icon: <Heart size={20} />, label: "Fidelidade", path: "/fidelidade" }] : []),
                { icon: <User size={20} />, label: "Minha Conta", path: "/conta" },
              ].filter((item, index, items) => items.findIndex((candidate) => candidate.path === item.path) === index).map(({ icon, label, path }) => (
                <button
                  key={path}
                  onClick={() => { setMenuOpen(false); navigate(path); }}
                  className="w-full flex items-center gap-4 px-4 py-3 rounded-xl text-parchment hover:text-cream hover:bg-surface-02 transition-colors text-left"
                >
                  <span className="text-gold">{icon}</span>
                  <span className="font-medium">{label}</span>
                </button>
              ))}
              <div className="text-gold">
                <PwaInstallButton only={["storefront"]} inline menuItem />
              </div>
            </nav>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="bg-brand-dark px-4 py-3 flex justify-between items-center sticky top-0 z-30">
        <button onClick={() => setMenuOpen(true)} className="translate-y-4 text-parchment transition-colors hover:text-cream lg:translate-y-2">
          <Menu size={24} />
        </button>
        <button onClick={() => navigate("/")} aria-label="Ir para a home da loja" className="translate-y-4 lg:translate-y-2">
          <MoschettieriLogo className="text-cream text-base scale-[1.31] origin-center" />
        </button>
        <button onClick={() => setSearchOpen(true)} className="translate-y-4 text-parchment transition-colors hover:text-cream lg:translate-y-2">
          <Search size={24} />
        </button>
      </div>

      {/* Aviso de horário de funcionamento */}
      <div className="px-4 lg:px-8 pt-3 max-w-sm lg:max-w-4xl mx-auto w-full">
        <StoreStatusBanner delayMs={1800} />
      </div>

      {rouletteConfig?.banner_enabled && <section className="mx-auto w-full max-w-sm px-4 pt-4 lg:max-w-4xl lg:px-8" aria-label="Divulgação da Roleta da Sorte"><Link to="/roleta" className="block overflow-hidden rounded-2xl border border-gold/40 bg-brand-dark text-cream focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold">{rouletteImage && <img src={rouletteImage} alt="" className="aspect-[3/1] w-full object-cover" loading="lazy" onError={() => setFailedRouletteImage(rouletteConfig.image_url)} />}<div className="p-5"><h2 className="flex items-center gap-2 text-xl font-black"><Gift size={22} className="shrink-0 text-gold" />{rouletteConfig.title}</h2><p className="mt-2 whitespace-pre-line text-sm text-stone">{rouletteConfig.text}</p><span className="mt-4 inline-flex rounded-full bg-gold px-5 py-2 font-bold text-black">{rouletteConfig.cta_label}</span></div></Link></section>}

      {homeConfig.showPromotions && (
        <div className="px-4 lg:px-8 pt-4 pb-3">
          <div className="max-w-sm lg:max-w-4xl mx-auto">
            <button
              className="w-full text-left focus:outline-none"
              onClick={() => {
                if (!displayBanner || displayBanner.is_clickable === false || displayBanner.highlight_type === "informational") return;
                if (displayBanner.highlight_url) {
                  navigate(displayBanner.highlight_url);
                } else if (displayBanner.highlight_type === "category" && displayBanner.highlight_id) {
                  navigate(`/cardapio?category=${encodeURIComponent(displayBanner.highlight_id)}`);
                } else if (displayBanner.highlight_type === "kit" && displayBanner.highlight_id) {
                  navigate(`/campanha/${displayBanner.slug}?kit=${encodeURIComponent(displayBanner.highlight_id)}`);
                } else if (displayBanner.highlight_id || displayBanner.product_id) {
                  navigate(`/product/${displayBanner.highlight_id || displayBanner.product_id}`);
                } else if (displayBanner.slug) {
                  navigate(`/campanha/${displayBanner.slug}`);
                }
              }}
            >
              <div
                className="rounded-2xl overflow-hidden relative h-[10.35rem] lg:h-[16.1rem]"
                style={
                  displayBanner?.card_bg_color
                    ? { background: displayBanner.card_bg_color }
                    : (!displayBanner?.banner && !media.heroBannerImage)
                    ? { background: "var(--home-banner-bg)" }
                    : {}
                }
              >
                {/* Banner: vídeo ou imagem */}
                {displayBanner?.media_type === "video" && displayBanner?.video_url ? (
                  <video
                    src={resolveAssetUrl(displayBanner.video_url)}
                    className="absolute inset-0 w-full h-full object-cover object-center"
                    autoPlay
                    muted
                    loop
                    playsInline
                  />
                ) : (displayBanner?.banner || media.heroBannerImage) ? (
                  <img
                    src={resolveOptimizedAssetUrl((displayBanner?.banner || media.heroBannerImage)!, 768)}
                    alt="Banner promocional"
                    className="absolute inset-0 w-full h-full object-cover object-center"
                    loading="eager"
                    decoding="async"
                    fetchPriority="high"
                  />
                ) : null}
                {/* Text */}
                <div className="absolute inset-0 flex flex-col justify-end px-5 pb-5 lg:px-10 lg:pb-8">
                  {displayBanner?.display_title && (
                    <p className="text-xs lg:text-sm text-parchment/80 truncate mb-0.5">
                      {displayBanner.display_title}
                    </p>
                  )}
                  {displayBanner?.display_subtitle && (
                    <p className="text-lg lg:text-3xl font-bold text-cream leading-tight line-clamp-2">
                      {displayBanner.display_subtitle}
                    </p>
                  )}
                </div>

                {/* Navigation dots */}
                {activeBanners.length > 1 && (
                  <div className="absolute bottom-3 right-3 flex items-center gap-2">
                    <button
                      onClick={(e) => { e.stopPropagation(); setActiveBannerIndex((prev) => (prev - 1 + activeBanners.length) % activeBanners.length); }}
                      className="w-6 h-6 rounded-full bg-black/50 text-stone hover:text-cream flex items-center justify-center"
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <div className="flex gap-1">
                      {activeBanners.map((_, i) => (
                        <button
                          key={i}
                          onClick={(e) => { e.stopPropagation(); setActiveBannerIndex(i); }}
                          className={`h-1.5 rounded-full transition-all ${i === activeBannerIndex % activeBanners.length ? "bg-gold w-4" : "bg-white/40 w-1.5"}`}
                        />
                      ))}
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); setActiveBannerIndex((prev) => (prev + 1) % activeBanners.length); }}
                      className="w-6 h-6 rounded-full bg-black/50 text-stone hover:text-cream flex items-center justify-center"
                    >
                      <ChevronRight size={13} />
                    </button>
                  </div>
                )}
              </div>
            </button>
          </div>
        </div>
      )}

      {/* ── Content ── */}
      <div className="px-4 lg:px-8 pb-32 max-w-lg lg:max-w-5xl mx-auto w-full">
        {/* Section Title */}
        <div className="mt-4 mb-3">
          <p className="text-stone text-xs lg:text-sm">{sectionSubtitle}</p>
          <h2 className="text-xl lg:text-3xl font-bold text-cream mt-0.5">{sectionTitle}</h2>
        </div>

        {rouletteConfig?.banner_enabled && (
          <Link
            to={rouletteConfig.target_route || "/roleta"}
            className="mb-5 block overflow-hidden rounded-2xl border border-gold/40 bg-gradient-to-r from-[#152337] to-[#0b1421] text-left shadow-lg transition-transform hover:scale-[1.01]"
          >
            <div className="flex min-h-28 items-stretch">
              {rouletteImage && <img src={rouletteImage} alt="" className="w-28 shrink-0 object-cover" />}
              <div className="flex flex-1 flex-col justify-center px-4 py-4">
                <span className="text-xs font-bold uppercase tracking-widest text-gold">Roleta da Sorte</span>
                <strong className="mt-1 text-lg font-black text-cream">{rouletteConfig.title}</strong>
                <span className="mt-1 text-sm text-stone">{rouletteConfig.text}</span>
                <span className="mt-3 inline-flex w-fit rounded-full bg-gold px-4 py-1.5 text-xs font-black text-black">{rouletteConfig.cta_label}</span>
              </div>
            </div>
          </Link>
        )}

        {/* Category Pills */}
        <div className="flex items-center flex-nowrap gap-2 mb-5 overflow-x-auto pb-1 scrollbar-hide -mx-4 px-4 lg:mx-0 lg:px-0 lg:flex-wrap">
          {(homeConfig.showPromotions || homeConfig.showPromotionsLink) && (
            <button
              type="button"
              onClick={() => navigate("/promocoes")}
              className="inline-flex h-9 min-h-9 max-h-9 flex-none items-center gap-2 whitespace-nowrap rounded-full border border-gold/50 bg-gold/10 px-3.5 py-1.5 text-sm font-semibold leading-none text-gold transition-colors hover:bg-gold/20"
            >
              <Tag size={16} />
              Promoções
            </button>
          )}
          {effectiveCategories.map((category) => (
            <button
              key={category === ALL_PRODUCTS_CATEGORY ? "home-all-products" : `category-${category}`}
              onClick={() => setActiveCategory(category)}
              className={`px-3.5 py-1.5 lg:px-5 lg:py-2 rounded-full text-sm lg:text-base font-medium whitespace-nowrap transition-all flex-shrink-0 ${
                activeCategory === category
                  ? "bg-gold text-cream shadow-lg shadow-gold/20"
                  : "bg-surface-02 text-parchment hover:bg-surface-03 border border-surface-03"
              } h-9 min-h-9 max-h-9 flex-none leading-none`}
            >
              {category === ALL_PRODUCTS_CATEGORY ? "Todos" : category}
            </button>
          ))}
        </div>

        {isCatalogLoading && <CatalogSkeleton />}

        {/* Empty state */}
        {productsError && <div role="alert" className="rounded-xl bg-surface-02 p-4 text-center text-amber-300">Nao foi possivel atualizar o cardapio. <button className="underline" onClick={() => { void retryProducts().catch(() => {}); }}>Tentar novamente</button></div>}
        {!isCatalogLoading && !productsError && categoryProducts.length === 0 && (
          <div className="text-center py-10">
            <p className="text-4xl mb-3">🍕</p>
            <p className="text-stone text-sm">Nenhum produto nesta categoria.</p>
          </div>
        )}

        {/* ── Desktop Grid (lg+) ── */}
        {!isCatalogLoading && categoryProducts.length > 0 && (
          <div className="hidden lg:grid lg:grid-cols-3 xl:grid-cols-4 gap-5">
            {categoryProducts.map((product, index) => (
              <div
                key={product.id}
                onClick={() => handlePizzaClick(product.id)}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handlePizzaClick(product.id); } }}
                role="button"
                tabIndex={0}
                className={`w-full bg-surface-02 rounded-2xl p-5 shadow-lg hover:shadow-xl border border-surface-03 hover:border-gold/30 transition-all duration-300 text-left ${
                  clickedPizza === product.id ? "scale-105 shadow-gold/30" : "hover:scale-[1.02]"
                }`}
              >
                <div className="relative w-44 h-44 mx-auto mb-4">
                  <CategorySeal product={product} className="left-2 top-2" />
                  <div className="h-full w-full rounded-full bg-surface-03 flex items-center justify-center overflow-hidden">
                    {renderIcon(
                      product.icon,
                      index,
                      "lg",
                      index === 0 ? { loading: "eager", fetchPriority: "high" } : { loading: "lazy", fetchPriority: "auto" },
                      product,
                    )}
                  </div>
                  <BestSellerSeal show={(product as any).show_best_seller_badge} />
                </div>
                <p className="text-cream font-bold text-center text-base leading-snug line-clamp-1">
                  {product.name}
                </p>
                <p className="text-gold font-bold text-center text-base">
                  R$ {(product.current_price ?? product.price).toFixed(2)}
                </p>
                {product.inventory_available === false && (
                  <p className="mt-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-center text-[10px] font-bold text-amber-300">
                    Indisponivel no momento
                  </p>
                )}
                <div className="mt-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1 text-xs text-gold" aria-label={`Avaliação ${product.rating?.toFixed(1) ?? "0.0"} de 5`}>
                    <Star size={14} className="fill-gold" />
                    <span>{product.rating?.toFixed(1) ?? "0.0"}</span>
                  </div>
                  <button
                  type="button"
                  aria-label={product.inventory_available === false ? `${product.name} indisponível` : `Adicionar ${product.name}`}
                  disabled={product.inventory_available === false}
                  onClick={(event) => handleQuickAdd(event, product)}
                    className={`grid h-10 w-10 place-items-center rounded-full transition-all active:scale-90 ${product.inventory_available === false ? "bg-surface-03 text-stone" : justAdded === product.id ? "bg-green-500 text-cream scale-110" : "bg-gold text-cream hover:bg-gold/80"}`}
                >
                  {justAdded === product.id ? <Check size={17} /> : <Plus size={18} />}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Mobile Carousel (hidden on lg+) ── */}
        {!isCatalogLoading && categoryProducts.length > 0 && (
          <div
            className="relative overflow-hidden select-none lg:hidden"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            <div className="grid grid-cols-[64px_minmax(0,1fr)_64px] min-[390px]:grid-cols-[72px_minmax(0,1fr)_72px] items-start gap-2">
              {/* Previous (partially visible) */}
              <div className="w-full mt-16 opacity-35 pointer-events-none">
                <div className="w-full aspect-square rounded-xl bg-surface-02 flex items-center justify-center overflow-hidden">
                  {renderIcon(prevPizza?.icon, getPizzaIndex(-1), "sm", { loading: "lazy", fetchPriority: "low" }, prevPizza)}
                </div>
              </div>

              {/* Featured center card */}
              <div className="w-full max-w-[236px] mx-auto">
                <div
                  onClick={() => handlePizzaClick(currentPizza.id)}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handlePizzaClick(currentPizza.id); } }}
                  role="button"
                  tabIndex={0}
                  className={`w-full bg-surface-02 rounded-2xl p-4 shadow-2xl transition-all duration-300 ${
                    clickedPizza === currentPizza.id ? "scale-105 shadow-gold/30" : "active:scale-95"
                  }`}
                >
                  <div className="relative w-[min(156px,42vw)] h-[min(156px,42vw)] mx-auto mb-3">
                    <CategorySeal product={currentPizza} className="left-2 top-2" compact />
                    <div className="h-full w-full rounded-full bg-surface-03 flex items-center justify-center overflow-hidden">
                      {renderIcon(currentPizza?.icon, carouselPosition, "lg", { loading: "eager", fetchPriority: "high" }, currentPizza)}
                    </div>
                    <BestSellerSeal show={(currentPizza as any)?.show_best_seller_badge} />
                  </div>
                  <p className="text-cream font-bold text-center text-sm leading-snug line-clamp-1">
                    {currentPizza?.name}
                  </p>
                  <p className="text-gold font-bold text-center text-sm">
                    R$ {((currentPizza as any)?.current_price ?? currentPizza?.price ?? 0).toFixed(2)}
                  </p>
                  {currentPizza?.inventory_available === false && (
                    <p className="mt-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-center text-[10px] font-bold text-amber-300">
                      Indisponivel no momento
                    </p>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1 text-xs text-gold" aria-label={`Avaliação ${currentPizza?.rating?.toFixed(1) ?? "0.0"} de 5`}>
                      <Star size={13} className="fill-gold" />
                      <span>{currentPizza?.rating?.toFixed(1) ?? "0.0"}</span>
                    </div>
                  <button
                    type="button"
                    aria-label={currentPizza?.inventory_available === false ? `${currentPizza?.name} indisponível` : `Adicionar ${currentPizza?.name}`}
                    disabled={currentPizza?.inventory_available === false}
                    onClick={(event) => handleQuickAdd(event, currentPizza)}
                    className={`grid h-9 w-9 place-items-center rounded-full transition-all active:scale-90 ${currentPizza?.inventory_available === false ? "bg-surface-03 text-stone" : justAdded === currentPizza?.id ? "bg-green-500 text-cream scale-110" : "bg-gold text-cream hover:bg-gold/80"}`}
                  >
                    {justAdded === currentPizza?.id ? <Check size={16} /> : <Plus size={17} />}
                  </button>
                  </div>
                </div>
              </div>

              {/* Next (partially visible) */}
              <div className="w-full mt-16 opacity-35 pointer-events-none">
                <div className="w-full aspect-square rounded-xl bg-surface-02 flex items-center justify-center overflow-hidden">
                  {renderIcon(nextPizza?.icon, getPizzaIndex(1), "sm", { loading: "lazy", fetchPriority: "low" }, nextPizza)}
                </div>
              </div>
            </div>

            {/* Navigation */}
            <div className="flex items-center justify-center gap-3 mt-4">
              <button
                onClick={handlePrev}
                className="w-9 h-9 rounded-full bg-surface-02 hover:bg-surface-03 text-stone hover:text-cream flex items-center justify-center transition-colors active:scale-90"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="text-stone text-xs">
                {(carouselPosition % categoryProducts.length) + 1} / {categoryProducts.length}
              </span>
              <button
                onClick={handleNext}
                className="w-9 h-9 rounded-full bg-surface-02 hover:bg-surface-03 text-stone hover:text-cream flex items-center justify-center transition-colors active:scale-90"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        )}
      </div>

      <BottomNav />

      <style>{`
        @keyframes pizzaSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .pizza-spin {
          display: inline-block;
          animation: pizzaSpin 20s linear infinite;
        }
        .scrollbar-hide::-webkit-scrollbar { display: none; }
        .scrollbar-hide { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
}

function CatalogSkeleton() {
  return (
    <>
      <div className="hidden lg:grid lg:grid-cols-3 xl:grid-cols-4 gap-5" aria-label="Carregando produtos">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="rounded-2xl border border-surface-03 bg-surface-02 p-5">
            <div className="mx-auto mb-4 h-44 w-44 rounded-full bg-surface-03 animate-pulse" />
            <div className="mx-auto h-4 w-32 rounded bg-surface-03 animate-pulse" />
            <div className="mx-auto mt-3 h-4 w-20 rounded bg-surface-03 animate-pulse" />
          </div>
        ))}
      </div>
      <div className="relative overflow-hidden select-none lg:hidden" aria-label="Carregando produtos">
        <div className="grid grid-cols-[64px_minmax(0,1fr)_64px] min-[390px]:grid-cols-[72px_minmax(0,1fr)_72px] items-start gap-2">
          <div className="mt-16 aspect-square rounded-xl bg-surface-02 opacity-35 animate-pulse" />
          <div className="mx-auto w-full max-w-[236px] rounded-2xl bg-surface-02 p-4">
            <div className="mx-auto mb-3 h-[min(156px,42vw)] w-[min(156px,42vw)] rounded-full bg-surface-03 animate-pulse" />
            <div className="mx-auto h-4 w-32 rounded bg-surface-03 animate-pulse" />
            <div className="mx-auto mt-3 h-4 w-20 rounded bg-surface-03 animate-pulse" />
          </div>
          <div className="mt-16 aspect-square rounded-xl bg-surface-02 opacity-35 animate-pulse" />
        </div>
      </div>
    </>
  );
}
