import { Component, lazy, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { BrowserRouter, Navigate, Routes, Route, useLocation } from "react-router-dom";
import { AppProvider, useApp } from "./context/AppContext";
import { themeApi, applyTheme, DEFAULT_THEME, readCachedTheme } from "./lib/themeApi";
import { captureTrackingFromUrl, firePixelEvent, trackEvent, getTrackingData, initCampaignPixel, initStorePixels, isPublicSalesPath, requestVisitorLocation } from "./lib/tracking";
import { startStorefrontPresence } from "./lib/storefrontPresence";
import { customerEventsApi, runtimeSurfaceApi } from "./lib/api";
import { getPublicExperience, isSalaoExperience } from "./lib/experience";
import { isPlatformRuntimeSurface, isStoreRuntimeSurface } from "./lib/runtimeHostSurface";
import { installVisibleTextEncodingRepair } from "./lib/visibleTextEncoding";
import { PlatformSurfaceProvider, usePlatformSurface } from "./context/PlatformSurfaceContext";
import MotoboyPwaBoundary from "./components/MotoboyPwaBoundary";
import PwaInstallButton from "./components/PwaInstallButton";
import PwaInstallIntent from "./components/PwaInstallIntent";
import {
  isPlatformSupportPanelPathAllowed,
  readPlatformSupportSession,
} from "./lib/platformSupportSession";
import { isLocalPrintOrderHomologationPath } from "./lib/localPrintOrderHomologation";

const ChatbotWidget = lazy(() => import("./components/ChatbotWidget"));
const StoreSocialProofNotification = lazy(() => import("./components/StoreSocialProofNotification"));
const CapacitorMotoboyEntry = lazy(() => import("./components/CapacitorMotoboyEntry"));
const StoreScreenshotProtection = lazy(() => import("./components/StoreScreenshotProtection"));

const CHUNK_RECOVERY_RELOAD_KEY = "mo_chunk_recovery_reloaded_at";
const CHUNK_RECOVERY_COOLDOWN_MS = 60_000;
const CHUNK_ERROR_PATTERNS = [
  "chunkloaderror",
  "loading chunk",
  "failed to fetch dynamically imported module",
  "dynamically imported module",
  "importing a module script failed",
  "failed to load module script",
  "expected a javascript-or-wasm module script",
  "error loading dynamically imported module",
  "load failed for module",
  "unable to preload css",
];

function getErrorMessage(reason: unknown): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  if (reason && typeof reason === "object" && "message" in reason) {
    return String((reason as { message?: unknown }).message || "");
  }
  return "";
}

function toSafeText(value: unknown, fallback = ""): string {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const text = value.map((item) => toSafeText(item)).filter(Boolean).join(", ");
    return text || fallback;
  }
  if (typeof value === "object") {
    const objectValue = value as Record<string, unknown>;
    const candidate =
      objectValue.title ?? objectValue.name ?? objectValue.label ?? objectValue.value ?? objectValue.url ?? objectValue.src;
    if (candidate !== undefined && candidate !== value) return toSafeText(candidate, fallback);
    return fallback;
  }
  return fallback;
}

function shouldRecoverFromChunkError(reason: unknown) {
  const message = getErrorMessage(reason).toLowerCase();
  return CHUNK_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

function recoverFromChunkError() {
  const lastReload = Number(sessionStorage.getItem(CHUNK_RECOVERY_RELOAD_KEY) || 0);
  if (Date.now() - lastReload < CHUNK_RECOVERY_COOLDOWN_MS) return;

  sessionStorage.setItem(CHUNK_RECOVERY_RELOAD_KEY, String(Date.now()));
  window.location.reload();
}

function ChunkRecovery() {
  useEffect(() => {
    const clearRecoveryFlag = window.setTimeout(() => {
      sessionStorage.removeItem(CHUNK_RECOVERY_RELOAD_KEY);
    }, CHUNK_RECOVERY_COOLDOWN_MS);

    const onVitePreloadError = (event: Event) => {
      event.preventDefault();
      recoverFromChunkError();
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (!shouldRecoverFromChunkError(event.reason)) return;
      event.preventDefault();
      recoverFromChunkError();
    };

    const onError = (event: ErrorEvent) => {
      const target = event.target;
      const scriptSrc = target instanceof HTMLScriptElement ? target.src : "";
      if (!scriptSrc.includes("/assets/") && !shouldRecoverFromChunkError(event.message || event.error)) return;
      recoverFromChunkError();
    };

    window.addEventListener("vite:preloadError", onVitePreloadError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("error", onError, true);

    return () => {
      window.clearTimeout(clearRecoveryFlag);
      window.removeEventListener("vite:preloadError", onVitePreloadError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("error", onError, true);
    };
  }, []);

  return null;
}

function AppRouteFallback() {
  const isAdminRoute = window.location.pathname.startsWith("/painel");

  if (isAdminRoute) {
    return (
      <div className="min-h-screen bg-[var(--bg-main)] text-[var(--text-primary)]">
        <div className="flex min-h-screen items-center justify-center px-6">
          <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] px-6 py-5 text-sm font-semibold shadow-lg">
            Carregando painel...
          </div>
        </div>
      </div>
    );
  }

  return null;
}

function AppRouteErrorFallback() {
  const isAdminRoute = window.location.pathname.startsWith("/painel");

  return (
    <div className={isAdminRoute ? "min-h-screen bg-[var(--bg-main)] text-[var(--text-primary)]" : "min-h-screen bg-white text-slate-900"}>
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className={isAdminRoute ? "max-w-md rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] p-6 text-center shadow-lg" : "max-w-md rounded-lg border border-slate-200 bg-white p-6 text-center shadow-lg"}>
          <h1 className="text-lg font-black">Nao foi possivel carregar este modulo.</h1>
          <p className={isAdminRoute ? "mt-2 text-sm text-[var(--text-secondary)]" : "mt-2 text-sm text-slate-600"}>
            Atualize a pagina para buscar a versao mais recente do painel.
          </p>
          <button
            type="button"
            className={isAdminRoute ? "mt-5 rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-black text-white transition hover:bg-[var(--interaction-hover)]" : "mt-5 rounded-md bg-slate-900 px-4 py-2 text-sm font-black text-white transition hover:bg-slate-700"}
            onClick={() => window.location.reload()}
          >
            Recarregar painel
          </button>
        </div>
      </div>
    </div>
  );
}

type AppErrorBoundaryState = {
  hasError: boolean;
};

class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    if (shouldRecoverFromChunkError(error) || shouldRecoverFromChunkError(errorInfo.componentStack)) {
      recoverFromChunkError();
    }
  }

  render() {
    if (this.state.hasError) return <AppRouteErrorFallback />;
    return this.props.children;
  }
}

function useDeferredClientMount(delay = 1200) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let idleId: number | undefined;
    const timerId = window.setTimeout(() => {
      const requestIdle = window.requestIdleCallback;
      if (requestIdle) {
        idleId = requestIdle(() => setReady(true), { timeout: 1000 });
        return;
      }
      setReady(true);
    }, delay);

    return () => {
      window.clearTimeout(timerId);
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
    };
  }, [delay]);

  return ready;
}

function hasNativeCapacitorBridge() {
  const bridge = (window as Window & {
    Capacitor?: { isNativePlatform?: () => boolean };
  }).Capacitor;
  try {
    return !!bridge?.isNativePlatform?.();
  } catch {
    return false;
  }
}

function MotoboyNativeEntry() {
  const { pathname } = useLocation();
  const shouldLoad = pathname.startsWith("/motoboy") || hasNativeCapacitorBridge();

  if (!shouldLoad) return null;
  return (
    <Suspense fallback={null}>
      <CapacitorMotoboyEntry />
    </Suspense>
  );
}

function RouteDataLoader() {
  const { pathname } = useLocation();
  const { loadRouteData } = useApp();
  const firstRun = useRef(true);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    loadRouteData(pathname).catch(() => {});
  }, [loadRouteData, pathname]);

  return null;
}

function StoreWidget() {
  const { pathname } = useLocation();
  const ready = useDeferredClientMount(2500);
  if (isSalaoExperience()) return null;

  const storeRoutes = [
    "/",
    "/product",
    "/cart",
    "/checkout",
    "/order-tracking",
    "/fidelidade",
    "/cupons",
    "/pedidos",
    "/conta",
    "/localizacao",
    "/cardapio",
    "/campanha",
    "/promocao",
  ];
  const isStoreRoute = storeRoutes.some((route) => (
    route === "/" ? pathname === "/" : pathname === route || pathname.startsWith(`${route}/`)
  ));
  if (!isStoreRoute || !ready) return null;
  return (
    <>
      <Suspense fallback={null}>
        <ChatbotWidget />
      </Suspense>
      <Suspense fallback={null}>
        <StoreSocialProofNotification />
      </Suspense>
    </>
  );
}

function ThemeInjector() {
  useEffect(() => {
    applyTheme(readCachedTheme() ?? DEFAULT_THEME);
    themeApi.get().then(applyTheme).catch(() => {});

    const handler = () => themeApi.get().then(applyTheme).catch(() => {});
    window.addEventListener("theme-updated", handler);
    return () => window.removeEventListener("theme-updated", handler);
  }, []);
  return null;
}


function TrackingInjector() {
  const { pathname, search } = useLocation();

  useEffect(() => startStorefrontPresence(pathname), [pathname]);

  useEffect(() => {
    if (!isPublicSalesPath(pathname)) return;
    if (sessionStorage.getItem("_mo_site_opened")) return;
    sessionStorage.setItem("_mo_site_opened", "1");
    const openingTimer = window.setTimeout(() => {
      const td = getTrackingData();
      if (isSalaoExperience()) {
        customerEventsApi.register({
          event_type: "salao_site_opened",
          event_name: "Abriu pagina do salao",
          session_id: td.session_id,
          utm_source: td.utm_source,
          utm_medium: td.utm_medium,
          utm_campaign: td.utm_campaign,
          page_url: window.location.href,
          referrer_url: td.referrer,
        }).catch(() => {});
        return;
      }

      customerEventsApi.register({
        event_type: "site_opened",
        event_name: "Abriu o site",
        session_id: td.session_id,
        utm_source: td.utm_source,
        utm_medium: td.utm_medium,
        utm_campaign: td.utm_campaign,
        page_url: window.location.href,
        referrer_url: td.referrer,
      }).catch(() => {});
    }, 1800);
    const locationTimer = window.setTimeout(requestVisitorLocation, 3500);

    return () => {
      window.clearTimeout(openingTimer);
      window.clearTimeout(locationTimer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isPublicSalesPath(pathname)) return;
    const data = captureTrackingFromUrl();
    trackEvent("page_view");
    if (isSalaoExperience()) return;

    const pixelTimer = window.setTimeout(() => {
      const pixelTasks = [initStorePixels()];
      if (data.campaign_id) pixelTasks.push(initCampaignPixel(data.campaign_id));
      Promise.all(pixelTasks).then(() => firePixelEvent("PageView")).catch(() => {});
    }, 3000);
    return () => window.clearTimeout(pixelTimer);
  }, [pathname, search]);
  return null;
}

function DocumentHead() {
  const { siteContent } = useApp();
  const platformSurface = usePlatformSurface();
  const isSalao = isSalaoExperience();
  const { pageTitle, faviconUrl, name } = siteContent.brand;

  const safePageTitle = toSafeText(pageTitle);
  const safeName = toSafeText(name);
  // The backend resolves the public host. Cached CMS content must never select
  // another company's icon, including during Master support sessions.
  const faviconVersion = Array.from(`${platformSurface ? "telz:" : ""}${toSafeText(faviconUrl)}`)
    .reduce((hash, char) => ((hash * 31) + char.charCodeAt(0)) >>> 0, 0).toString(36);

  useEffect(() => {
    if (platformSurface) {
      document.title = "Telz";
      return;
    }
    if (isSalao) {
      document.title = safePageTitle || safeName || "Restaurante";
      return;
    }
    document.title = safePageTitle || safeName || "Sua Loja";
  }, [platformSurface, isSalao, safePageTitle, safeName]);

  useEffect(() => {
    document
      .querySelectorAll<HTMLLinkElement>("link[rel~='icon'], link[rel='apple-touch-icon']")
      .forEach((link) => link.remove());

    const iconUrl = (size: number) =>
      `/api/site-config/favicon?size=${size}&v=${encodeURIComponent(faviconVersion)}`;
    for (const size of [32, 192, 512]) {
      const icon = document.createElement("link");
      icon.rel = "icon";
      icon.sizes = `${size}x${size}`;
      icon.href = iconUrl(size);
      document.head.appendChild(icon);
    }

    const shortcut = document.createElement("link");
    shortcut.rel = "shortcut icon";
    shortcut.href = iconUrl(32);
    document.head.appendChild(shortcut);

    const apple = document.createElement("link");
    apple.rel = "apple-touch-icon";
    apple.sizes = "192x192";
    apple.href = iconUrl(192);
    document.head.appendChild(apple);
  }, [faviconVersion]);
  return null;
}
const AdminGuard = lazy(() => import("./components/AdminGuard"));
const AdminLayout = lazy(() => import("./components/layout/AdminLayout"));
const PlatformAdminGuard = lazy(() => import("./components/PlatformAdminGuard"));
const PlatformAdminLayout = lazy(() => import("./components/layout/PlatformAdminLayout"));
const PlatformDashboard = lazy(() => import("./pages/platform/PlatformDashboard"));
const PlatformTenantDetail = lazy(() => import("./pages/platform/PlatformTenantDetail"));
const PlatformPlans = lazy(() => import("./pages/platform/PlatformPlans"));
const PlatformModules = lazy(() => import("./pages/platform/PlatformModules"));
const PlatformBillingOverview = lazy(() => import("./pages/platform/PlatformBillingOverview"));
const PlatformDomains = lazy(() => import("./pages/platform/PlatformDomains"));
const PlatformUsers = lazy(() => import("./pages/platform/PlatformUsers"));
const PlatformSettings = lazy(() => import("./pages/platform/PlatformSettings"));
const PlatformCapabilityGuard = lazy(() => import("./components/PlatformCapabilityGuard"));
const PlatformHealth = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformHealth })));
const PlatformIntegrations = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformIntegrations })));
const PlatformJobs = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformJobs })));
const PlatformGateway = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformGateway })));
const PlatformErrors = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformErrors })));
const PlatformStorage = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformStorage })));
const PlatformBackups = lazy(() => import("./pages/platform/PlatformOperationalPages").then((module) => ({ default: module.PlatformBackups })));
const PlatformAudit = lazy(() => import("./pages/platform/PlatformAudit"));
const PlatformSupport = lazy(() => import("./pages/platform/PlatformSupport"));
const Index = lazy(() => import("./pages/Index"));
const Product = lazy(() => import("./pages/Product"));
const Cart = lazy(() => import("./pages/Cart"));
const Checkout = lazy(() => import("./pages/Checkout"));
const OrderTracking = lazy(() => import("./pages/OrderTracking"));
const AdminLogin = lazy(() => import("./pages/admin/Login"));
const AdminChangePassword = lazy(() => import("./pages/admin/ChangePassword"));
const AcceptPlatformInvitation = lazy(() => import("./pages/admin/AcceptPlatformInvitation"));
const AdminDashboard = lazy(() => import("./pages/admin/Dashboard"));
const AdminGestor = lazy(() => import("./pages/admin/Gestor"));
const AdminEmpresas = lazy(() => import("./pages/admin/Empresas"));
const AdminProducts = lazy(() => import("./pages/admin/Products"));
const AdminOrders = lazy(() => import("./pages/admin/Orders"));
const OrderHistory = lazy(() => import("./pages/admin/OrderHistory"));
const PrintOrder = lazy(() => import("./pages/admin/PrintOrder"));
const KdsOverview = lazy(() => import("./pages/admin/KdsOverview"));
const KdsPdv = lazy(() => import("./pages/admin/KdsPdv"));
const KdsAnalytics = lazy(() => import("./pages/admin/KdsAnalytics"));
const AdminCozinha = lazy(() => import("./pages/admin/Cozinha"));
const KdsEsfiha = lazy(() => import("./pages/admin/KdsEsfiha"));
const AdminExpedicao = lazy(() => import("./pages/admin/Expedicao"));
const KdsAuditoria = lazy(() => import("./pages/admin/KdsAuditoria"));
const ProductionVision = lazy(() => import("./pages/admin/ProductionVision"));
const AdminFidelidade = lazy(() => import("./pages/admin/AdminFidelidade"));
const AdminConteudo = lazy(() => import("./pages/admin/Conteudo"));
const AdminPagamentos = lazy(() => import("./pages/admin/AdminPagamentos"));
const AdminFrete = lazy(() => import("./pages/admin/AdminFrete"));
const StoreOperation = lazy(() => import("./pages/admin/StoreOperation"));
const AdminCampanhas = lazy(() => import("./pages/admin/AdminCampanhas"));
const StrategicCampaigns = lazy(() => import("./pages/admin/StrategicCampaigns"));
const StrategicCampaignDetail = lazy(() => import("./pages/admin/StrategicCampaignDetail"));
const AdminPaidTraffic = lazy(() => import("./pages/admin/PaidTraffic"));
const AdminChatbot = lazy(() => import("./pages/admin/AdminChatbot"));
const AdminAparencia = lazy(() => import("./pages/admin/Aparencia"));
const AdminHomeConfig = lazy(() => import("./pages/admin/HomeConfig"));
const AdminLgpd = lazy(() => import("./pages/admin/AdminLgpd"));
const AdminConfiguracoes = lazy(() => import("./pages/admin/AdminConfiguracoes"));
const PrintServer = lazy(() => import("./pages/admin/PrintServer"));
const AdminClientes = lazy(() => import("./pages/admin/AdminClientes"));
const ClienteDetalhe = lazy(() => import("./pages/admin/ClienteDetalhe"));
const AdminExitPopup = lazy(() => import("./pages/admin/AdminExitPopup"));
const AdminUsuarios = lazy(() => import("./pages/admin/AdminUsuarios"));
const AdminBI = lazy(() => import("./pages/admin/bi/BiDashboard"));
const AdminBIMobile = lazy(() => import("./pages/admin/bi/BiMobile"));
const AdminApps = lazy(() => import("./pages/admin/AdminApps"));
const ExitPopup = lazy(() => import("./components/ExitPopup"));
const MarketingDashboard = lazy(() => import("./pages/admin/marketing/MarketingDashboard"));
const MarketingRoulette = lazy(() => import("./pages/admin/marketing/MarketingRoulette"));
const MarketingIntelligence = lazy(() => import("./pages/admin/marketing/MarketingIntelligence"));
const MarketingVisitantes = lazy(() => import("./pages/admin/marketing/MarketingVisitantes"));
const MarketingLinks = lazy(() => import("./pages/admin/marketing/MarketingLinks"));
const MarketingIntegracoes = lazy(() => import("./pages/admin/marketing/MarketingIntegracoes"));
const WhatsAppGateway = lazy(() => import("./pages/admin/whatsapp/WhatsAppGateway"));
const MarketingWhatsApp = lazy(() => import("./pages/admin/marketing/MarketingWhatsApp"));
const MarketingEmail = lazy(() => import("./pages/admin/marketing/MarketingEmail"));
const MarketingAutomacoes = lazy(() => import("./pages/admin/marketing/MarketingAutomacoes"));
const MarketingWorkflow = lazy(() => import("./pages/admin/marketing/MarketingWorkflow"));
const MarketingCupons = lazy(() => import("./pages/admin/marketing/MarketingCupons"));
const MarketingStoreNotifications = lazy(() => import("./pages/admin/marketing/MarketingStoreNotifications"));
const MarketingUpsell = lazy(() => import("./pages/admin/marketing/MarketingUpsell"));
const Avaliacoes = lazy(() => import("./pages/Avaliacoes"));
const MarketingReviews = lazy(() => import("./pages/admin/marketing/MarketingReviews"));
const CrmDashboard = lazy(() => import("./pages/admin/crm/CrmDashboard"));
const CrmPipeline = lazy(() => import("./pages/admin/crm/CrmPipeline"));
const CrmGrupos = lazy(() => import("./pages/admin/crm/CrmGrupos"));
const CrmTarefas = lazy(() => import("./pages/admin/crm/CrmTarefas"));
const CrmInteligencia = lazy(() => import("./pages/admin/crm/CrmInteligencia"));
const CrmAgenteWhatsApp = lazy(() => import("./pages/admin/crm/CrmAgenteWhatsApp"));
const GestaoInventory = lazy(() => import("./pages/admin/gestao/GestaoInventory"));
const GestaoPurchases = lazy(() => import("./pages/admin/gestao/GestaoPurchases"));
const GestaoCmv = lazy(() => import("./pages/admin/gestao/GestaoCmv"));
const GestaoFinance = lazy(() => import("./pages/admin/gestao/GestaoFinance"));
const GestaoFiscal = lazy(() => import("./pages/admin/gestao/GestaoFiscal"));
const OperationsAppsFinance = lazy(() => import("./pages/admin/OperationsAppsFinance"));
const AdminLogistica = lazy(() => import("./pages/admin/logistica/AdminLogistica"));
const AdminSalao = lazy(() => import("./pages/admin/salao/AdminSalao"));
const AdminSalaoPage = lazy(() => import("./pages/admin/salao/AdminSalaoPage"));
const PromotionalLandingEditor = lazy(() => import("./pages/admin/PromotionalLandingEditor"));
const Motoboy = lazy(() => import("./pages/Motoboy"));
const ManualOrder = lazy(() => import("./pages/admin/ManualOrder"));
const Preparation = lazy(() => import("./pages/admin/Preparation"));
const OrderBoardTv = lazy(() => import("./pages/OrderBoardTv"));
const Campanha = lazy(() => import("./pages/Campanha"));
const StrategicCampaignLanding = lazy(() => import("./pages/StrategicCampaignLandingV2"));
const PromocaoLanding = lazy(() => import("./pages/PromocaoLanding"));
const Promocoes = lazy(() => import("./pages/Promocoes"));
const Roleta = lazy(() => import("./pages/Roleta"));
const Combo = lazy(() => import("./pages/Combo"));
const Fidelidade = lazy(() => import("./pages/Fidelidade"));
const Cupons = lazy(() => import("./pages/Cupons"));
const Pedidos = lazy(() => import("./pages/Pedidos"));
const Conta = lazy(() => import("./pages/Conta"));
const Localizacao = lazy(() => import("./pages/Localizacao"));
const Cardapio = lazy(() => import("./pages/Cardapio"));
const SalaoHome = lazy(() => import("./pages/salao/SalaoHome"));
const NotFound = lazy(() => import("./pages/NotFound"));

function PublicHome() {
  return getPublicExperience() === "salao" ? <SalaoHome /> : <Index />;
}

function ExperienceRoute({ salao, delivery }: { salao: JSX.Element; delivery: JSX.Element }) {
  return getPublicExperience() === "salao" ? salao : delivery;
}

function FullPageRedirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);

  return <AppRouteFallback />;
}

function AppSurface({ platformSurface }: { platformSurface: boolean }) {
  const deferredWidgetsReady = useDeferredClientMount(3200);
  const orderBoardSurface = window.location.pathname === "/tv" || window.location.pathname.startsWith("/tv/") || window.location.pathname === "/app/kds/motoboys" || window.location.pathname.startsWith("/app/kds/motoboys/");

  useEffect(() => installVisibleTextEncodingRepair(), []);

  return (
    <AppProvider>
      <AppErrorBoundary>
        <ChunkRecovery />
        <DocumentHead />
        {!orderBoardSurface && <ThemeInjector />}
          <Toaster />
          <BrowserRouter>
            <MotoboyPwaBoundary />
            <PwaInstallIntent />
            <PwaInstallButton only={["print-pedido"]} mobileOnly variant="banner" />
            {!platformSurface && !orderBoardSurface && <MotoboyNativeEntry />}
            {!platformSurface && !orderBoardSurface && <RouteDataLoader />}
            {!platformSurface && !orderBoardSurface && <StoreWidget />}
            {!platformSurface && !orderBoardSurface && <TrackingInjector />}
            {!platformSurface && !orderBoardSurface && !isSalaoExperience() && deferredWidgetsReady && (
              <Suspense fallback={null}>
                <ExitPopup />
              </Suspense>
            )}
            <Suspense fallback={<AppRouteFallback />}>
            <Routes>
              {/* ── Customer routes ── */}
              <Route element={<StoreScreenshotProtection />}>
                <Route path="/" element={<PublicHome />} />
                <Route path="/product/:id" element={<Product />} />
                <Route path="/menu" element={<ExperienceRoute salao={<SalaoHome />} delivery={<Cardapio />} />} />
                <Route path="/cardapio" element={<ExperienceRoute salao={<SalaoHome />} delivery={<Cardapio />} />} />
                <Route path="/campanha/:slug" element={<Campanha />} />
                <Route path="/campanha-estrategica/:slug" element={<StrategicCampaignLanding />} />
                <Route path="/promocao/:slug" element={<PromocaoLanding />} />
                <Route path="/combo/:slug" element={<Combo />} />
                <Route path="/promocoes" element={<Promocoes />} />
              <Route path="/roleta" element={<Roleta />} />
              </Route>
              <Route path="/cart" element={<Cart />} />
              <Route path="/checkout" element={<Checkout />} />
              <Route path="/order-tracking" element={<OrderTracking />} />
              <Route path="/fidelidade" element={<Fidelidade />} />
              <Route path="/cupons" element={<Cupons />} />
              <Route path="/pedidos" element={<Pedidos />} />
              <Route path="/avaliacoes" element={<Avaliacoes />} />
              <Route path="/conta" element={<Conta />} />
              <Route path="/localizacao" element={<Localizacao />} />
              <Route path="/blog" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/sobre" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/galeria" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/pessoas" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/certificados" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/duvidas" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/reservas" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/contato" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/login-cadastro" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />
              <Route path="/minha-conta" element={<ExperienceRoute salao={<SalaoHome />} delivery={<NotFound />} />} />

              {/* ── Admin login (public) ── */}
              <Route path="/painel/login" element={<AdminLogin />} />
              <Route path="/painel/trocar-senha" element={<AdminChangePassword />} />
              <Route path="/painel/convite/:token" element={<AcceptPlatformInvitation />} />
              <Route path="/motoboy" element={<Motoboy />} />
              <Route path="/tv" element={<OrderBoardTv />} />
              <Route path="/tv/motoboys" element={<OrderBoardTv />} />

              <Route element={<PlatformAdminGuard />}>
                <Route element={<PlatformAdminLayout />}>
                  <Route element={<PlatformCapabilityGuard capability="tenants.view" />}>
                    <Route path="/painel/plataforma" element={<PlatformDashboard />} />
                    <Route path="/painel/empresas" element={<AdminEmpresas />} />
                    <Route path="/painel/empresas/:tenantId" element={<PlatformTenantDetail />} />
                    <Route path="/painel/planos" element={<PlatformPlans />} />
                    <Route path="/painel/modulos" element={<PlatformModules />} />
                    <Route path="/painel/cobrancas" element={<PlatformBillingOverview />} />
                    <Route path="/painel/dominios" element={<PlatformDomains />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="platform_users.view" />}>
                    <Route path="/painel/usuarios-plataforma" element={<PlatformUsers />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="platform_settings.view" />}>
                    <Route path="/painel/configuracoes-plataforma" element={<PlatformSettings />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="audit.view" />}>
                    <Route path="/painel/auditoria" element={<PlatformAudit />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="support.impersonate" />}>
                    <Route path="/painel/suporte" element={<PlatformSupport />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="monitoring.view" />}>
                    <Route path="/painel/saude-servicos" element={<PlatformHealth />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="integrations.view" />}>
                    <Route path="/painel/integracoes-plataforma" element={<PlatformIntegrations />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="jobs.view" />}>
                    <Route path="/painel/filas-jobs" element={<PlatformJobs />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="gateway.view" />}>
                    <Route path="/painel/whatsapp-gateway-plataforma" element={<PlatformGateway />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="errors.view" />}>
                    <Route path="/painel/erros-plataforma" element={<PlatformErrors />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="storage.view" />}>
                    <Route path="/painel/armazenamento-plataforma" element={<PlatformStorage />} />
                  </Route>
                  <Route element={<PlatformCapabilityGuard capability="backups.view" />}>
                    <Route path="/painel/backups-plataforma" element={<PlatformBackups />} />
                  </Route>
                </Route>
              </Route>

              {/* ── Admin routes (protected by JWT guard) ── */}
              <Route element={<AdminGuard />}>
                <Route path="/app/kds/principal" element={<KdsOverview />} />
                <Route path="/app/kds/pizzaiolo" element={<AdminCozinha />} />
                <Route path="/app/kds/esfiha" element={<KdsEsfiha />} />
                <Route path="/app/kds/preparo" element={<Preparation />} />
                <Route path="/app/kds/expedicao" element={<AdminExpedicao />} />
                <Route path="/app/kds/auditoria" element={<KdsAuditoria />} />
                <Route path="/app/kds/motoboys" element={<OrderBoardTv />} />
                <Route path="/app/kds/pdv" element={<KdsPdv />} />
                <Route path="/app/kds/analitico" element={<KdsAnalytics />} />
                <Route path="/painel/preparo" element={<Preparation />} />
                <Route path="/operacoes/novo-pedido" element={<ManualOrder />} />
                <Route path="/operacoes/print-pedido" element={<PrintOrder />} />
                <Route path="/painel/orders/novo" element={<FullPageRedirect to="/operacoes/novo-pedido" />} />
                <Route path="/painel/bi-mobile" element={<AdminBIMobile />} />
                <Route path="/painel/cozinha" element={<AdminCozinha />} />
                <Route path="/painel/esfiha" element={<KdsEsfiha />} />
                <Route path="/painel/expedicao" element={<AdminExpedicao />} />
                <Route path="/painel/kds/auditoria" element={<KdsAuditoria />} />
                <Route path="/painel/kds/sala-motoboy" element={<FullPageRedirect to="/tv/motoboys" />} />
                {/* The KDS overview is an operational wallboard and owns its full viewport. */}
                <Route path="/painel/kds" element={<KdsOverview />} />
                <Route path="/painel/kds/pdv" element={<KdsPdv />} />
                <Route element={<AdminLayout />}>
                <Route path="/painel/kds/analitico" element={<KdsAnalytics />} />
                <Route path="/painel/kds/visao-producao" element={<ProductionVision />} />
                <Route path="/painel/kds/configuracoes" element={<ProductionVision />} />
                <Route path="/painel" element={<AdminDashboard />} />
                <Route path="/painel/gestor" element={<AdminGestor />} />
                <Route path="/painel/whatsapp-gateway" element={<WhatsAppGateway />} />
                <Route path="/painel/products" element={<AdminProducts />} />
                <Route path="/painel/products/landing/:productId" element={<PromotionalLandingEditor />} />
                <Route path="/painel/products/landing/:productId/:promotionId" element={<PromotionalLandingEditor />} />
                <Route path="/painel/orders" element={<AdminOrders />} />
                <Route path="/painel/orders/historico" element={<OrderHistory />} />
                <Route path="/painel/salao" element={<AdminSalao />} />
                <Route path="/painel/fidelidade" element={<AdminFidelidade />} />
                <Route path="/painel/conteudo" element={<AdminConteudo />} />
                <Route path="/painel/pagamentos" element={<AdminPagamentos />} />
                <Route path="/painel/frete" element={<AdminFrete />} />
                <Route path="/painel/funcionamento" element={<StoreOperation />} />
                <Route path="/painel/campanhas" element={<AdminCampanhas />} />
                <Route path="/painel/marketing/campanhas-estrategicas" element={<StrategicCampaigns />} />
                <Route path="/painel/marketing/campanhas-estrategicas/:campaignId/:section?" element={<StrategicCampaignDetail />} />
                <Route path="/painel/promocoes" element={<AdminCampanhas />} />
                <Route path="/painel/trafego-pago" element={<AdminPaidTraffic />} />
                <Route path="/painel/chatbot"    element={<AdminChatbot />} />
                <Route path="/painel/aparencia" element={<AdminAparencia />} />
                <Route path="/painel/salao/pagina" element={<AdminSalaoPage />} />
                <Route path="/painel/home-config" element={<AdminHomeConfig />} />
                <Route path="/painel/lgpd" element={<AdminLgpd />} />
                <Route path="/painel/comprovantes-pedidos" element={<AdminConfiguracoes />} />
                <Route path="/painel/etiquetas-expedicao" element={<AdminConfiguracoes />} />
                <Route path="/painel/etiquetas-insumos" element={<AdminConfiguracoes />} />
                <Route path="/painel/dominio" element={<AdminConfiguracoes />} />
                <Route path="/painel/painel-tv-config" element={<AdminConfiguracoes />} />
                <Route path="/painel/som" element={<AdminConfiguracoes />} />
                <Route path="/painel/identificacao-parceiros" element={<AdminConfiguracoes />} />
                <Route path="/painel/configuracoes/ia-central" element={<AdminConfiguracoes />} />
                <Route path="/painel/configuracoes/print-server" element={<PrintServer />} />
                <Route path="/painel/apps" element={<AdminApps />} />
                <Route path="/painel/configuracoes" element={<AdminConfiguracoes />} />
                <Route path="/painel/cupons" element={<MarketingCupons />} />
                <Route path="/painel/clientes" element={<AdminClientes />} />
                <Route path="/painel/clientes/:id" element={<ClienteDetalhe />} />
                <Route path="/painel/popup-saida" element={<AdminExitPopup />} />
                <Route path="/painel/usuarios" element={<AdminUsuarios />} />
                <Route path="/painel/bi" element={<AdminBI />} />
                {/* ── Marketing routes ── */}
                <Route path="/painel/marketing" element={<MarketingDashboard />} />
                <Route path="/painel/marketing/roleta" element={<MarketingRoulette />} />
                <Route path="/painel/marketing-intelligence" element={<MarketingIntelligence />} />
                <Route path="/painel/marketing/visitantes" element={<MarketingVisitantes />} />
                <Route path="/painel/marketing/links" element={<MarketingLinks />} />
                <Route path="/painel/marketing/integracoes" element={<MarketingIntegracoes />} />
                <Route path="/painel/marketing/whatsapp" element={<MarketingWhatsApp />} />
                <Route path="/painel/marketing/email" element={<MarketingEmail />} />
                <Route path="/painel/marketing/automacoes" element={<MarketingAutomacoes />} />
                <Route path="/painel/marketing/ads" element={<AdminPaidTraffic />} />
                <Route path="/painel/marketing/workflow" element={<MarketingWorkflow />} />
                <Route path="/painel/marketing/cupons" element={<MarketingCupons />} />
                <Route path="/painel/marketing/notificacoes" element={<MarketingStoreNotifications />} />
                <Route path="/painel/marketing/upsell" element={<MarketingUpsell />} />
                <Route path="/painel/marketing/avaliacoes" element={<MarketingReviews />} />
                {/* ── CRM routes ── */}
                <Route path="/painel/crm" element={<CrmDashboard />} />
                <Route path="/painel/crm/inteligencia" element={<CrmInteligencia />} />
                <Route path="/painel/crm/pipeline" element={<CrmPipeline />} />
                <Route path="/painel/crm/grupos" element={<CrmGrupos />} />
                <Route path="/painel/crm/tarefas" element={<CrmTarefas />} />
                <Route path="/painel/crm/agente-whatsapp" element={<CrmAgenteWhatsApp />} />
                <Route path="/painel/gestao/compras/*" element={<GestaoPurchases />} />
                <Route path="/painel/gestao/estoque/compras" element={<Navigate to="/painel/gestao/compras/compras" replace />} />
                <Route path="/painel/gestao/estoque/cotacoes" element={<Navigate to="/painel/gestao/compras/cotacoes" replace />} />
                <Route path="/painel/gestao/estoque/bi-compras" element={<Navigate to="/painel/gestao/compras/bi-compras" replace />} />
                <Route path="/painel/gestao/estoque/recebimentos" element={<Navigate to="/painel/gestao/compras/recebimentos" replace />} />
                <Route path="/painel/gestao/estoque/reposicao" element={<Navigate to="/painel/gestao/compras/reposicao" replace />} />
                <Route path="/painel/gestao/estoque/*" element={<GestaoInventory />} />
                <Route path="/painel/gestao/cmv" element={<GestaoCmv />} />
                <Route path="/painel/gestao/financeiro" element={<GestaoFinance />} />
                <Route path="/painel/gestao/fiscal" element={<GestaoFiscal />} />
                {/* ── Logistics routes ── */}
                <Route path="/painel/logistica" element={<AdminLogistica />} />
                <Route path="/painel/operacoes/apps-finance" element={<OperationsAppsFinance />} />
                {/* Legacy aliases kept so saved links open the canonical logistics screen. */}
                <Route path="/painel/gestao/logistica" element={<Navigate to="/painel/logistica" replace />} />
                <Route path="/painel//painel/gestao/logistica" element={<Navigate to="/painel/logistica" replace />} />
                </Route>
              </Route>

              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
            </Routes>
            </Suspense>
          </BrowserRouter>
      </AppErrorBoundary>
    </AppProvider>
  );
}

function HostResolutionScreen({
  state = "loading",
}: {
  state?: "loading" | "unknown" | "unavailable";
}) {
  const unknown = state === "unknown";
  const unavailable = state === "unavailable";

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-main)] px-6 text-[var(--text-primary)]">
      <div className="max-w-md text-center">
        <h1 className="text-2xl font-black">
          {unknown ? "Loja nao encontrada" : unavailable ? "Nao foi possivel validar o dominio" : "Carregando..."}
        </h1>
        {unknown && <p className="mt-2 text-sm text-[var(--text-secondary)]">Este dominio nao esta associado a uma loja ativa.</p>}
        {unavailable && <p className="mt-2 text-sm text-[var(--text-secondary)]">Tente novamente em instantes.</p>}
      </div>
    </div>
  );
}

export default function HostSurfaceGate() {
  const supportSession = readPlatformSupportSession();
  const supportSessionId = supportSession?.session_id;
  const supportPathAllowed = !!supportSession
    && isPlatformSupportPanelPathAllowed(window.location.pathname);
  const localPrintOrderHomologation = isLocalPrintOrderHomologationPath({
    dev: import.meta.env.DEV,
    hostname: window.location.hostname,
    pathname: window.location.pathname,
  });
  const platformPathAllowed = supportSession ? supportPathAllowed : (
    window.location.pathname === "/painel/login"
    || window.location.pathname === "/painel/trocar-senha"
    || window.location.pathname.startsWith("/painel/convite/")
    || window.location.pathname === "/painel"
    || [
      "/painel/plataforma",
      "/painel/empresas",
      "/painel/planos",
      "/painel/modulos",
      "/painel/cobrancas",
      "/painel/dominios",
      "/painel/usuarios-plataforma",
      "/painel/configuracoes-plataforma",
      "/painel/auditoria",
      "/painel/suporte",
      "/painel/saude-servicos",
      "/painel/integracoes-plataforma",
      "/painel/filas-jobs",
      "/painel/whatsapp-gateway-plataforma",
      "/painel/erros-plataforma",
      "/painel/armazenamento-plataforma",
      "/painel/backups-plataforma",
    ].some((path) => window.location.pathname === path || window.location.pathname.startsWith(`${path}/`))
    || localPrintOrderHomologation
  );
  const [hostSurface, setHostSurface] = useState<"loading" | "platform" | "store" | "unknown" | "unavailable">("loading");
  const isPlatform = hostSurface === "platform";

  useEffect(() => {
    let cancelled = false;
    runtimeSurfaceApi.resolve()
      .then((surface) => {
        if (cancelled) return;
        if (isPlatformRuntimeSurface(surface)) {
          setHostSurface("platform");
        } else if (isStoreRuntimeSurface(surface)) {
          setHostSurface("store");
        } else {
          setHostSurface("unknown");
        }
      })
      .catch(() => {
        // A runtime/API failure does not prove that a host is unbound. In
        // particular, the platform hostname must never become a false
        // "Loja nao encontrada" screen during an operational incident.
        if (!cancelled) setHostSurface("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isPlatform) return;

    if (supportSession && !supportPathAllowed) {
      window.location.replace("/painel/gestao/financeiro");
    } else if (!platformPathAllowed) {
      const target = localStorage.getItem("admin_token") ? "/painel/plataforma" : "/painel/login";
      window.location.replace(target);
    } else if (window.location.pathname === "/painel" && !supportSession) {
      const target = localStorage.getItem("admin_token") ? "/painel/plataforma" : "/painel/login";
      window.location.replace(target);
    }
  }, [isPlatform, platformPathAllowed, supportPathAllowed, supportSessionId]);

  if (hostSurface === "loading") return <HostResolutionScreen />;
  if (hostSurface === "unavailable") return <HostResolutionScreen state="unavailable" />;
  if (isPlatform && (!platformPathAllowed || window.location.pathname === "/painel" && !supportSession)) return <HostResolutionScreen />;
  if (isPlatform) return <PlatformSurfaceProvider value><AppSurface platformSurface /></PlatformSurfaceProvider>;
  if (hostSurface === "unknown") return <HostResolutionScreen state="unknown" />;
  return <PlatformSurfaceProvider value={false}><AppSurface platformSurface={false} /></PlatformSurfaceProvider>;
}
