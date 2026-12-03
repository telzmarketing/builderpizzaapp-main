import {
  clearAdminSession,
  shouldInvalidateAdminSession,
} from "./adminSession";
import { requireWhatsAppHumanAttendance } from "./whatsappAttendance";
import { rememberPwaContext } from "./motoboyPwa";
import { buildPlatformTenantListQuery } from "./platformMaster";
import { notifyOrderArchived } from "./orderArchive";
import type { RuntimeHostSurface } from "./runtimeHostSurface";
import {
  platformRequestAccessToken,
  readPlatformSupportSession,
  restorePlatformMasterSession,
} from "./platformSupportSession";

/**
 * API client — todas as chamadas para o backend FastAPI (porta 8000 em dev).
 *
 * A variável de ambiente VITE_API_URL permite apontar para outro host em produção.
 * Padrão de desenvolvimento: http://localhost:8000
 */

const isLocalApiBase = (value: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(value);

export function buildApiBases(
  rawApiBase: string,
  isProd: boolean,
  isDev: boolean,
): string[] {
  const configuredBase = rawApiBase.replace(/\/$/, "");
  const primaryBase =
    configuredBase && !(isProd && isLocalApiBase(configuredBase))
      ? configuredBase
      : isDev
        ? "http://localhost:8000"
        : "";
  const canonicalApiBase = primaryBase.endsWith("/api")
    ? primaryBase
    : `${primaryBase}/api`;
  const candidates = isProd
    ? [canonicalApiBase, primaryBase, ""]
    : [canonicalApiBase, primaryBase, "/api", ""];
  return Array.from(new Set(candidates));
}

const API_BASES = buildApiBases(
  import.meta.env.VITE_API_URL ?? "",
  import.meta.env.PROD,
  import.meta.env.DEV,
);
const BASE = API_BASES[0] ?? "";
const ASSET_BASE = BASE.endsWith("/api") ? BASE.slice(0, -4) : BASE;
const UPLOAD_ASSET_BASE = BASE.endsWith("/api")
  ? BASE
  : import.meta.env.PROD
    ? `${BASE}/api`
    : BASE;
const IMAGE_FILE_RE = /\.(apng|avif|gif|jpe?g|jfif|pjpeg|pjp|png|svg|webp)$/i;

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    payload?: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function isApiRequestErrorStatus(
  error: unknown,
  status: number,
): boolean {
  return error instanceof ApiRequestError && error.status === status;
}

export type ApiRuntimeHostSurface = RuntimeHostSurface;

export function isAssetUrl(value?: string | null): boolean {
  const trimmed = value?.trim().replace(/\\/g, "/");
  return (
    !!trimmed &&
    (IMAGE_FILE_RE.test(trimmed) ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("http") ||
      trimmed.startsWith("/"))
  );
}

export function resolveAssetUrl(value?: string | null): string {
  const trimmed = value?.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  if (trimmed.startsWith("http") || trimmed.startsWith("data:")) return trimmed;
  if (trimmed.startsWith("/api/uploads/"))
    return `${UPLOAD_ASSET_BASE}${trimmed.replace(/^\/api/, "")}`;
  if (trimmed.startsWith("/uploads/")) return `${UPLOAD_ASSET_BASE}${trimmed}`;
  if (trimmed.startsWith("/")) return `${ASSET_BASE}${trimmed}`;
  if (trimmed.startsWith("uploads/")) return `${UPLOAD_ASSET_BASE}/${trimmed}`;
  if (trimmed.startsWith("api/uploads/"))
    return `${UPLOAD_ASSET_BASE}/${trimmed.replace(/^api\//, "")}`;
  if (IMAGE_FILE_RE.test(trimmed))
    return `${UPLOAD_ASSET_BASE}/uploads/${trimmed}`;
  return trimmed;
}

function encodeUploadPath(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
}

export function resolveOptimizedAssetUrl(
  value?: string | null,
  width = 640,
): string {
  const trimmed = value?.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  if (trimmed.startsWith("http") || trimmed.startsWith("data:"))
    return resolveAssetUrl(trimmed);
  if (/\.(svg|gif|avif)$/i.test(trimmed)) return resolveAssetUrl(trimmed);

  let uploadPath = "";
  if (trimmed.startsWith("/api/uploads/"))
    uploadPath = trimmed.replace(/^\/api\/uploads\//, "");
  else if (trimmed.startsWith("/uploads/"))
    uploadPath = trimmed.replace(/^\/uploads\//, "");
  else if (trimmed.startsWith("api/uploads/"))
    uploadPath = trimmed.replace(/^api\/uploads\//, "");
  else if (trimmed.startsWith("uploads/"))
    uploadPath = trimmed.replace(/^uploads\//, "");
  else if (IMAGE_FILE_RE.test(trimmed)) uploadPath = trimmed;

  if (!uploadPath) return resolveAssetUrl(trimmed);
  const normalizedWidth = Math.max(64, Math.min(Math.round(width), 1280));
  return `${UPLOAD_ASSET_BASE}/uploads/optimized/${normalizedWidth}/${encodeUploadPath(uploadPath)}`;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function authHeaders(): HeadersInit {
  const token = platformRequestAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function recoverUnauthorizedAdminSession(
  status: number,
  path: string,
): string | null {
  const staffSurface =
    window.location.pathname.startsWith("/painel") ||
    window.location.pathname === "/operacoes/novo-pedido" ||
    window.location.pathname === "/operacoes/print-pedido";
  if (path.startsWith("/auth/") || !staffSurface) return null;
  if (!shouldInvalidateAdminSession(status, path)) return null;
  if (readPlatformSupportSession()) {
    restorePlatformMasterSession();
    window.location.replace("/painel/plataforma");
    return "Sessao de suporte expirada. Restaurando o acesso Master...";
  }
  rememberPwaContext(
    window.location.pathname,
    window.location.search,
    window.location.hash,
  );
  clearAdminSession();
  window.location.replace("/painel/login");
  return "Sessao expirada. Redirecionando para o login...";
}

async function fetchApi(
  path: string,
  init: RequestInit,
  options?: { allowNonJson?: boolean },
): Promise<Response> {
  let lastError: Error | null = null;
  const method = (init.method ?? "GET").toUpperCase();
  const safeToRetry =
    method === "GET" || method === "HEAD" || method === "OPTIONS";
  const bases = safeToRetry ? API_BASES : API_BASES.slice(0, 1);
  for (const [index, base] of bases.entries()) {
    try {
      const res = await fetch(`${base}${path}`, init);
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`);
        const hasFallback = index < bases.length - 1;
        if (hasFallback && [404, 405, 502, 503, 504].includes(res.status))
          continue;
      }
      if (res.ok && res.status !== 204 && !options?.allowNonJson) {
        const contentType = res.headers.get("content-type") ?? "";
        if (!contentType.includes("application/json")) {
          lastError = new Error("Resposta invalida da API.");
          continue;
        }
      }
      return res;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("Falha de rede.");
    }
  }
  throw lastError ?? new Error("Nao foi possivel conectar a API.");
}

/** Low-level escape hatch for API surfaces that still need Response semantics. */
export function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetchApi(path, init);
}

export function apiDownload(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetchApi(
    path,
    {
      method: "GET",
      ...init,
      headers: { ...authHeaders(), ...(init.headers ?? {}) },
    },
    { allowNonJson: true },
  );
}

/** Centralized browser request for explicitly external, non-API resources. */
export function externalFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(url, init);
}

async function requestForm<T>(
  method: string,
  path: string,
  body: FormData,
  extraHeaders?: HeadersInit,
): Promise<T> {
  const res = await fetchApi(path, {
    method,
    headers: {
      ...authHeaders(),
      ...extraHeaders,
    },
    body,
  });

  if (!res.ok) {
    const recoveryMessage = recoverUnauthorizedAdminSession(res.status, path);
    if (recoveryMessage) throw new Error(recoveryMessage);
    let message = `HTTP ${res.status}`;
    let payload: unknown;
    let code: string | undefined;
    try {
      const data = await res.json();
      payload = data;
      const detail = data?.error?.message ?? data?.detail;
      code = data?.error?.code ?? data?.detail?.code;
      if (Array.isArray(detail)) {
        message = detail
          .map((e: { msg?: string }) => e.msg ?? String(e))
          .join("; ");
      } else if (typeof detail === "string") {
        message = detail;
      }
    } catch {
      /* ignore parse errors */
    }
    throw new ApiRequestError(message, res.status, code, payload);
  }

  if (res.status === 204) return undefined as unknown as T;
  const json = await res.json();
  return ("data" in json ? json.data : json) as T;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: HeadersInit,
): Promise<T> {
  const res = await fetchApi(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (!res.ok) {
    const recoveryMessage = recoverUnauthorizedAdminSession(res.status, path);
    if (recoveryMessage) throw new Error(recoveryMessage);
    let message = `HTTP ${res.status}`;
    let payload: unknown;
    let code: string | undefined;
    try {
      const data = await res.json();
      payload = data;
      const detail = data?.error?.message ?? data?.detail;
      code = data?.error?.code ?? data?.detail?.code;
      if (Array.isArray(detail)) {
        message = detail
          .map((e: { msg?: string }) => e.msg ?? String(e))
          .join("; ");
      } else if (typeof detail === "string") {
        message = detail;
      }
    } catch {
      /* ignore parse errors */
    }
    throw new ApiRequestError(message, res.status, code, payload);
  }

  if (
    method !== "GET" &&
    path.startsWith("/products") &&
    typeof window !== "undefined"
  )
    window.dispatchEvent?.(new Event("catalog-products-changed"));
  // 204 No Content
  if (res.status === 204) return undefined as unknown as T;

  const json = await res.json();
  // FastAPI wraps responses in { success, data } envelope
  return ("data" in json ? json.data : json) as T;
}

export function apiRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: HeadersInit,
): Promise<T> {
  return request<T>(method, path, body, extraHeaders);
}

export const runtimeSurfaceApi = {
  resolve: () => get<ApiRuntimeHostSurface>("/runtime/host-surface"),
};

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body: unknown) => request<T>("POST", path, body);
const postForm = <T>(
  path: string,
  body: FormData,
  extraHeaders?: HeadersInit,
) => requestForm<T>("POST", path, body, extraHeaders);
const put = <T>(path: string, body: unknown) => request<T>("PUT", path, body);
const patch = <T>(path: string, body: unknown) =>
  request<T>("PATCH", path, body);
const del = <T>(path: string) => request<T>("DELETE", path);

function rememberOrderAccess(order: {
  id: string;
  delivery_phone?: string | null;
  customer_id?: string | null;
}) {
  try {
    sessionStorage.setItem(
      `order_access:${order.id}`,
      JSON.stringify({
        customer_id: order.customer_id ?? null,
      }),
    );
  } catch {
    /* ignore storage errors */
  }
}

function orderAccessHeaders(orderId: string): HeadersInit {
  const headers: Record<string, string> = {};
  try {
    const raw = sessionStorage.getItem(`order_access:${orderId}`);
    if (raw) {
      const access = JSON.parse(raw) as { customer_id?: string | null };
      Object.assign(
        headers,
        customerAccessHeaders(access.customer_id ?? undefined),
      );
    } else {
      Object.assign(headers, customerAccessHeaders());
    }
  } catch {
    Object.assign(headers, customerAccessHeaders());
  }
  return headers;
}

function customerAccessHeaders(customerId?: string): HeadersInit {
  try {
    const token = sessionStorage.getItem("customer_access_token");
    const raw = localStorage.getItem("customer");
    if (!token || !raw) return {};
    const customer = JSON.parse(raw) as {
      id?: string;
      phone?: string | null;
      email?: string | null;
    };
    if (customerId && customer.id !== customerId) return {};

    return { Authorization: `Bearer ${token}` };
  } catch {
    return {};
  }
}

function paymentMutationHeaders(
  orderId: string,
  operation: string,
): HeadersInit {
  const headers = new Headers(orderAccessHeaders(orderId));
  const storageKey = `payment_idempotency:${operation}:${orderId}`;
  let key = sessionStorage.getItem(storageKey);
  if (!key) {
    key =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    sessionStorage.setItem(storageKey, key);
  }
  headers.set("Idempotency-Key", key);
  return headers;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ApiProductSize {
  id: string;
  product_id: string;
  label: string;
  description: string | null;
  price: number;
  is_default: boolean;
  sort_order: number;
  active: boolean;
  created_at: string;
}

export interface ApiProductCrustType {
  id: string;
  product_id: string;
  option_kind: "dough" | "border";
  name: string;
  price_addition: number;
  active: boolean;
  sort_order: number;
  created_at: string;
}

export interface ApiGlobalCatalogItem {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  price_addition: number;
  sort_order: number;
  active: boolean;
  is_default?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiProductCatalogConfiguration {
  product_id: string;
  sizes: string[];
  size_prices: Record<string, number>;
  dough_types: string[];
  crusts: string[];
}

export interface ApiProductDrinkVariant {
  id: string;
  product_id: string;
  name: string;
  price_addition: number;
  active: boolean;
  sort_order: number;
  created_at: string;
}

export interface ApiProductCategory {
  id: string;
  parent_id: string | null;
  name: string;
  active: boolean;
  sort_order: number;
  enable_sizes?: boolean;
  enable_product_options?: boolean;
  enable_recipe?: boolean;
  enable_dough?: boolean;
  enable_border?: boolean;
  enable_promotions?: boolean;
  created_at: string;
  updated_at: string;
}

export type ApiProductCategoryCapabilityKey =
  | "enable_sizes"
  | "enable_product_options"
  | "enable_recipe"
  | "enable_dough"
  | "enable_border"
  | "enable_promotions";

export type ApiProductCategoryCapabilities = Partial<
  Record<ApiProductCategoryCapabilityKey, boolean>
>;

/**
 * Category capabilities may arrive flattened on the product or nested under
 * category_capabilities while older API responses still omit them entirely.
 * Returning null lets callers preserve the legacy behavior in that case.
 */
export function getProductCategoryCapabilities(
  source?:
    | (Partial<ApiProductCategory> & {
        category_capabilities?: ApiProductCategoryCapabilities | null;
        categoryCapabilities?: ApiProductCategoryCapabilities | null;
      })
    | null,
): ApiProductCategoryCapabilities | null {
  if (!source) return null;
  const nested =
    source.category_capabilities ?? source.categoryCapabilities ?? {};
  const resolved = {} as ApiProductCategoryCapabilities;
  const keys: ApiProductCategoryCapabilityKey[] = [
    "enable_sizes",
    "enable_product_options",
    "enable_recipe",
    "enable_dough",
    "enable_border",
    "enable_promotions",
  ];
  let found = false;
  for (const key of keys) {
    const value = nested[key] ?? source[key];
    if (typeof value === "boolean") {
      resolved[key] = value;
      found = true;
    }
  }
  return found ? resolved : null;
}

export type ApiProductOptionSelectionType =
  | "single"
  | "multiple"
  | "quantity"
  | "text";

export interface ApiProductOption {
  id: string;
  group_id: string;
  name: string;
  price_addition: number;
  sort_order: number;
  active: boolean;
}

export interface ApiProductOptionGroup {
  id: string;
  product_id: string;
  key: string;
  name: string;
  selection_type: ApiProductOptionSelectionType;
  required: boolean;
  min_selections: number;
  max_selections: number;
  sort_order: number;
  active: boolean;
  options: ApiProductOption[];
}

export interface ApiHomeCatalogConfig {
  id: string;
  mode: "all" | "categories" | "products";
  selected_categories: string; // JSON string
  selected_product_ids: string; // JSON string
  show_promotions: boolean;
  show_promotions_link: boolean;
  updated_at: string;
}

export interface ApiProduct {
  id: string;
  name: string;
  description: string;
  price: number;
  icon: string;
  category: string | null;
  subcategory: string | null;
  category_id?: string | null;
  subcategory_id?: string | null;
  category_capabilities?: ApiProductCategoryCapabilities | null;
  categoryCapabilities?: ApiProductCategoryCapabilities | null;
  enable_sizes?: boolean;
  enable_product_options?: boolean;
  enable_recipe?: boolean;
  enable_dough?: boolean;
  enable_border?: boolean;
  enable_promotions?: boolean;
  product_type: string | null; // "pizza" | "drink" | "other"
  rating: number;
  active: boolean;
  visible_delivery?: boolean;
  visible_dine_in?: boolean;
  show_crust_options?: boolean;
  delivery_price?: number | null;
  dine_in_price?: number | null;
  created_at: string;
  updated_at: string;
  sizes?: ApiProductSize[];
  crust_types?: ApiProductCrustType[];
  drink_variants?: ApiProductDrinkVariant[];
  option_groups?: ApiProductOptionGroup[];
  standard_price?: number | null;
  current_price?: number | null;
  promotion_applied?: boolean;
  promotion_id?: string | null;
  promotion_name?: string | null;
  promotion_discount?: number;
  promotion_free_shipping?: boolean;
  promotion_gift_enabled?: boolean;
  promotion_gift_product_id?: string | null;
  promotion_gift_quantity?: number;
  promotion_gift_name?: string | null;
  promotion_gift_icon?: string | null;
  promotion_blocks_other_coupons?: boolean;
  promotion_landing_page_id?: string | null;
  promotion_landing_slug?: string | null;
  promotion_landing_url?: string | null;
  product_landing_page_id?: string | null;
  product_landing_slug?: string | null;
  product_landing_url?: string | null;
  best_seller_badge_mode?: "off" | "manual" | "auto";
  show_best_seller_badge?: boolean;
  inventory_available?: boolean;
  inventory_status?:
    | "disabled"
    | "not_configured"
    | "available"
    | "unavailable"
    | string
    | null;
  inventory_unavailable_message?: string | null;
}

/** Public catalog precedence: active promotion landing, permanent product landing, normal product. */
export const getProductLandingUrl = (
  product: Pick<
    ApiProduct,
    "id" | "product_landing_url" | "promotion_landing_url"
  >,
) =>
  product.promotion_landing_url ||
  product.product_landing_url ||
  `/product/${product.id}`;

export interface ApiBestSellerConfig {
  id: string;
  period_days: number;
  top_count: number;
  updated_at: string;
}

export type ProductPromotionDiscountType =
  | "fixed_price"
  | "amount_off"
  | "percent_off";

export interface ApiProductPromotionCombination {
  id?: string;
  promotion_id?: string;
  product_size_id: string | null;
  product_crust_type_id: string | null;
  active: boolean;
  promotional_value: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface ApiProductPromotion {
  id: string;
  product_id: string;
  name: string;
  active: boolean;
  valid_weekdays: number[];
  start_time: string | null;
  end_time: string | null;
  start_date: string | null;
  end_date: string | null;
  discount_type: ProductPromotionDiscountType;
  default_value: number | null;
  free_shipping: boolean;
  gift_enabled: boolean;
  gift_product_id: string | null;
  gift_quantity: number;
  blocks_other_coupons: boolean;
  timezone: string;
  combinations: ApiProductPromotionCombination[];
  created_at: string;
  updated_at: string;
}

export type ApiPromotionLandingStatus = "draft" | "published";
export type ApiPromotionLandingType = "product" | "promotion";
export type ApiPromotionLandingImagePosition =
  | "center"
  | "top"
  | "bottom"
  | "left"
  | "right";
export type ApiPromotionLandingAlignment = "left" | "center" | "right";
export type ApiPromotionLandingOverlay =
  | "dark-gradient"
  | "dark"
  | "light"
  | "brand";
export type ApiPromotionLandingMediaSlot =
  | "image_url"
  | "image_url_2"
  | "video_url";

export interface ApiPromotionLandingPage {
  id: string;
  product_id: string;
  promotion_id: string | null;
  landing_type?: ApiPromotionLandingType;
  title: string;
  subtitle: string | null;
  description: string | null;
  cta_text: string;
  image_url: string | null;
  image_url_2: string | null;
  video_url: string | null;
  media_order: ApiPromotionLandingMediaSlot[];
  image_position: ApiPromotionLandingImagePosition;
  content_alignment: ApiPromotionLandingAlignment;
  overlay_style: ApiPromotionLandingOverlay;
  badge_text: string | null;
  free_shipping_label: string;
  gift_label_prefix: string;
  gift_fallback_label: string;
  active_offer_label: string;
  slug: string;
  status: ApiPromotionLandingStatus;
  is_active: boolean;
  public_url: string;
  product_name: string | null;
  promotion_name: string | null;
  promotion_active_now: boolean;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface ApiPromotionLandingDecision {
  product_id: string;
  promotion_id: string | null;
  landing_page_id: string | null;
  slug: string | null;
  url: string | null;
  should_redirect: boolean;
}

export type ApiPromotionLandingPayload = {
  product_id: string;
  promotion_id?: string | null;
  landing_type: ApiPromotionLandingType;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  cta_text?: string;
  image_url?: string | null;
  image_url_2?: string | null;
  video_url?: string | null;
  media_order?: ApiPromotionLandingMediaSlot[];
  image_position?: ApiPromotionLandingImagePosition;
  content_alignment?: ApiPromotionLandingAlignment;
  overlay_style?: ApiPromotionLandingOverlay;
  badge_text?: string | null;
  free_shipping_label?: string;
  gift_label_prefix?: string;
  gift_fallback_label?: string;
  active_offer_label?: string;
  slug?: string | null;
  status?: ApiPromotionLandingStatus;
  is_active?: boolean;
};

export interface ApiProductPriceQuote {
  standard_price: number;
  final_price: number;
  promotion_applied: boolean;
  promotion_id: string | null;
  promotion_name: string | null;
  discount_amount: number;
  discount_type: ProductPromotionDiscountType | null;
  free_shipping: boolean;
  gift_enabled: boolean;
  gift_product_id: string | null;
  gift_quantity: number;
  gift_name: string | null;
  gift_icon: string | null;
  blocks_other_coupons: boolean;
  promotion_blocked: boolean;
  promotion_block_reason: string | null;
}

export interface ApiPromotion {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  icon: string;
  validity_text: string | null;
  active: boolean;
  valid_from: string | null;
  valid_until: string | null;
}

export interface ApiMultiFlavorsConfig {
  id: string;
  max_flavors: 2 | 3;
  pricing_rule: "most_expensive" | "average" | "proportional";
  flavor_category_filters: string[];
  updated_at: string;
}

export interface ApiCoupon {
  id: string;
  code: string;
  description: string | null;
  icon: string;
  coupon_type: "percentage" | "fixed";
  discount_value: number;
  min_order_value: number;
  max_uses: number | null;
  max_uses_per_customer: number | null;
  used_count: number;
  starts_at: string | null;
  ends_at: string | null;
  expiry_date: string | null;
  free_shipping: boolean;
  gift_enabled: boolean;
  gift_product_id: string | null;
  gift_quantity: number;
  stackable: boolean;
  public_profile: boolean;
  used_by_customer?: boolean;
  active: boolean;
  campaign_id: string | null;
  trigger_automation_id: string | null;
  created_at: string;
}

export interface ApiCouponInput {
  code?: string;
  description?: string | null;
  icon?: string;
  coupon_type?: ApiCoupon["coupon_type"];
  discount_value?: number;
  min_order_value?: number;
  max_uses?: number | null;
  max_uses_per_customer?: number | null;
  starts_at?: string | null;
  ends_at?: string | null;
  expiry_date?: string | null;
  free_shipping?: boolean;
  gift_enabled?: boolean;
  gift_product_id?: string | null;
  gift_quantity?: number;
  stackable?: boolean;
  public_profile?: boolean;
  campaign_id?: string | null;
  trigger_automation_id?: string | null;
  active?: boolean;
}

export interface ApiCouponGift {
  product_id: string;
  name: string;
  icon: string | null;
  quantity: number;
  unit_price: number;
  original_price: number;
  is_gift: boolean;
  gift_reason: string;
  coupon_id?: string | null;
  coupon_code?: string | null;
  promotion_id?: string | null;
  promotion_name?: string | null;
}

export interface ApiCouponApply {
  valid: boolean;
  coupon_id: string | null;
  coupon_code: string | null;
  discount_amount: number;
  free_shipping: boolean;
  delivery_fee_original: number;
  delivery_fee_discount: number;
  delivery_fee_final: number;
  free_shipping_applied: boolean;
  gift: ApiCouponGift | null;
  message: string;
}

export interface ApiCouponUsage {
  id: string;
  coupon_id: string;
  customer_id: string | null;
  phone: string | null;
  order_id: string | null;
  created_at: string;
}

export type ApiStoreNotificationPage = "home" | "cardapio" | "product" | "cart";
export type ApiStoreNotificationStatus = "active" | "paused";
export type ApiStoreNotificationType = "manual" | "fomento";
export type ApiStoreNotificationPriority = "low" | "medium" | "high";

export interface ApiStoreNotificationSettings {
  id: string;
  enabled: boolean;
  real_orders_enabled: boolean;
  real_percentage: number;
  manual_percentage: number;
  initial_delay_seconds: number;
  min_delay_seconds: number;
  max_delay_seconds: number;
  default_display_seconds: number;
  prevent_same_product_sequence: boolean;
  prevent_same_neighborhood_sequence: boolean;
  only_during_store_hours: boolean;
  allowed_pages: ApiStoreNotificationPage[];
  created_at: string;
  updated_at: string;
}

export interface ApiStoreNotificationCaptured {
  id: string;
  order_id: string | null;
  customer_id: string | null;
  product_id: string | null;
  product_name: string | null;
  product_image: string | null;
  neighborhood: string | null;
  buyer_name: string | null;
  order_time: string | null;
  status: "pending" | "activated" | "discarded";
  created_at: string;
}

export interface ApiStoreNotificationInput {
  type: ApiStoreNotificationType;
  status: ApiStoreNotificationStatus;
  internal_name: string;
  display_name: string;
  product_id: string;
  neighborhood?: string | null;
  template_text: string;
  priority: ApiStoreNotificationPriority;
  weight: number;
  display_seconds: number;
  purchase_minutes_ago: number;
  clear_after_view: boolean;
  start_time: string;
  end_time: string;
  start_date?: string | null;
  end_date?: string | null;
  weekdays: number[];
}

export interface ApiStoreNotification extends ApiStoreNotificationInput {
  id: string;
  product_name: string | null;
  product_icon: string | null;
  impressions_count: number;
  last_displayed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiStoreNotificationSummary {
  active_notifications: number;
  manual_notifications: number;
  real_impressions: number;
  total_impressions: number;
}

export interface ApiStoreNotificationImportError {
  row: number;
  message: string;
}

export interface ApiStoreNotificationImportResult {
  created_count: number;
  skipped_count: number;
  errors: ApiStoreNotificationImportError[];
  notifications: ApiStoreNotification[];
}

export interface ApiStoreNotificationNext {
  source_type: "real" | "manual";
  notification_id: string | null;
  order_id: string | null;
  product_id: string | null;
  product_name: string;
  product_image: string | null;
  neighborhood: string | null;
  message: string;
  display_seconds: number;
  purchase_minutes_ago: number;
}

export interface ApiStoreNotificationNextEnvelope {
  notification: ApiStoreNotificationNext | null;
  next_delay_seconds: number;
  initial_delay_seconds: number;
}

export interface TrafficCampaign {
  id: string;
  name: string;
  platform: "meta" | "google" | "tiktok" | "manual" | string;
  status: "draft" | "active" | "paused" | "ended" | string;
  daily_budget: number | null;
  total_budget: number | null;
  start_date: string | null;
  end_date: string | null;
  product_id: string | null;
  coupon_id: string | null;
  destination_url: string | null;
  notes: string | null;
  // Comma-separated weekday numbers "0"=Sun … "6"=Sat. null = every day.
  active_weekdays: string | null;
  // ID da linha em ads_pixels vinculada a esta campanha
  pixel_id: string | null;
  // Eventos do pixel separados por vírgula: "PageView,InitiateCheckout,Purchase"
  pixel_events: string | null;
  created_at: string;
  updated_at: string;
}

export interface CampaignLink {
  id: string;
  campaign_id: string;
  name: string | null;
  destination_url: string;
  final_url: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  active: boolean;
  created_at: string;
}

export interface PaidTrafficDashboard {
  spend: number;
  revenue: number;
  estimated_profit: number;
  roas: number;
  roi: number;
  cpa: number;
  average_ticket: number;
  conversion_rate: number;
  orders: number;
  paid_orders: number;
  visitors: number;
  carts: number;
  abandoned_carts: number;
  by_campaign: Array<Record<string, any>>;
  by_platform: Array<Record<string, any>>;
  by_day: Array<Record<string, any>>;
}

export interface PaidTrafficRealtimeEvent {
  id: string;
  visitor_id: string;
  session_id: string | null;
  event_type: string;
  page: string | null;
  product_id: string | null;
  product_name: string | null;
  metadata: Record<string, unknown> | null;
  city: string | null;
  device: string | null;
  browser: string | null;
  created_at: string;
}

export interface PaidTrafficRealtimeVisitor {
  id: string;
  city: string | null;
  state: string | null;
  country: string | null;
  device: string | null;
  browser: string | null;
  operating_system: string | null;
  sessions: number;
  pageviews: number;
  orders: number;
  current_page: string | null;
  current_event: string | null;
  current_event_at: string | null;
  last_seen: string;
  is_online: boolean;
  latitude: number | null;
  longitude: number | null;
  location_accuracy_m: number | null;
}

export interface PaidTrafficRealtime {
  generated_at: string;
  window_minutes: number;
  online_visitors: number;
  active_sessions: number;
  total_events: number;
  last_event_at: string | null;
  visitors: PaidTrafficRealtimeVisitor[];
  events: PaidTrafficRealtimeEvent[];
  event_counts: Array<{ name: string; count: number }>;
  devices: Array<{ name: string; count: number }>;
  cities: Array<{ name: string; count: number }>;
}

export type MarketingVisitorsPeriod = "today" | "7d" | "30d" | "90d";

export interface MarketingVisitorData {
  period?: string;
  date_from?: string;
  date_to?: string;
  visitors_today: number;
  online_visitors: number;
  online_registered_customers?: number;
  total_sessions: number;
  total_events: number;
  bounce_rate?: number;
  avg_session_duration?: number;
  recent_visitors: Array<{
    id: string;
    city: string;
    neighborhood?: string | null;
    browser: string;
    device: string;
    sessions: number;
    pageviews: number;
    last_seen: string;
    status?: "online" | "offline";
    is_online?: boolean;
    latitude?: number | null;
    longitude?: number | null;
    location_accuracy_m?: number | null;
    location_captured_at?: string | null;
  }>;
  common_events: Array<{ name: string; count: number }>;
  utm_breakdown?: Array<{
    source: string;
    medium: string | null;
    campaign: string | null;
    sessions: number;
    conversions: number;
  }>;
  devices?: Array<{ device_type: string; count: number; pct: number }>;
  top_products?: Array<{
    product_name: string;
    views: number;
    add_to_cart: number;
    orders: number;
  }>;
  funnel?: Array<{ label: string; value: number }>;
}

export interface AdIntegration {
  id: string;
  platform: string;
  status: string;
  account_name: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CampaignSettings {
  id: string;
  attribution_window_days: number;
  attribution_model: string;
  default_margin: number;
  target_roas: number;
  tracking_enabled: boolean;
  updated_at: string;
}

// ── Campaigns ─────────────────────────────────────────────────────────────────

export type CampaignStatus = "draft" | "active" | "paused" | "ended";
export type CampaignType = "exclusive_page" | "products_promo";
export type CpDiscountType = "percentage" | "fixed";
export type KitType = "kit" | "product" | "item";
export type CampaignHighlightType = "product" | "category" | "kit" | "strategic_campaign" | "informational";

export interface ApiCampaign {
  id: string;
  name: string;
  description: string | null;
  status: CampaignStatus;
  start_at: string | null;
  end_at: string | null;
  banner: string | null;
  slug: string;
  campaign_type: CampaignType;
  display_title: string | null;
  display_subtitle: string | null;
  display_order: number;
  published: boolean;
  active_days: string | null;
  card_bg_color: string | null;
  media_type: string | null;
  video_url: string | null;
  product_id: string | null;
  highlight_type: CampaignHighlightType | null;
  highlight_id: string | null;
  highlight_url?: string | null;
  is_clickable?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiCampaignProduct {
  id: string;
  campaign_id: string;
  product_id: string | null;
  kit_id: string | null;
  promotional_price: number | null;
  discount_type: CpDiscountType | null;
  discount_value: number | null;
  active: boolean;
  created_at: string;
}

export interface ApiKitItem {
  id: string;
  kit_id: string;
  product_id: string;
  quantity: number;
}

export interface ApiPromotionalKit {
  id: string;
  name: string;
  slug: string | null;
  description: string | null;
  icon: string;
  kit_type: KitType;
  price_original: number;
  price_promotional: number;
  discount_type: CpDiscountType | null;
  discount_value: number | null;
  valid_until: string | null;
  active: boolean;
  image_url: string | null;
  video_url: string | null;
  created_at: string;
  updated_at: string;
  items: ApiKitItem[];
}

export type StrategicCampaignStatus =
  | "draft"
  | "scheduled"
  | "active"
  | "paused"
  | "sold_out"
  | "ended"
  | "archived";

export type StrategicOfferReferenceType =
  | "product"
  | "kit"
  | "subcategory"
  | "mixed_subcategories";
export type StrategicOfferPricingStrategy =
  | "catalog"
  | "percentage"
  | "fixed_discount"
  | "fixed_price";

export interface StrategicOfferComponent {
  subcategory_id: string | null;
  kit_id?: string | null;
  quantity: number;
  allow_repeated_products?: boolean;
  restrictions?: Record<string, unknown> | null;
}

export interface StrategicOfferSelectionGroup {
  category_id: string;
  subcategory_ids: string[];
  product_ids?: string[];
  quantity: number;
}

export interface ApiStrategicOfferConfig extends Record<string, unknown> {
  reference_type?: StrategicOfferReferenceType;
  components?: StrategicOfferComponent[];
  selection_groups?: StrategicOfferSelectionGroup[];
  pricing_strategy?: StrategicOfferPricingStrategy;
  discount_percent?: number | null;
  discount_amount?: number | null;
  fixed_promotional_price?: number | null;
}

export interface ApiAvailableStrategicCampaign {
  id: string;
  name: string;
  commercial_name: string;
  slug: string;
  published_version: number;
  offers_available: number;
}

export interface ApiStrategicOfferConfigurationStep {
  key: string;
  step_key?: string;
  position: number;
  subcategory_id: string;
  subcategory_name?: string;
  eligible_products: ApiProduct[];
  restrictions?: Record<string, unknown>;
}

export interface ApiStrategicOfferConfiguration {
  offer_id: string;
  campaign_id: string;
  campaign_version: number;
  composition_revision: number;
  selection_quantity?: number | null;
  reference_type: StrategicOfferReferenceType;
  pricing_strategy: "catalog" | StrategicOfferPricingStrategy;
  price_range: {
    minimum: number;
    maximum: number;
    original_minimum?: number;
    original_maximum?: number;
    fixed_promotional: number | null;
  };
  steps: ApiStrategicOfferConfigurationStep[];
}

export interface StrategicCommercialConfig {
  sales_mode: "immediate" | "preorder" | "hybrid";
  allow_when_store_closed: boolean;
  require_scheduled_order: boolean;
  min_lead_minutes: number;
  max_lead_days: number | null;
  allowed_payment_methods: Array<
    "pix" | "credit_card" | "debit_card" | "pay_on_delivery"
  >;
}

export interface ApiStrategicCampaignAvailabilitySlot {
  id: string;
  offer_id: string | null;
  label: string | null;
  starts_at: string;
  ends_at: string;
  local_date: string;
  capacity_total: number;
  capacity_used: number;
  remaining_capacity: number;
  blocked: boolean;
  schedule_available: boolean;
  available: boolean;
  unavailable_reason: "capacity_exhausted" | "blocked" | "outside_store_schedule" | "ended" | null;
}

export interface ApiStrategicCampaignAvailability {
  campaign_id: string;
  offer_id: string | null;
  timezone: string;
  generated_at: string;
  dates: Array<{ date: string; slots: ApiStrategicCampaignAvailabilitySlot[] }>;
}

export interface StrategicMarketingConfig {
  planned_budget: number | null;
  traffic_campaign_id: string | null;
  attribution_window_days: number;
}

export interface StrategicCampaignMetrics {
  campaign_id: string;
  campaign_name: string;
  period: { date_from: string; date_to: string };
  funnel: {
    views: number;
    offer_clicks: number;
    offer_scrolls: number;
    checkout_starts: number;
    sessions: number;
    paid_orders: number;
  };
  revenue: number;
  planned_budget: number | null;
  spend: number | null;
  roas: number | null;
  conversion_rate: number | null;
  attribution: {
    source: string;
    spend_source: string | null;
    warning: string | null;
  };
}

export interface ApiStrategicOffer {
  id: string;
  campaign_id: string;
  code: string;
  title: string;
  description: string | null;
  product_id: string | null;
  kit_id: string | null;
  reference_type: StrategicOfferReferenceType;
  components: StrategicOfferComponent[];
  pricing_strategy: StrategicOfferPricingStrategy;
  discount_percent: number | null;
  discount_amount: number | null;
  fixed_promotional_price: number | null;
  composition_revision: number;
  selection_quantity?: number | null;
  selection_groups?: StrategicOfferSelectionGroup[] | null;
  price_original: number;
  price_promotional: number;
  active: boolean;
  display_order: number;
  quantity_limit: number | null;
  max_per_customer: number | null;
  sales_starts_at: string | null;
  sales_ends_at: string | null;
  show_when_sold_out: boolean;
  available?: boolean;
  remaining_quantity?: number | null;
  button_text: string | null;
  image_desktop_url: string | null;
  image_mobile_url: string | null;
  badge_text: string | null;
  highlighted: boolean;
  config: ApiStrategicOfferConfig;
  archived_at: string | null;
}

export interface ApiStrategicCampaign {
  id: string;
  name: string;
  commercial_name: string | null;
  slug: string;
  description: string | null;
  status: StrategicCampaignStatus;
  starts_at: string | null;
  ends_at: string | null;
  visual_config: Record<string, unknown>;
  commercial_config: StrategicCommercialConfig;
  marketing_config: StrategicMarketingConfig;
  published_version: number | null;
  offers: ApiStrategicOffer[];
}

export interface ApiStrategicCapacitySlot {
  id: string;
  campaign_id: string;
  offer_id: string | null;
  label: string | null;
  starts_at: string;
  ends_at: string;
  capacity_total: number;
  capacity_used: number;
  blocked: boolean;
  created_at: string;
  updated_at: string;
}

export interface StrategicCapacitySlotCreate {
  offer_id?: string | null;
  label?: string | null;
  starts_at: string;
  ends_at: string;
  capacity_total: number;
  blocked?: boolean;
}

export type StrategicCapacitySlotUpdate = Partial<
  Omit<StrategicCapacitySlotCreate, "offer_id">
>;

export type StrategicReservationStatus =
  | "held"
  | "confirmed"
  | "released"
  | "expired"
  | "cancelled";
export type StrategicReservationPaymentMode = "no_payment" | "partial" | "full";

export interface ApiStrategicReservation {
  id: string;
  campaign_id: string;
  offer_id: string | null;
  slot_id: string;
  customer_reference: string;
  quantity: number;
  status: StrategicReservationStatus;
  payment_mode: StrategicReservationPaymentMode;
  amount_total: number;
  amount_paid: number;
  order_id: string | null;
  operational_released_at: string | null;
  idempotency_key: string;
  expires_at: string | null;
  confirmed_at: string | null;
  released_at: string | null;
  release_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface StrategicReservationCreate {
  slot_id: string;
  offer_id?: string | null;
  customer_reference: string;
  quantity: number;
  payment_mode: StrategicReservationPaymentMode;
  amount_total: number;
  amount_paid: number;
  hold_minutes: number;
  idempotency_key: string;
}

export interface StrategicReservationExpirationResult {
  expired_count: number;
  reservation_ids: string[];
}

export type StrategicOfferInput = Omit<
  ApiStrategicOffer,
  | "id"
  | "campaign_id"
  | "active"
  | "config"
  | "archived_at"
  | "composition_revision"
> & {
  config?: ApiStrategicOfferConfig;
};

export type { OperationalDrink } from "./operationalDrinks";
import type { OperationalDrink } from "./operationalDrinks";

export interface ApiOrderItem {
  product_type?: string | null;
  is_drink?: boolean;
  selected_border_id?: string | null;
  selected_border_name?: string | null;
  selected_drink_variant_id?: string | null;
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  selected_size: string;
  selected_size_id?: string | null;
  flavor_division: number;
  flavor_count?: number;
  selected_crust_type_id?: string | null;
  selected_crust_type: string | null;
  selected_drink_variant: string | null;
  notes: string | null;
  flavors: { product_id: string; name: string; price: number; icon: string }[];
  add_ons: string[];
  unit_price: number;
  final_price: number;
  standard_unit_price?: number | null;
  applied_unit_price?: number | null;
  promotion_id?: string | null;
  promotion_name?: string | null;
  promotion_discount?: number;
  promotion_applied?: boolean;
  promotion_blocked?: boolean;
  promotion_block_reason?: string | null;
  original_price?: number | null;
  is_gift?: boolean;
  gift_reason?: string | null;
  coupon_id?: string | null;
  coupon_code?: string | null;
}

export type OrderStatus =
  | "pending"
  | "waiting_payment"
  | "paid"
  | "aguardando_pagamento"
  | "pago"
  | "pagamento_recusado"
  | "pagamento_expirado"
  | "preparing"
  | "ready_for_pickup"
  | "on_the_way"
  | "delivered"
  | "cancelled"
  | "refunded";

export type ApiPaymentSettlementStatus =
  | "processing"
  | "pending"
  | "succeeded"
  | "failed";

export interface ApiPaymentSettlement {
  id: string;
  order_id: string;
  amendment_id: string;
  payment_id: string;
  direction: "charge" | "refund";
  status: ApiPaymentSettlementStatus;
  amount: number;
  provider: string;
  provider_operation_id?: string | null;
  provider_status?: string | null;
  checkout_url?: string | null;
  qr_code_text?: string | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiOrderAmendment {
  id: string;
  order_id: string;
  revision: number;
  actor_id: string;
  actor_name: string;
  reason: string;
  state: string;
  before_snapshot: Record<string, unknown>;
  after_snapshot: Record<string, unknown>;
  created_at: string;
}

export type PartnerOrderOrigin = "own" | "partner_99" | "ifood" | "keeta";

export interface PartnerIdentification {
  order_origin: PartnerOrderOrigin;
  display_name: string;
  logo_url?: string | null;
  enabled: boolean;
}

export interface PartnerIdentificationResponse {
  partners: PartnerIdentification[];
}

export interface OrderIdentification {
  code: PartnerOrderOrigin | string;
  display_name: string;
  logo_url?: string | null;
  partner_order_number?: string | null;
}

export interface ApiOrder {
  drinks?: OperationalDrink[];
  has_drinks?: boolean;
  id: string;
  composition_revision?: number;
  order_code: string | null;
  customer_id: string | null;
  delivery_name: string;
  delivery_phone: string;
  delivery_street: string;
  delivery_city: string;
  delivery_complement: string | null;
  status: OrderStatus;
  subtotal: number;
  shipping_fee: number;
  delivery_fee_original?: number;
  delivery_fee_discount?: number;
  delivery_fee_final?: number;
  free_shipping_applied?: boolean;
  discount: number;
  total: number;
  estimated_time: number;
  loyalty_points_earned: number;
  is_scheduled?: boolean;
  scheduled_for?: string | null;
  coupon_id: string | null;
  sales_channel?: string;
  fulfillment_type?: "delivery" | "dine_in" | string | null;
  table_id?: string | null;
  table_session_id?: string | null;
  pedido_status?: OrderStatus;
  payment_status?: ApiPayment["status"] | "pending";
  payment_method?: ApiPayment["method"] | null;
  payment_provider?: string | null;
  pay_on_delivery?: boolean;
  delivery_payment_method?: "cash" | "card" | string | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
  cash_change_amount?: number | null;
  external_reference?: string | null;
  order_origin?: PartnerOrderOrigin | string | null;
  partner_order_number?: string | null;
  partner_logo_url?: string | null;
  order_identification?: OrderIdentification | null;
  items: ApiOrderItem[];
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  preparation_started_at: string | null;
  out_for_delivery_at: string | null;
  delivered_at: string | null;
  target_delivery_minutes: number;
  total_time_minutes: number | null;
  preparation_time_minutes: number | null;
  delivery_time_minutes: number | null;
  cancelled_by?: "customer" | "admin" | "system" | null;
  cancellation_reason?: string | null;
  cancelled_at?: string | null;
  delivery?: {
    id: string;
    status: string;
    delivery_person_id?: string | null;
    delivery_person_name?: string | null;
    confirmation_code?: string | null;
    confirmed_by_code_at?: string | null;
    assigned_at?: string | null;
    picked_up_at?: string | null;
    delivered_at?: string | null;
    problem_report?: string | null;
    problem_reported_at?: string | null;
    problem_resolved_at?: string | null;
    admin_resolution_note?: string | null;
    rating?: number | null;
    rating_comment?: string | null;
  } | null;
}

export type CustomerReviewType = "order" | "item" | "product" | "delivery";
export type CustomerReviewStatus = "pending" | "approved" | "rejected";
export interface ApiCustomerReview {
  id: string;
  tenant_id: string;
  order_id: string;
  order_item_id: string | null;
  product_id: string | null;
  delivery_id: string | null;
  customer_id: string | null;
  review_type: CustomerReviewType;
  rating: number;
  comment: string | null;
  author_name: string | null;
  status: CustomerReviewStatus;
  source: string;
  moderation_note: string | null;
  created_at: string;
  updated_at: string;
  product_name?: string | null;
  order_code?: string | null;
  moderated_by_admin_id?: string | null;
  moderated_at?: string | null;
}

export interface ApiCustomerReviewAdminCreate {
  order_id: string;
  review_type: CustomerReviewType;
  rating: number;
  order_item_id?: string | null;
  product_id?: string | null;
  delivery_id?: string | null;
  comment?: string | null;
  author_name?: string | null;
  status?: CustomerReviewStatus;
}

export interface ApiCustomerReviewModeration {
  status: CustomerReviewStatus;
  moderation_note?: string | null;
}

export interface ApiCustomerDeliveryLocation {
  order_id: string;
  delivery_status: string | null;
  available: boolean;
  latitude: number | null;
  longitude: number | null;
  captured_at: string | null;
  max_age_seconds: number;
}

export type MarketplaceProvider = "partner_99" | "ifood" | "keeta";
export type MarketplaceSettlementStatus =
  | "expected"
  | "partially_received"
  | "received"
  | "divergent"
  | "cancelled"
  | "quarantined";

export interface ApiMarketplaceSettlementInput {
  provider: MarketplaceProvider;
  gross_amount: number;
  store_discount_amount?: number;
  marketplace_discount_amount?: number;
  delivery_fee?: number;
  service_fee?: number;
  commission_amount?: number;
  tax_amount?: number;
  expected_net_amount: number;
  received_net_amount?: number;
  status?: MarketplaceSettlementStatus;
  external_settlement_reference?: string;
  notes?: string;
}

export interface ApiMarketplaceSettlement extends ApiMarketplaceSettlementInput {
  id: string;
  order_id: string;
  expected_net_amount: number;
  received_net_amount: number;
  variance_amount: number;
  status: MarketplaceSettlementStatus;
  external_settlement_reference?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface KdsOrderItem {
  product_type?: string | null;
  is_drink?: boolean;
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  selected_size?: string | null;
  selected_crust_type?: string | null;
  selected_drink_variant?: string | null;
  notes?: string | null;
  add_ons?: string[];
  flavors: Array<{ name: string }>;
  /** Frozen server-side composition used by the kitchen; never calculate gramagens in the UI. */
  recipe?: RecipeCompositionPreview | null;
}

export interface KdsDeliverySummary {
  id: string;
  status: string;
  delivery_person_id?: string | null;
  delivery_person_name?: string | null;
  assigned_at?: string | null;
}

export interface KdsProductionUnit {
  id: string;
  order_item_id: string;
  unit_index: number;
  task_id: string | null;
  state: string;
  station_id?: string;
  operational_stage?: "pizza" | "esfiha" | "forno" | "expedicao" | null;
  version: number;
  dispatch_completed_at?: string | null;
  product_name?: string;
  product_type?: string | null;
}

export interface KdsKitchenOrder {
  drinks?: OperationalDrink[];
  has_drinks?: boolean;
  id: string;
  order_code?: string | null;
  status: OrderStatus;
  fulfillment_type: "delivery" | "pickup" | string;
  sales_channel?: string | null;
  order_origin?: PartnerOrderOrigin | string | null;
  partner_order_number?: string | null;
  partner_logo_url?: string | null;
  order_identification?: OrderIdentification | null;
  notes?: string | null;
  total: number;
  estimated_time: number;
  created_at: string;
  updated_at: string;
  preparation_started_at?: string | null;
  delivery: KdsDeliverySummary | null;
  items: KdsOrderItem[];
  production_units?: KdsProductionUnit[];
}

export interface KdsDispatchOrder extends KdsKitchenOrder {
  delivery_name: string;
  delivery_street: string;
  delivery_city: string;
  delivery_complement?: string | null;
  payment_method?: string | null;
  payment_status?: string | null;
  payment_provider?: string | null;
  pay_on_delivery: boolean;
  delivery_payment_method?: "cash" | "card" | string | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
  cash_change_amount?: number | null;
  can_assign_driver: boolean;
  auto_assignment?: {
    status:
      | "assigned"
      | "unavailable"
      | "disabled"
      | "blocked"
      | "already_assigned"
      | string;
    delivery_person_name?: string | null;
    message?: string | null;
  } | null;
}

export interface KdsDriver {
  id: string;
  name: string;
  status: "available";
  vehicle_type?: "motorcycle" | "bicycle" | "car" | "walking" | null;
  average_rating?: number | null;
}

export type KdsAuditoriaOrigin = "own" | "ifood" | "99food" | "keeta" | string;
export interface KdsAuditoriaQueueEntry {
  order_id: string;
  order_code?: string | null;
  order_origin?: KdsAuditoriaOrigin | null;
  status: string;
  delivery_id: string;
  delivery_status: string;
  delivery_person_id?: string | null;
  ready_for_pickup_at?: string | null;
}
export interface KdsAuditoriaOrderItem {
  id: string;
  quantity: number;
  product_id: string;
  selected_size?: string | null;
  selected_crust_type?: string | null;
  notes?: string | null;
  product_name?: string | null;
}
export interface KdsAuditoriaItemConfirmation {
  order_item_id: string;
  expected_quantity: number;
  confirmed_quantity: number;
  confirmed: boolean;
}
export interface KdsAuditoriaVolume {
  id: string;
  order_item_id: string;
  label_volume_id?: string | null;
  sequence: number;
  confirmed: boolean;
}
export interface KdsAuditoriaOrder {
  order_id: string;
  order_code?: string | null;
  order_origin?: KdsAuditoriaOrigin | null;
  delivery_id: string;
  delivery_status: string;
  audit_id?: string | null;
  audit_status?: string | null;
  audit_items: KdsAuditoriaItemConfirmation[];
  audit_volumes: KdsAuditoriaVolume[];
  audit_evidence?: KdsAuditoriaEvidence[];
  items: KdsAuditoriaOrderItem[];
}
export interface KdsAuditoriaEvidence {
  evidence_id: string;
  audit_id: string;
  asset_id: string;
  idempotent?: boolean;
  evidence_type?: string;
  captured_at?: string | null;
  actor_id?: string | null;
  created_at?: string | null;
  original_filename?: string | null;
  content_type?: string | null;
  byte_size?: number | null;
  visibility?: string | null;
  url?: string | null;
  image_role?: "original" | "processed";
  processing_status?: "not_processed" | "processed" | "failed" | string;
}
export interface KdsAuditoriaHandoff {
  audit_id: string;
  status: string;
  idempotent?: boolean;
  order_id?: string;
}

export interface KdsDispatchResult {
  order: KdsDispatchOrder;
  delivery?: {
    id: string;
    status: string;
    delivery_person_id?: string | null;
    delivery_person_name?: string | null;
  } | null;
}

export type KdsOverviewStage =
  | "waiting_kitchen"
  | "preparing"
  | "ready_unassigned"
  | "assigned_waiting_departure"
  | "in_route";

export interface KdsOverviewCounters {
  waiting_kitchen: number;
  preparing: number;
  ready_unassigned: number;
  assigned_waiting_departure: number;
  in_route: number;
  drivers_available: number;
  drivers_busy: number;
}

export interface KdsOverviewOrder {
  id: string;
  order_code?: string | null;
  order_origin?: PartnerOrderOrigin | string | null;
  partner_order_number?: string | null;
  partner_logo_url?: string | null;
  order_identification?: OrderIdentification | null;
  stage: KdsOverviewStage;
  status: string;
  fulfillment_type: "delivery" | "pickup" | string;
  created_at: string;
  status_started_at: string;
  delivery: {
    status: string;
    driver_name?: string | null;
  } | null;
}

export interface KdsOverview {
  generated_at: string;
  counters: KdsOverviewCounters;
  orders: KdsOverviewOrder[];
}

export interface KdsAnalytics {
  period: string;
  date_from: string;
  date_to: string;
  generated_at: string;
  orders: {
    total: number;
    completed: number;
    status_counts: Record<string, number>;
    stage_counts: Record<string, number>;
  };
  flow_minutes: Record<string, { average: number; samples: number }>;
  production: {
    units: number;
    unit_state_counts: Record<string, number>;
    attempts: number;
    rework_attempts: number;
    completed_attempts: number;
    average_attempt_minutes: number;
  };
  definitions: string[];
}

/** Contratos da estação multioperador. A identidade do operador é sempre
 * derivada da sessão autenticada pelo backend; o cliente só envia comandos
 * versionados e idempotentes. */
export type KdsPresenceState =
  | "offline"
  | "available"
  | "in_production"
  | "paused";

export interface KdsOperatorPresence {
  operator_id: string;
  operator_name: string;
  state: KdsPresenceState;
  station_id?: string | null;
  queue_count: number;
  active_task_id?: string | null;
  updated_at: string;
  version: number;
}

export interface KdsProductionTask {
  id: string;
  requires_oven?: boolean;
  order_id: string;
  order_code?: string | null;
  order_item_id: string;
  unit_index: number;
  state: string;
  station_id?: string;
  operational_stage?: "pizza" | "esfiha" | "forno" | "expedicao" | null;
  version: number;
  priority: number;
  created_at: string;
  started_at?: string | null;
  estimated_seconds?: number | null;
  operator_id?: string | null;
  operator_name?: string | null;
  executable?: boolean;
  product_name?: string | null;
  quantity?: string | null;
  /** Fase 8: cobertura de consumo da tentativa, derivada pelo backend. */
  consumption_mode?:
    | "attempts"
    | "legacy_covered"
    | "not_required"
    | string
    | null;
  consumption_operation_id?: string | null;
  composition_revision_id?: string | null;
  server_time?: string | null;
  stock_requested_at?: string | null;
  stock_check_after?: string | null;
  blocked_reason?: string | null;
}

export interface KdsMyQueue {
  generated_at: string;
  presence: KdsOperatorPresence;
  tasks: KdsProductionTask[];
  available_operators?: KdsOperatorPresence[];
}

export interface KdsHeartbeat {
  server_time: string;
  presence: KdsOperatorPresence;
}

// Label dispatch contracts stay grouped here so the browser-first UI can be
// adjusted independently if a physical print bridge is introduced later.
export interface KdsLabelPrinter {
  id: string;
  name: string;
  description?: string | null;
  system_queue_hint?: string | null;
  printer_type?: string | null;
  connection_type?: string | null;
  manufacturer_model?: string | null;
  network_host?: string | null;
  network_port?: number | null;
  protocol?: string | null;
  max_width_mm?: number | null;
  sector?: string | null;
  dpi: number;
  active: boolean;
  is_default?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface KdsLabelTemplate {
  id: string;
  name: string;
  label_type:
    | "continuous"
    | "gap"
    | "black_mark"
    | "roll"
    | "sheet"
    | "seal"
    | "custom";
  width_mm: number;
  height_mm: number;
  margin_top_mm: number;
  margin_right_mm: number;
  margin_bottom_mm: number;
  margin_left_mm: number;
  gap_mm: number;
  safe_area_mm: number;
  columns: number;
  labels_per_sheet: number;
  orientation: "portrait" | "landscape";
  show_logo: boolean;
  show_printed_at: boolean;
  dpi: number;
  scale_percent: number;
  default_copies: number;
  font_scale_percent: number;
  offset_x_mm: number;
  offset_y_mm: number;
  rotation: number;
  density?: number | null;
  speed?: number | null;
  active: boolean;
  is_default?: boolean;
  printer_ids: string[];
  created_at?: string;
  updated_at?: string;
}

export interface KdsLabelSettings {
  default_printer_id?: string | null;
  default_template_id?: string | null;
  include_drinks: boolean;
  require_reprint_reason: boolean;
  confirmation_required: boolean;
  batch_printing: boolean;
  updated_at?: string;
}

export interface KdsLabelVolume {
  id?: string;
  sequence: number;
  total_volumes: number;
  order_item_id: string;
  unit_index: number;
  volume_index: number;
  product_id: string;
  product_name: string;
  product_description?: string | null;
  quantity: number;
  selected_size?: string | null;
  selected_crust_type?: string | null;
  selected_drink_variant?: string | null;
  notes?: string | null;
  add_ons: string[];
  flavors: Array<{ name: string } | string>;
  qr_payload?: string | null;
}

export interface KdsLabelPreview {
  order: {
    id: string;
    order_code?: string | null;
    status: string;
    fulfillment_type: string;
    customer_name?: string | null;
    notes?: string | null;
    order_origin?: string | null;
    partner_order_number?: string | null;
    partner_logo_url?: string | null;
    order_identification?: {
      display_name?: string;
      logo_url?: string | null;
    } | null;
  };
  restaurant: { name: string; logo_url?: string | null };
  version: {
    id: string;
    number: number;
    fingerprint: string;
    created_at: string;
  };
  printer?: KdsLabelPrinter | null;
  template: KdsLabelTemplate;
  volumes: KdsLabelVolume[];
  volume_count: number;
  is_first_print: boolean;
  previous_print_count: number;
  receipt?: { qr_payload?: string | null };
}

export interface KdsLabelPrintJob {
  id: string;
  order_id: string;
  label_version_id: string;
  printer_id?: string | null;
  template_id?: string | null;
  job_type: "print" | "reprint" | string;
  copies: number;
  reason?: string | null;
  result_status: string;
  created_at: string;
  actor_name?: string | null;
  printer_name?: string | null;
  template_name?: string | null;
  transport_status?: "enqueued" | "sent" | "confirmed" | "error";
  last_error?: string | null;
}

export interface KdsLabelPrintResult {
  job: KdsLabelPrintJob;
  preview: KdsLabelPreview;
}

export interface KdsLabelTestPreview {
  test: true;
  printer: KdsLabelPrinter;
  template: KdsLabelTemplate;
  content: { title: string; large_number: string; generated_at: string };
  print_area: {
    width_mm: number;
    height_mm: number;
    dpi: number;
    margins_mm: { top: number; right: number; bottom: number; left: number };
    safe_area_mm: number;
    offset_x_mm: number;
    offset_y_mm: number;
  };
}

export type KdsLabelPrinterInput = Pick<KdsLabelPrinter, "name"> &
  Partial<Omit<KdsLabelPrinter, "id" | "name" | "created_at" | "updated_at">>;
export type KdsLabelTemplateInput = Pick<
  KdsLabelTemplate,
  "name" | "width_mm" | "height_mm"
> &
  Partial<
    Omit<
      KdsLabelTemplate,
      "id" | "name" | "width_mm" | "height_mm" | "created_at" | "updated_at"
    >
  >;

export interface KdsLabelPrintInput {
  printer_id?: string | null;
  template_id?: string | null;
  copies: number;
  idempotency_key: string;
}

export interface KdsLabelVolumeRule {
  id: string;
  scope_type: "product" | "category";
  scope_value: string;
  volumes_per_unit: number;
  active: boolean;
  created_at?: string;
  updated_at?: string;
}

export type KdsLabelVolumeRuleInput = Pick<
  KdsLabelVolumeRule,
  "scope_type" | "scope_value" | "volumes_per_unit" | "active"
>;

/** Endpoints operacionais mínimos usados pelas estações KDS touch. */
export const kdsApi = {
  serveKitchenOrder: (orderId: string) =>
    post<KdsKitchenOrder>(`/kds/kitchen/orders/${orderId}/serve`, {}),
  overview: () => get<KdsOverview>("/kds/overview"),
  listKitchenOrders: (station?: string) =>
    get<KdsKitchenOrder[]>(
      `/kds/kitchen/orders${station ? `?station=${encodeURIComponent(station)}` : ""}`,
    ),
  startKitchenOrder: (orderId: string, station?: string) =>
    post<KdsKitchenOrder>(
      `/kds/kitchen/orders/${orderId}/start${station ? `?station=${encodeURIComponent(station)}` : ""}`,
      {},
    ),
  markKitchenOrderReady: (orderId: string, station?: string) =>
    post<KdsKitchenOrder>(
      `/kds/kitchen/orders/${orderId}/ready${station ? `?station=${encodeURIComponent(station)}` : ""}`,
      {},
    ),
  completeKitchenPickup: (orderId: string) =>
    post<KdsKitchenOrder>(`/kds/kitchen/orders/${orderId}/pickup-complete`, {}),
  listDispatchOrders: () => get<KdsDispatchOrder[]>("/kds/dispatch/orders"),
  listDispatchDrivers: () => get<KdsDriver[]>("/kds/dispatch/drivers"),
  completeDispatchUnit: (
    orderId: string,
    unitId: string,
    expectedVersion: number,
  ) =>
    post<KdsDispatchOrder>(
      `/kds/dispatch/orders/${encodeURIComponent(orderId)}/units/${encodeURIComponent(unitId)}/complete`,
      { expected_version: expectedVersion },
    ),
  checkDispatchOven: (
    orderId: string,
    unitId: string,
    expectedVersion: number,
  ) =>
    post<KdsDispatchOrder>(
      `/kds/dispatch/orders/${encodeURIComponent(orderId)}/units/${encodeURIComponent(unitId)}/check-oven`,
      { expected_version: expectedVersion },
    ),
  returnDispatchUnitsToKitchen: (
    orderId: string,
    productionUnitIds: string[],
    reason: string,
  ) =>
    post<KdsKitchenOrder>(
      `/kds/dispatch/orders/${encodeURIComponent(orderId)}/return-to-kitchen`,
      { production_unit_ids: productionUnitIds, reason },
    ),
  assignDispatchOrder: (
    orderId: string,
    deliveryPersonId: string,
    estimatedMinutes = 40,
  ) =>
    post<KdsDispatchResult>(`/kds/dispatch/orders/${orderId}/assign`, {
      delivery_person_id: deliveryPersonId,
      estimated_minutes: estimatedMinutes,
    }),
  completeDispatchPickup: (orderId: string) =>
    post<KdsDispatchOrder>(
      `/kds/dispatch/orders/${orderId}/pickup-complete`,
      {},
    ),
  myQueue: (station?: string) =>
    get<KdsMyQueue>(
      `/kds/kitchen/my-queue${station ? `?station=${encodeURIComponent(station)}` : ""}`,
    ),
  stockAlerts: () => get<KdsProductionTask[]>("/kds/kitchen/stock-alerts"),
  setPresence: (
    body: {
      state: KdsPresenceState;
      expected_version: number;
      station_id?: string | null;
    },
    key: string,
  ) =>
    request<KdsOperatorPresence>("POST", "/kds/kitchen/presence", body, {
      "Idempotency-Key": key,
    }),
  heartbeat: (
    body: {
      operational_session_id?: string;
      station_id?: string | null;
      expected_version?: number;
    },
    key: string,
  ) =>
    request<KdsHeartbeat>("POST", "/kds/kitchen/heartbeat", body, {
      "Idempotency-Key": key,
    }),
  commandTask: (
    taskId: string,
    command:
      | "start"
      | "confirm-stock"
      | "return-to-service"
      | "finish-assembly"
      | "start-oven"
      | "complete-oven"
      | "check"
      | "remake",
    body: Record<string, unknown>,
    key: string,
  ) =>
    request<KdsProductionTask>(
      "POST",
      `/kds/kitchen/tasks/${encodeURIComponent(taskId)}/${command}`,
      body,
      { "Idempotency-Key": key },
    ),
  redistribute: (
    body: {
      task_ids: string[];
      from_operator_id?: string | null;
      to_operator_id: string;
      reason: string;
      expected_versions: Record<string, number>;
    },
    key: string,
  ) =>
    request<KdsMyQueue>("POST", "/kds/management/redistributions", body, {
      "Idempotency-Key": key,
    }),
};

export const kdsAuditoriaApi = {
  queue: () => get<KdsAuditoriaQueueEntry[]>("/kds/auditoria/queue"),
  detail: (orderId: string) =>
    get<KdsAuditoriaOrder>(
      `/kds/auditoria/orders/${encodeURIComponent(orderId)}`,
    ),
  start: (orderId: string) =>
    post<KdsAuditoriaOrder>(
      `/kds/auditoria/orders/${encodeURIComponent(orderId)}/start`,
      {},
    ),
  confirmItem: (auditId: string, itemId: string, confirmedQuantity: number) =>
    post<{
      audit_id: string;
      order_item_id: string;
      confirmed_quantity: number;
      confirmed: boolean;
    }>(
      `/kds/auditoria/${encodeURIComponent(auditId)}/items/${encodeURIComponent(itemId)}/confirm`,
      { confirmed_quantity: confirmedQuantity },
    ),
  confirmVolume: (auditId: string, volumeId: string) =>
    post<{ audit_id: string; volume_id: string; confirmed: boolean }>(
      `/kds/auditoria/${encodeURIComponent(auditId)}/volumes/${encodeURIComponent(volumeId)}/confirm`,
      {},
    ),
  addEvidence: (
    auditId: string,
    body: {
      asset_id: string;
      evidence_type: string;
      captured_at?: string | null;
      metadata_json?: string | null;
    },
  ) =>
    post<KdsAuditoriaEvidence>(
      `/kds/auditoria/${encodeURIComponent(auditId)}/evidence`,
      body,
    ),
  handoff: (auditId: string, idempotencyKey: string) =>
    post<KdsAuditoriaHandoff>(
      `/kds/auditoria/${encodeURIComponent(auditId)}/handoff`,
      { idempotency_key: idempotencyKey },
    ),
};

const labelDispatchBase = "/kds/dispatch";

/** Tenant-scoped label configuration and order label operations. */
export const kdsLabelsApi = {
  listPrinters: () =>
    get<KdsLabelPrinter[]>(`${labelDispatchBase}/label-printers`),
  createPrinter: (data: KdsLabelPrinterInput) =>
    post<KdsLabelPrinter>(`${labelDispatchBase}/label-printers`, data),
  updatePrinter: (id: string, data: Partial<KdsLabelPrinterInput>) =>
    put<KdsLabelPrinter>(`${labelDispatchBase}/label-printers/${id}`, data),
  deletePrinter: (id: string) =>
    del<void>(`${labelDispatchBase}/label-printers/${id}`),
  listTemplates: () =>
    get<KdsLabelTemplate[]>(`${labelDispatchBase}/label-templates`),
  createTemplate: (data: KdsLabelTemplateInput) =>
    post<KdsLabelTemplate>(`${labelDispatchBase}/label-templates`, data),
  updateTemplate: (id: string, data: Partial<KdsLabelTemplateInput>) =>
    put<KdsLabelTemplate>(`${labelDispatchBase}/label-templates/${id}`, data),
  deleteTemplate: (id: string) =>
    del<void>(`${labelDispatchBase}/label-templates/${id}`),
  getSettings: () =>
    get<KdsLabelSettings>(`${labelDispatchBase}/label-settings`),
  updateSettings: (data: KdsLabelSettings) =>
    put<KdsLabelSettings>(`${labelDispatchBase}/label-settings`, data),
  listVolumeRules: () =>
    get<KdsLabelVolumeRule[]>(`${labelDispatchBase}/label-volume-rules`),
  createVolumeRule: (data: KdsLabelVolumeRuleInput) =>
    post<KdsLabelVolumeRule>(`${labelDispatchBase}/label-volume-rules`, data),
  updateVolumeRule: (id: string, data: Partial<KdsLabelVolumeRuleInput>) =>
    put<KdsLabelVolumeRule>(
      `${labelDispatchBase}/label-volume-rules/${id}`,
      data,
    ),
  deleteVolumeRule: (id: string) =>
    del<void>(`${labelDispatchBase}/label-volume-rules/${id}`),
  preview: (
    orderId: string,
    printerId?: string | null,
    templateId?: string | null,
  ) => {
    const query = new URLSearchParams();
    if (printerId) query.set("printer_id", printerId);
    if (templateId) query.set("template_id", templateId);
    const suffix = query.toString();
    return get<KdsLabelPreview>(
      `${labelDispatchBase}/orders/${orderId}/labels/preview${suffix ? `?${suffix}` : ""}`,
    );
  },
  print: (orderId: string, data: KdsLabelPrintInput) =>
    post<KdsLabelPrintResult>(
      `${labelDispatchBase}/orders/${orderId}/labels/print`,
      data,
    ),
  reprint: (orderId: string, data: KdsLabelPrintInput & { reason: string }) =>
    post<KdsLabelPrintResult>(
      `${labelDispatchBase}/orders/${orderId}/labels/reprint`,
      data,
    ),
  history: (orderId: string) =>
    get<KdsLabelPrintJob[]>(
      `${labelDispatchBase}/orders/${orderId}/labels/history`,
    ),
  test: (data: KdsLabelPrintInput) =>
    post<{ job: KdsLabelPrintJob; preview: KdsLabelTestPreview }>(
      `${labelDispatchBase}/labels/test`,
      data,
    ),
  markDialogOpened: (jobId: string) =>
    post<KdsLabelPrintJob>(
      `${labelDispatchBase}/label-jobs/${jobId}/dialog-opened`,
      {},
    ),
  markTransportStatus: (
    jobId: string,
    data: {
      status: "sent" | "confirmed" | "error";
      agent_job_id: string;
      external_job_id?: string;
      error?: string;
    },
  ) =>
    post<KdsLabelPrintJob>(
      `${labelDispatchBase}/label-jobs/${jobId}/transport-status`,
      data,
    ),
};

// Order board contracts deliberately expose no customer identity, address,
// item details or payment data. The TV credential is carried by an HttpOnly
// cookie, while administrative calls keep using the regular bearer session.
export interface OrderBoardOrder {
  id: string;
  order_code: string;
  order_origin?: PartnerOrderOrigin | string | null;
  partner_order_number?: string | null;
  partner_logo_url?: string | null;
  order_identification?: OrderIdentification | null;
  status: string;
  created_at: string;
  preparation_started_at?: string | null;
  ready_for_pickup_at?: string | null;
  delivery: {
    provider_key: string;
    provider_label: string;
    driver_name?: string | null;
  };
  /** Normalized by the client from the official status timestamps. */
  status_started_at?: string | null;
  /** Compatibility alias for early API drafts. */
  code?: string;
}

export interface OrderBoardSettings {
  company_name: string;
  logo_url?: string | null;
  enabled: boolean;
  polling_interval_seconds: number;
  production_sla_minutes: number;
  dispatch_sla_minutes: number;
  completed_window_seconds: number;
  sound_enabled: boolean;
  max_orders: number;
}

export interface OrderBoardSnapshot {
  tenant: { name: string; timezone: string; logo_url?: string | null };
  settings: OrderBoardSettings;
  orders: OrderBoardOrder[];
  server_time: string;
}

export interface OrderBoardActivation {
  id: string;
  code: string;
  expires_at: string;
  poll_after_seconds: number;
}

export interface OrderBoardActivationStatus {
  status: "pending" | "approved" | "claimed" | "expired";
  expires_at: string;
  device?: { id: string; name: string } | null;
}

export interface OrderBoardDevice {
  id: string;
  name: string;
  status: "active" | "revoked" | string;
  last_seen_at?: string | null;
  activated_at?: string | null;
  created_at: string;
  revoked_at?: string | null;
}

interface OrderBoardSnapshotResponse {
  snapshot: OrderBoardSnapshot | null;
  etag: string | null;
  notModified: boolean;
}

async function readApiEnvelope<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const payload = await response.json();
      message = payload?.error?.message ?? payload?.detail ?? message;
    } catch {
      /* response body is optional */
    }
    throw new ApiRequestError(
      typeof message === "string" ? message : `HTTP ${response.status}`,
      response.status,
    );
  }
  const payload = await response.json();
  return (
    payload && typeof payload === "object" && "data" in payload
      ? payload.data
      : payload
  ) as T;
}

// Unlike most legacy routers, the order-board surface is deliberately exposed
// only below /api. Build its canonical base explicitly so unsafe requests also
// work in Vite development, where the generic client would otherwise stop at
// http://localhost:8000/order-board after the first 404.
const ORDER_BOARD_API_BASE = BASE.endsWith("/api") ? BASE : `${BASE}/api`;

function orderBoardFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${ORDER_BOARD_API_BASE}${path}`, init);
}

async function adminOrderBoardRequest<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await orderBoardFetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const recoveryMessage = recoverUnauthorizedAdminSession(
    response.status,
    path,
  );
  if (recoveryMessage) throw new Error(recoveryMessage);
  return readApiEnvelope<T>(response);
}

function normalizeOrderBoardSnapshot(
  snapshot: OrderBoardSnapshot,
): OrderBoardSnapshot {
  const startedAt = (order: OrderBoardOrder) => {
    if (order.status === "preparing") return order.preparation_started_at;
    if (order.status === "ready_for_pickup") return order.ready_for_pickup_at;
    return order.created_at;
  };
  return {
    ...snapshot,
    orders: snapshot.orders.map((order) => ({
      ...order,
      code: order.order_code,
      status_started_at: startedAt(order),
    })),
  };
}

export const orderBoardApi = {
  createActivation: async () =>
    readApiEnvelope<OrderBoardActivation>(
      await orderBoardFetch("/order-board/activations", {
        method: "POST",
        credentials: "include",
      }),
    ),
  activationStatus: async (activation: Pick<OrderBoardActivation, "id">) =>
    readApiEnvelope<OrderBoardActivationStatus>(
      await orderBoardFetch(
        `/order-board/activations/${encodeURIComponent(activation.id)}/status`,
        {
          method: "GET",
          credentials: "include",
        },
      ),
    ),
  snapshot: async (
    etag?: string | null,
  ): Promise<OrderBoardSnapshotResponse> => {
    const response = await orderBoardFetch("/order-board/snapshot", {
      method: "GET",
      credentials: "include",
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (response.status === 304)
      return { snapshot: null, etag: etag ?? null, notModified: true };
    const snapshot = normalizeOrderBoardSnapshot(
      await readApiEnvelope<OrderBoardSnapshot>(response),
    );
    return { snapshot, etag: response.headers.get("etag"), notModified: false };
  },
  heartbeat: async () =>
    readApiEnvelope<{ device_id: string; last_seen_at: string }>(
      await orderBoardFetch("/order-board/heartbeat", {
        method: "POST",
        credentials: "include",
      }),
    ),
};

export const adminOrderBoardApi = {
  getSettings: () =>
    adminOrderBoardRequest<OrderBoardSettings>(
      "GET",
      "/admin/order-board/settings",
    ),
  updateSettings: (settings: OrderBoardSettings) =>
    adminOrderBoardRequest<OrderBoardSettings>(
      "PUT",
      "/admin/order-board/settings",
      settings,
    ),
  listDevices: () =>
    adminOrderBoardRequest<OrderBoardDevice[]>(
      "GET",
      "/admin/order-board/devices",
    ),
  approveActivation: (code: string, name: string) =>
    adminOrderBoardRequest<OrderBoardDevice>(
      "POST",
      "/admin/order-board/activations/approve",
      { code, name },
    ),
  renameDevice: (id: string, name: string) =>
    adminOrderBoardRequest<OrderBoardDevice>(
      "PATCH",
      `/admin/order-board/devices/${encodeURIComponent(id)}`,
      { name },
    ),
  revokeDevice: (id: string) =>
    adminOrderBoardRequest<OrderBoardDevice>(
      "POST",
      `/admin/order-board/devices/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  deleteDevice: (id: string) =>
    adminOrderBoardRequest<void>(
      "DELETE",
      `/admin/order-board/devices/${encodeURIComponent(id)}`,
    ),
};

export interface CheckoutItemIn {
  selected_border_id?: string | null;
  selected_border_name?: string | null;
  product_id?: string;
  kit_id?: string;
  quantity: number;
  selected_size: string;
  selected_size_id?: string | null;
  flavor_division: number;
  flavors: { product_id: string; name: string; price: number; icon: string }[];
  final_price: number;
  add_ons: string[];
  selected_crust_type_id?: string | null;
  selected_crust_type_name?: string | null;
  selected_drink_variant_id?: string | null;
  selected_drink_variant_name?: string | null;
  notes?: string | null;
  option_selections?: Array<{
    group_id: string;
    group_name: string;
    option_id?: string;
    label: string;
    quantity?: number;
    price_addition: number;
  }>;
}

export type StrategicEntryChannel =
  | "landing_page"
  | "pdv"
  | "operations"
  | "phone"
  | "whatsapp"
  | "counter";

export interface StrategicOfferStepSelectionIn {
  step_key: string;
  item: CheckoutItemIn;
}

export interface StrategicOfferSelectionIn {
  offer_id: string;
  campaign_version: number;
  composition_revision: number;
  quantity: number;
  selections: StrategicOfferStepSelectionIn[];
}

export interface CheckoutIn {
  expected_total?: number;
  items: CheckoutItemIn[];
  delivery: {
    name: string;
    phone: string;
    street: string;
    city: string;
    neighborhood?: string;
    zip_code?: string;
    complement?: string;
    distance_km?: number | null;
    is_pickup?: boolean;
    is_scheduled?: boolean;
    scheduled_for?: string | null;
  };
  coupon_code?: string;
  roulette_benefit_id?: string;
  discount_type?: "percentage" | "fixed" | null;
  discount_value?: number | null;
  customer_id?: string;
  payment_method:
    | "pix"
    | "credit_card"
    | "debit_card"
    | "cash"
    | "pay_on_delivery";
  delivery_payment_method?: "cash" | "card" | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
  campaign_id?: string | null;
  strategic_offer_id?: string | null;
  strategic_offer_groups?: StrategicOfferSelectionIn[];
  reservation_id?: string | null;
  entry_channel?: StrategicEntryChannel;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  session_id?: string | null;
  landing_page?: string | null;
  referrer?: string | null;
}

export interface ManualOrderIn extends CheckoutIn {
  customer_id: string;
  sales_channel: "counter" | "delivery" | "pickup";
  fulfillment_type: "delivery" | "pickup";
  payment_status: "pending" | "approved" | "paid";
  order_origin?: PartnerOrderOrigin;
  partner_order_number?: string | null;
}

export interface ManualOrderQuote {
  total: number;
  subtotal: number;
  shipping_fee?: number;
  delivery_fee_final: number;
  discount?: number;
  manual_discount?: number;
  cash_change_amount?: number | null;
  promotion_free_shipping_applied?: boolean;
  items: Array<{
    product_id: string;
    quantity?: number;
    unit_price: number;
    line_total: number;
    standard_unit_price?: number;
    promotion_applied?: boolean;
    promotion_id?: string | null;
    promotion_name?: string | null;
    promotion_discount?: number;
    promotion_free_shipping?: boolean;
    promotion_gift_enabled?: boolean;
    promotion_gift_product_id?: string | null;
    promotion_gift_quantity?: number;
    promotion_gift_name?: string | null;
    promotion_gift_icon?: string | null;
    promotion_blocks_other_coupons?: boolean;
    promotion_blocked?: boolean;
    promotion_block_reason?: string | null;
  }>;
}

export interface StoreOperationInterval {
  id?: string;
  schedule_id?: string;
  tenant_id?: string;
  open_time: string;
  close_time: string;
  created_at?: string;
}

export interface StoreWeeklySchedule {
  id?: string;
  tenant_id?: string;
  weekday: number;
  active: boolean;
  intervals: StoreOperationInterval[];
  created_at?: string;
  updated_at?: string;
}

export interface StoreOperationSettings {
  id?: string;
  tenant_id?: string;
  manual_mode: "auto" | "manual_closed" | "manual_open";
  closed_message: string;
  allow_scheduled_orders: boolean;
  timezone: string;
  created_at?: string;
  updated_at?: string;
}

export interface StoreOperationException {
  id: string;
  tenant_id?: string;
  date: string;
  exception_type: "closed" | "special_hours";
  open_time: string | null;
  close_time: string | null;
  reason: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface StoreOperationConfig {
  settings: StoreOperationSettings;
  weekly_schedules: StoreWeeklySchedule[];
  exceptions: StoreOperationException[];
}

export interface StoreOperationStatus {
  is_open: boolean;
  mode: string;
  status_label: string;
  message: string;
  current_weekday: number;
  today_hours: string;
  next_opening_at: string | null;
  next_opening_label: string | null;
  allow_scheduled_orders: boolean;
}

export interface StoreOperationLog {
  id: string;
  tenant_id: string;
  admin_id: string | null;
  admin_email: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  old_value: string | null;
  new_value: string | null;
  created_at: string;
}

export type GestaoModuleKey = "inventory" | "cmv" | "finance" | "fiscal";

export interface GestaoModuleSettings {
  id: string;
  tenant_id: string;
  module_key: GestaoModuleKey;
  title: string;
  description: string;
  enabled: boolean;
  status: "disabled" | "setup" | "ready" | "active";
  settings: Record<string, unknown>;
  notes: string;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface GestaoSettingsResponse {
  modules: GestaoModuleSettings[];
}

export interface GestaoModuleSettingsUpdate {
  enabled?: boolean;
  status?: GestaoModuleSettings["status"];
  settings?: Record<string, unknown>;
  notes?: string;
}

export interface InventoryUnit {
  id: string;
  tenant_id?: string;
  name: string;
  symbol: string;
  unit_type: "unit" | "mass" | "volume" | "package";
  has_weight: boolean;
  code?: string | null;
  dimension?: "mass" | "volume" | "count" | null;
  conversion_factor?: string | number | null;
  version?: number;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryCategory {
  id: string;
  tenant_id?: string;
  name: string;
  description?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryLocation {
  id: string;
  tenant_id?: string;
  name: string;
  description?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventorySupplier {
  id: string;
  tenant_id?: string;
  name: string;
  document?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryItem {
  id: string;
  tenant_id?: string;
  name: string;
  sku?: string | null;
  item_type: "ingredient" | "finished_good" | "packaging" | "supply";
  portionable: boolean;
  category_id?: string | null;
  category_name?: string | null;
  unit_id?: string | null;
  unit_name?: string | null;
  unit_symbol?: string | null;
  weight_quantity?: number | null;
  weight_unit_id?: string | null;
  weight_unit_name?: string | null;
  weight_unit_symbol?: string | null;
  default_location_id?: string | null;
  default_location_name?: string | null;
  min_stock: number;
  current_stock?: number;
  reserved_stock?: number;
  available_stock?: number;
  notes?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryPurchaseItem {
  id?: string;
  purchase_id?: string;
  item_id: string;
  item_name?: string | null;
  quantity: number;
  unit_cost: number;
  total_cost?: number;
}

export interface InventoryPurchase {
  id: string;
  tenant_id?: string;
  /** Human-readable purchase title returned by newer inventory contracts. */
  title?: string | null;
  /** Backward-compatible alias for integrations that expose the title as name. */
  name?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  status: "draft" | "requested" | "confirmed";
  invoice_number?: string | null;
  expected_date?: string | null;
  notes?: string | null;
  total_amount: number;
  items: InventoryPurchaseItem[];
  created_at?: string | null;
  updated_at?: string | null;
}

export type InventoryReceiptDocumentStatus =
  | "pending_review"
  | "ready"
  | "approved"
  | "rejected"
  | "cancelled";

export interface InventoryReceiptDocumentLine {
  id: string;
  line_number: number;
  supplier_code?: string | null;
  gtin?: string | null;
  description: string;
  commercial_quantity?: string | null;
  commercial_unit?: string | null;
  taxable_quantity?: string | null;
  taxable_unit?: string | null;
  unit_price?: string | null;
  total_price?: string | null;
  inventory_item_id?: string | null;
  pending_fields: string[];
  association_status: "pending" | "confirmed" | "unmatched" | string;
}

export interface InventoryReceiptDocument {
  id: string;
  tenant_id: string;
  purchase_id?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  access_key?: string | null;
  supplier_document?: string | null;
  document_number?: string | null;
  series?: string | null;
  issue_date?: string | null;
  entry_date?: string | null;
  total_products?: string | null;
  total_document?: string | null;
  status: InventoryReceiptDocumentStatus | string;
  version: number;
  pending_fields: string[];
  source_filename?: string | null;
  extraction_method?: "xml" | "manual" | string;
  extraction_error?: string | null;
  financial_status: "not_requested" | "pending" | "linked" | "error" | string;
  financial_transaction_ids: string[];
  lines: InventoryReceiptDocumentLine[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryReceiptDocumentUpdate {
  expected_version: number;
  purchase_id?: string | null;
  lines?: Array<{
    id: string;
    inventory_item_id?: string | null;
    association_status?: "pending" | "matched" | "confirmed" | "unmatched";
  }>;
}

export interface InventoryPayableInstallmentInput {
  number: number;
  due_date: string;
  amount: string;
}

export interface InventoryPayablesReconcileInput {
  expected_version: number;
  installments: InventoryPayableInstallmentInput[];
  existing_transaction_ids?: string[];
}

export interface InventoryPayablesReconcileResult {
  document_id: string;
  status: "not_requested" | "pending" | "linked" | "error" | string;
  transaction_ids: string[];
  obligation_total: string;
  paid_total: string;
}

export interface InventoryManualEntry {
  reversed?: boolean;
  id: string;
  tenant_id?: string;
  item_id: string;
  item_name?: string | null;
  location_id?: string | null;
  location_name?: string | null;
  movement_type: "in" | "out" | string;
  quantity: number;
  unit_cost: number;
  reason: string;
  notes?: string | null;
  created_at?: string | null;
}

export interface InventoryStockMovement {
  id: string;
  tenant_id?: string;
  item_id: string;
  item_name?: string | null;
  location_id?: string | null;
  location_name?: string | null;
  source_type: string;
  source_id?: string | null;
  movement_type: string;
  quantity_delta: number;
  unit_cost: number;
  reason: string;
  notes?: string | null;
  created_at?: string | null;
}

export interface InventoryStockBalance {
  item_id: string;
  item_name: string;
  item_type?: InventoryItem["item_type"];
  unit_symbol?: string | null;
  current_stock: number;
  min_stock: number;
  below_min_stock: boolean;
  active: boolean;
}

export interface InventoryAdjustmentBucket {
  location_id: string | null;
  location_name: string | null;
  lot_id: string | null;
  lot_code: string | null;
  physical: string | number;
  reserved: string | number;
  available: string | number;
  unit_symbol: string | null;
}

export interface InventoryAdjustmentInput {
  business_key: string;
  kind: "correction" | "addition" | "loss";
  quantity: string;
  expected_physical: string | number;
  location_id?: string | null;
  lot_id?: string | null;
  reason: string;
  notes?: string;
}

export interface InventoryRecipeItem {
  id?: string;
  recipe_id?: string;
  inventory_item_id: string;
  inventory_item_name?: string | null;
  unit_symbol?: string | null;
  quantity: number;
  waste_percent: number;
  notes?: string | null;
}

export interface InventoryRecipeVersion {
  component_role?: "flavor" | "base" | "crust" | "addon" | "packaging";
  reference_fraction?: number;
  id: string;
  tenant_id?: string;
  product_id: string;
  product_name?: string | null;
  product_size_id?: string | null;
  product_size_label?: string | null;
  product_crust_type_id?: string | null;
  product_crust_type_name?: string | null;
  product_drink_variant_id?: string | null;
  product_drink_variant_name?: string | null;
  complement_key?: string | null;
  complement_name?: string | null;
  version_number: number;
  active: boolean;
  notes?: string | null;
  items: InventoryRecipeItem[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryOverview {
  units: InventoryUnit[];
  categories: InventoryCategory[];
  locations: InventoryLocation[];
  suppliers: InventorySupplier[];
  items: InventoryItem[];
  purchases: InventoryPurchase[];
  manual_entries: InventoryManualEntry[];
  movements: InventoryStockMovement[];
  balances: InventoryStockBalance[];
}

export type PurchasePlanningState =
  | "confirmed"
  | "pending"
  | "estimated"
  | "blocked"
  | "unavailable";
export type PurchasePlanningAction =
  | "covered"
  | "purchase_required"
  | "review_required";

export interface PurchasePlanningNeed {
  item_id: string;
  item_name: string;
  unit_id: string | null;
  unit_symbol: string | null;
  source: "direct" | "portion";
  source_item_id?: string | null;
  source_item_name?: string | null;
  current_stock: number;
  reserved_stock: number;
  available_stock: number;
  in_transit: number;
  minimum_stock: number;
  target_stock: number;
  suggested_quantity: number;
  state: PurchasePlanningState;
  action: PurchasePlanningAction;
  reason: string;
}

export interface PurchasePlanning {
  tenant_id: string;
  generated_at: string;
  items: PurchasePlanningNeed[];
  totals: Record<string, number>;
}

export interface PurchaseQuotationOffer {
  id: string;
  supplier_id: string;
  supplier_name: string;
  quotation_line_id: string;
  unit_price: number;
  conversion_factor: number;
  normalized_unit_price: number;
  freight: number;
  discount: number;
  total: number;
  payment_terms?: string | null;
  delivery_days?: number | null;
  valid_until?: string | null;
  notes?: string | null;
}
export interface PurchaseQuotation {
  id: string;
  tenant_id: string;
  requisition_id: string;
  code: string;
  status: "draft" | "open" | "closed" | "awarded" | "cancelled";
  response_due?: string | null;
  notes?: string | null;
  version: number;
  awarded_supplier_id?: string | null;
  created_by_admin_id: string;
  created_at: string;
  updated_at: string;
  suppliers: Array<{
    supplier_id: string;
    supplier_name: string;
    status: string;
  }>;
  lines: Array<{
    id: string;
    item_id: string;
    item_name: string;
    unit_id: string;
    unit_symbol: string;
    quantity: number;
    position: number;
  }>;
  offers: PurchaseQuotationOffer[];
}

export interface PurchaseReceiptItem {
  id: string;
  purchase_item_id: string;
  item_id: string;
  item_name: string;
  location_id: string;
  quantity_received: number;
  quantity_rejected: number;
  unit_cost: number;
  lot_code?: string | null;
  manufactured_on?: string | null;
  expires_on?: string | null;
  temperature_c?: number | null;
  quality_status?: "accepted" | "quarantine" | "rejected";
  inspection_notes?: string | null;
}
export interface PurchaseReceipt {
  id: string;
  tenant_id: string;
  purchase_id: string;
  document_id?: string | null;
  status: "draft" | "submitted" | "posted" | "rejected";
  received_at: string;
  notes?: string | null;
  version: number;
  received_by_admin_id: string;
  created_at: string;
  updated_at: string;
  items: PurchaseReceiptItem[];
}
export interface PurchaseDashboard {
  period: { date_from: string; date_to: string; generated_at: string };
  requisitions: { total: number; by_status: Record<string, number> };
  quotations: { total: number; by_status: Record<string, number> };
  orders: {
    total: number;
    by_status: Record<string, number>;
    total_amount: number;
  };
  receipts: {
    total: number;
    by_status: Record<string, number>;
    posted: number;
    quantity_received: number;
    quantity_rejected: number;
  };
  inventory: {
    movement_count: number;
    quantity_in: number;
    received_value: number;
  };
  finance: {
    obligation_count: number;
    total_amount: number;
    pending_amount: number;
    paid_amount: number;
  };
  alerts: {
    overdue_quotations: number;
    overdue_orders: number;
    pending_requisitions: number;
  };
}

export type InventoryPortionUsage = "mandatory" | "optional" | "direct";

export interface InventoryPortionConfig {
  id: string;
  tenant_id?: string;
  source_item_id: string;
  source_item_name?: string | null;
  output_item_id: string;
  output_item_name?: string | null;
  output_item_sku?: string | null;
  usage: InventoryPortionUsage;
  portion_weight: number;
  unit_id: string;
  unit_symbol?: string | null;
  reference_fraction: number;
  size?: string | null;
  min_stock: number;
  target_stock: number;
  shelf_life_days?: number | null;
  yield_percent: number;
  loss_percent: number;
  technical_instructions?: string | null;
  handling_instructions?: string | null;
  active: boolean;
  version: number;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface InventoryPortionBalance {
  config_id: string;
  output_item_id: string;
  output_item_name: string;
  source_item_name?: string | null;
  source_stock?: number | null;
  source_unit_symbol?: string | null;
  legacy_output_unit?: boolean;
  unit_symbol?: string | null;
  usage: InventoryPortionUsage;
  physical_stock: number;
  reserved_stock: number;
  available_stock: number;
  in_preparation: number;
  min_stock: number;
  target_stock: number;
  active: boolean;
  unit_cost: number;
  next_expiry?: string | null;
}

export interface InventoryPortionReplenishment {
  config_id: string;
  output_item_id: string;
  output_item_name: string;
  source_item_name?: string | null;
  source_unit_symbol?: string | null;
  unit_symbol?: string | null;
  usage: InventoryPortionUsage;
  available_stock: number;
  in_preparation: number;
  min_stock: number;
  target_stock: number;
  suggested_portions: number;
  estimated_source_quantity: number | null;
  conversion_error?: string | null;
  legacy_output_unit?: boolean;
  status: "ok" | "alert";
}

export interface CmvIngredientCost {
  inventory_item_id: string;
  inventory_item_name?: string | null;
  unit_symbol?: string | null;
  quantity: number;
  waste_percent: number;
  unit_cost: number;
  total_cost: number;
  cost_source: string;
  missing_cost: boolean;
}

export interface CmvRecipeCost {
  component_role?: "flavor" | "base" | "crust" | "addon" | "packaging";
  reference_fraction?: number;
  recipe_id: string;
  version_number: number;
  scope_label: string;
  product_size_id?: string | null;
  product_crust_type_id?: string | null;
  product_drink_variant_id?: string | null;
  complement_key?: string | null;
  cost_total: number;
  missing_cost: boolean;
  ingredients: CmvIngredientCost[];
}

export interface CmvProductCost {
  product_id: string;
  product_name: string;
  product_type?: string | null;
  sale_price: number;
  recipe_count: number;
  has_recipe: boolean;
  missing_cost: boolean;
  cost_min: number;
  cost_max: number;
  cmv_percent_min?: number | null;
  cmv_percent_max?: number | null;
  margin_min: number;
  margin_max: number;
  status: "ok" | "missing_recipe" | "missing_cost" | string;
  recipes: CmvRecipeCost[];
}

export interface CmvOverview {
  module_enabled: boolean;
  module_status: string;
  dre_status:
    | "partial_without_cmv"
    | "partial_with_pending_cmv"
    | "partial_operational_waiting_sales"
    | "partial_with_operational_cmv_pending"
    | "complete_with_operational_cmv"
    | "complete_with_cmv"
    | string;
  dre_label: string;
  operational_snapshot_count: number;
  operational_sale_total: number;
  operational_cost_total: number;
  operational_cmv_percent?: number | null;
  operational_pending_count: number;
  products_total: number;
  products_with_recipe: number;
  products_missing_recipe: number;
  products_missing_cost: number;
  average_cmv_percent?: number | null;
  products: CmvProductCost[];
}

export type FinanceAccountType =
  | "cash"
  | "bank"
  | "credit_card"
  | "wallet"
  | "other";
export type FinanceEntryType = "income" | "expense";
export type FinanceTransactionStatus =
  | "pending"
  | "partial"
  | "paid"
  | "cancelled";
export type FinanceCounterpartyType =
  | "supplier"
  | "customer"
  | "employee"
  | "partner"
  | "other";
export type FinanceBankStatementStatus = "imported" | "reconciled" | "closed";
export type FinanceBankStatementLineStatus =
  | "unmatched"
  | "suggested"
  | "matched"
  | "ignored"
  | "divergent";

export interface FinanceAccount {
  id: string;
  tenant_id?: string;
  name: string;
  account_type: FinanceAccountType;
  opening_balance: number;
  current_balance: number;
  notes?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FinancePaymentSummary {
  method: string;
  gateway: string;
  provider: string;
  status: string;
  count: number;
  gross_amount: number;
  linked_fee_amount: number;
}

export interface FinancePaymentOverview {
  summaries: FinancePaymentSummary[];
  total_count: number;
  total_gross_amount: number;
  total_linked_fee_amount: number;
}

export interface FinancePaymentReconciliationItem {
  payment_id: string;
  method: string;
  gateway: string;
  provider: string;
  provider_payment_id?: string | null;
  external_reference?: string | null;
  status: string;
  gross_amount: number;
  finance_transaction_ids: string[];
  finance_status?: string | null;
  linked_fee_amount: number;
  linked_net_amount: number;
  readiness: "not_confirmed" | "projected" | "missing_projection";
}

export interface FinancePaymentReconciliation {
  items: FinancePaymentReconciliationItem[];
  total_count: number;
  confirmed_count: number;
  projected_count: number;
  missing_projection_count: number;
  total_gross_amount: number;
  total_linked_fee_amount: number;
  total_linked_net_amount: number;
}

export interface FinancePaymentReconciliationSettlement {
  id: string;
  tenant_id: string;
  payment_id: string;
  transaction_id: string;
  method: string;
  gateway: string;
  provider: string;
  provider_payment_id?: string | null;
  external_reference: string;
  gross_amount: number;
  fee_amount: number;
  net_amount: number;
  settled_at: string;
  recorded_at: string;
  evidence_status: "recorded_not_acquirer_confirmed";
  acquirer_confirmed: false;
  notes?: string | null;
}

export interface FinancePaymentReconciliationSettlements {
  items: FinancePaymentReconciliationSettlement[];
  total_count: number;
}

export interface FinancePaymentReconciliationSettlementInput {
  payment_id: string;
  external_reference: string;
  fee_amount: number;
  net_amount: number;
  settled_at?: string | null;
  notes?: string | null;
}

export interface FinanceDeliveryEarningSummary {
  delivery_person_id: string;
  delivery_person_name: string;
  status: string;
  count: number;
  amount: number;
}

export interface FinanceDeliveryOverview {
  summaries: FinanceDeliveryEarningSummary[];
  total_count: number;
  pending_amount: number;
  paid_amount: number;
  cancelled_amount: number;
}

export interface FinanceDeliveryEarning {
  id: string;
  delivery_id?: string | null;
  delivery_person_id: string;
  delivery_person_name: string;
  amount: number;
  status: string;
  period_date: string;
  paid_at?: string | null;
  paid_by?: string | null;
  notes?: string | null;
}

export interface FinanceCashFlowLine {
  id: string;
  movement_date: string;
  description: string;
  entry_type: FinanceEntryType;
  status: FinanceTransactionStatus;
  account_name?: string | null;
  category_name?: string | null;
  projected_amount: number;
  realized_amount: number;
}

export interface FinanceCashFlow {
  date_from: string;
  date_to: string;
  opening_balance: number;
  realized_income: number;
  realized_expense: number;
  realized_result: number;
  projected_income: number;
  projected_expense: number;
  projected_result: number;
  closing_realized_balance: number;
  closing_projected_balance: number;
  lines: FinanceCashFlowLine[];
}

export interface FinanceBudgetLineInput {
  category_id?: string | null;
  cost_center?: string | null;
  entry_type: FinanceEntryType;
  planned_amount: number;
  notes?: string | null;
}

export interface FinanceBudgetInput {
  name: string;
  period_start: string;
  period_end: string;
  status?: "draft" | "active" | "closed";
  notes?: string | null;
  lines: FinanceBudgetLineInput[];
}

export interface FinanceBudgetLine extends FinanceBudgetLineInput {
  id: string;
  category_name?: string | null;
  actual_amount: number;
  variance_amount: number;
}

export interface FinanceBudget {
  id: string;
  tenant_id: string;
  name: string;
  period_start: string;
  period_end: string;
  status: string;
  notes?: string | null;
  planned_income: number;
  planned_expense: number;
  actual_income: number;
  actual_expense: number;
  variance_result: number;
  lines: FinanceBudgetLine[];
}

export interface FinanceForecastPeriod {
  period_start: string;
  period_end: string;
  opening_balance: number;
  projected_income: number;
  projected_expense: number;
  projected_result: number;
  closing_balance: number;
  source_count: number;
}

export interface FinanceForecast {
  date_from: string;
  date_to: string;
  months: number;
  methodology: string;
  periods: FinanceForecastPeriod[];
}

export interface FinanceBiDimension {
  label: string;
  entry_type: FinanceEntryType;
  amount: number;
  count: number;
}

export interface FinanceBi {
  date_from: string;
  date_to: string;
  total_income: number;
  total_gross_income: number;
  total_customer_discounts: number;
  total_app_deductions: number;
  total_net_income: number;
  total_expense: number;
  result: number;
  gross_result: number;
  net_result: number;
  transaction_count: number;
  by_origin: Array<{
    origin_type: string;
    entry_type: FinanceEntryType;
    amount: number;
    count: number;
  }>;
  by_category: FinanceBiDimension[];
  by_cost_center: FinanceBiDimension[];
  by_channel: FinanceBiDimension[];
  sales_by_day: Array<{
    date: string;
    gross_amount: number;
    order_count: number;
  }>;
}

export interface FinanceBankStatementLineInput {
  external_id: string;
  transaction_date: string;
  description: string;
  amount: string;
  balance?: string | null;
}

export interface FinanceBankStatementImportInput {
  account_id: string;
  source: string;
  external_reference?: string | null;
  file_hash?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  opening_balance?: string | null;
  closing_balance?: string | null;
  lines: FinanceBankStatementLineInput[];
}

export interface FinanceBankStatementLine {
  id: string;
  tenant_id: string;
  statement_id: string;
  external_id: string;
  transaction_date: string;
  description: string;
  amount: string;
  balance?: string | null;
  reconciliation_status: FinanceBankStatementLineStatus;
  matched_transaction_id?: string | null;
  matched_at?: string | null;
}

export interface FinanceBankMatchCandidate {
  id: string;
  description: string;
  competence_date: string;
  amount: number;
  entry_type: FinanceEntryType;
  status: FinanceTransactionStatus;
}

export interface FinanceBankReconciliationLine extends FinanceBankStatementLine {
  candidates: FinanceBankMatchCandidate[];
}

export interface FinanceBankStatement {
  id: string;
  tenant_id: string;
  account_id: string;
  account_name: string;
  source: string;
  external_reference?: string | null;
  file_hash?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  opening_balance?: string | null;
  closing_balance?: string | null;
  status: FinanceBankStatementStatus;
  imported_at: string;
  line_count: number;
  unmatched_count: number;
  created_at: string;
}

export interface FinanceCategory {
  id: string;
  tenant_id?: string;
  name: string;
  entry_type: FinanceEntryType;
  dre_group: string;
  parent_id?: string | null;
  parent_name?: string | null;
  notes?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FinanceCounterparty {
  id: string;
  tenant_id?: string;
  name: string;
  counterparty_type: FinanceCounterpartyType;
  document?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  active: boolean;
  open_amount: number;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FinanceTransaction {
  id: string;
  tenant_id?: string;
  account_id?: string | null;
  account_name?: string | null;
  category_id?: string | null;
  category_name?: string | null;
  cost_center?: string | null;
  counterparty_id?: string | null;
  counterparty_type?: FinanceCounterpartyType | null;
  counterparty_name?: string | null;
  counterparty_document?: string | null;
  entry_type: FinanceEntryType;
  status: FinanceTransactionStatus;
  description: string;
  amount: number;
  paid_amount: number;
  interest_amount: number;
  fine_amount: number;
  discount_amount: number;
  fee_amount: number;
  net_amount: number;
  competence_date: string;
  due_date?: string | null;
  paid_at?: string | null;
  document_number?: string | null;
  document_date?: string | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  installment_group_id?: string | null;
  installment_number: number;
  installment_total: number;
  order_id?: string | null;
  payment_id?: string | null;
  inventory_purchase_id?: string | null;
  origin_type: string;
  origin_id?: string | null;
  notes?: string | null;
  created_by_admin_id?: string | null;
  updated_by_admin_id?: string | null;
  overdue: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FinanceSummary {
  income_paid: number;
  expense_paid: number;
  income_pending: number;
  expense_pending: number;
  balance: number;
  overdue_count: number;
  pending_count: number;
}

export interface FinanceDreLine {
  group: string;
  entry_type: FinanceEntryType;
  amount: number;
}

export interface FinanceOriginSummary {
  origin_type: string;
  entry_type: FinanceEntryType;
  amount: number;
  count: number;
}

export interface FinanceDimensionSummary {
  label: string;
  entry_type: FinanceEntryType;
  amount: number;
  count: number;
}

export interface FinanceManagement {
  cash_realized_income: number;
  cash_realized_expense: number;
  cash_realized_result: number;
  accrual_income: number;
  accrual_expense: number;
  accrual_result: number;
  operational_cmv: FinanceOperationalCmv;
  dre_status: string;
  dre_label: string;
  dre_lines: FinanceDreLine[];
  by_origin: FinanceOriginSummary[];
  by_category: FinanceDimensionSummary[];
  by_cost_center: FinanceDimensionSummary[];
  by_channel: FinanceDimensionSummary[];
}

export interface FinanceOperationalCmv {
  snapshot_count: number;
  pending_count: number;
  sale_total: number;
  cost_total: number;
  cmv_percent?: number | null;
  status: string;
}

export interface FinanceOverview {
  summary: FinanceSummary;
  management: FinanceManagement;
  accounts: FinanceAccount[];
  categories: FinanceCategory[];
  counterparties: FinanceCounterparty[];
  transactions: FinanceTransaction[];
  sales: {
    total_count: number;
    gross_amount: number;
    by_day: Array<{ date: string; gross_amount: number; order_count: number }>;
  };
  projection_health: FinanceProjectionHealth;
}

export interface FinanceProjectionHealth {
  status: "healthy" | "degraded";
  checked_payments: number;
  checked_purchases: number;
  checked_delivery: number;
  checked_cmv: number;
  missing_sales_count: number;
  missing_purchase_payables_count: number;
  missing_delivery_count: number;
  missing_cmv_count: number;
  missing_refund_count: number;
  missing_sales_ids: string[];
  missing_purchase_ids: string[];
  missing_delivery_ids: string[];
  missing_cmv_order_ids: string[];
  missing_refund_payment_ids: string[];
}

export interface FinanceObligationInstallment {
  id: string;
  tenant_id: string;
  obligation_id: string;
  finance_transaction_id?: string | null;
  installment_number: number;
  amount: number | string;
  due_date?: string | null;
  status: FinanceTransactionStatus;
  paid_amount: number | string;
  created_at?: string | null;
}

export interface FinanceObligationInstallmentInput {
  installment_number: number;
  amount: number | string;
  due_date?: string | null;
}

export interface FinanceObligationFromFiscalInput {
  installments: FinanceObligationInstallmentInput[];
  notes?: string | null;
}

export interface FinanceObligation {
  id: string;
  tenant_id: string;
  fiscal_document_id?: string | null;
  idempotency_key: string;
  status: FinanceTransactionStatus;
  currency: string;
  total_amount: number | string;
  product_amount: number | string;
  freight_amount: number | string;
  discount_amount: number | string;
  tax_amount: number | string;
  supplier_name?: string | null;
  supplier_document?: string | null;
  notes?: string | null;
  installments: FinanceObligationInstallment[];
}

export interface FinanceContract {
  id: string;
  tenant_id: string;
  counterparty_id: string;
  counterparty_name: string;
  title: string;
  contract_number?: string | null;
  start_date: string;
  end_date?: string | null;
  renewal_date?: string | null;
  amount: number | string;
  billing_period?: string | null;
  status: "draft" | "active" | "expired" | "cancelled";
  notes?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export type FinanceContractInput = Omit<
  FinanceContract,
  "id" | "tenant_id" | "counterparty_name" | "created_at" | "updated_at"
>;

export interface FinanceBackfillResult {
  status: string;
  scanned: number;
  created: number;
  already_synced: number;
  skipped: number;
  failed: number;
  failures: Array<{
    payment_id?: string;
    purchase_id?: string;
    earning_id?: string;
    error?: string;
    reason?: string;
  }>;
}

export type FinanceAccountInput = Omit<
  FinanceAccount,
  "id" | "tenant_id" | "current_balance" | "created_at" | "updated_at"
>;
export type FinanceCategoryInput = Omit<
  FinanceCategory,
  "id" | "tenant_id" | "parent_name" | "created_at" | "updated_at"
>;
export type FinanceCounterpartyInput = Omit<
  FinanceCounterparty,
  "id" | "tenant_id" | "open_amount" | "created_at" | "updated_at"
>;
export type FinanceTransactionInput = Omit<
  FinanceTransaction,
  | "id"
  | "tenant_id"
  | "account_name"
  | "category_name"
  | "overdue"
  | "created_at"
  | "updated_at"
  | "created_by_admin_id"
  | "updated_by_admin_id"
>;

export interface FinanceSettlementInput {
  account_id?: string | null;
  paid_amount?: number | null;
  paid_at?: string | null;
  interest_amount?: number;
  fine_amount?: number;
  discount_amount?: number;
  fee_amount?: number;
  payment_method?: string | null;
  payment_reference?: string | null;
  notes?: string | null;
}

export type FiscalEnvironment = "homologation" | "production";
export type FiscalDocumentModel = "NFCe" | "NFe";

export interface FiscalCompany {
  id: string;
  tenant_id: string;
  legal_name: string;
  trade_name?: string | null;
  document: string;
  state_registration?: string | null;
  municipal_registration?: string | null;
  tax_regime: string;
  cnae?: string | null;
  address_street?: string | null;
  address_number?: string | null;
  address_complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  city_ibge_code?: string | null;
  state?: string | null;
  zip_code?: string | null;
  phone?: string | null;
  email?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FiscalCertificate {
  id: string;
  tenant_id: string;
  certificate_type: "a1" | "a3";
  subject_name?: string | null;
  serial_number?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  storage_reference?: string | null;
  password_configured: boolean;
  active: boolean;
  valid: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FiscalSeries {
  id: string;
  tenant_id: string;
  document_model: FiscalDocumentModel;
  series: string;
  environment: FiscalEnvironment;
  next_number: number;
  active: boolean;
  notes?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FiscalProductProfile {
  id: string;
  tenant_id: string;
  product_id: string;
  product_name?: string | null;
  ncm: string;
  cest?: string | null;
  cfop: string;
  origin: string;
  cst?: string | null;
  csosn?: string | null;
  icms_rate: number;
  pis_cst?: string | null;
  pis_rate: number;
  cofins_cst?: string | null;
  cofins_rate: number;
  fiscal_description?: string | null;
  active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FiscalDocumentItem {
  id: string;
  product_id?: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  ncm?: string | null;
  cest?: string | null;
  cfop?: string | null;
  origin?: string | null;
  cst?: string | null;
  csosn?: string | null;
  icms_rate: number;
  pis_cst?: string | null;
  pis_rate: number;
  cofins_cst?: string | null;
  cofins_rate: number;
}

export interface FiscalDocumentEvent {
  id: string;
  event_type: string;
  status: string;
  protocol?: string | null;
  message?: string | null;
  created_at?: string | null;
}

export interface FiscalDocument {
  id: string;
  tenant_id: string;
  order_id?: string | null;
  company_id?: string | null;
  series_id?: string | null;
  document_model: FiscalDocumentModel;
  environment: FiscalEnvironment;
  status: string;
  operation_type: string;
  series?: string | null;
  number?: number | null;
  access_key?: string | null;
  issue_date?: string | null;
  customer_name?: string | null;
  customer_document?: string | null;
  total_products: number;
  total_shipping: number;
  total_discount: number;
  total_document: number;
  protocol?: string | null;
  rejection_reason?: string | null;
  cancellation_protocol?: string | null;
  inutilization_protocol?: string | null;
  sefaz_status_code?: string | null;
  sefaz_status_message?: string | null;
  xml_content?: string | null;
  signed_xml_content?: string | null;
  items: FiscalDocumentItem[];
  events: FiscalDocumentEvent[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FiscalOverview {
  company?: FiscalCompany | null;
  certificate?: FiscalCertificate | null;
  series: FiscalSeries[];
  product_profiles: FiscalProductProfile[];
  documents: FiscalDocument[];
  document_status_counts: Record<string, number>;
  ready_for_homologation: boolean;
  missing_setup: string[];
}

export type FiscalCompanyInput = Omit<
  FiscalCompany,
  "id" | "tenant_id" | "created_at" | "updated_at"
>;
export type FiscalCertificateInput = Omit<
  FiscalCertificate,
  "id" | "tenant_id" | "valid" | "created_at" | "updated_at"
>;
export type FiscalSeriesInput = Omit<
  FiscalSeries,
  "id" | "tenant_id" | "created_at" | "updated_at"
>;
export type FiscalProductProfileInput = Omit<
  FiscalProductProfile,
  "id" | "tenant_id" | "product_name" | "created_at" | "updated_at"
>;

export interface ApiPayment {
  id: string;
  order_id: string;
  method: "pix" | "credit_card" | "debit_card" | "cash";
  status:
    | "pending"
    | "approved"
    | "rejected"
    | "cancelled"
    | "expired"
    | "paid"
    | "failed"
    | "refunded";
  amount: number;
  provider: string | null;
  provider_payment_id?: string | null;
  provider_customer_id?: string | null;
  provider_status?: string | null;
  mercado_pago_payment_id: string | null;
  external_reference: string | null;
  transaction_id: string | null;
  currency?: string | null;
  installments?: number | null;
  card_brand?: string | null;
  card_brand_logo?: string | null;
  qr_code: string | null;
  qr_code_text: string | null;
  pix_payload?: string | null;
  pix_qr_code?: string | null;
  pix_expires_at?: string | null;
  payment_url: string | null;
  provider_error_code?: string | null;
  provider_error_message?: string | null;
  pay_on_delivery?: boolean;
  delivery_payment_method?: "cash" | "card" | string | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
  created_at: string;
  paid_at: string | null;
  cancelled_at?: string | null;
  refunded_at?: string | null;
}

export interface ApiPaymentStatus {
  order_id: string;
  pedido_status: OrderStatus;
  payment_status: ApiPayment["status"] | "pending";
  mercado_pago_payment_id: string | null;
  payment_provider?: string | null;
  provider_payment_id?: string | null;
  provider_status?: string | null;
  external_reference: string | null;
  qr_code?: string | null;
  qr_code_text?: string | null;
  pix_payload?: string | null;
  pix_qr_code?: string | null;
  pix_expires_at?: string | null;
  payment_url?: string | null;
  checkout_locked: boolean;
  payment_method: string | null;
  pay_on_delivery?: boolean;
  delivery_payment_method?: "cash" | "card" | string | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
}

export interface ApiPaymentOperationInput {
  reason?: string | null;
  value?: number | null;
}

export interface ApiAsaasCreditCardPaymentInput {
  order_id: string;
  amount?: number;
  installments: number;
  creditCard: {
    holderName: string;
    number: string;
    expiryMonth: string;
    expiryYear: string;
    ccv: string;
  };
  creditCardHolderInfo: {
    name: string;
    email: string;
    cpfCnpj: string;
    postalCode: string;
    addressNumber: string;
    addressComplement?: string | null;
    phone?: string | null;
    mobilePhone?: string | null;
  };
}

export interface ApiPagarmeCardInput {
  number: string;
  holder_name: string;
  exp_month: string;
  exp_year: string;
  cvv: string;
}

export interface ApiPagarmeCardToken {
  id: string;
  type: "card" | string;
  created_at?: string;
  expires_at?: string;
}

export interface ApiPaymentMethods {
  gateway: "mercadopago" | "pagarme" | "multi" | string;
  accept_pix: boolean;
  accept_credit_card: boolean;
  accept_debit_card: boolean;
  accept_cash: boolean;
  pix_provider?: string;
  credit_card_provider?: string;
}

export interface ApiPaymentPublicMethod {
  enabled: boolean;
  provider: string;
  gateway: string;
  reason?: string | null;
  implementation_status: "available" | "pending_backend" | string;
  public_key?: string;
  max_installments?: number;
}

export interface ApiPaymentPublicConfig {
  gateway: "multi" | string;
  routing: {
    pix_provider: string;
    credit_card_provider: string;
  };
  methods: {
    pix: ApiPaymentPublicMethod;
    credit_card: ApiPaymentPublicMethod;
    debit_card: ApiPaymentPublicMethod;
    cash: ApiPaymentPublicMethod;
  };
  providers: Record<string, unknown>;
}

export interface ApiLoyaltyLevel {
  id: string;
  name: string;
  min_points: number;
  max_points: number | null;
  icon: string;
  color: string;
}

export interface ApiLoyaltyReward {
  id: string;
  label: string;
  points_required: number;
  icon: string;
  active: boolean;
}

export interface ApiLoyaltyRule {
  id: string;
  label: string;
  icon: string;
  points: number;
  rule_type: string;
  active: boolean;
}

export interface ApiLoyaltySettings {
  id: string;
  enabled: boolean;
  points_per_real: number;
  updated_at: string;
}

export interface ApiLoyaltyBenefit {
  id: string;
  level_id: string;
  benefit_type: "product" | "discount" | "frete_gratis" | "experience";
  label: string;
  description: string | null;
  value: number;
  min_order_value: number;
  expires_in_days: number | null;
  usage_limit: number;
  stackable: boolean;
  active: boolean;
  created_at: string;
}

export interface ApiLoyaltyCycle {
  id: string;
  customer_id: string;
  start_date: string;
  end_date: string;
  points_earned: number;
  points_used: number;
  points_expired: number;
  points_rolled_over: number;
  level_reached: string | null;
  status: "active" | "closed";
  created_at: string;
  closed_at: string | null;
}

export interface ApiReferral {
  id: string;
  referrer_id: string;
  referred_id: string | null;
  referral_code: string;
  status: "pending" | "completed" | "cancelled";
  reward_points: number;
  created_at: string;
  completed_at: string | null;
}

export interface ApiCustomerLoyalty {
  id: string;
  customer_id: string;
  total_points: number;
  rollover_points: number;
  lifetime_points: number;
  cycle_start_date: string | null;
  cycle_end_date: string | null;
  benefit_expiration_date: string | null;
  last_activity_at: string | null;
  level: ApiLoyaltyLevel | null;
  transactions: ApiLoyaltyTransaction[];
  benefits: ApiLoyaltyBenefit[];
  cycles: ApiLoyaltyCycle[];
}

export interface ApiLoyaltyTransaction {
  id: string;
  order_id: string | null;
  points: number;
  transaction_type: string;
  description: string | null;
  created_at: string;
}

export interface ApiAddress {
  id: string;
  customer_id: string;
  label?: string | null;
  street: string;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city: string;
  state?: string | null;
  zip_code?: string | null;
  is_default: boolean;
  created_at: string;
}

export interface ApiCustomer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  lgpd_consent: boolean;
  lgpd_policy_version: string | null;
  marketing_email_consent: boolean;
  marketing_whatsapp_consent: boolean;
  crm_status?: string | null;
  source?: string | null;
  notes?: string | null;
  tags?: string | null;
  last_contact_at?: string | null;
  utm_source?: string | null;
  utm_campaign?: string | null;
  created_at: string;
  addresses: ApiAddress[];
}

export interface ApiCustomerChannel {
  id: string;
  customer_id: string;
  channel: string;
  identifier: string;
  normalized_identifier: string;
  is_primary: boolean;
  marketing_consent: boolean;
  source?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiCustomerIdentity {
  customer: ApiCustomer;
  channel: ApiCustomerChannel | null;
  created: boolean;
  profile_level: "lead" | "partial" | "complete";
}

export type ApiCustomerContactRiskLevel =
  | "low"
  | "attention"
  | "high"
  | "blocked";

export interface ApiCustomerContactRisk {
  customer_id?: string;
  channel: string;
  score: number;
  risk_level: ApiCustomerContactRiskLevel;
  is_blocked: boolean;
  block_reason: string | null;
  campaign_deliveries_15d: number;
  last_event_at: string | null;
}

export interface ApiCustomerContactRiskEvent {
  id?: string;
  event_type: string;
  points_delta: number;
  score_before: number;
  score_after: number;
  blocks_contact: boolean;
  source_type: string | null;
  source_id: string | null;
  occurred_at: string;
  metadata_json?: Record<string, unknown> | null;
}

export interface ApiCustomerContactRiskOverridePayload {
  action:
    | "set_score"
    | "block"
    | "unblock"
    | "complaint"
    | "reported"
    | "opt_out"
    | "whatsapp_blocked";
  reason: string;
  score?: number;
}

export interface ApiAgenteWhatsAppDashboard {
  sessions_open: number;
  sessions_human: number;
  sessions_ai_paused: number;
  messages_today: number;
  inbound_today: number;
  outbound_today: number;
  campaigns_total: number;
  stories_total: number;
}

export interface ApiAgenteWhatsAppSession {
  id: string;
  customer_id: string | null;
  customer_name: string | null;
  phone: string;
  provider: string;
  provider_contact_id: string | null;
  status: "open" | "waiting_human" | "human" | "ai_paused" | "closed";
  origin: "inbound" | "campaign" | "order_status" | "manual";
  current_intent: string | null;
  last_message_at: string | null;
  assigned_admin_id: string | null;
  ai_enabled: boolean;
  automation_blocked: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ApiAgenteWhatsAppMessage {
  id: string;
  session_id: string;
  customer_id: string | null;
  provider: string | null;
  direction: "inbound" | "outbound";
  sender_type: "customer" | "ai" | "human" | "system";
  message_type: string;
  body: string | null;
  media_url: string | null;
  media_storage_key: string | null;
  media_mime_type: string | null;
  media_duration_ms: number | null;
  media_size_bytes: number | null;
  provider_message_id: string | null;
  quoted_provider_message_id: string | null;
  response_to_message_id: string | null;
  campaign_id: string | null;
  campaign_delivery_id: string | null;
  provider_status: string | null;
  processing_status: string | null;
  idempotency_key: string | null;
  transcription_status: string | null;
  transcription_text: string | null;
  transcription_language: string | null;
  transcription_provider: string | null;
  transcription_model: string | null;
  transcription_error: string | null;
  transcription_quality: Record<string, unknown>;
  error: string | null;
  raw_payload: Record<string, unknown>;
  created_at: string;
  processed_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
}

export interface ApiAgenteWhatsAppSessionDetail {
  session: ApiAgenteWhatsAppSession;
  messages: ApiAgenteWhatsAppMessage[];
}

export interface ApiAgenteWhatsAppConversation extends ApiAgenteWhatsAppSession {
  last_message: ApiAgenteWhatsAppMessage | null;
  unread_count: number;
  attendance_mode: "ai" | "human";
}

export interface ApiAgenteWhatsAppOperationalMetrics {
  chatbots_online: number;
  conversations_online: number;
  active_attendances: number;
  waiting_response: number;
  finalized_today: number;
  unread_messages: number;
  avg_response_time_seconds: number;
  avg_attendance_time_seconds: number;
  simultaneous_attendances: number;
  active_ai_agents: number;
  human_attendants_online: number;
  generated_at: string | null;
}

export interface ApiAgenteWhatsAppAudioMetrics {
  period: { days: number; start_at: string; end_at: string } & Record<
    string,
    unknown
  >;
  audio: {
    inbound_messages: number;
    outbound_messages: number;
    audio_minutes: number;
    missing_duration_messages: number;
    tts_characters: number;
  } & Record<string, unknown>;
  stt: {
    done: number;
    low_confidence: number;
    failed: number;
    success_rate: number;
    avg_latency_ms: number | null;
  } & Record<string, unknown>;
  tts: {
    generated: number;
    failed: number;
    avg_latency_ms: number | null;
  } & Record<string, unknown>;
  jobs: Record<string, Record<string, number>>;
  cost_estimate: {
    currency: string;
    stt: number;
    tts: number;
    total: number;
    pricing_note: string;
  } & Record<string, unknown>;
  conversions: {
    campaigns: Array<{
      campaign_id: string;
      messages: number;
      sessions: number;
      customers: number;
      orders: number;
      revenue: number;
      conversion_rate: number;
      attribution: string;
    }>;
    orders: number;
    revenue: number;
    attribution: string;
  } & Record<string, unknown>;
  generated_at: string | null;
}

export interface ApiAgenteWhatsAppProductionReadiness {
  status: "ready" | "degraded" | "blocked" | string;
  flags: Record<string, boolean>;
  limits: Record<string, unknown>;
  rollout: string[];
  rollback: string[];
  checks: Array<
    {
      code: string;
      ok: boolean;
      message: string;
    } & Record<string, unknown>
  >;
  generated_at: string | null;
}

export interface ApiAgenteWhatsAppAudioRetentionCleanup {
  dry_run: boolean;
  enabled: boolean;
  retention_days: number;
  cutoff_at: string;
  scanned: number;
  eligible: number;
  deleted_files: number;
  cleared_messages: number;
  skipped: number;
  errors: Array<Record<string, string>>;
}

export interface ApiAgenteWhatsAppTool {
  name: string;
  description: string;
  category: string;
  input_schema: Record<string, unknown>;
  mutates_data: boolean;
  requires_confirmation: boolean;
  enabled: boolean;
}

export interface ApiAgenteWhatsAppToolCall {
  log_id: string | null;
  tool_name: string;
  success: boolean;
  data: Record<string, unknown> | Array<Record<string, unknown>> | null;
  error: string | null;
  latency_ms: number;
}

export interface ApiAgenteWhatsAppAIToolTrace {
  tool_name: string;
  success: boolean;
  error: string | null;
  latency_ms: number;
  arguments: Record<string, unknown>;
  data: Record<string, unknown> | Array<Record<string, unknown>> | null;
}

export interface ApiAgenteWhatsAppAIGuardrails {
  allowed_auto_queue: boolean;
  safe_for_suggestion: boolean;
  status: "allowed" | "warning" | "blocked" | string;
  reasons: string[];
  warnings: string[];
  recent_ai_responses: number;
  recent_window_seconds: number;
  consecutive_ai_outbound: number;
  last_inbound_at: string | null;
  last_ai_outbound_at: string | null;
  session_status: string;
  ai_enabled: boolean;
  automation_blocked: boolean;
}

export interface ApiAgenteWhatsAppAISettings {
  id: string;
  enabled: boolean;
  provider: "internal" | "openai" | "claude" | string;
  model: string;
  temperature: number;
  max_tokens: number;
  prompt_base: string;
  business_rules: string;
  tone_of_voice: string;
  objective: string;
  transfer_instructions: string;
  forbidden_topics: string;
  allowed_tools: Record<string, unknown>;
  openai_key_preview: string | null;
  anthropic_key_preview: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppAIProviderStatus {
  provider: string;
  model: string;
  internal: boolean;
  openai: boolean;
  claude: boolean;
  active: boolean;
  openai_key_preview: string | null;
  anthropic_key_preview: string | null;
}

export interface ApiAgenteWhatsAppAITest {
  provider: string;
  model: string;
  configured: boolean;
  response: string;
  latency_ms: number;
  tokens_input: number;
  tokens_output: number;
  prompt_preview: string;
}

export interface ApiAgenteWhatsAppAudioSettings {
  enabled: boolean;
  response_mode:
    | "never"
    | "mirror_customer_audio"
    | "always"
    | "manual_only"
    | string;
  tts_model: string;
  tts_voice: string;
  tts_format: "mp3" | "opus" | "aac" | "flac" | "wav" | "pcm" | string;
  max_chars: number;
  send_as_ptt: boolean;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppRolloutSettings {
  mode: "all" | "pilot" | "off" | string;
  pilot_phones: string;
  pilot_phones_count: number;
  hours: string;
  daily_input_limit: number;
  daily_reply_limit: number;
  daily_tts_limit: number;
  daily_usage: Record<string, number>;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppAIRespond {
  session_id: string;
  intent: string;
  response: string;
  needs_human: boolean;
  auto_queued: boolean;
  message: ApiAgenteWhatsAppMessage | null;
  tool_calls: ApiAgenteWhatsAppAIToolTrace[];
  enqueued: number;
  guardrails: ApiAgenteWhatsAppAIGuardrails;
  manager_review: Record<string, unknown>;
  campaign_context: Record<string, unknown>;
  ai_settings: Record<string, unknown>;
}

export interface ApiAgenteWhatsAppCampaign {
  id: string;
  name: string;
  status: string;
  campaign_type: string;
  audience: {
    audience_type?: string;
    phones?: string[];
    message_template?: string;
  } & Record<string, unknown>;
  message_template: string;
  scheduled_at: string | null;
  sent_count: number;
  delivered_count: number;
  read_count: number;
  replied_count: number;
  conversion_count: number;
  revenue: number;
  metrics: {
    messages?: number;
    pending?: number;
    sent?: number;
    failed?: number;
    dead?: number;
  } & Record<string, unknown>;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppCampaignTemplate {
  id: string;
  name: string;
  body: string;
  category: string;
}

export interface ApiAgenteWhatsAppCampaignDispatch {
  campaign_id: string;
  status: string;
  recipients: number;
  queued: number;
  skipped: number;
  enqueued: number;
}

export interface ApiAgenteWhatsAppStory {
  id: string;
  campaign_id: string | null;
  title: string;
  media_type: "image" | "video" | string;
  media_url: string;
  caption: string | null;
  cta_text: string | null;
  cta_url: string | null;
  status: string;
  scheduled_at: string | null;
  published_at: string | null;
  provider_story_id: string | null;
  metrics: {
    views?: number;
    replies?: number;
    clicks?: number;
    conversions?: number;
    published_count?: number;
    last_published_at?: string;
  } & Record<string, unknown>;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppStoryTemplate {
  id: string;
  name: string;
  title: string;
  caption: string;
  cta_text: string | null;
  cta_url: string | null;
}

export interface ApiAgenteWhatsAppStoryPublish {
  story_id: string;
  status: string;
  published: boolean;
}

export interface ApiAgenteWhatsAppAutomationTemplate {
  key: string;
  name: string;
  description: string;
  trigger: string;
  cooldown_days: number;
  default_message: string;
}

export interface ApiAgenteWhatsAppAutomationCandidate {
  customer_id: string;
  name: string;
  phone: string;
  reason: string;
  last_order_at: string | null;
  total_orders: number | null;
  total_spent: number | null;
  loyalty_points: number | null;
}

export interface ApiAgenteWhatsAppAutomationRun {
  key: string;
  dry_run: boolean;
  eligible: number;
  queued: number;
  skipped: number;
  enqueued: number;
  candidates: ApiAgenteWhatsAppAutomationCandidate[];
}

export interface ApiAgenteWhatsAppOutbox {
  id: string;
  message_id: string;
  session_id: string;
  customer_id: string | null;
  phone: string;
  provider: string;
  message_type: string | null;
  message_body: string | null;
  status: "pending" | "processing" | "sent" | "failed" | "dead" | string;
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  provider_message_id: string | null;
  error: string | null;
  next_attempt_at: string | null;
  locked_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiAgenteWhatsAppOutboxSummary {
  pending: number;
  processing: number;
  sent: number;
  failed: number;
  dead: number;
  queued_messages: number;
}

export interface ApiAgenteWhatsAppOutboxProcess {
  enqueued: number;
  processed: number;
  sent: number;
  failed: number;
}

export interface ApiAgenteWhatsAppProcessingJob {
  id: string;
  message_id: string;
  session_id: string;
  customer_id: string | null;
  job_type: string;
  status: "pending" | "processing" | "done" | "failed" | "dead" | string;
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
  payload: Record<string, unknown>;
  error: string | null;
  next_attempt_at: string | null;
  locked_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiAgenteWhatsAppProcessingSummary {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  dead: number;
  queued_messages: number;
}

export interface ApiAgenteWhatsAppProcessingEnqueue {
  eligible: number;
  enqueued: number;
  skipped: number;
}

export interface ApiAgenteWhatsAppCampaignContext {
  status: string;
  source: string;
  message_id: string | null;
  session_id: string | null;
  campaign_delivery_id: string | null;
  campaign_id: string | null;
  selected: Record<string, unknown> | null;
  candidates: Array<Record<string, unknown>>;
  ambiguous: boolean;
  instructions: string[];
  resolved_at: string | null;
}

export interface ApiAgenteWhatsAppAudioProcess {
  processed: number;
  done: number;
  failed: number;
}

export interface ApiAgenteWhatsAppAgentResponseProcess {
  processed: number;
  responded: number;
  skipped: number;
  failed: number;
}

export interface ApiAgenteWhatsAppTTSProcess {
  processed: number;
  generated: number;
  skipped: number;
  failed: number;
}

export interface ApiAgenteWhatsAppTTSState {
  status: string;
  message: Record<string, unknown> | null;
}

export interface ApiAgenteWhatsAppAudioState {
  message_id: string;
  message_type: string;
  media_url: string | null;
  media_storage_key: string | null;
  media_mime_type: string | null;
  media_duration_ms: number | null;
  media_size_bytes: number | null;
  transcription_status: string;
  transcription_text: string | null;
  transcription_language: string | null;
  transcription_provider: string | null;
  transcription_model: string | null;
  transcription_error: string | null;
  transcription_quality: Record<string, unknown>;
  processing_status: string;
  processed_at: string | null;
}

export interface ApiAgenteWhatsAppOutboxMetrics extends ApiAgenteWhatsAppOutboxSummary {
  oldest_pending_age_seconds: number | null;
  avg_send_latency_seconds: number | null;
  last_sent_at: string | null;
  last_error_at: string | null;
  last_error: string | null;
}

export interface ApiAgenteWhatsAppProviderState {
  id: string;
  provider: string;
  status: "active" | "paused" | string;
  consecutive_failures: number;
  failure_threshold: number;
  last_failure_at: string | null;
  last_success_at: string | null;
  paused_at: string | null;
  paused_until: string | null;
  paused_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiAgenteWhatsAppChannelSettings {
  id: string;
  active_provider: "official" | "baileys" | string;
  whatsapp_gateway_instance_id: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppOutboxAlert {
  level: "warning" | "critical" | string;
  code: string;
  message: string;
}

export interface ApiAgenteWhatsAppInternalAlert {
  id: string;
  alert_type: string;
  level: "info" | "warning" | "critical" | string;
  status: "active" | "acknowledged" | "resolved" | string;
  title: string;
  message: string;
  dedupe_key: string;
  payload: Record<string, unknown>;
  first_seen_at: string | null;
  last_seen_at: string | null;
  acknowledged_at: string | null;
  resolved_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppOutboxAlerts {
  alerts: ApiAgenteWhatsAppOutboxAlert[];
  providers: ApiAgenteWhatsAppProviderState[];
  metrics: ApiAgenteWhatsAppOutboxMetrics;
  internal_alerts: ApiAgenteWhatsAppInternalAlert[];
}

export interface ApiAgenteWhatsAppProviderObservability {
  provider: string;
  status: string;
  sent: number;
  failed: number;
  dead: number;
  pending: number;
  success_rate: number;
  avg_send_latency_seconds: number | null;
  consecutive_failures: number;
  last_failure_at: string | null;
  last_success_at: string | null;
  paused_until: string | null;
}

export interface ApiAgenteWhatsAppRecentError {
  id: string;
  status: string;
  provider: string;
  phone: string;
  attempts: number;
  error: string | null;
  updated_at: string | null;
}

export interface ApiAgenteWhatsAppObservability {
  health_status: "healthy" | "degraded" | "critical" | string;
  health_message: string;
  success_rate: number;
  failure_rate: number;
  attempted_deliveries: number;
  active_alerts: number;
  critical_alerts: number;
  providers_paused: number;
  oldest_pending_age_seconds: number | null;
  avg_send_latency_seconds: number | null;
  last_sent_at: string | null;
  last_error_at: string | null;
  alert_status_counts: Record<string, number>;
  providers: ApiAgenteWhatsAppProviderObservability[];
  recent_errors: ApiAgenteWhatsAppRecentError[];
  alert_history: ApiAgenteWhatsAppInternalAlert[];
}

export interface ApiLgpdPolicy {
  id: string;
  version: string;
  title: string;
  intro_text: string | null;
  data_controller_text: string | null;
  data_collected_text: string | null;
  data_usage_text: string | null;
  data_retention_text: string | null;
  rights_text: string | null;
  contact_text: string | null;
  marketing_email_label: string | null;
  marketing_whatsapp_label: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiShipping {
  shipping_price: number;
  shipping_type: string;
  rule_name: string;
  free: boolean;
  estimated_time: number;
  available: boolean;
  message: string;
  distance_km?: number | null;
}

// ── Exit Popup ────────────────────────────────────────────────────────────────

export interface ApiExitPopupConfig {
  enabled: boolean;
  title: string;
  subtitle: string;
  coupon_code: string | null;
  button_text: string;
  image_url: string | null;
  show_once_per_session: boolean;
  trigger_delay_seconds: number;
  updated_at: string | null;
}

export const exitPopupApi = {
  get: () => get<ApiExitPopupConfig>("/exit-popup"),
  update: (body: Partial<ApiExitPopupConfig>) =>
    put<ApiExitPopupConfig>("/exit-popup", body),
};

// ── Admin Users + RBAC ────────────────────────────────────────────────────────

export interface ApiAdminUser {
  id: string;
  name: string;
  email: string;
  active: boolean;
  phone?: string | null;
  role_id?: string | null;
  role_name?: string | null;
  store_id?: string | null;
  last_login_at?: string | null;
  created_by?: string | null;
  updated_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiRole {
  id: string;
  name: string;
  description?: string | null;
  is_system: boolean;
  user_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ApiModule {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  parent_id?: string | null;
  order_index: number;
  is_active: boolean;
}

export interface ApiPermission {
  id: string;
  key: string;
  name: string;
  description?: string | null;
}

export interface ApiRolePermission {
  module_id: string;
  permission_id: string;
  allowed: boolean;
}

export interface ApiAuditLog {
  id: string;
  user_id?: string | null;
  user_name?: string | null;
  action: string;
  module_key?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  ip_address?: string | null;
  created_at: string;
}

export interface ApiEffectivePermissions {
  is_master: boolean;
  role_id?: string | null;
  role_name?: string | null;
  modules: Record<string, Record<string, boolean>>;
}

export const adminUsersApi = {
  list: () => get<ApiAdminUser[]>("/admin/users"),
  create: (body: {
    name: string;
    email: string;
    password: string;
    active?: boolean;
    phone?: string;
    role_id?: string;
    store_id?: string;
  }) => post<ApiAdminUser>("/admin/users", body),
  update: (
    id: string,
    body: {
      name?: string;
      email?: string;
      active?: boolean;
      password?: string;
      phone?: string;
      role_id?: string | null;
      store_id?: string | null;
    },
  ) => put<ApiAdminUser>(`/admin/users/${id}`, body),
  toggleStatus: (id: string) =>
    patch<ApiAdminUser>(`/admin/users/${id}/status`, {}),
  resetPassword: (id: string, new_password: string) =>
    patch<null>(`/admin/users/${id}/reset-password`, { new_password }),
  remove: (id: string) => del<null>(`/admin/users/${id}`),
};

export const rbacApi = {
  // Roles
  listRoles: () => get<ApiRole[]>("/admin/roles"),
  createRole: (body: { name: string; description?: string }) =>
    post<ApiRole>("/admin/roles", body),
  updateRole: (id: string, body: { name?: string; description?: string }) =>
    put<ApiRole>(`/admin/roles/${id}`, body),
  deleteRole: (id: string) => del<null>(`/admin/roles/${id}`),
  duplicateRole: (id: string) =>
    post<ApiRole>(`/admin/roles/${id}/duplicate`, {}),

  // Modules & permissions
  listModules: () => get<ApiModule[]>("/admin/modules"),
  listPermissions: () => get<ApiPermission[]>("/admin/permissions"),

  // Role permission matrix
  getRolePermissions: (roleId: string) =>
    get<ApiRolePermission[]>(`/admin/roles/${roleId}/permissions`),
  updateRolePermissions: (roleId: string, permissions: ApiRolePermission[]) =>
    put<null>(`/admin/roles/${roleId}/permissions`, { permissions }),

  // User permission overrides
  getUserPermissions: (userId: string) =>
    get<ApiRolePermission[]>(`/admin/users/${userId}/permissions`),
  updateUserPermissions: (userId: string, permissions: ApiRolePermission[]) =>
    put<null>(`/admin/users/${userId}/permissions`, { permissions }),

  // Audit logs
  getAuditLogs: (params?: {
    user_id?: string;
    module_key?: string;
    action?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.user_id) qs.set("user_id", params.user_id);
    if (params?.module_key) qs.set("module_key", params.module_key);
    if (params?.action) qs.set("action", params.action);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset) qs.set("offset", String(params.offset));
    const q = qs.toString();
    return get<{ total: number; items: ApiAuditLog[] }>(
      `/admin/audit-logs${q ? `?${q}` : ""}`,
    );
  },

  // Effective permissions for current session
  myPermissions: () =>
    get<ApiEffectivePermissions>("/admin/auth/me/permissions"),
};

export interface ApiDashboard {
  total_orders: number;
  waiting_payment_orders: number;
  total_revenue: number;
  estimated_revenue: number;
  effective_revenue: number;
  pending_orders: number;
  total_products: number;
  total_customers: number;
  daily_revenue: { day: string; revenue: number }[];
  daily_estimated_revenue?: { day: string; revenue: number }[];
}

export interface ApiPaymentGatewayConfig {
  id: string;
  gateway: string;
  sandbox: boolean;
  accept_pix: boolean;
  accept_credit_card: boolean;
  accept_debit_card: boolean;
  accept_cash: boolean;
  pix_provider: "mercado_pago" | "asaas" | string;
  credit_card_provider: "mercado_pago" | "asaas" | string;
  mp_enabled: boolean;
  mp_environment: string;
  pix_key: string | null;
  pix_key_type: string | null;
  pix_beneficiary_name: string | null;
  pix_beneficiary_city: string | null;
  mp_public_key: string | null;
  mp_access_token_masked: string | null;
  mp_webhook_secret_masked: string | null;
  mp_pix_enabled: boolean;
  mp_credit_card_enabled: boolean;
  mp_max_installments: number;
  mp_last_health_check_at: string | null;
  mp_last_health_check_status: string;
  mp_last_health_check_message: string | null;
  asaas_enabled: boolean;
  asaas_environment: string;
  asaas_api_key_masked: string | null;
  asaas_webhook_token_masked: string | null;
  asaas_pix_enabled: boolean;
  asaas_credit_card_enabled: boolean;
  asaas_max_installments: number;
  asaas_tokenization_status: string;
  asaas_last_health_check_at: string | null;
  asaas_last_health_check_status: string;
  asaas_last_health_check_message: string | null;
  pagarme_enabled: boolean;
  pagarme_environment: string;
  pagarme_public_key: string | null;
  pagarme_secret_key_masked: string | null;
  pagarme_webhook_secret_masked: string | null;
  pagarme_pix_enabled: boolean;
  pagarme_credit_card_enabled: boolean;
  pagarme_max_installments: number;
  pagarme_last_health_check_at: string | null;
  pagarme_last_health_check_status: string;
  pagarme_last_health_check_message: string | null;
  stripe_publishable_key: string | null;
  stripe_secret_key_masked: string | null;
  pagseguro_email: string | null;
  pagseguro_token_masked: string | null;
  updated_at: string;
}

export interface ApiPaymentGatewayConfigUpdate {
  gateway?: string;
  sandbox?: boolean;
  accept_pix?: boolean;
  accept_credit_card?: boolean;
  accept_debit_card?: boolean;
  accept_cash?: boolean;
  pix_provider?: "mercado_pago" | "asaas" | string;
  credit_card_provider?: "mercado_pago" | "asaas" | string;
  pix_key?: string | null;
  pix_key_type?: string | null;
  pix_beneficiary_name?: string | null;
  pix_beneficiary_city?: string | null;
  mp_enabled?: boolean;
  mp_environment?: string;
  mp_public_key?: string | null;
  mp_access_token?: string | null;
  mp_webhook_secret?: string | null;
  mp_pix_enabled?: boolean;
  mp_credit_card_enabled?: boolean;
  mp_max_installments?: number;
  asaas_enabled?: boolean;
  asaas_environment?: string;
  asaas_api_key?: string | null;
  asaas_webhook_token?: string | null;
  asaas_pix_enabled?: boolean;
  asaas_credit_card_enabled?: boolean;
  asaas_max_installments?: number;
  asaas_tokenization_status?: string;
  pagarme_enabled?: boolean;
  pagarme_environment?: string;
  pagarme_public_key?: string | null;
  pagarme_secret_key?: string | null;
  pagarme_webhook_secret?: string | null;
  pagarme_pix_enabled?: boolean;
  pagarme_credit_card_enabled?: boolean;
  pagarme_max_installments?: number;
  stripe_publishable_key?: string | null;
  stripe_secret_key?: string | null;
  stripe_webhook_secret?: string | null;
  pagseguro_email?: string | null;
  pagseguro_token?: string | null;
}

export interface ApiAdmin {
  id: string;
  email: string;
  name: string;
  active: boolean;
  phone?: string | null;
  role_id?: string | null;
  store_id?: string | null;
  last_login_at?: string | null;
  force_password_change: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ApiAdminTenantMembership {
  tenant_id: string;
  membership_id: string;
  name: string;
  slug: string;
  role: string;
  is_default: boolean;
}

export interface ApiAdminTenantSelection {
  access_token: string;
  token_type: string;
}

export type ApiPlatformTenantStatus = "active" | "suspended" | "disabled";
export type ApiPlatformDomainStatus =
  | "pending"
  | "awaiting_dns"
  | "verifying"
  | "verified"
  | "active"
  | "suspended"
  | "dns_error"
  | "ssl_error"
  | "removed";
export type ApiPlatformLicenseStatus =
  | "trial"
  | "active"
  | "grace_period"
  | "expired"
  | "suspended"
  | "blocked"
  | "cancelled";
export type ApiPlatformBillingStatus =
  | "current"
  | "pending"
  | "overdue"
  | "courtesy"
  | "not_configured";

export interface ApiPlatformPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  pages: number;
}

export type ApiPlatformUserStatus = "active" | "inactive";

export interface ApiPlatformUserRole {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  is_system: boolean;
}

export interface ApiPlatformUser {
  id: string;
  email: string;
  name: string;
  active: boolean;
  status: ApiPlatformUserStatus;
  phone?: string | null;
  job_title?: string | null;
  last_login_at?: string | null;
  force_password_change: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  platform_roles: ApiPlatformUserRole[];
  membership_count: number;
}

export interface ApiPlatformUsersListParams {
  page?: number;
  page_size?: number;
  q?: string;
  status?: ApiPlatformUserStatus;
  role?: string;
}

export type ApiPlatformSettingsStatus = "ok" | "attention" | "critical";
export type ApiPlatformSettingsAlertSeverity = "info" | "warning" | "critical";
export type ApiPlatformJwtSecretState = "configured" | "default" | "missing";
export type ApiPlatformRolloutCategory =
  | "isolation"
  | "runtime"
  | "security"
  | "access";

export interface ApiPlatformApplicationSettings {
  app_name: string;
  app_version: string;
  platform_brand_name: string;
  debug: boolean;
}

export interface ApiPlatformSecuritySettings {
  jwt_secret_state: ApiPlatformJwtSecretState;
  platform_rbac_enabled: boolean;
  multi_tenant_auth_enabled: boolean;
}

export interface ApiPlatformDomainSettings {
  enabled: boolean;
  trust_proxy_headers: boolean;
  platform_hostnames: string[];
  platform_hostname_count: number;
  invalid_platform_hostname_count: number;
  trusted_proxy_count: number;
  invalid_trusted_proxy_count: number;
}

export interface ApiPlatformRolloutFlag {
  key: string;
  label: string;
  enabled: boolean;
  category: ApiPlatformRolloutCategory;
}

export interface ApiPlatformSettingsAlert {
  key: string;
  severity: ApiPlatformSettingsAlertSeverity;
  title: string;
  description: string;
}

export interface ApiPlatformSettings {
  source: "environment";
  read_only: true;
  restart_required: true;
  status: ApiPlatformSettingsStatus;
  application: ApiPlatformApplicationSettings;
  security: ApiPlatformSecuritySettings;
  domains: ApiPlatformDomainSettings;
  rollout_flags: ApiPlatformRolloutFlag[];
  alerts: ApiPlatformSettingsAlert[];
}

export type ApiPlatformOperationalStatus =
  | "healthy"
  | "degraded"
  | "critical"
  | "unknown";
export type ApiPlatformConnectionStatus =
  | "healthy"
  | "degraded"
  | "failed"
  | "unknown";

export interface ApiPlatformSessionRole {
  key: string;
  name: string;
}

export interface ApiPlatformSession {
  user_id: string;
  roles: ApiPlatformSessionRole[];
  permissions: string[];
}

export interface ApiPlatformTenantReference {
  id: string;
  name: string;
}

export interface ApiPlatformOperationalPage<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
}

export interface ApiPlatformHealthComponent {
  key: string;
  label: string;
  status: ApiPlatformOperationalStatus;
  checked_at?: string | null;
  latency_ms?: number | null;
  message?: string | null;
}

export interface ApiPlatformHealth {
  status: ApiPlatformOperationalStatus;
  generated_at: string;
  stale: boolean;
  components: ApiPlatformHealthComponent[];
  alerts: string[];
}

export interface ApiPlatformIntegrationCategory {
  key: string;
  label: string;
  total: number;
  healthy: number;
  degraded: number;
  failed: number;
  unknown: number;
}

export interface ApiPlatformIntegrationsOverview {
  total: number;
  configured: number;
  healthy: number;
  degraded: number;
  failed: number;
  unknown: number;
  by_category: ApiPlatformIntegrationCategory[];
  generated_at: string;
}

export interface ApiPlatformIntegrationConnection {
  id: string;
  tenant: ApiPlatformTenantReference;
  category: string;
  provider: string;
  status: ApiPlatformConnectionStatus;
  configured: boolean;
  last_sync_at?: string | null;
  updated_at?: string | null;
  error_present: boolean;
}

export type ApiPlatformJobStatus =
  | "queued"
  | "running"
  | "retrying"
  | "succeeded"
  | "failed"
  | "dead"
  | "cancelled"
  | "unknown";

export interface ApiPlatformJobWorker {
  key: string;
  instance_key: string;
  status: ApiPlatformOperationalStatus;
  last_heartbeat_at?: string | null;
  stale: boolean;
}

export interface ApiPlatformJobsOverview {
  total: number;
  queued: number;
  running: number;
  retrying: number;
  succeeded: number;
  failed: number;
  dead: number;
  oldest_pending_at?: string | null;
  workers: ApiPlatformJobWorker[];
  generated_at: string;
}

export interface ApiPlatformJobQueue {
  key: string;
  label: string;
  total: number;
  queued: number;
  running: number;
  retrying: number;
  succeeded: number;
  failed: number;
  dead: number;
  oldest_pending_at?: string | null;
}

export interface ApiPlatformJobQueues {
  items: ApiPlatformJobQueue[];
  generated_at: string;
}

export interface ApiPlatformJobItem {
  id: string;
  tenant: ApiPlatformTenantReference;
  queue: string;
  job_type: string;
  status: ApiPlatformJobStatus;
  source_status: string;
  attempts: number;
  max_attempts: number;
  created_at?: string | null;
  scheduled_at?: string | null;
  next_attempt_at?: string | null;
  locked_at?: string | null;
  updated_at?: string | null;
  finished_at?: string | null;
  age_seconds: number;
  error_present: boolean;
}

export interface ApiPlatformGatewayOverview {
  runtime: {
    status: ApiPlatformOperationalStatus;
    version?: string | null;
    checked_at?: string | null;
    stale: boolean;
  };
  total_instances: number;
  connected: number;
  disconnected: number;
  degraded: number;
  unknown: number;
  last_activity_at?: string | null;
}

export interface ApiPlatformGatewayInstance {
  id: string;
  tenant: ApiPlatformTenantReference;
  name: string;
  provider: string;
  status: string;
  phone_masked?: string | null;
  last_seen_at?: string | null;
  connected_at?: string | null;
  disconnected_at?: string | null;
  updated_at?: string | null;
}

export interface ApiPlatformGatewayLog {
  id: string;
  action: string;
  status: string;
  message?: string | null;
  created_at?: string | null;
}

export interface ApiPlatformGatewayLogs {
  items: ApiPlatformGatewayLog[];
  total: number;
}

export interface ApiPlatformErrorsOverview {
  total_open: number;
  critical_open: number;
  acknowledged: number;
  resolved: number;
  last_seen_at?: string | null;
  by_source: Array<{ source: string; total_open: number }>;
  generated_at: string;
}

export interface ApiPlatformErrorItem {
  id: string;
  tenant?: ApiPlatformTenantReference | null;
  fingerprint: string;
  source: string;
  severity: "info" | "warning" | "error" | "critical";
  status: "open" | "acknowledged" | "resolved";
  error_code?: string | null;
  exception_type?: string | null;
  message: string;
  method?: string | null;
  path?: string | null;
  request_id?: string | null;
  occurrence_count: number;
  first_seen_at: string;
  last_seen_at: string;
  acknowledged_at?: string | null;
  resolved_at?: string | null;
}

export interface ApiPlatformErrorDetail extends ApiPlatformErrorItem {
  acknowledgement_note?: string | null;
  resolution_note?: string | null;
}

export interface ApiPlatformStorageOverview {
  generated_at: string;
  stale: boolean;
  status: ApiPlatformOperationalStatus;
  disk: {
    total_bytes: number;
    used_bytes: number;
    free_bytes: number;
    usage_percent: number;
  };
  uploads: { bytes: number; files: number };
  optimized: { bytes: number; files: number };
  baileys: { bytes: number; files: number };
  legacy_unattributed: { bytes: number; files: number };
}

export interface ApiPlatformTenantStorage {
  tenant: ApiPlatformTenantReference;
  bytes: number;
  files: number;
  limit_bytes?: number | null;
  usage_percent?: number | null;
  usage_state: "normal" | "warning" | "critical" | "unknown";
}

export interface ApiPlatformBackupComponent {
  key: string;
  status: ApiPlatformOperationalStatus;
  size_bytes?: number | null;
  validated: boolean;
}

export interface ApiPlatformBackupsOverview {
  generated_at: string;
  stale: boolean;
  last_attempt_at?: string | null;
  last_success_at?: string | null;
  status: ApiPlatformOperationalStatus;
  age_seconds?: number | null;
  schedule?: string | null;
  components: ApiPlatformBackupComponent[];
  restore_drill: {
    status: ApiPlatformOperationalStatus;
    last_tested_at?: string | null;
  };
}

export interface ApiPlatformBackupRun {
  run_id: string;
  started_at?: string | null;
  finished_at?: string | null;
  status: ApiPlatformOperationalStatus;
  components: ApiPlatformBackupComponent[];
  failure_phase?: string | null;
  failure_code?: string | null;
}

export interface ApiPlatformBackupRuns {
  items: ApiPlatformBackupRun[];
}

export function buildPlatformUsersQuery(
  params: ApiPlatformUsersListParams = {},
): string {
  const query = new URLSearchParams();
  if (params.page !== undefined) query.set("page", String(params.page));
  if (params.page_size !== undefined)
    query.set("page_size", String(params.page_size));
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.status) query.set("status", params.status);
  if (params.role?.trim()) query.set("role", params.role.trim());
  return query.toString();
}

export interface ApiPlatformTenantDomain {
  id: string;
  tenant_id: string;
  hostname: string;
  kind: "subdomain" | "custom";
  status: ApiPlatformDomainStatus;
  is_primary?: boolean;
  expected_txt_record?: string | null;
  expected_cname?: string | null;
  verified_at?: string | null;
  activated_at?: string | null;
  suspended_at?: string | null;
  removed_at?: string | null;
  ssl_status?: "pending" | "active" | "error" | null;
  ssl_issued_at?: string | null;
  ssl_expires_at?: string | null;
  last_checked_at?: string | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiPlatformTenant {
  id: string;
  name: string;
  slug: string;
  status: ApiPlatformTenantStatus;
  legal_name?: string | null;
  timezone: string;
  locale: string;
  is_legacy: boolean;
  plan?: ApiPlatformPlan | null;
  license?: ApiPlatformLicense | null;
  trade_name?: string | null;
  document?: string | null;
  responsible?: string | null;
  last_access?: string | null;
  days_remaining?: number | null;
  domain_status?: ApiPlatformDomainStatus | null;
  user_count?: number;
  users_count?: number;
  primary_domain?: ApiPlatformTenantDomain | null;
  billing_status?: "ok" | "pending" | "overdue" | null;
  created_at: string;
  updated_at: string;
  domains?: ApiPlatformTenantDomain[];
}

export interface ApiPlatformTenantProfile {
  trade_name?: string | null;
  tax_id?: string | null;
  state_registration?: string | null;
  municipal_registration?: string | null;
  segment?: string | null;
  website?: string | null;
  whatsapp?: string | null;
  billing_email?: string | null;
  internal_code?: string | null;
  logo_url?: string | null;
  legal_representative_name?: string | null;
  legal_representative_document?: string | null;
  legal_representative_email?: string | null;
  legal_representative_phone?: string | null;
  email?: string | null;
  phone?: string | null;
  address_line?: string | null;
  address_number?: string | null;
  address_extra?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  configuration_status?: string;
  metadata_json?: string;
}

export interface ApiPlatformTenantCreate {
  name: string;
  slug: string;
  legal_name?: string | null;
  timezone?: string;
  locale?: string;
}

export interface ApiPlatformTenantUpdate {
  name?: string;
  legal_name?: string | null;
  timezone?: string;
  locale?: string;
  profile?: ApiPlatformTenantProfile | null;
}

export interface ApiPlatformCompanyWizard {
  tenant: ApiPlatformTenantCreate;
  owner: {
    name: string;
    email: string;
    phone?: string | null;
    job_title?: string | null;
    password: string;
    force_password_change?: boolean;
    status?: "active" | "invited";
  };
  profile?: ApiPlatformTenantProfile | null;
  plan_id?: string | null;
  module_ids?: string[];
  trial_days?: number | null;
  billing_cycle?: "monthly" | "quarterly" | "semiannual" | "annual" | "custom";
  currency?: string;
  grace_period_days?: number;
  auto_renew?: boolean;
  initial_status?: ApiPlatformTenantStatus;
  license_starts_at?: string | null;
  license_expires_at?: string | null;
  contract_value?: number | null;
  first_due_at?: string | null;
  domain?: {
    hostname: string;
    kind: "subdomain" | "custom";
  } | null;
}

export interface ApiPlatformPlan {
  id: string;
  name: string;
  key: string;
  description?: string | null;
  plan_type?: "public" | "custom";
  status: "active" | "inactive" | "archived";
  billing_cycle?:
    | "monthly"
    | "quarterly"
    | "semiannual"
    | "annual"
    | "custom"
    | null;
  currency?: string;
  grace_period_days?: number;
  auto_renew_default?: boolean;
  price?: number | null;
  monthly_price?: number | null;
  quarterly_price?: number | null;
  semiannual_price?: number | null;
  annual_price?: number | null;
  trial_days?: number;
  max_users?: number | null;
  max_stores?: number | null;
  max_storage_mb?: number | null;
  max_orders?: number | null;
  max_whatsapp_instances?: number | null;
  support_level?: string | null;
  display_order?: number;
  module_ids?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface ApiPlatformModule {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  module_group:
    | "operation"
    | "delivery"
    | "management"
    | "marketing"
    | "crm"
    | "integrations";
  active: boolean;
  display_order?: number;
  dependencies_json?: string;
  default_config_json?: string | null;
  config_configured?: boolean;
  entitlement?: {
    id: string;
    enabled: boolean;
    origin: "plan" | "addon" | "courtesy" | "trial";
    starts_at?: string | null;
    ends_at?: string | null;
    limit_value?: number | null;
    additional_price?: number;
    block_reason?: string | null;
    config_json?: string | null;
    config_configured?: boolean;
  } | null;
  created_at?: string;
  updated_at?: string;
}

export interface ApiPlatformModuleWrite {
  key: string;
  name: string;
  description?: string | null;
  module_group: ApiPlatformModule["module_group"];
  active?: boolean;
  display_order?: number;
  dependencies?: string[];
  default_config?: Record<string, unknown>;
}

export interface ApiPlatformLicense {
  id: string;
  tenant_id: string;
  plan_id?: string | null;
  status: ApiPlatformLicenseStatus;
  starts_at?: string | null;
  expires_at?: string | null;
  trial_ends_at?: string | null;
  grace_period_ends_at?: string | null;
  billing_cycle?: string;
  currency?: string;
  grace_period_days?: number;
  auto_renew?: boolean;
  contract_value?: number | null;
  next_due_at?: string | null;
  days_remaining?: number | null;
  days_used?: number;
  suspended_at?: string | null;
  suspension_reason?: string | null;
  blocked_at?: string | null;
  block_reason?: string | null;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  ends_at?: string | null;
  grace_ends_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ApiPlatformTenantUser {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  active: boolean;
  role_id: string;
  last_login_at?: string | null;
  force_password_change: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  membership: {
    id: string;
    tenant_id: string;
    role: ApiPlatformTenantMembershipRole;
    status: ApiPlatformTenantMembershipStatus;
    joined_at?: string | null;
  };
}

export type ApiPlatformTenantMembershipRole =
  | "owner"
  | "admin"
  | "manager"
  | "operator"
  | "viewer";

export type ApiPlatformTenantMembershipStatus =
  | "active"
  | "invited"
  | "suspended"
  | "revoked";

export interface ApiPlatformTenantUserCreate {
  name: string;
  email: string;
  phone?: string | null;
  password: string;
  force_password_change: boolean;
  membership_role: Exclude<ApiPlatformTenantMembershipRole, "owner">;
  role_id?: string | null;
  reason: string;
}

export interface ApiPlatformInvitation {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  phone?: string | null;
  job_title?: string | null;
  membership_role: Exclude<ApiPlatformTenantMembershipRole, "owner">;
  role_id?: string | null;
  status: "pending" | "accepted" | "expired" | "revoked";
  reason: string;
  invited_by?: string | null;
  accepted_by?: string | null;
  expires_at: string;
  sent_at: string;
  accepted_at?: string | null;
  revoked_at?: string | null;
  resend_count: number;
  created_at: string;
  updated_at: string;
}

export interface ApiPlatformAdminPublic {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  active: boolean;
  role_id?: string | null;
  last_login_at?: string | null;
  force_password_change: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ApiPlatformInvoice {
  id: string;
  tenant_id: string;
  plan_id?: string | null;
  status:
    | "draft"
    | "pending"
    | "paid"
    | "overdue"
    | "cancelled"
    | "refunded"
    | "negotiated"
    | "courtesy";
  period_start: string;
  period_end: string;
  base_amount: number;
  additions_amount: number;
  discount_amount: number;
  total_amount: number;
  due_at?: string | null;
  paid_at?: string | null;
  notes?: string | null;
  created_at: string;
}

export interface ApiPlatformBillingHistory {
  id: string;
  action: string;
  actor_label?: string | null;
  reason?: string | null;
  before_data?: string | null;
  after_data?: string | null;
  created_at: string;
}

export interface ApiPlatformUsageMetric {
  id: string;
  tenant_id: string;
  metric_key: string;
  period_key: string;
  value: number;
  updated_at: string;
}

export interface ApiPlatformSupportSession {
  id: string;
  tenant_id: string;
  actor_user_id?: string | null;
  target_user_id?: string | null;
  reason: string;
  status: "active" | "ended" | "expired" | "revoked";
  starts_at: string;
  expires_at: string;
  exchanged_at?: string | null;
  last_seen_at?: string | null;
  ended_at?: string | null;
  ip_address?: string | null;
  user_agent?: string | null;
  created_at: string;
}

export interface ApiPlatformTenantSecurity {
  active_users: number;
  invited_users: number;
  blocked_users: number;
  active_support_sessions: number;
  support_sessions: ApiPlatformSupportSession[];
  session_revocation_available: boolean;
  two_factor_available: boolean;
}

export interface ApiPlatformTenantNote {
  id: string;
  tenant_id: string;
  author_user_id?: string | null;
  note: string;
  created_at: string;
  author?: { id: string; name: string; email: string } | null;
}

export interface ApiPlatformAuditLog {
  id: string;
  tenant_id?: string | null;
  actor_user_id?: string | null;
  actor_label: string;
  actor_role?: string | null;
  action: string;
  resource_type?: string | null;
  resource_id?: string | null;
  reason?: string | null;
  before_data?: string | null;
  after_data?: string | null;
  metadata_json?: string | null;
  ip_address?: string | null;
  correlation_id?: string | null;
  created_at: string;
}

export interface ApiPlatformTenantDetail extends ApiPlatformTenant {
  profile?: ApiPlatformTenantProfile | null;
  modules?: ApiPlatformModule[];
  domains?: ApiPlatformTenantDomain[];
}

export interface ApiPlatformDashboard {
  tenants: {
    total: number;
    active: number;
    suspended: number;
    disabled: number;
  };
  licenses: {
    trial: number;
    active: number;
    grace_period: number;
    expired: number;
    suspended: number;
    blocked: number;
    cancelled: number;
    expiring_7d: number;
  };
  billing: {
    pending_total: string;
    overdue_count: number;
  };
  domains: {
    active: number;
    pending: number;
    error: number;
  };
  generated_at: string;
  metrics: {
    total_tenants: number;
    active_tenants: number;
    created_month: number;
    total_users: number;
    trial_licenses: number;
    active_licenses: number;
    mrr: number;
    overdue_invoices: number;
    active_domains: number;
    expired_licenses: number;
    pending_invoices: number;
    domain_errors: number;
    user_limits_reached: number;
  };
  alerts: Array<{
    key: string;
    severity: "info" | "warning" | "critical";
    title: string;
    count: number;
    description: string;
    tenant_ids: string[];
  }>;
}

export interface ApiPlatformProvisionResult {
  tenant: ApiPlatformTenantDetail;
  owner: ApiPlatformAdminPublic;
  license: ApiPlatformLicense;
  domain?: ApiPlatformTenantDomain | null;
  verification?: {
    record_type: "TXT";
    record_name: string;
    record_value: string;
  } | null;
}

export interface ApiPlatformDomainCreation {
  domain: ApiPlatformTenantDomain;
  verification: {
    record_type: string;
    record_name: string;
    record_value: string;
  };
}

export const platformUsersApi = {
  list: (params: ApiPlatformUsersListParams = {}) => {
    const query = buildPlatformUsersQuery(params);
    return get<ApiPlatformPage<ApiPlatformUser>>(
      `/admin/platform/users${query ? `?${query}` : ""}`,
    );
  },
};

export interface ApiPlatformBranding {
  logo_url: string;
  favicon_url: string;
}

export const platformBrandingApi = {
  get: () => get<ApiPlatformBranding>("/admin/platform/settings/branding"),
  save: (branding: ApiPlatformBranding) =>
    put<ApiPlatformBranding>("/admin/platform/settings/branding", branding),
  upload: async (file: File): Promise<string> => {
    const form = new FormData();
    form.append("file", file);
    const result = await postForm<{ url: string }>(
      "/admin/platform/settings/branding/upload",
      form,
    );
    return result.url;
  },
};

export const platformSettingsApi = {
  get: () => get<ApiPlatformSettings>("/admin/platform/settings"),
};

export const platformSessionApi = {
  get: () => get<ApiPlatformSession>("/admin/platform/session"),
};

export const platformHealthApi = {
  get: () => get<ApiPlatformHealth>("/admin/platform/health"),
};

export const platformIntegrationsApi = {
  overview: () =>
    get<ApiPlatformIntegrationsOverview>(
      "/admin/platform/integrations/overview",
    ),
  connections: (params: { page?: number; page_size?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.page_size !== undefined)
      query.set("page_size", String(params.page_size));
    const suffix = query.toString();
    return get<ApiPlatformOperationalPage<ApiPlatformIntegrationConnection>>(
      `/admin/platform/integrations/connections${suffix ? `?${suffix}` : ""}`,
    );
  },
};

export const platformJobsApi = {
  overview: () => get<ApiPlatformJobsOverview>("/admin/platform/jobs/overview"),
  queues: () => get<ApiPlatformJobQueues>("/admin/platform/jobs/queues"),
  items: (params: { page?: number; page_size?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.page_size !== undefined)
      query.set("page_size", String(params.page_size));
    const suffix = query.toString();
    return get<ApiPlatformOperationalPage<ApiPlatformJobItem>>(
      `/admin/platform/jobs/items${suffix ? `?${suffix}` : ""}`,
    );
  },
};

export const platformGatewayApi = {
  overview: () =>
    get<ApiPlatformGatewayOverview>("/admin/platform/gateway/overview"),
  instances: (params: { page?: number; page_size?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.page_size !== undefined)
      query.set("page_size", String(params.page_size));
    const suffix = query.toString();
    return get<ApiPlatformOperationalPage<ApiPlatformGatewayInstance>>(
      `/admin/platform/gateway/instances${suffix ? `?${suffix}` : ""}`,
    );
  },
  logs: (instanceId: string, params: { tenant_id: string; limit?: number }) => {
    const query = new URLSearchParams({ tenant_id: params.tenant_id });
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    return get<ApiPlatformGatewayLogs>(
      `/admin/platform/gateway/instances/${encodeURIComponent(instanceId)}/logs?${query.toString()}`,
    );
  },
};

export const platformErrorsApi = {
  overview: () =>
    get<ApiPlatformErrorsOverview>("/admin/platform/errors/overview"),
  list: (params: { page?: number; page_size?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.page_size !== undefined)
      query.set("page_size", String(params.page_size));
    const suffix = query.toString();
    return get<ApiPlatformOperationalPage<ApiPlatformErrorItem>>(
      `/admin/platform/errors${suffix ? `?${suffix}` : ""}`,
    );
  },
  detail: (errorId: string) =>
    get<ApiPlatformErrorDetail>(
      `/admin/platform/errors/${encodeURIComponent(errorId)}`,
    ),
  acknowledge: (errorId: string, note: string) =>
    post<ApiPlatformErrorDetail>(
      `/admin/platform/errors/${encodeURIComponent(errorId)}/acknowledge`,
      { note },
    ),
  resolve: (errorId: string, note: string) =>
    post<ApiPlatformErrorDetail>(
      `/admin/platform/errors/${encodeURIComponent(errorId)}/resolve`,
      { note },
    ),
};

export const platformStorageApi = {
  overview: () =>
    get<ApiPlatformStorageOverview>("/admin/platform/storage/overview"),
  tenants: (params: { page?: number; page_size?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set("page", String(params.page));
    if (params.page_size !== undefined)
      query.set("page_size", String(params.page_size));
    const suffix = query.toString();
    return get<ApiPlatformOperationalPage<ApiPlatformTenantStorage>>(
      `/admin/platform/storage/tenants${suffix ? `?${suffix}` : ""}`,
    );
  },
};

export const platformBackupsApi = {
  overview: () =>
    get<ApiPlatformBackupsOverview>("/admin/platform/backups/overview"),
  runs: (limit = 20) =>
    get<ApiPlatformBackupRuns>(
      `/admin/platform/backups/runs?limit=${encodeURIComponent(String(limit))}`,
    ),
};

export const platformTenantsApi = {
  dashboard: () => get<ApiPlatformDashboard>("/admin/platform/dashboard"),
  list: (
    params: {
      page?: number;
      page_size?: number;
      q?: string;
      status?: string;
      sort_by?: string;
      sort_dir?: "asc" | "desc";
      tenant_id?: string;
      email?: string;
      plan_id?: string;
      domain?: string;
      billing_status?: string;
      module?: string;
      expiring_days?: number;
    } = {},
  ) => {
    return get<ApiPlatformPage<ApiPlatformTenant>>(
      `/admin/platform/tenants?${buildPlatformTenantListQuery(params)}`,
    );
  },
  createLegacy: (data: ApiPlatformTenantCreate) =>
    post<ApiPlatformTenant>("/admin/platform/tenants", data),
  create: (data: ApiPlatformCompanyWizard) =>
    post<ApiPlatformProvisionResult>("/admin/platform/tenants", data),
  get: (tenantId: string) =>
    get<ApiPlatformTenantDetail>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}`,
    ),
  update: (tenantId: string, data: ApiPlatformTenantUpdate) =>
    patch<ApiPlatformTenantDetail>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}`,
      data,
    ),
  updateStatus: (tenantId: string, status: ApiPlatformTenantStatus) =>
    patch<ApiPlatformTenant>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/status`,
      { status },
    ),
  action: (
    tenantId: string,
    action: "suspend" | "reactivate" | "archive",
    reason: string,
  ) =>
    post<ApiPlatformTenantDetail>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/${action}`,
      { reason },
    ),
  users: (tenantId: string) =>
    get<ApiPlatformTenantUser[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users`,
    ),
  invitations: (tenantId: string) =>
    get<ApiPlatformInvitation[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/invitations`,
    ),
  inviteUser: (
    tenantId: string,
    data: {
      email: string;
      name: string;
      phone?: string | null;
      job_title?: string | null;
      membership_role: Exclude<ApiPlatformTenantMembershipRole, "owner">;
      role_id?: string | null;
      expires_in_hours?: number;
      reason: string;
    },
  ) =>
    post<{ invitation: ApiPlatformInvitation; invitation_token: string }>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/invitations`,
      data,
    ),
  resendInvitation: (
    tenantId: string,
    invitationId: string,
    data: { expires_in_hours?: number; reason: string },
  ) =>
    post<{ invitation: ApiPlatformInvitation; invitation_token: string }>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
      data,
    ),
  createUser: (tenantId: string, data: ApiPlatformTenantUserCreate) =>
    post<ApiPlatformTenantUser>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users`,
      data,
    ),
  updateUserRole: (
    tenantId: string,
    userId: string,
    data: {
      membership_role: Exclude<ApiPlatformTenantMembershipRole, "owner">;
      role_id?: string | null;
      reason: string;
    },
  ) =>
    patch<ApiPlatformTenantUser>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/role`,
      data,
    ),
  updateUserStatus: (
    tenantId: string,
    userId: string,
    data: { status: ApiPlatformTenantMembershipStatus; reason: string },
  ) =>
    patch<ApiPlatformTenantUser>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/status`,
      data,
    ),
  userAccessAction: (
    tenantId: string,
    userId: string,
    action: "block" | "reactivate",
    reason: string,
  ) =>
    post<ApiPlatformTenantUser>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/${action}`,
      { reason },
    ),
  resetUserPassword: (
    tenantId: string,
    userId: string,
    data: { password: string; force_password_change: boolean; reason: string },
  ) =>
    post<{ user_id: string; force_password_change: boolean }>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/reset-password`,
      data,
    ),
  revokeUserSessions: (tenantId: string, userId: string, reason: string) =>
    post<ApiPlatformTenantUser>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/users/${encodeURIComponent(userId)}/revoke-sessions`,
      { reason },
    ),
  transferOwnership: (
    tenantId: string,
    new_owner_user_id: string,
    reason: string,
  ) =>
    post<{ previous_owner_user_id: string; new_owner_user_id: string }>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/transfer-ownership`,
      { new_owner_user_id, reason },
    ),
  security: (tenantId: string) =>
    get<ApiPlatformTenantSecurity>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/security`,
    ),
  usage: (tenantId: string) =>
    get<ApiPlatformUsageMetric[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/usage`,
    ),
  notes: (tenantId: string) =>
    get<ApiPlatformTenantNote[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/notes`,
    ),
  addNote: (tenantId: string, note: string) =>
    post<ApiPlatformTenantNote>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/notes`,
      { note },
    ),
  modules: (tenantId: string) =>
    get<ApiPlatformModule[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/modules`,
    ),
  updateModules: (
    tenantId: string,
    modules: Array<{
      module_id: string;
      enabled: boolean;
      origin: "plan" | "addon" | "courtesy" | "trial";
      starts_at?: string | null;
      ends_at?: string | null;
      limit_value?: number | null;
      additional_price?: number;
      reason?: string;
      config?: object;
    }>,
    reason: string,
  ) =>
    put<ApiPlatformModule[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/modules`,
      {
        modules,
        reason,
      },
    ),
  license: (tenantId: string) =>
    get<ApiPlatformLicense>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/license`,
    ),
  changePlan: (tenantId: string, plan_id: string, reason: string) =>
    put<ApiPlatformTenantDetail>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/plan`,
      {
        plan_id,
        reason,
      },
    ),
  licenseAction: (
    tenantId: string,
    action:
      | "renew"
      | "extend"
      | "start_trial"
      | "convert"
      | "courtesy"
      | "grace"
      | "expire"
      | "cancel"
      | "suspend"
      | "block"
      | "reactivate",
    data: { days?: number; reason: string },
  ) =>
    post<ApiPlatformLicense>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/license/${action}`,
      data,
    ),
  listDomains: (tenantId: string) =>
    get<ApiPlatformTenantDomain[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/domains`,
    ),
  createDomain: (
    tenantId: string,
    data: { hostname: string; kind: "subdomain" | "custom" },
  ) =>
    post<ApiPlatformDomainCreation>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/domains`,
      data,
    ),
  invoices: (tenantId: string) =>
    get<ApiPlatformInvoice[]>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/invoices`,
    ),
  createInvoice: (
    tenantId: string,
    data: {
      plan_id?: string | null;
      period_start: string;
      period_end: string;
      due_at: string;
      additions_amount?: number;
      discount_amount?: number;
      status?: "draft" | "pending" | "courtesy";
      notes?: string;
      items?: Array<{
        description: string;
        quantity: number;
        unit_amount: number;
      }>;
    },
  ) =>
    post<ApiPlatformInvoice>(
      `/admin/platform/tenants/${encodeURIComponent(tenantId)}/invoices`,
      data,
    ),
};

export const platformPlansApi = {
  list: () => get<ApiPlatformPlan[]>("/admin/platform/plans"),
  create: (data: Omit<ApiPlatformPlan, "id" | "created_at" | "updated_at">) =>
    post<ApiPlatformPlan>("/admin/platform/plans", data),
  update: (id: string, data: Partial<ApiPlatformPlan> & { reason?: string }) =>
    patch<ApiPlatformPlan>(
      `/admin/platform/plans/${encodeURIComponent(id)}`,
      data,
    ),
};

export const platformModulesApi = {
  list: () => get<ApiPlatformModule[]>("/admin/platform/modules"),
  create: (data: ApiPlatformModuleWrite) =>
    post<ApiPlatformModule>("/admin/platform/modules", data),
  update: (
    id: string,
    data: Partial<Omit<ApiPlatformModuleWrite, "key">> & { reason: string },
  ) =>
    patch<ApiPlatformModule>(
      `/admin/platform/modules/${encodeURIComponent(id)}`,
      data,
    ),
};

export interface ApiPlatformDomainCertificate {
  available: boolean;
  unavailable_reason?: string | null;
  dns_targets: string[];
  domain_id: string;
  hostname: string;
  ssl_status: string;
  ssl_issued_at: string | null;
  ssl_expires_at: string | null;
  job: {
    id: string;
    status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
    attempts: number;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
    error_code: string | null;
    error_message: string | null;
  } | null;
}

export const companyDomainsApi = {
  list: () => get<ApiPlatformTenantDomain[]>("/admin/company/domains"),
  create: (data: { hostname: string; kind: "subdomain" | "custom" }) =>
    post<ApiPlatformDomainCreation>("/admin/company/domains", {
      hostname: data.hostname,
      kind: data.kind,
    }),
  verify: (domainId: string) =>
    post<ApiPlatformTenantDomain>(
      `/admin/company/domains/${encodeURIComponent(domainId)}/verify`,
      {},
    ),
  activate: (domainId: string) =>
    post<ApiPlatformTenantDomain>(
      `/admin/company/domains/${encodeURIComponent(domainId)}/activate`,
      {},
    ),
  certificate: (domainId: string) =>
    get<ApiPlatformDomainCertificate>(
      `/admin/company/domains/${encodeURIComponent(domainId)}/certificate`,
    ),
  requestCertificate: (
    domainId: string,
    body: { email: string; accept_terms: true },
    idempotencyKey: string,
  ) =>
    request<ApiPlatformDomainCertificate>(
      "POST",
      `/admin/company/domains/${encodeURIComponent(domainId)}/certificate`,
      { email: body.email, accept_terms: body.accept_terms },
      { "Idempotency-Key": idempotencyKey },
    ),
};

export const platformDomainsApi = {
  certificate: (domainId: string) =>
    get<ApiPlatformDomainCertificate>(
      `/admin/platform/domains/${encodeURIComponent(domainId)}/certificate`,
    ),
  requestCertificate: (
    domainId: string,
    body: { email: string; accept_terms: true },
    idempotencyKey: string,
  ) =>
    request<ApiPlatformDomainCertificate>(
      "POST",
      `/admin/platform/domains/${encodeURIComponent(domainId)}/certificate`,
      body,
      { "Idempotency-Key": idempotencyKey },
    ),
  list: (
    params: {
      page?: number;
      page_size?: number;
      q?: string;
      status?: string;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== "") qs.set(key, String(value));
    });
    return get<ApiPlatformPage<ApiPlatformTenantDomain>>(
      `/admin/platform/domains?${qs.toString()}`,
    );
  },
  action: (
    domainId: string,
    action: "verify" | "activate" | "primary" | "suspend",
    reason?: string,
  ) =>
    post<ApiPlatformTenantDomain>(
      `/admin/platform/domains/${encodeURIComponent(domainId)}/${action}`,
      action === "suspend"
        ? { reason: reason || "Suspensao administrativa" }
        : {},
    ),
  remove: (domainId: string, reason: string) =>
    request<ApiPlatformTenantDomain>(
      "DELETE",
      `/admin/platform/domains/${encodeURIComponent(domainId)}`,
      { reason },
    ),
};

export const platformAuditApi = {
  list: (
    params: {
      page?: number;
      page_size?: number;
      tenant_id?: string;
      action?: string;
      actor_user_id?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== "") qs.set(key, String(value));
    });
    return get<ApiPlatformPage<ApiPlatformAuditLog>>(
      `/admin/platform/audit-logs?${qs.toString()}`,
    );
  },
};

export const platformBillingApi = {
  recordPayment: (
    invoiceId: string,
    data: {
      amount: number;
      paid_at: string;
      payment_method: string;
      reference?: string;
      notes?: string;
    },
  ) =>
    post<{
      payment: {
        id: string;
        amount: number;
        paid_at: string;
        reference?: string | null;
      };
      invoice: ApiPlatformInvoice;
      idempotent_replay?: boolean;
    }>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/payments`,
      data,
    ),
  applyDiscount: (invoiceId: string, amount: number, reason: string) =>
    post<ApiPlatformInvoice>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/discount`,
      { amount, reason },
    ),
  grantCourtesy: (invoiceId: string, reason: string) =>
    post<ApiPlatformInvoice>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/courtesy`,
      { reason },
    ),
  extendDueDate: (invoiceId: string, due_at: string, reason: string) =>
    post<ApiPlatformInvoice>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/extend`,
      { due_at, reason },
    ),
  cancelInvoice: (invoiceId: string, reason: string) =>
    post<ApiPlatformInvoice>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/cancel`,
      { reason },
    ),
  history: (invoiceId: string) =>
    get<ApiPlatformBillingHistory[]>(
      `/admin/platform/invoices/${encodeURIComponent(invoiceId)}/history`,
    ),
};

export const platformSupportApi = {
  start: (data: {
    tenant_id: string;
    target_user_id?: string | null;
    reason: string;
    duration_minutes: number;
  }) =>
    post<{ session: ApiPlatformSupportSession; support_token: string }>(
      "/admin/platform/support-sessions",
      data,
    ),
  exchange: (support_token: string) =>
    post<{
      access_token: string;
      token_type: "bearer";
      expires_at: string;
      tenant_id: string;
      support_session_id: string;
    }>("/admin/platform/support-sessions/exchange", { support_token }),
  end: (sessionId: string, masterToken?: string) =>
    request<ApiPlatformSupportSession>(
      "POST",
      `/admin/platform/support-sessions/${encodeURIComponent(sessionId)}/end`,
      {},
      masterToken ? { Authorization: `Bearer ${masterToken}` } : undefined,
    ),
};

export const platformInvitationApi = {
  accept: (token: string, password?: string) =>
    post<{
      user: ApiPlatformAdminPublic;
      membership: ApiPlatformTenantUser["membership"];
      tenant_id: string;
    }>("/admin/platform/invitations/accept", {
      token,
      ...(password ? { password } : {}),
    }),
};

// ─── Auth ─────────────────────────────────────────────────────────────────────

export interface CustomerSession {
  customer: ApiCustomer;
  is_new: boolean;
  access_token: string;
  token_type: "bearer";
  expires_in: number;
}

export const authApi = {
  checkPhone: (phone: string) =>
    post<{ exists: boolean; customer_id?: string; name?: string }>(
      "/auth/check-phone",
      { phone },
    ),

  login: (phone: string, password: string) =>
    post<CustomerSession>("/auth/login", {
      phone,
      password,
    }),

  googleLogin: (credential: string) =>
    post<CustomerSession>("/auth/google", { credential }),

  emailLogin: (email: string, password: string) =>
    post<CustomerSession>("/auth/login-email", { email, password }),

  register: (data: {
    name: string;
    email: string;
    password: string;
    phone: string;
    street?: string;
    number?: string;
    complement?: string;
    neighborhood?: string;
    city?: string;
    state?: string;
    zip_code?: string;
    label?: string;
    lgpd_consent: boolean;
    lgpd_policy_version?: string;
    marketing_email_consent?: boolean;
    marketing_whatsapp_consent?: boolean;
  }) => post<CustomerSession>("/auth/register", data),
  me: () =>
    request<{ customer: ApiCustomer }>(
      "GET",
      "/auth/me",
      undefined,
      customerAccessHeaders(),
    ),
  logout: () =>
    request<null>("POST", "/auth/logout", {}, customerAccessHeaders()),
};

// ─── LGPD ─────────────────────────────────────────────────────────────────────

export const lgpdApi = {
  current: () => get<ApiLgpdPolicy | null>("/lgpd/current"),
  list: () => get<ApiLgpdPolicy[]>("/admin/lgpd"),
  create: (data: Omit<ApiLgpdPolicy, "id" | "created_at" | "updated_at">) =>
    post<ApiLgpdPolicy>("/admin/lgpd", data),
  update: (
    id: string,
    data: Partial<Omit<ApiLgpdPolicy, "id" | "created_at" | "updated_at">>,
  ) => put<ApiLgpdPolicy>(`/admin/lgpd/${id}`, data),
  remove: (id: string) => del<void>(`/admin/lgpd/${id}`),
  activate: (id: string) =>
    post<ApiLgpdPolicy>(`/admin/lgpd/${id}/activate`, {}),
  seedDefault: () =>
    post<{ message?: string; id?: string }>("/admin/lgpd/seed-default", {}),
};

// ─── Admin Auth ───────────────────────────────────────────────────────────────

export const adminAuthApi = {
  login: (email: string, password: string) =>
    post<{
      access_token: string;
      token_type: string;
      admin: ApiAdmin;
      password_change_required: boolean;
    }>("/admin/auth/login", { email, password }),

  me: () => get<ApiAdmin>("/admin/auth/me"),

  listTenants: () => get<ApiAdminTenantMembership[]>("/admin/auth/tenants"),

  selectTenant: (tenant_id: string) =>
    post<ApiAdminTenantSelection>("/admin/auth/select-tenant", { tenant_id }),

  logout: () => post<null>("/admin/auth/logout", {}),

  changePassword: (current_password: string, new_password: string) =>
    put<null>("/admin/auth/change-password", {
      current_password,
      new_password,
    }),
};

// ─── Products ─────────────────────────────────────────────────────────────────

export const productsApi = {
  list: (
    activeOnly = true,
    productType?: string,
    channel?: "delivery" | "dine_in",
  ) => {
    const qs = new URLSearchParams({
      active_only: activeOnly ? "true" : "false",
    });
    if (productType) qs.set("product_type", productType);
    if (channel) qs.set("channel", channel);
    const path = `/products?${qs.toString()}`;
    return get<ApiProduct[]>(path);
  },

  listGifts: () =>
    get<ApiProduct[]>("/products?active_only=true&product_type=brinde"),

  get: (id: string) => get<ApiProduct>(`/products/${id}`),

  create: (data: Omit<ApiProduct, "id" | "created_at" | "updated_at">) =>
    post<ApiProduct>("/products", data),

  update: (
    id: string,
    data: Partial<Omit<ApiProduct, "id" | "created_at" | "updated_at">>,
  ) => put<ApiProduct>(`/products/${id}`, data),

  remove: (id: string) => del<void>(`/products/${id}`),

  optionGroups: {
    list: (productId: string, activeOnly = false) =>
      get<ApiProductOptionGroup[]>(
        `/products/${productId}/option-groups${activeOnly ? "?active_only=true" : ""}`,
      ),
    create: (
      productId: string,
      data: Omit<ApiProductOptionGroup, "id" | "product_id" | "options">,
    ) =>
      post<ApiProductOptionGroup>(`/products/${productId}/option-groups`, data),
    update: (
      productId: string,
      groupId: string,
      data: Partial<
        Omit<ApiProductOptionGroup, "id" | "product_id" | "options">
      >,
    ) =>
      put<ApiProductOptionGroup>(
        `/products/${productId}/option-groups/${groupId}`,
        data,
      ),
    remove: (productId: string, groupId: string) =>
      del<void>(`/products/${productId}/option-groups/${groupId}`),
    options: {
      create: (
        productId: string,
        groupId: string,
        data: Omit<ApiProductOption, "id" | "group_id">,
      ) =>
        post<ApiProductOption>(
          `/products/${productId}/option-groups/${groupId}/options`,
          data,
        ),
      update: (
        productId: string,
        groupId: string,
        optionId: string,
        data: Partial<Omit<ApiProductOption, "id" | "group_id">>,
      ) =>
        put<ApiProductOption>(
          `/products/${productId}/option-groups/${groupId}/options/${optionId}`,
          data,
        ),
      remove: (productId: string, groupId: string, optionId: string) =>
        del<void>(
          `/products/${productId}/option-groups/${groupId}/options/${optionId}`,
        ),
    },
  },

  getMultiFlavorsConfig: () =>
    get<ApiMultiFlavorsConfig>("/products/config/multi-flavors"),

  updateMultiFlavorsConfig: (
    data: Partial<
      Pick<
        ApiMultiFlavorsConfig,
        "max_flavors" | "pricing_rule" | "flavor_category_filters"
      >
    >,
  ) => patch<ApiMultiFlavorsConfig>("/products/config/multi-flavors", data),

  getBestSellerConfig: () =>
    get<ApiBestSellerConfig>("/products/config/best-seller"),

  updateBestSellerConfig: (data: {
    period_days?: number;
    top_count?: number;
  }) => patch<ApiBestSellerConfig>("/products/config/best-seller", data),
};

export const categoriesApi = {
  list: (activeOnly = false) =>
    get<ApiProductCategory[]>(
      `/products/categories${activeOnly ? "?active_only=true" : ""}`,
    ),

  create: (
    data: Omit<ApiProductCategory, "id" | "created_at" | "updated_at">,
  ) => post<ApiProductCategory>("/products/categories", data),

  update: (
    id: string,
    data: Partial<Omit<ApiProductCategory, "id" | "created_at" | "updated_at">>,
  ) => put<ApiProductCategory>(`/products/categories/${id}`, data),

  remove: (id: string) => del<void>(`/products/categories/${id}`),
};

// ─── Product Sizes ────────────────────────────────────────────────────────────

export const sizesApi = {
  list: (productId: string, activeOnly = true) =>
    get<ApiProductSize[]>(
      `/products/${productId}/sizes${activeOnly ? "" : "?active_only=false"}`,
    ),

  create: (
    productId: string,
    data: Omit<ApiProductSize, "id" | "product_id" | "created_at">,
  ) => post<ApiProductSize>(`/products/${productId}/sizes`, data),

  update: (
    productId: string,
    sizeId: string,
    data: Partial<Omit<ApiProductSize, "id" | "product_id" | "created_at">>,
  ) => put<ApiProductSize>(`/products/${productId}/sizes/${sizeId}`, data),

  remove: (productId: string, sizeId: string) =>
    del<void>(`/products/${productId}/sizes/${sizeId}`),
};

// ─── Crust Types ──────────────────────────────────────────────────────────────

export const crustApi = {
  list: (
    productId: string,
    activeOnly = true,
    optionKind?: ApiProductCrustType["option_kind"],
  ) => {
    const query = new URLSearchParams();
    if (!activeOnly) query.set("active_only", "false");
    if (optionKind) query.set("option_kind", optionKind);
    const suffix = query.size ? `?${query.toString()}` : "";
    return get<ApiProductCrustType[]>(`/products/${productId}/crusts${suffix}`);
  },

  create: (
    productId: string,
    data: Omit<ApiProductCrustType, "id" | "product_id" | "created_at">,
  ) => post<ApiProductCrustType>(`/products/${productId}/crusts`, data),

  update: (
    productId: string,
    crustId: string,
    data: Partial<
      Omit<ApiProductCrustType, "id" | "product_id" | "created_at">
    >,
  ) =>
    put<ApiProductCrustType>(`/products/${productId}/crusts/${crustId}`, data),

  remove: (productId: string, crustId: string) =>
    del<void>(`/products/${productId}/crusts/${crustId}`),
};

export const globalCatalogApi = {
  sizes: {
    list: () => get<ApiGlobalCatalogItem[]>("/catalog/pizza-sizes"),
    create: (data: {
      name: string;
      description?: string | null;
      sort_order?: number;
      active?: boolean;
      is_default?: boolean;
    }) => post<ApiGlobalCatalogItem>("/catalog/pizza-sizes", data),
    update: (
      id: string,
      data: Partial<{
        name: string;
        description: string | null;
        sort_order: number;
        active: boolean;
        is_default: boolean;
      }>,
    ) => put<ApiGlobalCatalogItem>(`/catalog/pizza-sizes/${id}`, data),
    remove: (id: string) => del<void>(`/catalog/pizza-sizes/${id}`),
  },
  doughTypes: {
    list: () => get<ApiGlobalCatalogItem[]>("/catalog/dough-types"),
    create: (data: {
      name: string;
      description?: string | null;
      price_addition?: number;
      sort_order?: number;
      active?: boolean;
    }) => post<ApiGlobalCatalogItem>("/catalog/dough-types", data),
    update: (
      id: string,
      data: Partial<{
        name: string;
        description: string | null;
        price_addition: number;
        sort_order: number;
        active: boolean;
      }>,
    ) => put<ApiGlobalCatalogItem>(`/catalog/dough-types/${id}`, data),
    remove: (id: string) => del<void>(`/catalog/dough-types/${id}`),
  },
  crusts: {
    list: () => get<ApiGlobalCatalogItem[]>("/catalog/pizza-crusts"),
    create: (data: {
      name: string;
      description?: string | null;
      price_addition?: number;
      sort_order?: number;
      active?: boolean;
    }) => post<ApiGlobalCatalogItem>("/catalog/pizza-crusts", data),
    update: (
      id: string,
      data: Partial<{
        name: string;
        description: string | null;
        price_addition: number;
        sort_order: number;
        active: boolean;
      }>,
    ) => put<ApiGlobalCatalogItem>(`/catalog/pizza-crusts/${id}`, data),
    remove: (id: string) => del<void>(`/catalog/pizza-crusts/${id}`),
  },
};

/** Planned product-to-global-catalog association contract.
 * Kept isolated so the UI can be enabled when the additive backend contract ships.
 */
export const productCatalogConfigurationApi = {
  get: (productId: string) =>
    get<ApiProductCatalogConfiguration>(
      `/catalog/products/${productId}/configuration`,
    ),
  update: (
    productId: string,
    data: Omit<ApiProductCatalogConfiguration, "product_id">,
  ) =>
    put<ApiProductCatalogConfiguration>(
      `/catalog/products/${productId}/configuration`,
      data,
    ),
};

// ─── Drink Variants ───────────────────────────────────────────────────────────

export const productPromotionsApi = {
  list: (productId: string) =>
    get<ApiProductPromotion[]>(`/products/${productId}/promotions`),

  create: (
    productId: string,
    data: Omit<
      ApiProductPromotion,
      "id" | "product_id" | "created_at" | "updated_at"
    >,
  ) => post<ApiProductPromotion>(`/products/${productId}/promotions`, data),

  update: (
    productId: string,
    promotionId: string,
    data: Partial<
      Omit<
        ApiProductPromotion,
        "id" | "product_id" | "created_at" | "updated_at"
      >
    >,
  ) =>
    put<ApiProductPromotion>(
      `/products/${productId}/promotions/${promotionId}`,
      data,
    ),

  remove: (productId: string, promotionId: string) =>
    del<void>(`/products/${productId}/promotions/${promotionId}`),

  quote: (
    productId: string,
    params?: {
      size_id?: string | null;
      crust_id?: string | null;
      border_id?: string | null;
      drink_variant_id?: string | null;
      channel?: "delivery" | "dine_in";
      flavor_count?: number;
      flavor_ids?: string[];
    },
  ) => {
    const search = new URLSearchParams();
    if (params?.size_id) search.set("size_id", params.size_id);
    if (params?.crust_id) search.set("crust_id", params.crust_id);
    if (params?.border_id) search.set("border_id", params.border_id);
    if (params?.drink_variant_id)
      search.set("drink_variant_id", params.drink_variant_id);
    if (params?.channel) search.set("channel", params.channel);
    if (params?.flavor_count)
      search.set("flavor_count", String(params.flavor_count));
    params?.flavor_ids?.forEach((id) => search.append("flavor_ids", id));
    const suffix = search.toString() ? `?${search.toString()}` : "";
    return get<ApiProductPriceQuote>(`/products/${productId}/price${suffix}`);
  },
};

export const promotionLandingsApi = {
  list: () => get<ApiPromotionLandingPage[]>("/promotion-landings"),

  get: (id: string) =>
    get<ApiPromotionLandingPage>(`/promotion-landings/${id}`),

  getByProductPromotion: (productId: string, promotionId: string) =>
    get<ApiPromotionLandingPage | null>(
      `/promotion-landings/by-product/${productId}/promotion/${promotionId}`,
    ),

  getByProduct: (productId: string) =>
    get<ApiPromotionLandingPage | null>(
      `/promotion-landings/by-product/${productId}`,
    ),

  getBySlug: (slug: string) =>
    get<ApiPromotionLandingPage>(`/promotion-landings/slug/${slug}`),

  decision: (productId: string) =>
    get<ApiPromotionLandingDecision>(
      `/promotion-landings/decision/${productId}`,
    ),

  create: (data: ApiPromotionLandingPayload) =>
    post<ApiPromotionLandingPage>("/promotion-landings", data),

  update: (
    id: string,
    data: Partial<
      Omit<ApiPromotionLandingPayload, "product_id" | "promotion_id">
    >,
  ) => put<ApiPromotionLandingPage>(`/promotion-landings/${id}`, data),

  publish: (id: string) =>
    post<ApiPromotionLandingPage>(`/promotion-landings/${id}/publish`, {}),

  unpublish: (id: string) =>
    post<ApiPromotionLandingPage>(`/promotion-landings/${id}/unpublish`, {}),
};

export const drinkVariantApi = {
  list: (productId: string, activeOnly = true) =>
    get<ApiProductDrinkVariant[]>(
      `/products/${productId}/drink-variants${activeOnly ? "" : "?active_only=false"}`,
    ),

  create: (
    productId: string,
    data: Omit<ApiProductDrinkVariant, "id" | "product_id" | "created_at">,
  ) =>
    post<ApiProductDrinkVariant>(`/products/${productId}/drink-variants`, data),

  update: (
    productId: string,
    variantId: string,
    data: Partial<
      Omit<ApiProductDrinkVariant, "id" | "product_id" | "created_at">
    >,
  ) =>
    put<ApiProductDrinkVariant>(
      `/products/${productId}/drink-variants/${variantId}`,
      data,
    ),

  remove: (productId: string, variantId: string) =>
    del<void>(`/products/${productId}/drink-variants/${variantId}`),
};

// ─── Home Catalog Config ──────────────────────────────────────────────────────

export const homeCatalogApi = {
  get: () => get<ApiHomeCatalogConfig>("/home-config"),

  update: (data: {
    mode?: string;
    selected_categories?: string[];
    selected_product_ids?: string[];
    show_promotions?: boolean;
    show_promotions_link?: boolean;
  }) => put<ApiHomeCatalogConfig>("/home-config", data),
};

// ─── Promotions ───────────────────────────────────────────────────────────────

export const promotionsApi = {
  list: (activeOnly = false) =>
    get<ApiPromotion[]>(`/promotions${activeOnly ? "?active_only=true" : ""}`),

  create: (data: Omit<ApiPromotion, "id">) =>
    post<ApiPromotion>("/promotions", data),

  update: (id: string, data: Partial<Omit<ApiPromotion, "id">>) =>
    put<ApiPromotion>(`/promotions/${id}`, data),

  remove: (id: string) => del<void>(`/promotions/${id}`),
};

export interface ApiRoulettePrize {
  id: string;
  name: string;
  prize_type: "product_gift" | "discount" | "coupon";
  quantity: number;
  product_id?: string | null;
  coupon_id?: string | null;
  coupon_snapshot?: Record<string, unknown> | null;
  discount_type?: "percentage" | "fixed" | null;
  discount_value?: number | null;
  campaign_id?: string;
  probability_weight?: number;
  max_uses?: number | null;
  max_uses_per_customer?: number | null;
  expires_in_days?: number | null;
  eligibility_snapshot?: Record<string, unknown>;
  configuration_snapshot?: Record<string, unknown>;
  active: boolean;
}

export type ApiRouletteSegmentType = "prize" | "try_again" | "no_prize";
export interface ApiRouletteSegment {
  id: string;
  campaign_id: string;
  position: number;
  segment_type: ApiRouletteSegmentType;
  probability_weight?: number;
  prize_id?: string | null;
  display_config: Record<string, unknown>;
  active: boolean;
}

export type ApiRoulettePublicSegment = Omit<ApiRouletteSegment, "campaign_id">;

export interface ApiRoulettePromotionConfig {
  enabled: boolean;
  banner_enabled: boolean;
  image_url: string;
  title: string;
  text: string;
  cta_label: string;
  popup_enabled: boolean;
  popup_delay_seconds: number;
  popup_frequency_policy: "once_per_session" | "once_per_day" | "every_visit";
  target_route?: string;
}
export interface ApiRoulettePopupConfig {
  enabled: boolean;
  image_url: string | null;
  title: string;
  text: string;
  cta_text: string;
  delay_seconds: number;
  frequency_policy: "once_per_session";
  target_route: string;
}
export interface ApiRouletteVisualConfig {
  title?: string;
  button?: string;
  accent?: string;
  storefront?: Partial<ApiRoulettePromotionConfig>;
}

export interface ApiRouletteCampaign {
  id: string;
  name: string;
  status: "draft" | "active" | "paused" | "ended";
  starts_at?: string | null;
  ends_at?: string | null;
  popup_enabled: boolean;
  popup_delay_seconds: number;
  popup_frequency_policy: string;
  visual_config?: ApiRouletteVisualConfig;
  popup_config?: ApiRoulettePopupConfig;
  publication_metadata?: Record<string, unknown>;
  max_spins_per_customer?: number | null;
  created_by_admin_id?: string | null;
  prizes: ApiRoulettePrize[];
  segments?: ApiRouletteSegment[];
}
export interface ApiRouletteMetrics {
  campaign_id: string; spins: number; rejected_spins: number; benefits: number;
  available_benefits: number; reserved_benefits: number; redeemed_benefits: number;
  expired_benefits: number; cancelled_benefits: number; redemptions: number;
  committed_redemptions: number; released_redemptions: number; linked_orders: number;
  discount_amount: string | number; gift_units: number;
  prizes: Array<{ prize_id: string; prize_name: string; spins: number; benefits: number; redeemed_benefits: number; committed_redemptions: number }>;
}

export interface ApiRouletteBenefit {
  id: string;
  customer_id: string;
  status: string;
  prize_type: string;
  prize_name: string;
  product_id?: string | null;
  quantity: number;
  discount_type?: string | null;
  discount_value?: number | null;
  expires_at?: string | null;
  order_id?: string | null;
  order_item_id?: string | null;
  segment_position?: number | null;
  segment_type?: ApiRouletteSegmentType | null;
  source_prize_type?: string | null;
  coupon_id?: string | null;
  coupon_code?: string | null;
  coupon_min_order_value?: number | string | null;
}

export interface ApiRouletteSpin {
  spin_id: string;
  outcome_type: ApiRouletteSegmentType;
  segment_id: string;
  segment_position: number;
  benefit: ApiRouletteBenefit | null;
}

export type ApiRouletteGiftSource = Pick<ApiProduct, "id" | "name" | "active" | "product_type">;
export interface ApiRoulettePrizeSources {
  gifts: ApiRouletteGiftSource[];
  coupons: ApiCoupon[];
}

export const rouletteApi = {
  adminPrizeSources: () => get<ApiRoulettePrizeSources>("/roulette/admin/prize-sources"),
  active: () => get<{ id: string; name: string; popup_enabled: boolean; popup_delay_seconds: number; popup_frequency_policy: string; popup_config?: ApiRoulettePopupConfig; visual_config?: ApiRouletteVisualConfig; prizes: ApiRoulettePrize[]; segments?: ApiRoulettePublicSegment[] }>("/roulette/active"),
  spin: (customerId: string, idempotencyKey: string = crypto.randomUUID(), campaignId?: string) => {
    if (!idempotencyKey.trim()) throw new Error("A chave de idempotência do giro é obrigatória.");
    return request<ApiRouletteSpin>("POST", "/roulette/spins", { customer_id: customerId, session_id: sessionStorage.getItem("session_id"), ...(campaignId ? { campaign_id: campaignId } : {}) }, { "Idempotency-Key": idempotencyKey });
  },
  benefits: (customerId: string) => get<ApiRouletteBenefit[]>(`/roulette/benefits/${encodeURIComponent(customerId)}`),
  adminList: () => get<ApiRouletteCampaign[]>("/roulette/admin/campaigns"),
  adminCreate: (data: { name: string; popup_enabled: boolean; popup_delay_seconds: number; max_spins_per_customer?: number | null }) => post<ApiRouletteCampaign>("/roulette/admin/campaigns", data),
  adminUpdate: (id: string, data: Omit<Partial<ApiRouletteCampaign>, "popup_config"> & { publication_metadata?: Record<string, unknown>; popup_config?: Record<string, unknown> }) => put<ApiRouletteCampaign>(`/roulette/admin/campaigns/${id}`, data),
  adminPublish: (id: string) => post<ApiRouletteCampaign>(`/roulette/admin/campaigns/${id}/publish`, {}),
  adminActivate: (id: string) => post<ApiRouletteCampaign>(`/roulette/admin/campaigns/${id}/activate`, {}),
  adminDeactivate: (id: string) => post<ApiRouletteCampaign>(`/roulette/admin/campaigns/${id}/deactivate`, {}),
  adminMetrics: (id: string) => get<ApiRouletteMetrics>(`/roulette/admin/campaigns/${id}/metrics`),
  adminCreatePrize: (campaignId: string, data: Record<string, unknown>) => post<ApiRoulettePrize>(`/roulette/admin/campaigns/${campaignId}/prizes`, data),
  adminUpdatePrize: (prizeId: string, data: Record<string, unknown>) => put<ApiRoulettePrize>(`/roulette/admin/prizes/${prizeId}`, data),
  // CRUD real de segmentos da roleta; a aparência fica em display_config do segmento.
  adminListSegments: (campaignId: string) => get<ApiRouletteSegment[]>(`/roulette/admin/campaigns/${campaignId}/segments`),
  adminCreateSegment: (campaignId: string, data: Omit<ApiRouletteSegment, "id" | "campaign_id">) => post<ApiRouletteSegment>(`/roulette/admin/campaigns/${campaignId}/segments`, data),
  adminUpdateSegment: (segmentId: string, data: Omit<ApiRouletteSegment, "id" | "campaign_id">) => put<ApiRouletteSegment>(`/roulette/admin/segments/${segmentId}`, data),
  adminDeleteSegment: (segmentId: string) => del<void>(`/roulette/admin/segments/${segmentId}`),
};

// ─── Orders ───────────────────────────────────────────────────────────────────

export interface ApiOrderWhatsappNotificationSettings {
  enabled: boolean;
  recipient_admin_ids: string[];
  message_template: string;
}

export interface ApiOrderWhatsappNotificationRecipient {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  role_id?: string | null;
  role_name?: string | null;
  has_phone: boolean;
}

export interface ApiOrderWhatsappNotificationConfig {
  settings: ApiOrderWhatsappNotificationSettings;
  available_recipients: ApiOrderWhatsappNotificationRecipient[];
}

export const ordersApi = {
  quoteCheckout: (data: CheckoutIn) =>
    request<{
      total: number;
      subtotal: number;
      items: Array<{ unit_price: number; total_price: number }>;
    }>(
      "POST",
      "/orders/quote",
      data,
      data.customer_id ? customerAccessHeaders(data.customer_id) : undefined,
    ),
  checkout: async (data: CheckoutIn) => {
    const order = await request<ApiOrder>(
      "POST",
      "/orders",
      data,
      data.customer_id ? customerAccessHeaders(data.customer_id) : undefined,
    );
    rememberOrderAccess(order);
    return order;
  },

  list: (params?: {
    status?: OrderStatus;
    customer_id?: string;
    date_from?: string;
    date_to?: string;
    sales_channel?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.customer_id) qs.set("customer_id", params.customer_id);
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.sales_channel) qs.set("sales_channel", params.sales_channel);
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return request<ApiOrder[]>(
      "GET",
      `/orders${q ? `?${q}` : ""}`,
      undefined,
      params?.customer_id
        ? customerAccessHeaders(params.customer_id)
        : undefined,
    );
  },

  history: (params?: {
    status?: OrderStatus;
    order_origin?: string;
    search?: string;
    date_from?: string;
    date_to?: string;
    include_archived?: boolean;
    offset?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.order_origin) qs.set("order_origin", params.order_origin);
    if (params?.search) qs.set("search", params.search);
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.include_archived) qs.set("include_archived", "true");
    if (params?.offset) qs.set("offset", String(params.offset));
    qs.set("limit", String(params?.limit ?? 100));
    return request<ApiOrder[]>("GET", `/orders/history?${qs.toString()}`);
  },

  get: (id: string) =>
    request<ApiOrder>(
      "GET",
      `/orders/${id}`,
      undefined,
      orderAccessHeaders(id),
    ),

  amend: (
    id: string,
    body: {
      expected_revision: number;
      expected_total?: number;
      reason: string;
      items: CheckoutItemIn[];
      delivery?: {
        name: string;
        phone: string;
        street: string;
        city: string;
        complement?: string | null;
        is_pickup?: boolean;
      };
      payment_method?: string | null;
      delivery_payment_method?: "cash" | "card" | string | null;
      cash_needs_change?: boolean | null;
      cash_change_for?: number | null;
    },
    idempotencyKey: string,
  ) =>
    request<{ id: string; order_id: string; revision: number; state: string }>(
      "POST",
      `/orders/${encodeURIComponent(id)}/amendments`,
      body,
      { "Idempotency-Key": idempotencyKey },
    ),

  amendmentHistory: (id: string) =>
    get<{ composition_revision: number; amendments: ApiOrderAmendment[] }>(
      `/orders/${encodeURIComponent(id)}/amendments`,
    ),

  settleAmendment: (
    orderId: string,
    amendmentId: string,
    body: { reason?: string | null },
    idempotencyKey: string,
  ) =>
    request<ApiPaymentSettlement>(
      "POST",
      `/orders/${encodeURIComponent(orderId)}/amendments/${encodeURIComponent(amendmentId)}/settlement`,
      body,
      { "Idempotency-Key": idempotencyKey },
    ),

  getDeliveryLocation: (id: string) =>
    request<ApiCustomerDeliveryLocation>(
      "GET",
      `/delivery/order/${encodeURIComponent(id)}/location`,
      undefined,
      orderAccessHeaders(id),
    ),

  paymentStatus: (id: string) =>
    request<ApiPaymentStatus>(
      "GET",
      `/orders/${id}/payment-status`,
      undefined,
      orderAccessHeaders(id),
    ),

  updateStatus: (id: string, status: OrderStatus) =>
    put<ApiOrder>(`/orders/${id}/status`, { status }),

  updateFulfillment: (id: string, fulfillment_type: "delivery" | "pickup") =>
    put<ApiOrder>(`/orders/${id}/fulfillment`, { fulfillment_type }),

  cancel: (id: string) => post<ApiOrder>(`/orders/${id}/cancel`, {}),

  remove: async (id: string) => {
    await del<void>(`/orders/${id}`);
    notifyOrderArchived(id);
  },

  customerCancel: (id: string) =>
    request<ApiOrder>(
      "POST",
      `/orders/${id}/customer-cancel`,
      {},
      orderAccessHeaders(id),
    ),

  autoCancelExpired: (hours = 2) =>
    post<{ cancelled_count: number; cancelled_ids: string[] }>(
      `/orders/auto-cancel-expired?hours=${hours}`,
      {},
    ),

  getWhatsappNotifications: () =>
    get<ApiOrderWhatsappNotificationConfig>(
      "/orders/new-order-whatsapp-notifications",
    ),

  updateWhatsappNotifications: (body: ApiOrderWhatsappNotificationSettings) =>
    put<ApiOrderWhatsappNotificationConfig>(
      "/orders/new-order-whatsapp-notifications",
      body,
    ),
};

export interface ProductionEffect {
  id: string;
  kind: "loss" | "reproduction" | "bonification";
  order_id: string;
  attempt_id: string | null;
  source_effect_id: string | null;
  actor_id: string;
  reason: string;
  cost_total: number;
  discount_amount: number;
  snapshot_json: Record<string, unknown>;
  created_at: string;
}

export const productionEffectsApi = {
  bonify: (
    body: { order_id: string; reason: string; beneficiary: string },
    idempotencyKey: string,
  ) =>
    request<ProductionEffect>(
      "POST",
      "/production-effects/bonification",
      body,
      { "Idempotency-Key": idempotencyKey },
    ),
  loss: (
    body: { attempt_id: string; expected_version: number; reason: string },
    idempotencyKey: string,
  ) =>
    request<ProductionEffect>("POST", "/production-effects/loss", body, {
      "Idempotency-Key": idempotencyKey,
    }),
  reproduction: (
    body: { loss_id: string; reason: string },
    idempotencyKey: string,
  ) =>
    request<ProductionEffect>(
      "POST",
      "/production-effects/reproduction",
      body,
      { "Idempotency-Key": idempotencyKey },
    ),
};

export const reviewsApi = {
  listProduct: (productId: string, limit = 20) =>
    get<{
      product_id: string;
      average_rating: number | null;
      count: number;
      reviews: ApiCustomerReview[];
    }>(`/reviews/products/${encodeURIComponent(productId)}?limit=${limit}`),
  listPublic: (productId?: string) =>
    get<ApiCustomerReview[]>(
      `/reviews/public${productId ? `?product_id=${encodeURIComponent(productId)}` : ""}`,
    ),
  submitOrder: (orderId: string, rating: number, comment?: string) =>
    request<ApiCustomerReview>(
      "POST",
      `/reviews/orders/${encodeURIComponent(orderId)}`,
      {
        order_id: orderId,
        review_type: "order",
        rating,
        comment: comment || null,
      },
      orderAccessHeaders(orderId),
    ),
  submitItem: (
    orderId: string,
    orderItemId: string,
    productId: string,
    rating: number,
    comment?: string,
  ) =>
    request<ApiCustomerReview>(
      "POST",
      `/reviews/order-items/${encodeURIComponent(orderItemId)}`,
      {
        order_id: orderId,
        order_item_id: orderItemId,
        product_id: productId,
        review_type: "item",
        rating,
        comment: comment || null,
      },
      orderAccessHeaders(orderId),
    ),
  submitDelivery: (
    orderId: string,
    deliveryId: string,
    rating: number,
    comment?: string,
  ) =>
    request<ApiCustomerReview>(
      "POST",
      `/reviews/deliveries/${encodeURIComponent(deliveryId)}`,
      {
        order_id: orderId,
        delivery_id: deliveryId,
        review_type: "delivery",
        rating,
        comment: comment || null,
      },
      orderAccessHeaders(orderId),
    ),
  adminList: (params?: {
    review_type?: CustomerReviewType;
    status?: CustomerReviewStatus;
  }) => {
    const qs = new URLSearchParams();
    if (params?.review_type) qs.set("review_type", params.review_type);
    if (params?.status) qs.set("status", params.status);
    return get<ApiCustomerReview[]>(
      `/reviews/admin${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  adminCreate: (body: ApiCustomerReviewAdminCreate) =>
    post<ApiCustomerReview>("/reviews/admin", body),
  moderate: (
    reviewId: string,
    status: CustomerReviewStatus,
    moderation_note?: string,
  ) =>
    patch<ApiCustomerReview>(
      `/reviews/admin/${encodeURIComponent(reviewId)}/moderation`,
      {
        status,
        moderation_note: moderation_note || null,
      } satisfies ApiCustomerReviewModeration,
    ),
  submitOrderReview: (orderId: string, rating: number, comment?: string) =>
    reviewsApi.submitOrder(orderId, rating, comment),
  submitProductReview: (
    orderId: string,
    orderItemId: string,
    productId: string,
    rating: number,
    comment?: string,
  ) => reviewsApi.submitItem(orderId, orderItemId, productId, rating, comment),
  submitDeliveryReview: (
    orderId: string,
    deliveryId: string,
    rating: number,
    comment?: string,
  ) => reviewsApi.submitDelivery(orderId, deliveryId, rating, comment),
  listProductReviews: (productId: string, limit = 20) =>
    reviewsApi.listProduct(productId, limit),
  listAdmin: (params?: {
    review_type?: CustomerReviewType;
    status?: CustomerReviewStatus;
  }) => reviewsApi.adminList(params),
  createAdminReview: (body: ApiCustomerReviewAdminCreate) =>
    reviewsApi.adminCreate(body),
};

export const marketplaceSettlementsApi = {
  list: (params?: {
    order_id?: string;
    provider?: MarketplaceProvider;
    status?: MarketplaceSettlementStatus;
  }) => {
    const qs = new URLSearchParams();
    if (params?.order_id) qs.set("order_id", params.order_id);
    if (params?.provider) qs.set("provider", params.provider);
    if (params?.status) qs.set("status", params.status);
    const query = qs.toString();
    return get<ApiMarketplaceSettlement[]>(
      `/gestao/marketplace-settlements${query ? `?${query}` : ""}`,
    );
  },
  create: (
    orderId: string,
    body: ApiMarketplaceSettlementInput,
    idempotencyKey: string,
  ) =>
    request<ApiMarketplaceSettlement>(
      "POST",
      `/gestao/marketplace-settlements/orders/${encodeURIComponent(orderId)}`,
      body,
      { "Idempotency-Key": idempotencyKey },
    ),
};

export const manualOrdersApi = {
  quote: (body: ManualOrderIn) =>
    request<ManualOrderQuote>("POST", "/admin/orders/manual/quote", body),
  create: (body: ManualOrderIn, key: string) =>
    request<ApiOrder>("POST", "/admin/orders/manual", body, {
      "Idempotency-Key": key,
    }),
};

export const partnerIdentificationApi = {
  get: () => get<PartnerIdentificationResponse>("/partner-identification"),
  update: (partners: PartnerIdentification[]) =>
    put<PartnerIdentificationResponse>("/partner-identification", { partners }),
};

// ─── Payments ─────────────────────────────────────────────────────────────────

export type ApiRestaurantTableStatus =
  | "available"
  | "occupied"
  | "reserved"
  | "cleaning"
  | "inactive";
export type ApiReservationStatus =
  | "pending"
  | "confirmed"
  | "seated"
  | "cancelled"
  | "no_show"
  | "completed";
export type ApiTableSessionStatus =
  | "open"
  | "pending_payment"
  | "paid"
  | "closed"
  | "cancelled";

export interface ApiRestaurantTable {
  id: string;
  number: string;
  name?: string | null;
  capacity: number;
  location?: string | null;
  status: ApiRestaurantTableStatus;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiReservation {
  id: string;
  customer_id?: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email?: string | null;
  table_id?: string | null;
  reservation_date: string;
  reservation_time: string;
  guests_count: number;
  status: ApiReservationStatus;
  notes?: string | null;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface ApiTableSession {
  id: string;
  table_id: string;
  customer_id?: string | null;
  opened_at: string;
  closed_at?: string | null;
  status: ApiTableSessionStatus;
  subtotal: number;
  service_fee: number;
  discount: number;
  total: number;
  waiter_name?: string | null;
  notes?: string | null;
  items?: ApiTableSessionItem[];
  created_at: string;
  updated_at: string;
}

export interface ApiTableSessionItem {
  selected_size_id?: string | null;
  selected_crust_type_id?: string | null;
  selected_border_id?: string | null;
  selected_drink_variant_id?: string | null;
  selected_size?: string | null;
  selected_crust_type_name?: string | null;
  selected_border_name?: string | null;
  selected_drink_variant_name?: string | null;
  flavor_division?: number;
  flavors?: Array<{
    product_id: string;
    name: string;
    price: number;
    icon: string;
  }>;
  id: string;
  table_session_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiSalaoExperienceCard {
  title: string;
  text: string;
  image: string;
}

export interface ApiSalaoMenuItem {
  name: string;
  description: string;
}

export interface ApiSalaoBlogPost {
  id: string;
  title: string;
  excerpt: string;
  content: string;
  image: string;
  published_at: string;
  author: string;
  category: string;
  published: boolean;
}

export interface ApiSalaoPageSettings {
  id: string;
  enabled: boolean;
  hero_eyebrow: string;
  hero_title: string;
  hero_subtitle: string;
  hero_description: string;
  primary_cta_label: string;
  secondary_cta_label: string;
  hero_background_image: string;
  hero_plate_image: string;
  experience_eyebrow: string;
  experience_title: string;
  experience_text: string;
  experience_cards: ApiSalaoExperienceCard[];
  menu_eyebrow: string;
  menu_title: string;
  menu_items: ApiSalaoMenuItem[];
  reservation_eyebrow: string;
  reservation_title: string;
  reservation_text: string;
  reservation_background_image: string;
  address: string;
  hours: string;
  phone: string;
  whatsapp_url: string;
  seo_title: string;
  seo_description: string;
  site_text_overrides: Record<string, string>;
  site_image_overrides: Record<string, string>;
  blog_posts: ApiSalaoBlogPost[];
  created_at?: string | null;
  updated_at?: string | null;
}

export type ApiSalaoPageSettingsUpdate = Partial<
  Omit<ApiSalaoPageSettings, "id" | "created_at" | "updated_at">
>;

export const salaoApi = {
  tables: {
    list: (params?: { include_inactive?: boolean }) =>
      get<ApiRestaurantTable[]>(
        `/salao/tables${params?.include_inactive ? "?include_inactive=true" : ""}`,
      ),
    create: (
      data: Omit<ApiRestaurantTable, "id" | "created_at" | "updated_at">,
    ) => post<ApiRestaurantTable>("/salao/tables", data),
    update: (
      id: string,
      data: Partial<
        Omit<ApiRestaurantTable, "id" | "created_at" | "updated_at">
      >,
    ) => patch<ApiRestaurantTable>(`/salao/tables/${id}`, data),
    updateStatus: (id: string, status: ApiRestaurantTableStatus) =>
      patch<ApiRestaurantTable>(`/salao/tables/${id}/status`, { status }),
  },
  reservations: {
    list: (params?: { status?: ApiReservationStatus }) =>
      get<ApiReservation[]>(
        `/salao/reservations${params?.status ? `?status=${params.status}` : ""}`,
      ),
    create: (data: Omit<ApiReservation, "id" | "created_at" | "updated_at">) =>
      post<ApiReservation>("/salao/reservations", data),
    update: (
      id: string,
      data: Partial<Omit<ApiReservation, "id" | "created_at" | "updated_at">>,
    ) => patch<ApiReservation>(`/salao/reservations/${id}`, data),
    updateStatus: (id: string, status: ApiReservationStatus) =>
      patch<ApiReservation>(`/salao/reservations/${id}/status`, { status }),
    publicCreate: (data: {
      customer_name: string;
      customer_phone: string;
      customer_email?: string | null;
      reservation_date: string;
      reservation_time: string;
      guests_count: number;
      notes?: string | null;
    }) => post<ApiReservation>("/salao/reservations/public", data),
  },
  sessions: {
    serveOrder: (id: string) =>
      post<{ order_id: string }>(`/salao/table-sessions/${id}/serve`, {}),
    list: (params?: { status?: ApiTableSessionStatus }) =>
      get<ApiTableSession[]>(
        `/salao/table-sessions${params?.status ? `?status=${params.status}` : ""}`,
      ),
    open: (
      data: Omit<
        ApiTableSession,
        "id" | "opened_at" | "closed_at" | "created_at" | "updated_at"
      >,
    ) => post<ApiTableSession>("/salao/table-sessions", data),
    update: (
      id: string,
      data: Partial<
        Omit<
          ApiTableSession,
          "id" | "opened_at" | "closed_at" | "created_at" | "updated_at"
        >
      >,
    ) => patch<ApiTableSession>(`/salao/table-sessions/${id}`, data),
    close: (
      id: string,
      data: {
        subtotal?: number;
        service_fee?: number;
        discount?: number;
        total?: number;
        status?: "paid" | "closed";
        notes?: string | null;
      },
    ) => post<ApiTableSession>(`/salao/table-sessions/${id}/close`, data),
    addItem: (
      id: string,
      data: {
        product_id: string;
        quantity: number;
        unit_price?: number | null;
        notes?: string | null;
        selected_size_id?: string | null;
        selected_crust_type_id?: string | null;
        selected_border_id?: string | null;
        selected_drink_variant_id?: string | null;
        flavor_division?: number;
        flavors?: Array<{
          product_id: string;
          name?: string;
          price?: number;
          icon?: string;
        }>;
      },
    ) => post<ApiTableSession>(`/salao/table-sessions/${id}/items`, data),
    updateItem: (
      id: string,
      itemId: string,
      data: {
        quantity?: number;
        unit_price?: number | null;
        notes?: string | null;
      },
    ) =>
      patch<ApiTableSession>(
        `/salao/table-sessions/${id}/items/${itemId}`,
        data,
      ),
    deleteItem: (id: string, itemId: string) =>
      del<ApiTableSession>(`/salao/table-sessions/${id}/items/${itemId}`),
    createOrder: (
      id: string,
      data: {
        payment_method?: "cash" | "debit_card" | "credit_card" | "pix";
      } = {},
    ) =>
      post<{ order_id: string }>(`/salao/table-sessions/${id}/order`, {
        payment_method: data.payment_method ?? "cash",
      }),
    confirmPayment: (
      id: string,
      data: {
        payment_method?: "cash" | "debit_card" | "credit_card" | "pix";
      } = {},
    ) =>
      post<{ order_id: string }>(`/salao/table-sessions/${id}/payment`, {
        payment_method: data.payment_method ?? "cash",
      }),
  },
};

export const salaoPageApi = {
  get: () => get<ApiSalaoPageSettings>("/salao/page"),
  update: (data: ApiSalaoPageSettingsUpdate) =>
    put<ApiSalaoPageSettings>("/salao/page", data),
};

export const storeOperationApi = {
  status: () => get<StoreOperationStatus>("/store-operation/status"),
  config: () => get<StoreOperationConfig>("/store-operation/config"),
  updateSettings: (data: StoreOperationSettings) =>
    put<StoreOperationSettings>("/store-operation/settings", data),
  updateWeeklySchedules: (data: StoreWeeklySchedule[]) =>
    put<StoreWeeklySchedule[]>("/store-operation/weekly-schedules", data),
  createException: (
    data: Omit<
      StoreOperationException,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => post<StoreOperationException>("/store-operation/exceptions", data),
  updateException: (
    id: string,
    data: Omit<
      StoreOperationException,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => put<StoreOperationException>(`/store-operation/exceptions/${id}`, data),
  removeException: (id: string) =>
    del<void>(`/store-operation/exceptions/${id}`),
  logs: (limit = 100) =>
    get<StoreOperationLog[]>(`/store-operation/logs?limit=${limit}`),
};

export const gestaoApi = {
  settings: () => get<GestaoSettingsResponse>("/gestao/settings"),
  updateSettings: (
    moduleKey: GestaoModuleKey,
    data: GestaoModuleSettingsUpdate,
  ) => put<GestaoModuleSettings>(`/gestao/settings/${moduleKey}`, data),
};

export const inventoryApi = {
  overview: () => get<InventoryOverview>("/gestao/inventory/overview"),
  planningNeeds: () =>
    get<PurchasePlanning>("/gestao/purchases/requisitions/planning/needs"),
  listQuotations: (status?: string) =>
    get<PurchaseQuotation[]>(
      `/gestao/purchases/quotations${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  listPurchaseReceipts: () =>
    get<PurchaseReceipt[]>("/gestao/purchases/receipts"),
  purchaseDashboard: (dateFrom?: string, dateTo?: string) =>
    get<PurchaseDashboard>(
      `/gestao/purchases/dashboard${dateFrom && dateTo ? `?date_from=${encodeURIComponent(dateFrom)}&date_to=${encodeURIComponent(dateTo)}` : ""}`,
    ),
  getPurchaseReceipt: (id: string) =>
    get<PurchaseReceipt>(
      `/gestao/purchases/receipts/${encodeURIComponent(id)}`,
    ),
  createPurchaseReceipt: (
    data: {
      purchase_id: string;
      document_id?: string | null;
      notes?: string | null;
      items: Array<{
        purchase_item_id: string;
        item_id: string;
        location_id: string;
        quantity_received: number;
        quantity_rejected?: number;
        unit_cost?: number;
        lot_code?: string | null;
        manufactured_on?: string | null;
        expires_on?: string | null;
        temperature_c?: number | null;
        quality_status?: "accepted" | "quarantine" | "rejected";
        inspection_notes?: string | null;
      }>;
    },
    key: string,
  ) =>
    request<PurchaseReceipt>("POST", "/gestao/purchases/receipts", data, {
      "Idempotency-Key": key,
    }),
  submitPurchaseReceipt: (id: string, expectedVersion: number, key: string) =>
    request<PurchaseReceipt>(
      "POST",
      `/gestao/purchases/receipts/${encodeURIComponent(id)}/submit`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": key },
    ),
  postPurchaseReceipt: (id: string, expectedVersion: number, key: string) =>
    request<PurchaseReceipt>(
      "POST",
      `/gestao/purchases/receipts/${encodeURIComponent(id)}/post`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": key },
    ),
  createUnit: (
    data: Omit<InventoryUnit, "id" | "tenant_id" | "created_at" | "updated_at">,
  ) => post<InventoryUnit>("/gestao/inventory/units", data),
  updateUnit: (
    id: string,
    data: Omit<InventoryUnit, "id" | "tenant_id" | "created_at" | "updated_at">,
  ) => put<InventoryUnit>(`/gestao/inventory/units/${id}`, data),
  removeUnit: (id: string) => del<void>(`/gestao/inventory/units/${id}`),
  createCategory: (
    data: Omit<
      InventoryCategory,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => post<InventoryCategory>("/gestao/inventory/categories", data),
  updateCategory: (
    id: string,
    data: Omit<
      InventoryCategory,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => put<InventoryCategory>(`/gestao/inventory/categories/${id}`, data),
  removeCategory: (id: string) =>
    del<void>(`/gestao/inventory/categories/${id}`),
  createLocation: (
    data: Omit<
      InventoryLocation,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => post<InventoryLocation>("/gestao/inventory/locations", data),
  updateLocation: (
    id: string,
    data: Omit<
      InventoryLocation,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => put<InventoryLocation>(`/gestao/inventory/locations/${id}`, data),
  removeLocation: (id: string) =>
    del<void>(`/gestao/inventory/locations/${id}`),
  createSupplier: (
    data: Omit<
      InventorySupplier,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => post<InventorySupplier>("/gestao/inventory/suppliers", data),
  updateSupplier: (
    id: string,
    data: Omit<
      InventorySupplier,
      "id" | "tenant_id" | "created_at" | "updated_at"
    >,
  ) => put<InventorySupplier>(`/gestao/inventory/suppliers/${id}`, data),
  removeSupplier: (id: string) =>
    del<void>(`/gestao/inventory/suppliers/${id}`),
  createItem: (
    data: Omit<
      InventoryItem,
      | "id"
      | "tenant_id"
      | "category_name"
      | "unit_name"
      | "unit_symbol"
      | "default_location_name"
      | "created_at"
      | "updated_at"
    >,
  ) => post<InventoryItem>("/gestao/inventory/items", data),
  updateItem: (
    id: string,
    data: Omit<
      InventoryItem,
      | "id"
      | "tenant_id"
      | "category_name"
      | "unit_name"
      | "unit_symbol"
      | "default_location_name"
      | "created_at"
      | "updated_at"
    >,
  ) => put<InventoryItem>(`/gestao/inventory/items/${id}`, data),
  removeItem: (id: string) => del<void>(`/gestao/inventory/items/${id}`),
  adjustmentBuckets: (itemId: string) =>
    get<InventoryAdjustmentBucket[]>(
      `/gestao/inventory/items/${encodeURIComponent(itemId)}/adjustment-buckets`,
    ),
  createAdjustment: (
    itemId: string,
    body: InventoryAdjustmentInput,
    key: string,
  ) =>
    request<Record<string, unknown>>(
      "POST",
      `/gestao/inventory/items/${encodeURIComponent(itemId)}/adjustments`,
      body,
      { "Idempotency-Key": key },
    ),
  createPurchase: (
    data: Omit<
      InventoryPurchase,
      | "id"
      | "tenant_id"
      | "supplier_name"
      | "total_amount"
      | "created_at"
      | "updated_at"
    >,
  ) => post<InventoryPurchase>("/gestao/inventory/purchases", data),
  createPurchaseFromQuotation: (
    quotationId: string,
    supplierId: string,
    notes: string | null,
    key: string,
  ) =>
    request<InventoryPurchase>(
      "POST",
      `/gestao/inventory/purchases/from-quotation?quotation_id=${encodeURIComponent(quotationId)}&supplier_id=${encodeURIComponent(supplierId)}${notes ? `&notes=${encodeURIComponent(notes)}` : ""}`,
      undefined,
      { "Idempotency-Key": key },
    ),
  submitPurchaseOrder: (id: string, expectedVersion: number, key: string) =>
    request<InventoryPurchase>(
      "POST",
      `/gestao/inventory/purchases/${encodeURIComponent(id)}/submit?expected_version=${expectedVersion}`,
      undefined,
      { "Idempotency-Key": key },
    ),
  approvePurchaseOrder: (
    id: string,
    expectedVersion: number,
    key: string,
    reason?: string | null,
  ) =>
    request<InventoryPurchase>(
      "POST",
      `/gestao/inventory/purchases/${encodeURIComponent(id)}/approve?expected_version=${expectedVersion}${reason ? `&reason=${encodeURIComponent(reason)}` : ""}`,
      undefined,
      { "Idempotency-Key": key },
    ),
  createReplenishmentRequest: (itemIds?: string[]) =>
    post<InventoryPurchase>(
      "/gestao/inventory/purchase-requests/replenishment",
      itemIds?.length ? { item_ids: itemIds } : {},
    ),
  updatePurchase: (
    id: string,
    data: Omit<
      InventoryPurchase,
      | "id"
      | "tenant_id"
      | "supplier_name"
      | "total_amount"
      | "created_at"
      | "updated_at"
    >,
  ) => put<InventoryPurchase>(`/gestao/inventory/purchases/${id}`, data),
  removePurchase: (id: string) =>
    del<void>(`/gestao/inventory/purchases/${id}`),
  createManualEntry: (
    data: Omit<
      InventoryManualEntry,
      "id" | "tenant_id" | "item_name" | "location_name" | "created_at"
    >,
  ) => post<InventoryManualEntry>("/gestao/inventory/manual-entries", data),
  removeManualEntry: (id: string) =>
    del<void>(`/gestao/inventory/manual-entries/${id}`),
  movements: () => get<InventoryStockMovement[]>("/gestao/inventory/movements"),
  balances: () => get<InventoryStockBalance[]>("/gestao/inventory/balances"),
  listProductRecipes: (productId: string) =>
    get<InventoryRecipeVersion[]>(
      `/gestao/inventory/products/${productId}/recipes`,
    ),
  createProductRecipe: (
    productId: string,
    data: Omit<
      InventoryRecipeVersion,
      | "id"
      | "tenant_id"
      | "product_id"
      | "product_name"
      | "product_size_label"
      | "product_crust_type_name"
      | "product_drink_variant_name"
      | "version_number"
      | "created_at"
      | "updated_at"
    >,
  ) =>
    post<InventoryRecipeVersion>(
      `/gestao/inventory/products/${productId}/recipes`,
      data,
    ),
  updateProductRecipe: (
    productId: string,
    recipeId: string,
    data: Omit<
      InventoryRecipeVersion,
      | "id"
      | "tenant_id"
      | "product_id"
      | "product_name"
      | "product_size_label"
      | "product_crust_type_name"
      | "product_drink_variant_name"
      | "version_number"
      | "created_at"
      | "updated_at"
    >,
  ) =>
    put<InventoryRecipeVersion>(
      `/gestao/inventory/products/${productId}/recipes/${recipeId}`,
      data,
    ),
  removeProductRecipe: (productId: string, recipeId: string) =>
    del<void>(`/gestao/inventory/products/${productId}/recipes/${recipeId}`),
  portionConfigs: async (active?: boolean) => {
    const rows = await get<InventoryPortionConfig[]>(
      `/gestao/inventory/v1/portion-configs${active === undefined ? "" : `?active=${active}`}`,
    );
    return rows.map((row) => ({
      ...row,
      portion_weight: Number(row.portion_weight),
      min_stock: Number(row.min_stock),
      target_stock: Number(row.target_stock),
    }));
  },
  portionBalances: () =>
    get<InventoryPortionBalance[]>(
      "/gestao/inventory/v1/portion-configs/balances",
    ),
  portionReplenishmentAlerts: () =>
    get<InventoryPortionReplenishment[]>(
      "/gestao/inventory/v1/portion-configs/replenishment-alerts",
    ),
  requestPortionPreparation: (
    id: string,
    body: {
      target_quantity: string;
      scheduled_for?: string | null;
      notes?: string | null;
      expected_version?: number;
    },
    key: string,
  ) =>
    request<Record<string, unknown>>(
      "POST",
      `/gestao/inventory/v1/portion-configs/${encodeURIComponent(id)}/preparation-orders`,
      body,
      { "Idempotency-Key": key },
    ),
  createPortionConfig: (
    data: Omit<
      InventoryPortionConfig,
      | "id"
      | "tenant_id"
      | "source_item_name"
      | "output_item_id"
      | "output_item_name"
      | "output_item_sku"
      | "unit_symbol"
      | "version"
      | "created_at"
      | "updated_at"
    >,
    key: string,
  ) =>
    request<InventoryPortionConfig>(
      "POST",
      "/gestao/inventory/v1/portion-configs",
      data,
      { "Idempotency-Key": key },
    ),
  updatePortionConfig: (
    id: string,
    data: Omit<
      InventoryPortionConfig,
      | "id"
      | "tenant_id"
      | "source_item_name"
      | "output_item_id"
      | "output_item_name"
      | "output_item_sku"
      | "unit_symbol"
      | "version"
      | "created_at"
      | "updated_at"
    >,
    key: string,
  ) =>
    request<InventoryPortionConfig>(
      "PUT",
      `/gestao/inventory/v1/portion-configs/${encodeURIComponent(id)}`,
      data,
      { "Idempotency-Key": key },
    ),
  deactivatePortionConfig: (id: string, key: string) =>
    request<InventoryPortionConfig>(
      "DELETE",
      `/gestao/inventory/v1/portion-configs/${encodeURIComponent(id)}`,
      undefined,
      { "Idempotency-Key": key },
    ),
};

export const inventoryReceiptApi = {
  list: () => get<InventoryReceiptDocument[]>("/gestao/inventory/v1/documents"),
  get: (id: string) =>
    get<InventoryReceiptDocument>(
      `/gestao/inventory/v1/documents/${encodeURIComponent(id)}`,
    ),
  uploadXml: (
    file: File,
    purchaseId?: string | null,
    idempotencyKey?: string,
  ) => {
    const form = new FormData();
    form.append("file", file, file.name);
    if (purchaseId) form.append("purchase_id", purchaseId);
    return postForm<InventoryReceiptDocument>(
      "/gestao/inventory/v1/documents",
      form,
      idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    );
  },
  update: (id: string, data: InventoryReceiptDocumentUpdate) =>
    request<InventoryReceiptDocument>(
      "PATCH",
      `/gestao/inventory/v1/documents/${encodeURIComponent(id)}`,
      data,
    ),
  approve: (id: string, expectedVersion: number, idempotencyKey: string) =>
    request<InventoryReceiptDocument>(
      "POST",
      `/gestao/inventory/v1/documents/${encodeURIComponent(id)}/approve`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": idempotencyKey },
    ),
  reconcilePayables: (
    id: string,
    data: InventoryPayablesReconcileInput,
    idempotencyKey: string,
  ) =>
    request<InventoryPayablesReconcileResult>(
      "POST",
      `/gestao/inventory/v1/documents/${encodeURIComponent(id)}/payables/reconcile`,
      data,
      { "Idempotency-Key": idempotencyKey },
    ),
};

export const cmvApi = {
  overview: () => get<CmvOverview>("/gestao/cmv/overview"),
};

export type DeliveryAppOrigin = "partner_99" | "ifood" | "keeta";
export type AppFinanceRuleType =
  | "commission"
  | "fee"
  | "freight"
  | "store_discount"
  | "deduction";
export type AppFinanceCalculationType = "percentage" | "fixed";

export interface ApiAppFinanceRule {
  id: string;
  name: string;
  rule_type: AppFinanceRuleType;
  calculation_type: AppFinanceCalculationType;
  value: number | string;
  sort_order: number;
  active: boolean;
}

export interface ApiAppFinanceConfig {
  id: string;
  app_key: DeliveryAppOrigin;
  app_name: string;
  active: boolean;
  rules: ApiAppFinanceRule[];
}

export type AppFinanceConfigInput = Omit<ApiAppFinanceConfig, "id" | "rules">;
export type AppFinanceRuleInput = Omit<ApiAppFinanceRule, "id">;
export const DELIVERY_APPS_FINANCE_PATH = "/painel/operacoes/apps-finance";

export const appFinanceApi = {
  list: () => get<ApiAppFinanceConfig[]>("/operations/apps-finance"),
  create: (data: AppFinanceConfigInput) =>
    post<ApiAppFinanceConfig>("/operations/apps-finance", data),
  update: (id: string, data: AppFinanceConfigInput) =>
    put<ApiAppFinanceConfig>(
      `/operations/apps-finance/${encodeURIComponent(id)}`,
      data,
    ),
  remove: (id: string) =>
    del<ApiAppFinanceConfig>(
      `/operations/apps-finance/${encodeURIComponent(id)}`,
    ),
  addRule: (configId: string, data: AppFinanceRuleInput) =>
    post<ApiAppFinanceRule>(
      `/operations/apps-finance/${encodeURIComponent(configId)}/rules`,
      data,
    ),
  removeRule: (ruleId: string) =>
    del<ApiAppFinanceRule>(
      `/operations/apps-finance/rules/${encodeURIComponent(ruleId)}`,
    ),
};

export const financeApi = {
  overview: () => get<FinanceOverview>("/gestao/finance/overview"),
  paymentOverview: () =>
    get<FinancePaymentOverview>("/gestao/finance/payments/overview"),
  paymentReconciliation: (limit = 500) =>
    get<FinancePaymentReconciliation>(
      `/gestao/finance/payments/reconciliation?limit=${limit}`,
    ),
  listPaymentReconciliationSettlements: (limit = 500, paymentId?: string) =>
    get<FinancePaymentReconciliationSettlements>(
      `/gestao/finance/payments/reconciliation/settlements?limit=${limit}${paymentId ? `&payment_id=${encodeURIComponent(paymentId)}` : ""}`,
    ),
  createPaymentReconciliationSettlement: (
    data: FinancePaymentReconciliationSettlementInput,
    idempotencyKey: string,
  ) =>
    request<FinancePaymentReconciliationSettlement>(
      "POST",
      "/gestao/finance/payments/reconciliation/settlements",
      data,
      { "Idempotency-Key": idempotencyKey },
    ),
  listObligations: () =>
    get<FinanceObligation[]>("/gestao/finance/obligations"),
  createObligationFromFiscalDocument: (
    documentId: string,
    data: FinanceObligationFromFiscalInput,
    idempotencyKey: string,
  ) =>
    request<FinanceObligation>(
      "POST",
      `/gestao/finance/fiscal-documents/${encodeURIComponent(documentId)}/obligation`,
      data,
      { "Idempotency-Key": idempotencyKey },
    ),
  listContracts: () => get<FinanceContract[]>("/gestao/finance/contracts"),
  createContract: (data: FinanceContractInput) =>
    post<FinanceContract>("/gestao/finance/contracts", data),
  updateContract: (id: string, data: FinanceContractInput) =>
    put<FinanceContract>(
      `/gestao/finance/contracts/${encodeURIComponent(id)}`,
      data,
    ),
  removeContract: (id: string) =>
    del<void>(`/gestao/finance/contracts/${encodeURIComponent(id)}`),
  generateContractPayables: (id: string) =>
    post<{
      contract_id: string;
      created: number;
      already_synced: number;
      total: number;
      transaction_ids: string[];
    }>(`/gestao/finance/contracts/${encodeURIComponent(id)}/payables`, {}),
  backfillSales: (limit = 5000) =>
    post<FinanceBackfillResult>(
      `/gestao/finance/sales/backfill?limit=${limit}`,
      {},
    ),
  backfillPaymentReversals: (limit = 5000) =>
    post<FinanceBackfillResult>(
      `/gestao/finance/payments/backfill-reversals?limit=${limit}`,
      {},
    ),
  backfillPurchasePayables: (limit = 5000) =>
    post<FinanceBackfillResult>(
      `/gestao/finance/purchases/backfill-payables?limit=${limit}`,
      {},
    ),
  backfillDeliveryExpenses: (limit = 5000) =>
    post<FinanceBackfillResult>(
      `/gestao/finance/delivery/backfill-expenses?limit=${limit}`,
      {},
    ),
  backfillCmvSnapshots: (limit = 5000) =>
    post<FinanceBackfillResult>(
      `/gestao/finance/cmv/backfill-snapshots?limit=${limit}`,
      {},
    ),
  deliveryOverview: () =>
    get<FinanceDeliveryOverview>("/gestao/finance/delivery/overview"),
  deliveryEarnings: (params?: {
    date_from?: string;
    date_to?: string;
    status?: string;
  }) => {
    const query = new URLSearchParams();
    if (params?.date_from) query.set("date_from", params.date_from);
    if (params?.date_to) query.set("date_to", params.date_to);
    if (params?.status) query.set("status", params.status);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return get<FinanceDeliveryEarning[]>(
      `/gestao/finance/delivery/earnings${suffix}`,
    );
  },
  cashFlow: (params?: { date_from?: string; date_to?: string }) => {
    const query = new URLSearchParams();
    if (params?.date_from) query.set("date_from", params.date_from);
    if (params?.date_to) query.set("date_to", params.date_to);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return get<FinanceCashFlow>(`/gestao/finance/cash-flow${suffix}`);
  },
  forecast: (months = 6) =>
    get<FinanceForecast>(`/gestao/finance/forecast?months=${months}`),
  bi: (params?: { date_from?: string; date_to?: string }) => {
    const query = new URLSearchParams();
    if (params?.date_from) query.set("date_from", params.date_from);
    if (params?.date_to) query.set("date_to", params.date_to);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return get<FinanceBi>(`/gestao/finance/bi${suffix}`);
  },
  listBudgets: () => get<FinanceBudget[]>("/gestao/finance/budgets"),
  createBudget: (data: FinanceBudgetInput) =>
    post<FinanceBudget>("/gestao/finance/budgets", data),
  activateBudget: (id: string) =>
    post<FinanceBudget>(
      `/gestao/finance/budgets/${encodeURIComponent(id)}/activate`,
      {},
    ),
  closeBudget: (id: string) =>
    post<FinanceBudget>(
      `/gestao/finance/budgets/${encodeURIComponent(id)}/close`,
      {},
    ),
  listBankStatements: () =>
    get<FinanceBankStatement[]>("/gestao/finance/bank-statements"),
  listBankStatementLines: (id: string) =>
    get<FinanceBankStatementLine[]>(
      `/gestao/finance/bank-statements/${encodeURIComponent(id)}/lines`,
    ),
  listBankReconciliation: (id: string) =>
    get<FinanceBankReconciliationLine[]>(
      `/gestao/finance/bank-statements/${encodeURIComponent(id)}/reconciliation`,
    ),
  closeBankStatement: (id: string) =>
    post<FinanceBankStatement>(
      `/gestao/finance/bank-statements/${encodeURIComponent(id)}/close`,
      {},
    ),
  reopenBankStatement: (id: string) =>
    post<FinanceBankStatement>(
      `/gestao/finance/bank-statements/${encodeURIComponent(id)}/reopen`,
      {},
    ),
  matchBankStatementLine: (lineId: string, transactionId: string) =>
    post<FinanceBankStatementLine>(
      `/gestao/finance/bank-statement-lines/${encodeURIComponent(lineId)}/match`,
      { transaction_id: transactionId },
    ),
  unmatchBankStatementLine: (lineId: string, reason: string) =>
    post<FinanceBankStatementLine>(
      `/gestao/finance/bank-statement-lines/${encodeURIComponent(lineId)}/unmatch`,
      { reason },
    ),
  ignoreBankStatementLine: (lineId: string, reason: string) =>
    post<FinanceBankStatementLine>(
      `/gestao/finance/bank-statement-lines/${encodeURIComponent(lineId)}/ignore`,
      { reason },
    ),
  importBankStatement: (data: FinanceBankStatementImportInput) =>
    post<FinanceBankStatement>("/gestao/finance/bank-statements/import", data),
  createAccount: (data: FinanceAccountInput) =>
    post<FinanceAccount>("/gestao/finance/accounts", data),
  updateAccount: (id: string, data: FinanceAccountInput) =>
    put<FinanceAccount>(`/gestao/finance/accounts/${id}`, data),
  removeAccount: (id: string) => del<void>(`/gestao/finance/accounts/${id}`),
  createCategory: (data: FinanceCategoryInput) =>
    post<FinanceCategory>("/gestao/finance/categories", data),
  updateCategory: (id: string, data: FinanceCategoryInput) =>
    put<FinanceCategory>(`/gestao/finance/categories/${id}`, data),
  removeCategory: (id: string) => del<void>(`/gestao/finance/categories/${id}`),
  createCounterparty: (data: FinanceCounterpartyInput) =>
    post<FinanceCounterparty>("/gestao/finance/counterparties", data),
  updateCounterparty: (id: string, data: FinanceCounterpartyInput) =>
    put<FinanceCounterparty>(`/gestao/finance/counterparties/${id}`, data),
  removeCounterparty: (id: string) =>
    del<void>(`/gestao/finance/counterparties/${id}`),
  createTransaction: (data: FinanceTransactionInput) =>
    post<FinanceTransaction>("/gestao/finance/transactions", data),
  updateTransaction: (id: string, data: FinanceTransactionInput) =>
    put<FinanceTransaction>(`/gestao/finance/transactions/${id}`, data),
  settleTransaction: (id: string, data: FinanceSettlementInput) =>
    post<FinanceTransaction>(`/gestao/finance/transactions/${id}/settle`, data),
  removeTransaction: (id: string) =>
    del<void>(`/gestao/finance/transactions/${id}`),
};

export const fiscalApi = {
  overview: () => get<FiscalOverview>("/gestao/fiscal/overview"),
  updateCompany: (data: FiscalCompanyInput) =>
    put<FiscalCompany>("/gestao/fiscal/company", data),
  updateCertificate: (data: FiscalCertificateInput) =>
    put<FiscalCertificate>("/gestao/fiscal/certificate", data),
  createSeries: (data: FiscalSeriesInput) =>
    post<FiscalSeries>("/gestao/fiscal/series", data),
  updateSeries: (id: string, data: FiscalSeriesInput) =>
    put<FiscalSeries>(`/gestao/fiscal/series/${id}`, data),
  updateProductProfile: (productId: string, data: FiscalProductProfileInput) =>
    put<FiscalProductProfile>(
      `/gestao/fiscal/products/${productId}/tax-profile`,
      data,
    ),
  createDocumentFromOrder: (
    orderId: string,
    data: {
      document_model: FiscalDocumentModel;
      environment: FiscalEnvironment;
      series_id?: string | null;
    },
  ) =>
    post<FiscalDocument>(
      `/gestao/fiscal/documents/from-order/${orderId}`,
      data,
    ),
  signDocument: (id: string) =>
    post<FiscalDocument>(`/gestao/fiscal/documents/${id}/sign`, {}),
  transmitDocument: (id: string) =>
    post<FiscalDocument>(`/gestao/fiscal/documents/${id}/transmit`, {}),
  consultDocument: (id: string) =>
    post<FiscalDocument>(`/gestao/fiscal/documents/${id}/consult`, {}),
  cancelDocument: (id: string, reason: string) =>
    post<FiscalDocument>(`/gestao/fiscal/documents/${id}/cancel`, { reason }),
  invalidateNumber: (
    seriesId: string,
    data: { number: number; reason: string },
  ) =>
    post<FiscalDocument>(
      `/gestao/fiscal/series/${seriesId}/invalidate-number`,
      data,
    ),
};

export const paymentsApi = {
  create: (
    order_id: string,
    amount: number,
    payment_method: ApiPayment["method"],
  ) =>
    request<ApiPayment>(
      "POST",
      "/payments/create",
      { order_id, amount, payment_method },
      paymentMutationHeaders(order_id, "create"),
    ),

  createPix: (order_id: string, amount: number, document?: string) =>
    request<ApiPayment>(
      "POST",
      "/payments/create",
      (() => {
        const identification = document
          ? {
              type: document.replace(/\D/g, "").length > 11 ? "CNPJ" : "CPF",
              number: document.replace(/\D/g, ""),
            }
          : undefined;
        return {
          order_id,
          amount,
          payment_method: "pix",
          ...(identification ? { payer: { identification } } : {}),
          formData: {
            payment_method_id: "pix",
            ...(identification ? { payer: { identification } } : {}),
          },
        };
      })(),
      paymentMutationHeaders(order_id, "create-pix"),
    ),

  createFromBrick: (order_id: string, formData: Record<string, unknown>) =>
    request<ApiPayment>(
      "POST",
      "/payments/create",
      { order_id, formData },
      paymentMutationHeaders(order_id, "create-brick"),
    ),

  createAsaasCreditCard: (
    order_id: string,
    data: Omit<ApiAsaasCreditCardPaymentInput, "order_id">,
  ) =>
    request<ApiPayment>(
      "POST",
      "/payments/asaas/credit-card",
      { order_id, ...data },
      paymentMutationHeaders(order_id, "asaas-credit-card"),
    ),

  tokenizePagarmeCard: async (publicKey: string, card: ApiPagarmeCardInput) => {
    if (!publicKey.trim())
      throw new Error("Chave publica Pagar.me nao configurada.");
    const response = await externalFetch(
      `https://api.pagar.me/core/v5/tokens?appId=${encodeURIComponent(publicKey.trim())}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "card", card }),
      },
    );
    if (!response.ok) {
      let message = "Nao foi possivel validar o cartao no Pagar.me.";
      try {
        const data = (await response.json()) as {
          message?: string;
          error?: { message?: string };
          errors?: Array<{ message?: string }>;
        };
        message =
          data.error?.message ||
          data.message ||
          data.errors?.[0]?.message ||
          message;
      } catch {
        // A resposta do provedor pode nao ser JSON em indisponibilidades de borda.
      }
      throw new ApiRequestError(message, response.status);
    }
    const token = (await response.json()) as ApiPagarmeCardToken;
    if (!token?.id || !token.id.startsWith("token_")) {
      throw new Error("Token de cartao invalido retornado pelo Pagar.me.");
    }
    return token;
  },

  createPagarmeCreditCard: (
    order_id: string,
    token: string,
    installments = 1,
  ) =>
    request<ApiPayment>(
      "POST",
      "/payments/create",
      { order_id, payment_method: "credit_card", token, installments },
      paymentMutationHeaders(order_id, "pagarme-credit-card"),
    ),

  switchToPayOnDelivery: (
    order_id: string,
    data: {
      delivery_payment_method: "cash" | "card";
      cash_needs_change?: boolean | null;
      cash_change_for?: number | null;
    },
  ) =>
    request<ApiPayment>(
      "POST",
      `/payments/pay-on-delivery/${order_id}`,
      data,
      orderAccessHeaders(order_id),
    ),

  getByOrder: (order_id: string) =>
    request<ApiPayment>(
      "GET",
      `/payments/${order_id}`,
      undefined,
      orderAccessHeaders(order_id),
    ),

  publicKey: () => get<{ public_key: string }>("/payments/public-key"),

  methods: () => get<ApiPaymentMethods>("/payments/methods"),

  publicConfig: () => get<ApiPaymentPublicConfig>("/payments/config/public"),

  createPreference: (order_id: string) =>
    request<{ preference_id: string; init_point: string }>(
      "POST",
      `/payments/preference/${order_id}`,
      {},
      orderAccessHeaders(order_id),
    ),

  approve: (order_id: string) =>
    post<ApiPayment>(`/payments/approve/${order_id}`, {}),
  reconcile: (order_id: string) =>
    post<ApiPayment>(`/payments/reconcile/${order_id}`, {}),
  cancelRemote: (order_id: string, data: ApiPaymentOperationInput = {}) =>
    post<ApiPayment>(`/payments/cancel/${order_id}`, data),
  refund: (order_id: string, data: ApiPaymentOperationInput = {}) =>
    post<ApiPayment>(`/payments/refund/${order_id}`, data),
};

// ─── Coupons ──────────────────────────────────────────────────────────────────

export const couponsApi = {
  list: () => get<ApiCoupon[]>("/coupons"),

  publicList: (customer_id?: string) => {
    const qs = new URLSearchParams();
    if (customer_id) qs.set("customer_id", customer_id);
    const query = qs.toString();
    return request<ApiCoupon[]>(
      "GET",
      `/coupons/public${query ? `?${query}` : ""}`,
      undefined,
      customer_id ? customerAccessHeaders(customer_id) : undefined,
    );
  },

  create: (data: ApiCouponInput & { code: string; discount_value: number }) =>
    post<ApiCoupon>("/coupons", data),

  update: (id: string, data: ApiCouponInput) =>
    put<ApiCoupon>(`/coupons/${id}`, data),

  remove: (id: string) => del<void>(`/coupons/${id}`),

  apply: (
    code: string,
    order_subtotal: number,
    customer_id?: string,
    phone?: string,
    delivery_fee = 0,
  ) =>
    request<ApiCouponApply>(
      "POST",
      "/coupons/apply",
      { code, order_subtotal, customer_id, phone, delivery_fee },
      customer_id ? customerAccessHeaders(customer_id) : undefined,
    ),

  listUsage: () => get<ApiCouponUsage[]>("/coupons/usage"),

  getCouponUsage: (id: string) => get<ApiCouponUsage[]>(`/coupons/${id}/usage`),
};

// ─── Loyalty ──────────────────────────────────────────────────────────────────

export const loyaltyApi = {
  settings: () => get<ApiLoyaltySettings>("/loyalty/settings"),
  updateSettings: (
    data: Pick<ApiLoyaltySettings, "enabled" | "points_per_real">,
  ) => put<ApiLoyaltySettings>("/loyalty/settings", data),

  levels: () => get<ApiLoyaltyLevel[]>("/loyalty/levels"),
  createLevel: (data: Omit<ApiLoyaltyLevel, "id">) =>
    post<ApiLoyaltyLevel>("/loyalty/levels", data),
  updateLevel: (id: string, data: Omit<ApiLoyaltyLevel, "id">) =>
    put<ApiLoyaltyLevel>(`/loyalty/levels/${id}`, data),
  deleteLevel: (id: string) => del<void>(`/loyalty/levels/${id}`),

  rewards: () => get<ApiLoyaltyReward[]>("/loyalty/rewards"),
  createReward: (data: Omit<ApiLoyaltyReward, "id">) =>
    post<ApiLoyaltyReward>("/loyalty/rewards", data),
  deleteReward: (id: string) => del<void>(`/loyalty/rewards/${id}`),

  rules: () => get<ApiLoyaltyRule[]>("/loyalty/rules"),
  createRule: (data: Omit<ApiLoyaltyRule, "id">) =>
    post<ApiLoyaltyRule>("/loyalty/rules", data),
  deleteRule: (id: string) => del<void>(`/loyalty/rules/${id}`),

  benefits: (levelId?: string) =>
    get<ApiLoyaltyBenefit[]>(
      `/loyalty/benefits${levelId ? `?level_id=${levelId}` : ""}`,
    ),
  createBenefit: (data: Omit<ApiLoyaltyBenefit, "id" | "created_at">) =>
    post<ApiLoyaltyBenefit>("/loyalty/benefits", data),
  updateBenefit: (
    id: string,
    data: Omit<ApiLoyaltyBenefit, "id" | "created_at">,
  ) => put<ApiLoyaltyBenefit>(`/loyalty/benefits/${id}`, data),
  deleteBenefit: (id: string) => del<void>(`/loyalty/benefits/${id}`),
  redeemBenefit: (customer_id: string, benefit_id: string, order_id?: string) =>
    request<{ message: string }>(
      "POST",
      "/loyalty/benefits/redeem",
      { customer_id, benefit_id, order_id },
      customerAccessHeaders(customer_id),
    ),

  account: (customer_id: string) =>
    request<ApiCustomerLoyalty>(
      "GET",
      `/loyalty/account/${customer_id}`,
      undefined,
      customerAccessHeaders(customer_id),
    ),

  redeem: (customer_id: string, reward_id: string) =>
    request<{ message: string }>(
      "POST",
      "/loyalty/redeem",
      { customer_id, reward_id },
      customerAccessHeaders(customer_id),
    ),

  // Admin
  adminCustomers: (level_id?: string) =>
    get<ApiCustomerLoyalty[]>(
      `/loyalty/admin/customers${level_id ? `?level_id=${level_id}` : ""}`,
    ),
  adminAdjustPoints: (
    customer_id: string,
    points: number,
    description: string,
  ) =>
    post<{ total_points: number }>("/loyalty/admin/points", {
      customer_id,
      points,
      description,
    }),
  adminCloseCycle: (customer_id: string) =>
    post<{ message: string }>("/loyalty/admin/close-cycle", { customer_id }),
  adminCycles: (customer_id: string) =>
    get<ApiLoyaltyCycle[]>(`/loyalty/admin/cycles/${customer_id}`),

  // Referrals
  getReferral: (customer_id: string) =>
    request<ApiReferral>(
      "GET",
      `/loyalty/referral/${customer_id}`,
      undefined,
      customerAccessHeaders(customer_id),
    ),
  completeReferral: (referral_code: string, customer_id: string) =>
    request<{ message: string }>(
      "POST",
      "/loyalty/referral/complete",
      { referral_code, customer_id },
      customerAccessHeaders(customer_id),
    ),
};

// ─── Shipping ─────────────────────────────────────────────────────────────────

export const shippingApi = {
  calculate: (
    city: string,
    order_subtotal: number,
    neighborhood?: string,
    zip_code?: string,
    is_pickup?: boolean,
    is_scheduled?: boolean,
    street?: string,
    distance_km?: number | null,
  ) =>
    post<ApiShipping>("/shipping/calculate", {
      city,
      order_subtotal,
      neighborhood,
      zip_code,
      is_pickup,
      is_scheduled,
      street,
      distance_km,
    }),
};

// ─── Customer extended types ──────────────────────────────────────────────────

export interface ApiCustomerOrderItem {
  id: string;
  product_id: string;
  quantity: number;
  selected_size: string | null;
  selected_crust_type: string | null;
  selected_drink_variant: string | null;
  notes: string | null;
  flavors: Array<{ name: string; price: number }>;
  unit_price: number;
}

export interface ApiCustomerOrder {
  id: string;
  status: string;
  total: number;
  subtotal: number;
  shipping_fee: number;
  discount: number;
  created_at: string;
  paid_at: string | null;
  delivered_at: string | null;
  delivery_name: string;
  delivery_street: string;
  delivery_city: string;
  delivery_complement: string | null;
  coupon_id: string | null;
  total_time_minutes: number | null;
  estimated_time: number | null;
  items: ApiCustomerOrderItem[];
  payment_status: string;
}

export interface ApiCustomerEvent {
  id: string;
  session_id: string | null;
  event_type: string;
  event_name: string | null;
  event_description: string | null;
  product_id: string | null;
  order_id: string | null;
  campaign_id: string | null;
  coupon_id: string | null;
  metadata_json: string | null;
  source: string | null;
  utm_source: string | null;
  utm_campaign: string | null;
  device_type: string | null;
  browser: string | null;
  page_url: string | null;
  created_at: string;
}

export interface ApiCustomerSummary {
  customer: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    crm_status: string | null;
    source: string | null;
    utm_source: string | null;
    utm_campaign: string | null;
    created_at: string;
  };
  orders: {
    total: number;
    total_spent: number;
    avg_ticket: number;
    paid: number;
    delivered: number;
    cancelled: number;
    last_order_at: string | null;
    first_order_at: string | null;
  };
  behavior: {
    status: string;
    total_visits: number;
    products_viewed: number;
    cart_abandonments: number;
    checkout_abandonments: number;
    last_activity_at: string | null;
  };
}

export interface ApiCustomerTag {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string | null;
  color: string;
  status: string;
  source: string;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  member_count?: number;
  assignment_id?: string;
  assignment_source?: string;
  assigned_at?: string | null;
}

export interface ApiCustomerSegmentRule {
  field: string;
  operator: string;
  value: string;
}

export interface ApiCustomerSegment {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  description: string | null;
  rules: ApiCustomerSegmentRule[];
  status: string;
  source: string;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiCustomerGroup {
  id: string;
  name: string;
  description: string | null;
  group_type: string;
  color: string | null;
  icon: string | null;
  member_count: number | null;
  created_at: string | null;
  rules?: Array<{ field: string; operator: string; value: string }>;
  member_id?: string;
  member_source?: string | null;
  added_at?: string | null;
}

export interface ApiSegmentPreview {
  total: number;
  customers: Array<{
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    crm_status: string | null;
    total_orders: number;
    total_spent: number;
    avg_ticket: number;
    last_order_at: string | null;
  }>;
  message?: string;
}

export interface ApiCustomerAIProfile {
  id: string;
  customer_id: string;
  profile_summary: string;
  segment: string;
  preferences: {
    favorite_products?: Array<{ name: string; count: number }>;
    favorite_categories?: Array<{ name: string; count: number }>;
    favorite_flavors?: Array<{ name: string; count: number }>;
    favorite_sizes?: Array<{ name: string; count: number }>;
    favorite_crusts?: Array<{ name: string; count: number }>;
    favorite_drinks?: Array<{ name: string; count: number }>;
    best_purchase_days?: Array<{ name: string; count: number }>;
    best_purchase_hours?: Array<{ name: string; count: number }>;
  };
  behavior: {
    total_orders?: number;
    total_spent?: number;
    average_ticket?: number;
    last_order_at?: string | null;
    days_since_last_order?: number | null;
    cart_abandonments?: number;
    checkout_abandonments?: number;
    visits_without_purchase?: number;
    coupon_events?: number;
    campaign_events?: number;
    chatbot_interactions?: number;
  };
  churn_risk: string;
  repurchase_probability: number;
  average_ticket: number;
  best_contact_day: string | null;
  best_contact_hour: string | null;
  next_best_action: string | null;
  recommended_offer: string | null;
  recommended_message: string | null;
  analysis_source: string;
  model_version: string;
  generated_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiCustomerAISuggestion {
  id: string;
  customer_id: string;
  suggestion_type: "tag" | "group" | string;
  name: string;
  slug: string;
  reason: string;
  confidence: "high" | "medium" | "low" | string;
  status: "pending" | "accepted" | "rejected" | string;
  target_id: string | null;
  source: string;
  created_at: string | null;
  updated_at: string | null;
  resolved_at: string | null;
}

export interface ApiCustomerCommercialMemory {
  id: string;
  tenant_id: string;
  customer_id: string;
  memory_key: string;
  memory_type:
    | "preference"
    | "avoidance"
    | "purchase_pattern"
    | "service_note"
    | string;
  value: string;
  source: string;
  confidence: "low" | "medium" | "high" | string;
  active: boolean;
  last_observed_at: string | null;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiCRMAnalysisJob {
  id: string;
  status: string;
  total_customers: number;
  processed_customers: number;
  failed_customers: number;
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiCRMAnalysisStatus {
  job: ApiCRMAnalysisJob | null;
  summary: {
    total_analyzed: number;
    tags_suggested: number;
    groups_suggested: number;
    vip_customers: number;
    inactive_customers: number;
    risk_customers: number;
    high_repurchase_customers: number;
  };
  customers: Array<{
    customer_id: string;
    customer_name: string;
    email: string | null;
    phone: string | null;
    segment: string;
    churn_risk: string;
    repurchase_probability: number;
    average_ticket: number;
    tags_suggested: string[];
    groups_suggested: string[];
    confidence: string;
    next_best_action: string | null;
    generated_at: string | null;
  }>;
}

export interface ApiMarketingAutomation {
  id: string;
  name: string;
  trigger: string;
  trigger_value?: string | null;
  trigger_delay_hours?: number;
  channel: string;
  template_id?: string | null;
  message_body?: string | null;
  active: boolean;
  runs_total: number;
  last_run_at?: string | null;
  total_logs?: number;
  created_at: string;
}

export interface ApiMarketingAutomationPayload {
  name?: string;
  trigger?: string;
  trigger_value?: string | null;
  trigger_delay_hours?: number;
  channel?: string;
  template_id?: string | null;
  message_body?: string | null;
  active?: boolean;
  trigger_config?: Record<string, unknown>;
  conditions?: Array<Record<string, unknown>>;
  actions?: Array<{ key: string; config: Record<string, unknown> }>;
}

export interface ApiAutomationTemplate {
  id: string;
  name: string;
  channel: string;
  subject?: string | null;
  body: string;
  variables?: string | null;
  category: string;
  created_at: string;
}

export interface ApiAutomationTemplatePayload {
  name?: string;
  channel?: string;
  subject?: string | null;
  body?: string;
  variables?: string | null;
  category?: string;
}

export interface ApiAutomationLog {
  id: string;
  automation_name?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  channel: string;
  status: string;
  error?: string | null;
  created_at: string | null;
}

export interface ApiAutomationEvent {
  event_name: string;
  event_label?: string;
  event_description?: string | null;
  category?: string | null;
  source_events?: string[];
  mapped?: boolean;
  count: number;
  unique_customers: number;
  last_triggered: string | null;
  automations_total?: number;
  automations_active?: number;
}

export interface ApiAutomationRunResult {
  sent: number;
  failed: number;
  skipped: number;
}

export interface ApiAutomationQueueEnqueueResult {
  automations: number;
  queued: number;
  failed: number;
  skipped: number;
}

export interface ApiAutomationQueueProcessResult {
  processed: number;
  sent: number;
  failed: number;
  retried: number;
  skipped: number;
}

export interface ApiAutomationQueueWorkerResult {
  queued: ApiAutomationQueueEnqueueResult;
  processed: ApiAutomationQueueProcessResult;
}

export interface ApiAutomationCatalogDefinition {
  key: string;
  label: string;
  module: string;
  description?: string | null;
  version?: string | number | null;
  kind?: "event" | "action" | "condition" | string;
  type?: "event" | "action" | "condition" | string;
  input_schema?: Record<string, unknown> | null;
  output_schema?: Record<string, unknown> | null;
  allowed_operators?: string[];
  required_permission?: string | null;
  safety?: string | Record<string, unknown> | null;
  required_config?: string[];
}

export interface ApiAutomationCatalog {
  version?: string | number;
  definitions?: ApiAutomationCatalogDefinition[];
  modules?: Array<{ key: string; label: string; description?: string | null }>;
  events?: ApiAutomationCatalogDefinition[];
  triggers?: ApiAutomationCatalogDefinition[];
  actions?: ApiAutomationCatalogDefinition[];
  conditions?: Array<{ key: string; label: string }>;
}

export interface ApiAutomationDefinitionPayload {
  name?: string;
  module?: string;
  event_key?: string;
  trigger: { key: string; config: Record<string, unknown> };
  actions: Array<{ key: string; config: Record<string, unknown> }>;
  conditions?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface ApiAutomationValidationResult {
  valid: boolean;
  errors: Array<{ path: string; code: string; message: string }>;
  warnings: Array<string | { path?: string; code?: string; message: string }>;
  normalized?: ApiAutomationDefinitionPayload | Record<string, unknown> | null;
}

export interface ApiAutomationSimulationResult {
  matched: boolean;
  would_execute: Array<{
    action_key?: string;
    key?: string;
    config?: Record<string, unknown>;
    allowed?: boolean;
    reason?: string | null;
    preview?: unknown;
  }>;
  condition_results?: Array<Record<string, unknown>>;
  steps?: Array<Record<string, unknown>>;
  errors?: Array<{ path: string; code: string; message: string }>;
  warnings: Array<string | { path?: string; code?: string; message: string }>;
}

// ─── Marketing Automations ───────────────────────────────────────────────────

export interface ApiMarketingContactListContact {
  id?: string;
  name: string;
  phone?: string;
  email?: string;
}

export interface ApiMarketingContactList {
  id: string;
  name: string;
  active: boolean;
  contact_count: number;
  created_at?: string | null;
  updated_at?: string | null;
  contacts?: ApiMarketingContactListContact[];
}

export interface ApiMarketingSendResult {
  sent: number;
  failed: number;
  skipped?: number;
  messages?: Array<{
    phone?: string;
    email?: string;
    status: string;
    error?: string | null;
  }>;
}

export const whatsappMarketingApi = {
  listContactLists: () =>
    get<ApiMarketingContactList[]>("/whatsapp/contact-lists"),
  createContactList: (data: {
    name: string;
    contacts: Array<{ name: string; phone: string }>;
  }) => post<ApiMarketingContactList>("/whatsapp/contact-lists", data),
  deleteContactList: (id: string) => del<void>(`/whatsapp/contact-lists/${id}`),
  send: (data: Record<string, unknown>) =>
    post<ApiMarketingSendResult>("/whatsapp/send", data),
};

export const emailMarketingApi = {
  listContactLists: () =>
    get<ApiMarketingContactList[]>("/email/contact-lists"),
  createContactList: (data: {
    name: string;
    contacts: Array<{ name: string; email: string }>;
  }) => post<ApiMarketingContactList>("/email/contact-lists", data),
  deleteContactList: (id: string) => del<void>(`/email/contact-lists/${id}`),
  send: (data: Record<string, unknown>) =>
    post<ApiMarketingSendResult>("/email/send", data),
};

export const marketingAutomationsApi = {
  catalog: () =>
    get<ApiAutomationCatalog | ApiAutomationCatalogDefinition[]>(
      "/automations/catalog",
    ),
  validate: (definition: ApiAutomationDefinitionPayload) =>
    post<ApiAutomationValidationResult>("/automations/validate", definition),
  simulate: (data: {
    trigger: ApiAutomationDefinitionPayload["trigger"];
    actions: ApiAutomationDefinitionPayload["actions"];
    conditions?: Array<Record<string, unknown>>;
    sample_payload?: Record<string, unknown>;
    sample_event_id?: string;
  }) => post<ApiAutomationSimulationResult>("/automations/simulate", data),
  list: () => get<ApiMarketingAutomation[]>("/automations"),
  create: (data: ApiMarketingAutomationPayload) =>
    post<Partial<ApiMarketingAutomation>>("/automations", data),
  update: (id: string, data: ApiMarketingAutomationPayload) =>
    patch<Partial<ApiMarketingAutomation>>(`/automations/${id}`, data),
  remove: (id: string) => del<void>(`/automations/${id}`),
  toggle: (id: string) =>
    post<{ id: string; active: boolean }>(`/automations/${id}/toggle`, {}),
  run: (id: string) =>
    post<ApiAutomationRunResult>(`/automations/${id}/run`, {}),
  logs: () => get<ApiAutomationLog[]>("/automations/logs"),
  automationLogs: (id: string) =>
    get<ApiAutomationLog[]>(`/automations/${id}/logs`),
  events: () => get<ApiAutomationEvent[]>("/automations/events"),
  templates: () => get<ApiAutomationTemplate[]>("/automations/templates"),
  createTemplate: (data: ApiAutomationTemplatePayload) =>
    post<Partial<ApiAutomationTemplate>>("/automations/templates", data),
  updateTemplate: (id: string, data: ApiAutomationTemplatePayload) =>
    patch<Partial<ApiAutomationTemplate>>(`/automations/templates/${id}`, data),
  removeTemplate: (id: string) => del<void>(`/automations/templates/${id}`),
  enqueueDue: (limit = 50) =>
    post<ApiAutomationQueueEnqueueResult>(
      `/automations/queue/enqueue-due?limit=${limit}`,
      {},
    ),
  processQueue: (limit = 100) =>
    post<ApiAutomationQueueProcessResult>(
      `/automations/queue/process?limit=${limit}`,
      {},
    ),
  runDue: (automationLimit = 50, executionLimit = 100) =>
    post<ApiAutomationQueueWorkerResult>(
      `/automations/queue/run-due?automation_limit=${automationLimit}&execution_limit=${executionLimit}`,
      {},
    ),
};

// ─── Customers ────────────────────────────────────────────────────────────────

export const customersApi = {
  list: () => get<ApiCustomer[]>("/customers"),
  createAdmin: (data: {
    name: string;
    phone?: string;
    email?: string;
    address?: {
      label?: string;
      street: string;
      number?: string;
      complement?: string;
      neighborhood?: string;
      city: string;
      state?: string;
      zip_code?: string;
      is_default?: boolean;
    };
  }) => post<ApiCustomer>("/admin/customers", data),
  updateAdmin: (
    id: string,
    data: {
      name?: string;
      phone?: string;
      email?: string;
      address?: {
        label?: string;
        street: string;
        number?: string;
        complement?: string;
        neighborhood?: string;
        city: string;
        state?: string;
        zip_code?: string;
        is_default?: boolean;
      };
    },
  ) => put<ApiCustomer>(`/admin/customers/${id}`, data),
  importTemplate: () =>
    get<{ filename: string; content: string }>(
      "/admin/customers/import-template",
    ),
  importFile: (file: File, commit = false) => {
    const form = new FormData();
    form.append("file", file);
    return postForm<{
      mode: "preview" | "committed";
      total_rows: number;
      valid_count: number;
      created_count: number;
      rejected_count: number;
      rows: Array<{ name: string; phone: string; email?: string | null }>;
      errors: Array<{ row: number | null; reason: string }>;
    }>(`/admin/customers/import?commit=${commit ? "true" : "false"}`, form);
  },
  get: (id: string) => get<ApiCustomer>(`/customers/${id}`),
  findIdentityByPhone: (phone: string, channel = "whatsapp") =>
    get<ApiCustomerIdentity | null>(
      `/customers/identity/by-phone?phone=${encodeURIComponent(phone)}&channel=${encodeURIComponent(channel)}`,
    ),
  createWhatsAppLead: (data: {
    phone: string;
    name?: string;
    source?: string;
  }) => post<ApiCustomerIdentity>("/customers/identity/whatsapp-lead", data),
  update: (id: string, data: { name?: string; phone?: string }) =>
    request<ApiCustomer>(
      "PUT",
      `/customers/${id}`,
      data,
      customerAccessHeaders(id),
    ),
  addAddress: (
    id: string,
    data: {
      label?: string;
      street: string;
      number?: string;
      complement?: string;
      neighborhood?: string;
      city: string;
      state?: string;
      zip_code?: string;
      is_default?: boolean;
    },
  ) =>
    request<ApiAddress>(
      "POST",
      `/customers/${id}/addresses`,
      data,
      customerAccessHeaders(id),
    ),
  deleteAddress: (customerId: string, addressId: string) =>
    request<void>(
      "DELETE",
      `/customers/${customerId}/addresses/${addressId}`,
      undefined,
      customerAccessHeaders(customerId),
    ),
  listAddresses: (id: string) =>
    request<ApiAddress[]>(
      "GET",
      `/customers/${id}/addresses`,
      undefined,
      customerAccessHeaders(id),
    ),
  getOrders: (id: string) =>
    request<ApiCustomerOrder[]>(
      "GET",
      `/customers/${id}/orders`,
      undefined,
      customerAccessHeaders(id),
    ),
  getEvents: (id: string, event_type?: string) =>
    get<ApiCustomerEvent[]>(
      `/customers/${id}/events${event_type ? `?event_type=${event_type}` : ""}`,
    ),
  getSummary: (id: string) =>
    get<ApiCustomerSummary>(`/customers/${id}/summary`),
  getContactRisk: (id: string, channel = "whatsapp") =>
    get<ApiCustomerContactRisk>(
      `/customers/${id}/contact-risk?channel=${encodeURIComponent(channel)}`,
    ),
  getContactRiskEvents: (id: string, channel = "whatsapp") =>
    get<ApiCustomerContactRiskEvent[]>(
      `/customers/${id}/contact-risk/events?channel=${encodeURIComponent(channel)}`,
    ),
  overrideContactRisk: (
    id: string,
    data: ApiCustomerContactRiskOverridePayload,
    channel = "whatsapp",
  ) =>
    post<ApiCustomerContactRisk>(
      `/customers/${id}/contact-risk/override?channel=${encodeURIComponent(channel)}`,
      data,
    ),
  analyzeProfile: (id: string) =>
    post<{
      profile: ApiCustomerAIProfile;
      suggestions: ApiCustomerAISuggestion[];
    }>(`/customers/${id}/analyze`, {}),
  getAIProfile: (id: string) =>
    get<ApiCustomerAIProfile | null>(`/customers/${id}/profile`),
  listCommercialMemory: (id: string) =>
    get<ApiCustomerCommercialMemory[]>(
      `/crm/customers/${id}/commercial-memory`,
    ),
  saveCommercialMemory: (
    id: string,
    data: Pick<
      ApiCustomerCommercialMemory,
      "memory_key" | "memory_type" | "value" | "source" | "confidence"
    > & { active?: boolean },
  ) =>
    post<ApiCustomerCommercialMemory>(
      `/crm/customers/${id}/commercial-memory`,
      data,
    ),
  deactivateCommercialMemory: (customerId: string, memoryId: string) =>
    request<void>(
      "DELETE",
      `/crm/customers/${customerId}/commercial-memory/${memoryId}`,
    ),
  getAISuggestions: (id: string, status = "pending") =>
    get<ApiCustomerAISuggestion[]>(
      `/customers/${id}/suggestions?status=${encodeURIComponent(status)}`,
    ),
  acceptSuggestion: (suggestionId: string) =>
    post<ApiCustomerAISuggestion>(`/suggestions/${suggestionId}/accept`, {}),
  rejectSuggestion: (suggestionId: string) =>
    post<ApiCustomerAISuggestion>(`/suggestions/${suggestionId}/reject`, {}),
};

export interface ApiWhatsAppGatewayProviderStatus {
  provider: string;
  package_name: string;
  installed: boolean;
  installed_version: string | null;
  runtime_status: string;
  production_auto_update_enabled: boolean;
  update_requires_confirmation: boolean;
}

export interface ApiWhatsAppGatewaySchedulerSettings {
  id: string;
  tenant_id: string;
  company_id: string;
  auto_health_check_enabled: boolean;
  morning_check_time: string;
  evening_check_time: string;
  auto_update_check_enabled: boolean;
  auto_update_staging_enabled: boolean;
  auto_update_production_enabled: boolean;
  notify_admin_enabled: boolean;
}

export interface ApiWhatsAppGatewayLog {
  id: string;
  tenant_id: string;
  company_id: string;
  instance_id: string | null;
  action: string;
  status: string;
  message: string;
  metadata: Record<string, unknown>;
  created_at: string | null;
}

export interface ApiWhatsAppGatewayInstance {
  id: string;
  tenant_id: string;
  company_id: string;
  name: string;
  phone_number: string | null;
  provider: string;
  status: string;
  qr_code: string | null;
  connected_at: string | null;
  disconnected_at: string | null;
  last_seen_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

export interface ApiWhatsAppGatewayOverview {
  total_instances: number;
  connected_instances: number;
  disconnected_instances: number;
  qr_required_instances: number;
  failed_instances: number;
  provider: ApiWhatsAppGatewayProviderStatus;
  scheduler: ApiWhatsAppGatewaySchedulerSettings;
  recent_logs: ApiWhatsAppGatewayLog[];
}

export interface ApiWhatsAppGatewayUpdateStatus {
  package_name: string;
  installed: boolean;
  installed_version: string | null;
  available_version: string | null;
  update_type: string | null;
  risk_level: string | null;
  check_id: string | null;
  last_checked_at: string | null;
  confirmation_required: boolean;
  confirmation_available: boolean;
  production_auto_update_enabled: boolean;
  message: string;
}

export interface ApiWhatsAppGatewayUpdateConfirm {
  ok: boolean;
  check_id: string;
  target_version: string;
  status: string;
  message: string;
}

export interface ApiWhatsAppGatewayRuntimeCommand {
  ok: boolean;
  message: string;
  instance: ApiWhatsAppGatewayInstance;
  runtime: Record<string, unknown>;
  qr_code: string | null;
  qr_code_data_url: string | null;
  pairing_code: string | null;
}

export interface ApiWhatsAppGatewayDeleteResponse {
  ok: boolean;
  message: string;
  instance_id: string;
  runtime: Record<string, unknown>;
}

export type ApiGestorAIProvider = "internal" | "openai" | "claude";

export interface ApiAIModel {
  id: string;
  name: string;
}

export interface ApiAIModels {
  provider: "openai" | "claude";
  models: ApiAIModel[];
  source: "provider" | "empty";
}

export interface ApiGestorDashboard {
  tenant_id?: string;
  generated_at?: string | null;
  channels_total?: number;
  channels_enabled?: number;
  messages_total?: number;
  messages_received_today?: number;
  messages_processing?: number;
  messages_failed?: number;
  operations_total?: number;
  operations_pending_confirmation?: number;
  operations_ready_to_execute?: number;
  operations_executed_today?: number;
  operations_failed?: number;
  outbox_pending?: number;
  outbox_processing?: number;
  outbox_sent_today?: number;
  outbox_failed?: number;
  outbox_dead?: number;
  [key: string]: unknown;
}

export interface ApiGestorAISettings {
  id: string;
  tenant_id: string;
  enabled: boolean;
  provider: ApiGestorAIProvider;
  model: string;
  temperature: number;
  max_tokens: number;
  system_instructions: string;
  operational_rules: string;
  monthly_token_limit: number;
  monthly_cost_limit: number;
  writes_enabled: boolean;
  updated_at: string;
}

export interface ApiGestorAIProviderStatus {
  provider: ApiGestorAIProvider;
  configured: boolean;
  enabled: boolean;
  model: string;
  openai_configured: boolean;
  claude_configured: boolean;
  openai_key_preview?: string | null;
  claude_key_preview?: string | null;
  credential_source?: string;
  credential_provider?: string | null;
  credential_preview?: string | null;
  centralized?: boolean;
}

export interface ApiCentralAICredential {
  provider: "openai" | "claude" | null;
  configured: boolean;
  key_preview: string | null;
  source: "central" | "environment" | "legacy" | "none";
  centralized: boolean;
}

export interface ApiGestorWhatsAppChannel {
  id: string;
  tenant_id: string;
  enabled: boolean;
  phone_number_id: string;
  business_account_id: string;
  display_phone_number?: string | null;
  app_secret_ref: string;
  access_token_ref?: string | null;
  integration_connection_id?: string | null;
  whatsapp_gateway_instance_id?: string | null;
  status: string;
  last_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiGestorWhatsAppGatewayInstance {
  id: string;
  tenant_id: string;
  name: string;
  phone_number: string | null;
  provider: string;
  status: string;
  last_seen_at: string | null;
}

export interface ApiGestorTool {
  name: string;
  description: string;
  module: string;
  permission: "view" | "create" | "edit" | "delete" | string;
  mutates_data: boolean;
  risk_level: string;
  requires_confirmation: boolean;
  reauth_required: boolean;
  evidence_required: string[];
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  available: boolean;
  unavailable_reason?: string | null;
}

export interface ApiGestorContact {
  id: string;
  admin_user_id: string;
  phone_normalized: string;
  display_name: string;
  role: string;
  active: boolean;
  requires_reauth: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiGestorOperation {
  id: string;
  channel: string;
  phone: string;
  tool_name: string;
  risk_level: string;
  status: string;
  arguments: Record<string, unknown>;
  preview: Record<string, unknown>;
  idempotency_key: string;
  confirmation_expires_at?: string | null;
  executed_at?: string | null;
  error?: string | null;
  result?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface ApiGestorOutbox {
  id: string;
  operation_id: string;
  recipient_phone: string;
  message_type: "text" | "template";
  body?: string | null;
  template_name?: string | null;
  template_language?: string | null;
  template_variables: string[];
  idempotency_key: string;
  status: string;
  attempts: number;
  max_attempts: number;
  provider_message_id?: string | null;
  error?: string | null;
  next_attempt_at?: string | null;
  locked_at?: string | null;
  sent_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiGestorAutomation {
  id: string;
  name: string;
  description?: string | null;
  trigger_key: string;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
  dry_run: boolean;
  max_runs_per_hour: number;
  daily_cost_limit: number;
  daily_quantity_limit: number;
  max_actions_per_event: number;
  service_window_start: string;
  service_window_end: string;
  service_weekdays: number[];
  opt_out_required: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiGestorAutomationProcess {
  claimed: number;
  processed: number;
  previews: number;
  awaiting_confirmation: number;
  skipped: number;
  failed: number;
  idempotent_replays: number;
  runs: Array<Record<string, unknown>>;
  confirmation_tokens: Record<string, string>;
}

export const gestorApi = {
  dashboard: () => get<ApiGestorDashboard>("/gestor/dashboard"),
  getAISettings: () => get<ApiGestorAISettings>("/gestor/ai/settings"),
  updateAISettings: (
    data: Partial<Omit<ApiGestorAISettings, "id" | "tenant_id" | "updated_at">>,
  ) => put<ApiGestorAISettings>("/gestor/ai/settings", data),
  getAIStatus: () => get<ApiGestorAIProviderStatus>("/gestor/ai/status"),
  getAIModels: (provider: "openai" | "claude") =>
    get<ApiAIModels>(`/gestor/ai/models?provider=${provider}`),
  getChannel: () =>
    get<ApiGestorWhatsAppChannel | null>("/gestor/whatsapp/channel"),
  listGatewayInstances: () =>
    get<ApiGestorWhatsAppGatewayInstance[]>(
      "/gestor/whatsapp/gateway-instances",
    ),
  updateChannel: (data: {
    enabled?: boolean;
    phone_number_id?: string;
    business_account_id?: string;
    display_phone_number?: string;
    verify_token?: string;
    app_secret_ref?: string;
    access_token_ref?: string;
    integration_connection_id?: string | null;
    whatsapp_gateway_instance_id?: string | null;
  }) => put<ApiGestorWhatsAppChannel>("/gestor/whatsapp/channel", data),
  listTools: () => get<ApiGestorTool[]>("/gestor/tools"),
  listContacts: () => get<ApiGestorContact[]>("/gestor/contacts"),
  createContact: (data: {
    admin_user_id: string;
    phone: string;
    display_name: string;
    role: string;
    active?: boolean;
    requires_reauth?: boolean;
  }) => post<ApiGestorContact>("/gestor/contacts", data),
  updateContact: (
    id: string,
    data: Partial<
      Pick<
        ApiGestorContact,
        | "phone_normalized"
        | "display_name"
        | "role"
        | "active"
        | "requires_reauth"
      >
    > & { phone?: string },
  ) =>
    patch<ApiGestorContact>(`/gestor/contacts/${encodeURIComponent(id)}`, data),
  listOperations: (limit = 100) =>
    get<ApiGestorOperation[]>(`/gestor/operations?limit=${limit}`),
  listOutbox: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiGestorOutbox[]>(
      `/gestor/whatsapp/outbox${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  processOutbox: (limit = 20) =>
    post<{
      processed: number;
      sent: number;
      failed: number;
      deferred: number;
      dead: number;
    }>(`/gestor/whatsapp/outbox/process?limit=${limit}`, {}),
  retryOutbox: (id: string) =>
    post<{ outbox: ApiGestorOutbox }>(
      `/gestor/whatsapp/outbox/${encodeURIComponent(id)}/retry`,
      {},
    ),
  listAutomations: (limit = 100) =>
    get<ApiGestorAutomation[]>(`/gestor/automations?limit=${limit}`),
  createAutomation: (data: {
    name: string;
    description?: string;
    trigger_key: string;
    conditions?: Array<Record<string, unknown>>;
    actions: Array<Record<string, unknown>>;
    enabled?: boolean;
    dry_run?: boolean;
    max_runs_per_hour?: number;
    daily_cost_limit?: number;
    daily_quantity_limit?: number;
    max_actions_per_event?: number;
    service_window_start?: string;
    service_window_end?: string;
    service_weekdays?: number[];
    opt_out_required?: boolean;
  }) => post<ApiGestorAutomation>("/gestor/automations", data),
  updateAutomation: (id: string, data: Partial<ApiGestorAutomation>) =>
    patch<ApiGestorAutomation>(
      `/gestor/automations/${encodeURIComponent(id)}`,
      data,
    ),
  deleteAutomation: (id: string) =>
    del<ApiGestorAutomation>(`/gestor/automations/${encodeURIComponent(id)}`),
  processAutomationEvents: (limit = 25) =>
    post<ApiGestorAutomationProcess>(
      `/gestor/automations/events/process?limit=${limit}`,
      {},
    ),
};

export const centralAIApi = {
  get: () => get<ApiCentralAICredential>("/ai/credentials/central"),
  update: (data: { provider: "openai" | "claude"; api_key: string }) =>
    put<ApiCentralAICredential>("/ai/credentials/central", data),
  listModels: (provider?: "openai" | "claude") =>
    get<{
      provider: "openai" | "claude";
      models: Array<{
        id: string;
        name: string;
        provider: "openai" | "claude";
        owned_by?: string | null;
        created_at?: string | null;
      }>;
      credential_source: "central";
    }>(
      `/ai/credentials/central/models${provider ? `?provider=${encodeURIComponent(provider)}` : ""}`,
    ),
};

export const whatsappGatewayApi = {
  overview: () => get<ApiWhatsAppGatewayOverview>("/whatsapp-gateway/overview"),
  providerStatus: () =>
    get<ApiWhatsAppGatewayProviderStatus>("/whatsapp-gateway/provider/status"),
  updateStatus: () =>
    get<ApiWhatsAppGatewayUpdateStatus>("/whatsapp-gateway/updates/status"),
  checkUpdate: () =>
    post<ApiWhatsAppGatewayUpdateStatus>("/whatsapp-gateway/updates/check", {}),
  confirmUpdate: (data: {
    check_id: string;
    target_version: string;
    confirm: boolean;
  }) =>
    post<ApiWhatsAppGatewayUpdateConfirm>(
      "/whatsapp-gateway/updates/confirm",
      data,
    ),
  schedulerSettings: () =>
    get<ApiWhatsAppGatewaySchedulerSettings>(
      "/whatsapp-gateway/scheduler/settings",
    ),
  listInstances: () =>
    get<ApiWhatsAppGatewayInstance[]>("/whatsapp-gateway/instances"),
  createInstance: (data: {
    name: string;
    phone_number?: string | null;
    provider?: "baileys";
    tenant_id?: string;
    company_id?: string;
    metadata?: Record<string, unknown>;
  }) => post<ApiWhatsAppGatewayInstance>("/whatsapp-gateway/instances", data),
  getInstance: (id: string) =>
    get<ApiWhatsAppGatewayInstance>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}`,
    ),
  connectInstance: (id: string) =>
    post<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/connect`,
      {},
    ),
  getQrCode: (id: string) =>
    get<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/qrcode`,
    ),
  getPairingCode: (id: string, data: { phone_number: string }) =>
    post<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/pairing-code`,
      data,
    ),
  getInstanceStatus: (id: string) =>
    get<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/status`,
    ),
  disconnectInstance: (id: string) =>
    post<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/disconnect`,
      {},
    ),
  deleteInstance: (id: string) =>
    del<ApiWhatsAppGatewayDeleteResponse>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}`,
    ),
  restartInstance: (id: string) =>
    post<ApiWhatsAppGatewayRuntimeCommand>(
      `/whatsapp-gateway/instances/${encodeURIComponent(id)}/restart`,
      {},
    ),
  listLogs: (params?: { instance_id?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.instance_id) qs.set("instance_id", params.instance_id);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiWhatsAppGatewayLog[]>(
      `/whatsapp-gateway/logs${qs.toString() ? `?${qs}` : ""}`,
    );
  },
};

export const agenteWhatsAppApi = {
  dashboard: () =>
    get<ApiAgenteWhatsAppDashboard>("/agente-whatsapp/dashboard"),
  operationalMetrics: () =>
    get<ApiAgenteWhatsAppOperationalMetrics>(
      "/agente-whatsapp/operational-metrics",
    ),
  audioMetrics: (days = 7) =>
    get<ApiAgenteWhatsAppAudioMetrics>(
      `/agente-whatsapp/audio/metrics?days=${days}`,
    ),
  audioProductionReadiness: () =>
    get<ApiAgenteWhatsAppProductionReadiness>(
      "/agente-whatsapp/audio/production-readiness",
    ),
  cleanupAudioRetention: (
    params: { dry_run?: boolean; limit?: number } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.dry_run !== undefined) qs.set("dry_run", String(params.dry_run));
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    return post<ApiAgenteWhatsAppAudioRetentionCleanup>(
      `/agente-whatsapp/audio/retention/cleanup${qs.toString() ? `?${qs}` : ""}`,
      {},
    );
  },
  observability: () =>
    get<ApiAgenteWhatsAppObservability>("/agente-whatsapp/observability"),
  listAutomationTemplates: () =>
    get<ApiAgenteWhatsAppAutomationTemplate[]>(
      "/agente-whatsapp/automations/templates",
    ),
  runAutomation: (data: {
    key: string;
    limit?: number;
    dry_run?: boolean;
    message_template?: string | null;
  }) =>
    post<ApiAgenteWhatsAppAutomationRun>(
      "/agente-whatsapp/automations/run",
      data,
    ),
  runDueAutomations: (limitPerAutomation = 30) =>
    post<{
      success: boolean;
      message: string;
      data: { processed: number; queued: number; enqueued: number };
    }>(
      `/agente-whatsapp/automations/run-due?limit_per_automation=${limitPerAutomation}`,
      {},
    ),
  listCampaignTemplates: () =>
    get<ApiAgenteWhatsAppCampaignTemplate[]>(
      "/agente-whatsapp/campaigns/templates",
    ),
  listCampaigns: (limit = 50) =>
    get<ApiAgenteWhatsAppCampaign[]>(
      `/agente-whatsapp/campaigns?limit=${limit}`,
    ),
  createCampaign: (data: {
    name: string;
    message_template: string;
    audience_type: string;
    phones?: string[];
    campaign_type?: string;
    scheduled_at?: string | null;
  }) => post<ApiAgenteWhatsAppCampaign>("/agente-whatsapp/campaigns", data),
  dispatchCampaign: (id: string, force = false) =>
    post<ApiAgenteWhatsAppCampaignDispatch>(
      `/agente-whatsapp/campaigns/${encodeURIComponent(id)}/dispatch?force=${force}`,
      {},
    ),
  processScheduledCampaigns: (limit = 10) =>
    post<{
      success: boolean;
      message: string;
      data: { processed: number; queued: number; enqueued: number };
    }>(`/agente-whatsapp/campaigns/process-scheduled?limit=${limit}`, {}),
  listStoryTemplates: () =>
    get<ApiAgenteWhatsAppStoryTemplate[]>("/agente-whatsapp/stories/templates"),
  listStories: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppStory[]>(
      `/agente-whatsapp/stories${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  createStory: (data: {
    title: string;
    media_type: "image" | "video";
    media_url: string;
    caption?: string | null;
    cta_text?: string | null;
    cta_url?: string | null;
    campaign_id?: string | null;
    scheduled_at?: string | null;
  }) => post<ApiAgenteWhatsAppStory>("/agente-whatsapp/stories", data),
  updateStory: (id: string, data: Partial<ApiAgenteWhatsAppStory>) =>
    patch<ApiAgenteWhatsAppStory>(
      `/agente-whatsapp/stories/${encodeURIComponent(id)}`,
      data,
    ),
  publishStory: (id: string, force = false) =>
    post<ApiAgenteWhatsAppStoryPublish>(
      `/agente-whatsapp/stories/${encodeURIComponent(id)}/publish?force=${force}`,
      {},
    ),
  processScheduledStories: (limit = 10) =>
    post<{
      success: boolean;
      message: string;
      data: { processed: number; published: number };
    }>(`/agente-whatsapp/stories/process-scheduled?limit=${limit}`, {}),
  listTools: () => get<ApiAgenteWhatsAppTool[]>("/agente-whatsapp/tools"),
  executeTool: (data: {
    tool_name: string;
    arguments?: Record<string, unknown>;
    session_id?: string | null;
    customer_id?: string | null;
  }) => post<ApiAgenteWhatsAppToolCall>("/agente-whatsapp/tools/execute", data),
  getAISettings: () =>
    get<ApiAgenteWhatsAppAISettings>("/agente-whatsapp/ai/settings"),
  updateAISettings: (data: Partial<ApiAgenteWhatsAppAISettings>) =>
    put<ApiAgenteWhatsAppAISettings>("/agente-whatsapp/ai/settings", data),
  aiProviderStatus: () =>
    get<ApiAgenteWhatsAppAIProviderStatus>(
      "/agente-whatsapp/ai/settings/status",
    ),
  aiModels: (provider: "openai" | "claude") =>
    get<ApiAIModels>(
      `/agente-whatsapp/ai/settings/models?provider=${provider}`,
    ),
  updateAIKeys: (data: {
    openai_api_key?: string;
    anthropic_api_key?: string;
  }) =>
    put<ApiAgenteWhatsAppAIProviderStatus>(
      "/agente-whatsapp/ai/settings/keys",
      data,
    ),
  testAISettings: (message?: string) =>
    post<ApiAgenteWhatsAppAITest>("/agente-whatsapp/ai/settings/test", {
      message,
    }),
  getAudioSettings: () =>
    get<ApiAgenteWhatsAppAudioSettings>("/agente-whatsapp/audio/settings"),
  updateAudioSettings: (data: Partial<ApiAgenteWhatsAppAudioSettings>) =>
    put<ApiAgenteWhatsAppAudioSettings>(
      "/agente-whatsapp/audio/settings",
      data,
    ),
  getAudioRolloutSettings: () =>
    get<ApiAgenteWhatsAppRolloutSettings>("/agente-whatsapp/audio/rollout"),
  updateAudioRolloutSettings: (
    data: Partial<ApiAgenteWhatsAppRolloutSettings>,
  ) =>
    put<ApiAgenteWhatsAppRolloutSettings>(
      "/agente-whatsapp/audio/rollout",
      data,
    ),
  aiRespond: (
    sessionId: string,
    data: {
      message: string;
      auto_queue?: boolean;
      record_inbound?: boolean;
      source_message_id?: string | null;
    },
  ) =>
    post<ApiAgenteWhatsAppAIRespond>(
      `/agente-whatsapp/sessions/${sessionId}/ai/respond`,
      data,
    ),
  aiGuardrails: (sessionId: string) =>
    get<ApiAgenteWhatsAppAIGuardrails>(
      `/agente-whatsapp/sessions/${sessionId}/ai/guardrails`,
    ),
  getCampaignContext: (sessionId: string) =>
    get<ApiAgenteWhatsAppCampaignContext>(
      `/agente-whatsapp/sessions/${sessionId}/campaign-context`,
    ),
  resolveMessageCampaignContext: (messageId: string) =>
    post<ApiAgenteWhatsAppCampaignContext>(
      `/agente-whatsapp/messages/${encodeURIComponent(messageId)}/resolve-campaign-context`,
      {},
    ),
  outboxSummary: () =>
    get<ApiAgenteWhatsAppOutboxSummary>("/agente-whatsapp/outbox/summary"),
  outboxMetrics: () =>
    get<ApiAgenteWhatsAppOutboxMetrics>("/agente-whatsapp/outbox/metrics"),
  outboxAlerts: () =>
    get<ApiAgenteWhatsAppOutboxAlerts>("/agente-whatsapp/outbox/alerts"),
  listInternalAlerts: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppInternalAlert[]>(
      `/agente-whatsapp/outbox/internal-alerts${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  acknowledgeInternalAlert: (id: string) =>
    post<ApiAgenteWhatsAppInternalAlert>(
      `/agente-whatsapp/outbox/internal-alerts/${encodeURIComponent(id)}/ack`,
      {},
    ),
  getChannelSettings: () =>
    get<ApiAgenteWhatsAppChannelSettings>("/agente-whatsapp/channel/settings"),
  updateChannelSettings: (data: {
    active_provider?: "official" | "baileys";
    whatsapp_gateway_instance_id?: string | null;
  }) =>
    put<ApiAgenteWhatsAppChannelSettings>(
      "/agente-whatsapp/channel/settings",
      data,
    ),
  listOutboxProviders: () =>
    get<ApiAgenteWhatsAppProviderState[]>("/agente-whatsapp/outbox/providers"),
  pauseOutboxProvider: (
    provider: string,
    data: { reason?: string; minutes?: number },
  ) =>
    post<ApiAgenteWhatsAppProviderState>(
      `/agente-whatsapp/outbox/providers/${encodeURIComponent(provider)}/pause`,
      data,
    ),
  resumeOutboxProvider: (provider: string) =>
    post<ApiAgenteWhatsAppProviderState>(
      `/agente-whatsapp/outbox/providers/${encodeURIComponent(provider)}/resume`,
      {},
    ),
  listOutbox: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppOutbox[]>(
      `/agente-whatsapp/outbox${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  enqueueOutbox: (limit = 100) =>
    post<{ enqueued: number; skipped: number }>(
      `/agente-whatsapp/outbox/enqueue?limit=${limit}`,
      {},
    ),
  processOutbox: (limit = 20) =>
    post<ApiAgenteWhatsAppOutboxProcess>("/agente-whatsapp/outbox/process", {
      limit,
    }),
  processingSummary: () =>
    get<ApiAgenteWhatsAppProcessingSummary>(
      "/agente-whatsapp/processing/summary",
    ),
  listProcessingJobs: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppProcessingJob[]>(
      `/agente-whatsapp/processing/jobs${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  enqueueProcessingJobs: (limit = 100) =>
    post<ApiAgenteWhatsAppProcessingEnqueue>(
      `/agente-whatsapp/processing/enqueue?limit=${limit}`,
      {},
    ),
  processAudioTranscriptions: (limit = 10) =>
    post<ApiAgenteWhatsAppAudioProcess>(
      `/agente-whatsapp/processing/audio-transcriptions/process?limit=${limit}`,
      {},
    ),
  processAgentResponses: (limit = 10) =>
    post<ApiAgenteWhatsAppAgentResponseProcess>(
      `/agente-whatsapp/processing/agent-responses/process?limit=${limit}`,
      {},
    ),
  processTTSGenerations: (limit = 10) =>
    post<ApiAgenteWhatsAppTTSProcess>(
      `/agente-whatsapp/processing/tts-generations/process?limit=${limit}`,
      {},
    ),
  retryMessageTTS: (messageId: string) =>
    post<ApiAgenteWhatsAppTTSState>(
      `/agente-whatsapp/messages/${encodeURIComponent(messageId)}/retry-tts`,
      {},
    ),
  retryMessageTranscription: (messageId: string) =>
    post<ApiAgenteWhatsAppAudioState>(
      `/agente-whatsapp/messages/${encodeURIComponent(messageId)}/retry-transcription`,
      {},
    ),
  retryOutbox: (id: string) =>
    post<ApiAgenteWhatsAppOutbox>(`/agente-whatsapp/outbox/${id}/retry`, {}),
  listSessions: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppSession[]>(
      `/agente-whatsapp/sessions${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  listConversations: (params?: {
    status?: string;
    search?: string;
    assigned_admin_id?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    if (params?.assigned_admin_id)
      qs.set("assigned_admin_id", params.assigned_admin_id);
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.limit) qs.set("limit", String(params.limit));
    return get<ApiAgenteWhatsAppConversation[]>(
      `/agente-whatsapp/conversations${qs.toString() ? `?${qs}` : ""}`,
    );
  },
  createSession: (data: {
    phone: string;
    customer_id?: string | null;
    provider?: string;
    provider_contact_id?: string | null;
    origin?: ApiAgenteWhatsAppSession["origin"];
    ai_enabled?: boolean;
    metadata?: Record<string, unknown>;
  }) => post<ApiAgenteWhatsAppSession>("/agente-whatsapp/sessions", data),
  getSession: (sessionId: string) =>
    get<ApiAgenteWhatsAppSessionDetail>(
      `/agente-whatsapp/sessions/${sessionId}`,
    ),
  assumeSession: (sessionId: string) =>
    agenteWhatsAppApi.updateSession(sessionId, {
      status: "human",
      ai_enabled: false,
      automation_blocked: true,
    }),
  returnSessionToAI: (sessionId: string) =>
    agenteWhatsAppApi.updateSession(sessionId, {
      status: "open",
      ai_enabled: true,
      automation_blocked: false,
    }),
  sendHumanMessage: async (
    sessionId: string,
    data: {
      body: string;
      raw_payload?: Record<string, unknown>;
    },
  ): Promise<ApiAgenteWhatsAppMessage> => {
    // Recheck persisted control: another screen may have returned this session to AI.
    const detail = await agenteWhatsAppApi.getSession(sessionId);
    requireWhatsAppHumanAttendance(detail.session);
    return agenteWhatsAppApi.addMessage(sessionId, {
      ...data,
      direction: "outbound",
      sender_type: "human",
      message_type: "text",
      provider_status: "queued",
    });
  },
  updateSession: (
    sessionId: string,
    data: Partial<
      Pick<
        ApiAgenteWhatsAppSession,
        | "status"
        | "current_intent"
        | "assigned_admin_id"
        | "ai_enabled"
        | "automation_blocked"
      >
    > & { metadata?: Record<string, unknown> },
  ) =>
    patch<ApiAgenteWhatsAppSession>(
      `/agente-whatsapp/sessions/${sessionId}`,
      data,
    ),
  listMessages: (sessionId: string, limit = 100) =>
    get<ApiAgenteWhatsAppMessage[]>(
      `/agente-whatsapp/sessions/${sessionId}/messages?limit=${limit}`,
    ),
  addMessage: (
    sessionId: string,
    data: {
      direction: ApiAgenteWhatsAppMessage["direction"];
      sender_type: ApiAgenteWhatsAppMessage["sender_type"];
      message_type?: string;
      body?: string | null;
      media_url?: string | null;
      media_storage_key?: string | null;
      media_mime_type?: string | null;
      media_duration_ms?: number | null;
      media_size_bytes?: number | null;
      provider_message_id?: string | null;
      provider?: string | null;
      quoted_provider_message_id?: string | null;
      response_to_message_id?: string | null;
      campaign_id?: string | null;
      campaign_delivery_id?: string | null;
      provider_status?: string | null;
      raw_payload?: Record<string, unknown>;
    },
  ) =>
    post<ApiAgenteWhatsAppMessage>(
      `/agente-whatsapp/sessions/${sessionId}/messages`,
      data,
    ),
};

export const crmApi = {
  analyzeAllCustomers: () => post<ApiCRMAnalysisJob>("/crm/analyze-all", {}),
  getAnalysisStatus: (limit = 100) =>
    get<ApiCRMAnalysisStatus>(`/crm/analysis/status?limit=${limit}`),
  listTags: (status = "active", search?: string) =>
    get<ApiCustomerTag[]>(
      `/crm/tags?status=${encodeURIComponent(status)}${search ? `&search=${encodeURIComponent(search)}` : ""}`,
    ),
  createTag: (data: {
    name: string;
    description?: string | null;
    color?: string;
    source?: string;
  }) => post<ApiCustomerTag>("/crm/tags", data),
  updateTag: (
    id: string,
    data: {
      name?: string;
      description?: string | null;
      color?: string;
      status?: string;
    },
  ) => request<ApiCustomerTag>("PATCH", `/crm/tags/${id}`, data),
  inactiveTag: (id: string) => del<void>(`/crm/tags/${id}`),
  listCustomerTags: (customerId: string) =>
    get<ApiCustomerTag[]>(`/crm/customers/${customerId}/tags`),
  assignCustomerTag: (customerId: string, tagId: string) =>
    post<ApiCustomerTag>(`/crm/customers/${customerId}/tags/${tagId}`, {}),
  removeCustomerTag: (customerId: string, tagId: string) =>
    del<void>(`/crm/customers/${customerId}/tags/${tagId}`),
  listSegments: (status = "active") =>
    get<ApiCustomerSegment[]>(
      `/crm/segments?status=${encodeURIComponent(status)}`,
    ),
  createSegment: (data: {
    name: string;
    description?: string | null;
    rules?: ApiCustomerSegmentRule[];
    source?: string;
  }) => post<ApiCustomerSegment>("/crm/segments", data),
  updateSegment: (
    id: string,
    data: {
      name?: string;
      description?: string | null;
      rules?: ApiCustomerSegmentRule[];
      status?: string;
    },
  ) => request<ApiCustomerSegment>("PATCH", `/crm/segments/${id}`, data),
  inactiveSegment: (id: string) => del<void>(`/crm/segments/${id}`),
  previewSegment: (id: string, limit = 50) =>
    post<ApiSegmentPreview>(`/crm/segments/${id}/preview?limit=${limit}`, {}),
  listGroups: () => get<ApiCustomerGroup[]>("/crm/groups"),
  listCustomerGroups: (customerId: string) =>
    get<ApiCustomerGroup[]>(`/crm/customers/${customerId}/groups`),
  assignCustomerGroup: (customerId: string, groupId: string) =>
    post<void>(`/crm/groups/${groupId}/members/${customerId}`, {}),
  removeCustomerGroup: (customerId: string, groupId: string) =>
    del<void>(`/crm/groups/${groupId}/members/${customerId}`),
};

// ─── Customer Events ──────────────────────────────────────────────────────────

export const customerEventsApi = {
  register: (data: {
    customer_id?: string | null;
    session_id?: string | null;
    event_type: string;
    event_name?: string;
    product_id?: string | null;
    order_id?: string | null;
    campaign_id?: string | null;
    coupon_id?: string | null;
    metadata_json?: string | null;
    source?: string | null;
    utm_source?: string | null;
    utm_medium?: string | null;
    utm_campaign?: string | null;
    device_type?: string | null;
    browser?: string | null;
    page_url?: string | null;
    referrer_url?: string | null;
  }) =>
    request<{ id: string }>(
      "POST",
      "/customer-events",
      data,
      data.customer_id ? customerAccessHeaders(data.customer_id) : undefined,
    ),
  identify: (session_id: string, customer_id: string) =>
    request<{ updated_events: number }>(
      "POST",
      "/customer-events/identify",
      { session_id, customer_id },
      customerAccessHeaders(customer_id),
    ),
};

// ─── Campaigns ───────────────────────────────────────────────────────────────

export const campaignsApi = {
  list: (publishedOnly = false) =>
    get<ApiCampaign[]>(
      `/campaigns${publishedOnly ? "?published_only=true" : ""}`,
    ),

  getBySlug: (slug: string) => get<ApiCampaign>(`/campaigns/slug/${slug}`),

  get: (id: string) => get<ApiCampaign>(`/campaigns/${id}`),

  create: (data: Omit<ApiCampaign, "id" | "created_at" | "updated_at">) =>
    post<ApiCampaign>("/campaigns", data),

  update: (id: string, data: Partial<ApiCampaign>) =>
    put<ApiCampaign>(`/campaigns/${id}`, data),

  remove: (id: string) => del<void>(`/campaigns/${id}`),

  listProducts: (campaignId: string) =>
    get<ApiCampaignProduct[]>(`/campaigns/${campaignId}/products`),

  addProduct: (
    campaignId: string,
    data: Omit<ApiCampaignProduct, "id" | "campaign_id" | "created_at">,
  ) => post<ApiCampaignProduct>(`/campaigns/${campaignId}/products`, data),

  removeProduct: (cpId: string) => del<void>(`/campaigns/products/${cpId}`),

  listKits: (activeOnly = false) =>
    get<ApiPromotionalKit[]>(
      `/campaigns/kits/all${activeOnly ? "?active_only=true" : ""}`,
    ),

  getKitBySlug: (slug: string) =>
    get<ApiPromotionalKit>(`/campaigns/kits/slug/${encodeURIComponent(slug)}`),

  getKitById: (id: string) =>
    get<ApiPromotionalKit>(`/campaigns/kits/id/${encodeURIComponent(id)}`),

  createKit: (
    data: Omit<
      ApiPromotionalKit,
      "id" | "created_at" | "updated_at" | "items"
    > & { items?: ApiKitItem[] },
  ) => post<ApiPromotionalKit>("/campaigns/kits", data),

  updateKit: (id: string, data: Partial<ApiPromotionalKit>) =>
    put<ApiPromotionalKit>(`/campaigns/kits/${id}`, data),

  removeKit: (id: string) => del<void>(`/campaigns/kits/${id}`),

  addKitItem: (kitId: string, product_id: string, quantity: number) =>
    post<ApiKitItem>(`/campaigns/kits/${kitId}/items`, {
      product_id,
      quantity,
    }),

  removeKitItem: (itemId: string) =>
    del<void>(`/campaigns/kits/items/${itemId}`),
};

export const strategicCampaignsApi = {
  list: () => get<ApiStrategicCampaign[]>("/strategic-campaigns"),
  listAvailable: (entryChannel: StrategicEntryChannel) =>
    get<ApiAvailableStrategicCampaign[]>(
      `/strategic-campaigns/available?entry_channel=${encodeURIComponent(entryChannel)}`,
    ),
  listAvailableOffers: (
    campaignId: string,
    entryChannel: StrategicEntryChannel,
  ) =>
    get<ApiStrategicOffer[]>(
      `/strategic-campaigns/${encodeURIComponent(campaignId)}/available-offers?entry_channel=${encodeURIComponent(entryChannel)}`,
    ),
  getOfferConfiguration: (offerId: string, campaignVersion?: number) => {
    const query =
      campaignVersion == null
        ? ""
        : `?campaign_version=${encodeURIComponent(String(campaignVersion))}`;
    return get<ApiStrategicOfferConfiguration>(
      `/strategic-campaigns/offers/${encodeURIComponent(offerId)}/configuration${query}`,
    );
  },
  publicOfferConfiguration: (offerId: string, campaignVersion?: number) => {
    const query =
      campaignVersion == null
        ? ""
        : `?campaign_version=${encodeURIComponent(String(campaignVersion))}`;
    return get<ApiStrategicOfferConfiguration>(
      `/strategic-campaigns/public/offers/${encodeURIComponent(offerId)}/configuration${query}`,
    );
  },
  get: (id: string) => get<ApiStrategicCampaign>(`/strategic-campaigns/${id}`),
  create: (
    data: Pick<
      ApiStrategicCampaign,
      | "name"
      | "commercial_name"
      | "slug"
      | "description"
      | "starts_at"
      | "ends_at"
    > & {
      commercial_config?: StrategicCommercialConfig;
      marketing_config?: StrategicMarketingConfig;
    },
  ) => post<ApiStrategicCampaign>("/strategic-campaigns", data),
  duplicate: (
    campaignId: string,
    data: { name?: string; slug?: string } = {},
  ) =>
    post<ApiStrategicCampaign>(
      `/strategic-campaigns/${campaignId}/duplicate`,
      data,
    ),
  update: (
    id: string,
    data: Partial<
      Pick<
        ApiStrategicCampaign,
        | "name"
        | "commercial_name"
        | "slug"
        | "description"
        | "starts_at"
        | "ends_at"
        | "status"
        | "visual_config"
        | "commercial_config"
        | "marketing_config"
      >
    >,
  ) => put<ApiStrategicCampaign>(`/strategic-campaigns/${id}`, data),
  addOffer: (
    campaignId: string,
    data: Omit<StrategicOfferInput, "campaign_id">,
  ) =>
    post<ApiStrategicOffer>(`/strategic-campaigns/${campaignId}/offers`, data),
  updateOffer: (
    offerId: string,
    data: Partial<
      Omit<StrategicOfferInput, "campaign_id"> &
        Pick<ApiStrategicOffer, "active">
    >,
  ) => put<ApiStrategicOffer>(`/strategic-campaigns/offers/${offerId}`, data),
  duplicateOffer: (
    offerId: string,
    data: { code?: string; title?: string } = {},
  ) =>
    post<ApiStrategicOffer>(
      `/strategic-campaigns/offers/${offerId}/duplicate`,
      data,
    ),
  reorderOffers: (campaignId: string, offerIds: string[]) =>
    put<ApiStrategicOffer[]>(
      `/strategic-campaigns/${campaignId}/offers/reorder`,
      { offer_ids: offerIds },
    ),
  archiveOffer: (offerId: string) =>
    post<ApiStrategicOffer>(
      `/strategic-campaigns/offers/${offerId}/archive`,
      {},
    ),
  publish: (campaignId: string) =>
    post<{
      id: string;
      campaign_id: string;
      version: number;
      snapshot: Record<string, unknown>;
      published_at: string;
    }>(`/strategic-campaigns/${campaignId}/publish`, {}),
  listCapacitySlots: (campaignId: string) =>
    get<ApiStrategicCapacitySlot[]>(
      `/strategic-campaigns/${campaignId}/capacity-slots`,
    ),
  createCapacitySlot: (campaignId: string, data: StrategicCapacitySlotCreate) =>
    post<ApiStrategicCapacitySlot>(
      `/strategic-campaigns/${campaignId}/capacity-slots`,
      data,
    ),
  updateCapacitySlot: (slotId: string, data: StrategicCapacitySlotUpdate) =>
    put<ApiStrategicCapacitySlot>(
      `/strategic-campaigns/capacity-slots/${slotId}`,
      data,
    ),
  listReservations: (campaignId: string, status?: StrategicReservationStatus) =>
    get<ApiStrategicReservation[]>(
      `/strategic-campaigns/${campaignId}/reservations${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  createReservation: (campaignId: string, data: StrategicReservationCreate) =>
    post<ApiStrategicReservation>(
      `/strategic-campaigns/${campaignId}/reservations`,
      data,
    ),
  confirmReservation: (reservationId: string) =>
    post<ApiStrategicReservation>(
      `/strategic-campaigns/reservations/${reservationId}/confirm`,
      {},
    ),
  releaseReservation: (
    reservationId: string,
    data: { reason: string; cancelled?: boolean },
  ) =>
    post<ApiStrategicReservation>(
      `/strategic-campaigns/reservations/${reservationId}/release`,
      { ...data, cancelled: data.cancelled ?? false },
    ),
  expireReservations: (campaignId: string) =>
    post<StrategicReservationExpirationResult>(
      `/strategic-campaigns/${campaignId}/reservations/expire`,
      {},
    ),
  publicBySlug: (slug: string) =>
    get<ApiStrategicCampaign>(
      `/strategic-campaigns/public/${encodeURIComponent(slug)}`,
    ),
  publicAvailability: (campaignId: string, offerId?: string) =>
    get<ApiStrategicCampaignAvailability>(
      `/strategic-campaigns/public/${encodeURIComponent(campaignId)}/availability${offerId ? `?offer_id=${encodeURIComponent(offerId)}` : ""}`,
    ),
  createPublicReservation: (campaignId: string, data: StrategicReservationCreate) =>
    post<ApiStrategicReservation>(
      `/strategic-campaigns/public/${encodeURIComponent(campaignId)}/reservations`,
      data,
    ),
  metrics: (id: string, dateFrom?: string, dateTo?: string) => {
    const qs = new URLSearchParams();
    if (dateFrom) qs.set("date_from", dateFrom);
    if (dateTo) qs.set("date_to", dateTo);
    return get<StrategicCampaignMetrics>(
      `/strategic-campaigns/${id}/metrics?${qs.toString()}`,
    );
  },
};

export interface CampaignCreative {
  id: string;
  campaign_id: string;
  name: string | null;
  media_url: string;
  creative_type: "image" | "video" | string;
  created_at: string;
}

export interface AdsPixel {
  id: string;
  platform: string;
  pixel_id: string;
  enabled: boolean;
  events_tracked: string;
  conversion_access_token_configured?: boolean;
  base_code?: string | null;
  created_at: string;
}

export interface CampaignPixelConfig {
  platform: string;
  pixel_id: string;
  events: string[];
}

export const paidTrafficApi = {
  dashboard: () => get<PaidTrafficDashboard>("/paid-traffic/dashboard"),
  realtime: (windowMinutes = 15) =>
    get<PaidTrafficRealtime>(
      `/paid-traffic/realtime?window_minutes=${windowMinutes}`,
    ),
  campaigns: () => get<TrafficCampaign[]>("/paid-traffic/campaigns"),
  createCampaign: (data: Partial<TrafficCampaign>) =>
    post<TrafficCampaign>("/paid-traffic/campaigns", data),
  updateCampaign: (id: string, data: Partial<TrafficCampaign>) =>
    put<TrafficCampaign>(`/paid-traffic/campaigns/${id}`, data),
  removeCampaign: (id: string) => del<void>(`/paid-traffic/campaigns/${id}`),
  links: (campaignId?: string) =>
    get<CampaignLink[]>(
      `/paid-traffic/links${campaignId ? `?campaign_id=${campaignId}` : ""}`,
    ),
  createLink: (data: Partial<CampaignLink> & { campaign_id: string }) =>
    post<CampaignLink>("/paid-traffic/links", data),
  integrations: () => get<AdIntegration[]>("/paid-traffic/integrations"),
  saveIntegration: (data: {
    platform: string;
    access_token?: string;
    refresh_token?: string;
    account_name?: string;
  }) => post<AdIntegration>("/paid-traffic/integrations", data),
  disconnectIntegration: (platform: string) =>
    post<AdIntegration>(
      `/paid-traffic/integrations/${platform}/disconnect`,
      {},
    ),
  syncIntegration: (platform: string) =>
    post<{ status: string; message: string }>(
      `/paid-traffic/integrations/${platform}/sync`,
      {},
    ),
  settings: () => get<CampaignSettings>("/paid-traffic/settings"),
  updateSettings: (data: Partial<CampaignSettings>) =>
    put<CampaignSettings>("/paid-traffic/settings", data),
  creatives: (campaignId: string) =>
    get<CampaignCreative[]>(`/paid-traffic/campaigns/${campaignId}/creatives`),
  addCreative: (
    campaignId: string,
    data: { media_url: string; creative_type: string; name?: string },
  ) =>
    post<CampaignCreative>(
      `/paid-traffic/campaigns/${campaignId}/creatives`,
      data,
    ),
  deleteCreative: (campaignId: string, creativeId: string) =>
    del<void>(`/paid-traffic/campaigns/${campaignId}/creatives/${creativeId}`),
  pixels: () => get<AdsPixel[]>("/ads/pixels"),
  storePixelConfig: () =>
    get<CampaignPixelConfig[]>("/paid-traffic/pixels/store-config"),
  createPixel: (data: {
    platform: string;
    pixel_id: string;
    events_tracked?: string;
    conversion_access_token?: string;
    base_code?: string;
  }) => post<AdsPixel>("/ads/pixels", data),
  updatePixel: (
    id: string,
    data: {
      enabled?: boolean;
      pixel_id?: string;
      events_tracked?: string;
      conversion_access_token?: string;
      base_code?: string;
    },
  ) => patch<AdsPixel>(`/ads/pixels/${id}`, data),
  deletePixel: (id: string) => del<void>(`/ads/pixels/${id}`),
  campaignPixelConfig: (campaignId: string) =>
    get<CampaignPixelConfig | null>(
      `/paid-traffic/campaigns/${campaignId}/pixel-config`,
    ),
};

export const trackingApi = {
  event: (data: Record<string, unknown>) =>
    post<{ id: string }>("/tracking/event", data),
};

export const marketingTrackApi = {
  track: (data: {
    fingerprint: string;
    session_id?: string | null;
    event_type: string;
    page?: string;
    product_id?: string;
    metadata?: Record<string, unknown>;
    utm_source?: string | null;
    utm_medium?: string | null;
    utm_campaign?: string | null;
    utm_content?: string | null;
    utm_term?: string | null;
    referrer?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    location_accuracy_m?: number | null;
  }) => post<{ ok: boolean }>("/marketing/track", data),
};

export const marketingVisitorsApi = {
  list: (
    params:
      | MarketingVisitorsPeriod
      | { period?: MarketingVisitorsPeriod; date?: string } = "today",
  ) => {
    const qs = new URLSearchParams();
    if (typeof params === "string") {
      qs.set("period", params);
    } else {
      if (params.period) qs.set("period", params.period);
      if (params.date) qs.set("date", params.date);
    }
    return get<MarketingVisitorData>(`/marketing/visitors?${qs.toString()}`);
  },
};

// ─── Admin ────────────────────────────────────────────────────────────────────

export const adminApi = {
  dashboard: () => get<ApiDashboard>("/admin/dashboard"),

  getPaymentGateway: () =>
    get<ApiPaymentGatewayConfig>("/admin/payment-gateway"),

  updatePaymentGateway: (data: ApiPaymentGatewayConfigUpdate) =>
    put<ApiPaymentGatewayConfig>("/admin/payment-gateway", data),

  getPaymentGateways: () =>
    get<{
      routing: {
        pix_provider: string;
        credit_card_provider: string;
      };
      providers: Record<string, unknown>;
      config: ApiPaymentGatewayConfig;
    }>("/admin/payment-gateways"),

  updatePaymentGatewayRouting: (
    data: Pick<
      ApiPaymentGatewayConfigUpdate,
      "pix_provider" | "credit_card_provider"
    >,
  ) => put<ApiPaymentGatewayConfig>("/admin/payment-gateways/routing", data),

  updatePaymentGatewayProvider: (
    provider: "mercado_pago" | "asaas" | string,
    data: Record<string, unknown>,
  ) =>
    put<ApiPaymentGatewayConfig>(`/admin/payment-gateways/${provider}`, data),

  testPaymentGatewayProvider: (provider: "mercado_pago" | "asaas" | string) =>
    post<{ provider: string; status: string; message: string }>(
      `/admin/payment-gateways/${provider}/test`,
      {},
    ),

  paymentGatewaysHealth: () =>
    get<Record<string, unknown>>("/admin/payment-gateways/health"),
};

// ─── Upload ───────────────────────────────────────────────────────────────────

export const uploadApi = {
  uploadAsset: async (
    file: File,
    visibility: "public" | "private" = "public",
  ): Promise<{ url: string; asset_id?: string | null }> => {
    const form = new FormData();
    form.append("file", file);
    form.append("visibility", visibility);
    const uploadBases = Array.from(
      new Set(
        [
          BASE.endsWith("/api")
            ? BASE
            : import.meta.env.PROD
              ? `${BASE}/api`
              : BASE,
          BASE,
          ...API_BASES,
        ].filter((base) => base || import.meta.env.PROD),
      ),
    );

    let res: Response | null = null;
    let lastError: Error | null = null;
    for (const base of uploadBases) {
      try {
        res = await fetch(`${base}/admin/upload`, {
          method: "POST",
          headers: { ...authHeaders() },
          body: form,
        });
        if (res.ok || ![404, 405].includes(res.status)) break;
        lastError = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error("Falha de rede.");
      }
    }

    if (!res) throw lastError ?? new Error("Falha ao enviar arquivo.");
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const json = await res.json();
        const detail = json?.error?.message ?? json?.detail;
        if (typeof detail === "string") message = detail;
      } catch {
        /* ignore parse errors */
      }
      throw new Error(message);
    }
    const json = await res.json();
    const data = "data" in json ? json.data : json;
    return {
      url: data.url as string,
      asset_id: typeof data.asset_id === "string" ? data.asset_id : null,
    };
  },
  upload: async (file: File): Promise<string> =>
    (await uploadApi.uploadAsset(file, "public")).url,
};

// ─── Site Config (CMS persistence) ───────────────────────────────────────────

export const siteConfigApi = {
  getAdmin: () => get<Record<string, unknown>>("/admin/site-config"),
  get: () => get<Record<string, unknown>>("/site-config"),
  save: (content: unknown): Promise<unknown> =>
    put("/admin/site-config", content),
};

export type ApiBIPeriod =
  | "today"
  | "7d"
  | "30d"
  | "90d"
  | "month"
  | "previous_month";

export interface ApiBIKpi {
  key: string;
  label: string;
  value: number;
  unit: "number" | "currency" | "percent" | string;
  helper?: string | null;
}

export interface ApiBITimePoint {
  label: string;
  date?: string | null;
  revenue: number;
  gross_revenue?: number;
  app_deductions?: number;
  orders: number;
  average_ticket: number;
}

export interface ApiBIProduct {
  product_id?: string | null;
  name: string;
  category?: string | null;
  total_orders: number;
  quantity_sold: number;
  total_revenue: number;
  share_pct: number;
  is_top_20_percent: boolean;
}

export interface ApiBICustomerSegment {
  key: string;
  name: string;
  description: string;
  total_customers: number;
}

export interface ApiBITopCustomer {
  customer_id: string;
  name: string;
  total_orders: number;
  total_spent: number;
  avg_ticket: number;
  last_order_at?: string | null;
}

export interface ApiBIFunnelStep {
  key: string;
  label: string;
  value: number;
  conversion_pct: number;
}

export interface ApiBINeighborhood {
  neighborhood: string;
  city?: string | null;
  visitors: number;
  sessions: number;
  pageviews: number;
  visitor_orders: number;
  orders: number;
  revenue: number;
  conversion_pct: number;
}

export interface ApiBIInsight {
  id: string;
  insight_type: string;
  title: string;
  description: string;
  impact_level: "low" | "medium" | "high" | "critical";
  recommendation: string;
  actionable: boolean;
  status: "active" | "resolved" | "ignored" | "postponed" | string;
  persisted: boolean;
}

export interface ApiBIRecommendation {
  id: string;
  insight_id: string;
  title: string;
  priority: "low" | "medium" | "high" | "critical";
  action: string;
  reason: string;
  expected_impact: string;
  target_module: string;
  persisted: boolean;
}

export interface ApiBIDashboard {
  period: string;
  date_from: string;
  date_to: string;
  generated_at: string;
  kpis: ApiBIKpi[];
  sales: ApiBITimePoint[];
  products: ApiBIProduct[];
  customer_segments: ApiBICustomerSegment[];
  top_customers: ApiBITopCustomer[];
  funnel: ApiBIFunnelStep[];
  neighborhoods: ApiBINeighborhood[];
  insights: ApiBIInsight[];
  recommendations: ApiBIRecommendation[];
}

export interface ApiBIRunAnalysis {
  status: string;
  message: string;
  insights: ApiBIInsight[];
  recommendations: ApiBIRecommendation[];
}

export type ApiBIMobileStatusKey =
  | "aguardando_pagamento"
  | "pedido_confirmado"
  | "em_preparacao"
  | "pronto_para_entrega"
  | "em_entrega"
  | "entregue"
  | "cancelado";

export interface ApiBIMobile {
  date: string;
  visitorsToday: number;
  visitorsOnline: number;
  customersOnline: number;
  forecastRevenue: number;
  confirmedRevenue: number;
  ordersToday: number;
  confirmedOrders: number;
  ordersByStatus: Record<ApiBIMobileStatusKey, number>;
  whatsapp?: ApiAgenteWhatsAppOperationalMetrics;
  generatedAt?: string;
}

function biQuery(params?: {
  period?: ApiBIPeriod;
  date_from?: string;
  date_to?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.period) qs.set("period", params.period);
  if (params?.date_from) qs.set("date_from", params.date_from);
  if (params?.date_to) qs.set("date_to", params.date_to);
  const query = qs.toString();
  return query ? `?${query}` : "";
}

export type ApiBIMobilePeriod = "today" | "7d" | "30d" | "90d" | "month";
export type ApiBIMobileMonthly = "6m" | "12m" | "year" | "previous_year";
export interface ApiBIMobileFilters {
  date: string;
  period: ApiBIMobilePeriod;
  compare: "previous_month" | "previous_period" | "none";
  partial: boolean;
  monthly: ApiBIMobileMonthly;
  view?: "orders" | "attendance" | "evolution" | "general" | "all";
  grouping?: "day" | "week";
}
export interface ApiBIMobileTotals {
  orders: number;
  valid_orders: number;
  pizzas: number;
  revenue: number;
  average_ticket: number;
  cancelled_orders: number;
  cancelled_value: number;
  completed_orders: number;
  active_orders: number;
  gross_sales: number;
  app_deductions: number;
  net_revenue: number;
  discounts: number;
  forecast_revenue: number;
  daily_revenue: number;
  daily_orders: number;
  best_day: string | null;
  status_counts: Record<string, number>;
}
export interface ApiBIMobileAnalytics {
  period: {
    date_from: string;
    date_to: string;
    previous_date_from: string | null;
    previous_date_to: string | null;
    partial: boolean;
    timezone: string;
    day_basis: string;
    cutoff?: string;
    comparison_rule?: string;
    granularity?: string;
  };
  totals: ApiBIMobileTotals;
  previous_totals: ApiBIMobileTotals | null;
  comparison: Record<string, { difference: number; percent: number | null }>;
  sales: Array<{
    label: string;
    date: string;
    previous_date?: string;
    revenue: number;
    gross_sales?: number;
    app_deductions?: number;
    orders: number;
    pizzas: number;
    previous_revenue?: number;
    previous_gross_sales?: number;
    previous_app_deductions?: number;
    previous_orders?: number;
    previous_pizzas?: number;
    [key: string]: unknown;
  }>;
  monthly: Array<{
    month: string;
    revenue: number;
    gross_sales?: number;
    app_deductions?: number;
    orders: number;
    pizzas: number;
    average_ticket: number;
    growth_percent: number | null;
    partial?: boolean;
  }>;
  attendance: {
    unique_visitors: number;
    accesses: number;
    visitors_online: number;
    customers_online: number;
    whatsapp:
      | (Omit<
          ApiAgenteWhatsAppOperationalMetrics,
          "chatbots_online" | "human_attendants_online"
        > & {
          chatbots_online: number | null;
          human_attendants_online: number | null;
        })
      | null;
    chatbot: number | null;
    human_operators: number | null;
    availability_note: string;
    total_attendances?: number | null;
    avg_attendance_seconds?: number | null;
    ai_status?: string | null;
    chatbot_conversations?: Record<string, number>;
  };
  payments: Array<{
    method: string;
    orders: number;
    revenue: number;
    gross_sales?: number;
    app_deductions?: number;
  }>;
  channels: Array<{
    channel: string;
    orders: number;
    revenue: number;
    gross_sales?: number;
    app_deductions?: number;
  }>;
  history: { first_order_at: string | null; status: string };
  generated_at: string;
  definitions: string[];
}
export interface ApiBIMobileAnalysis {
  summary: string;
  engine: "calculated" | "ai_assisted";
  ai_note?: string;
  facts: string[];
  trends: string[];
  attention: string[];
  recommendations: string[];
  generated_at: string;
}
function biMobileQuery(filters: ApiBIMobileFilters) {
  return new URLSearchParams(
    Object.entries(filters).map(([key, value]) => [key, String(value)]),
  ).toString();
}

export const biApi = {
  kdsAnalytics: (period = "30d", dateFrom?: string, dateTo?: string) => {
    const query = new URLSearchParams({ period });
    if (dateFrom) query.set("date_from", dateFrom);
    if (dateTo) query.set("date_to", dateTo);
    return get<KdsAnalytics>(`/bi/kds-analytics?${query.toString()}`);
  },
  mobileAnalytics: (filters: ApiBIMobileFilters) =>
    get<ApiBIMobileAnalytics>(`/bi/mobile/analytics?${biMobileQuery(filters)}`),
  mobileAnalyze: (filters: ApiBIMobileFilters) =>
    post<ApiBIMobileAnalysis>("/bi/mobile/analyze", filters),
  dashboard: (params?: {
    period?: ApiBIPeriod;
    date_from?: string;
    date_to?: string;
  }) => get<ApiBIDashboard>(`/bi/dashboard${biQuery(params)}`),
  mobile: (date: string) =>
    get<ApiBIMobile>(`/bi/mobile?date=${encodeURIComponent(date)}`),
  runAnalysis: (params?: {
    period?: ApiBIPeriod;
    date_from?: string;
    date_to?: string;
  }) => post<ApiBIRunAnalysis>(`/bi/run-analysis${biQuery(params)}`, {}),
  updateInsightStatus: (
    insightId: string,
    status: "resolved" | "ignored" | "postponed" | "active",
  ) => patch<ApiBIInsight>(`/bi/insights/${insightId}/status`, { status }),
};

// ─── Delivery / Logistics ─────────────────────────────────────────────────────

export type ApiMarketingIntelligencePeriod = ApiBIPeriod;

export interface ApiMarketingIntelligenceKpi {
  key: string;
  label: string;
  value: number;
  unit: "number" | "currency" | "percent" | string;
  helper?: string | null;
}

export interface ApiMarketingIntelligenceCampaign {
  id: string;
  name: string;
  source_type: string;
  platform?: string | null;
  status?: string | null;
  spend: number;
  revenue: number;
  orders: number;
  visitors: number;
  clicks: number;
  leads: number;
  roas: number;
  roi: number;
  cpa: number;
  cpl: number;
}

export interface ApiMarketingIntelligenceChannel {
  channel: string;
  label: string;
  spend: number;
  revenue: number;
  orders: number;
  visitors: number;
  clicks: number;
  leads: number;
  roas: number;
  conversion_rate: number;
}

export interface ApiMarketingIntelligenceFunnelStep {
  key: string;
  label: string;
  value: number;
  conversion_pct: number;
  previous_conversion_pct: number;
}

export interface ApiMarketingIntelligenceProduct {
  product_id?: string | null;
  name: string;
  category?: string | null;
  views: number;
  carts: number;
  orders: number;
  quantity_sold: number;
  revenue: number;
  average_ticket: number;
  conversion_rate: number;
}

export interface ApiMarketingIntelligencePromotion {
  id: string;
  name: string;
  promotion_type: string;
  code?: string | null;
  uses: number;
  orders: number;
  revenue: number;
  discount: number;
  average_ticket: number;
}

export interface ApiMarketingIntelligenceDashboard {
  period: string;
  date_from: string;
  date_to: string;
  generated_at: string;
  kpis: ApiMarketingIntelligenceKpi[];
  campaigns: ApiMarketingIntelligenceCampaign[];
  channels: ApiMarketingIntelligenceChannel[];
  funnel: ApiMarketingIntelligenceFunnelStep[];
  products: ApiMarketingIntelligenceProduct[];
  promotions: ApiMarketingIntelligencePromotion[];
}

export interface ApiMarketingIntelligenceCampaignsResponse {
  campaigns: ApiMarketingIntelligenceCampaign[];
}

export interface ApiMarketingIntelligenceChannelsResponse {
  channels: ApiMarketingIntelligenceChannel[];
}

export interface ApiMarketingIntelligenceFunnelResponse {
  funnel: ApiMarketingIntelligenceFunnelStep[];
}

export interface ApiMarketingIntelligenceProductsResponse {
  products: ApiMarketingIntelligenceProduct[];
}

export interface ApiMarketingIntelligencePromotionsResponse {
  promotions: ApiMarketingIntelligencePromotion[];
}

export type ApiMarketingGoalMetricKey =
  | "revenue"
  | "paid_orders"
  | "leads"
  | "conversions"
  | "roas"
  | "roi"
  | "cac"
  | "cpa"
  | "cpl"
  | "average_ticket";

export type ApiMarketingGoalStatus =
  | "active"
  | "paused"
  | "completed"
  | "cancelled";
export type ApiMarketingPriority = "low" | "medium" | "high";
export type ApiMarketingComparisonDirection = "increase" | "decrease";
export type ApiMarketingTimelineImpact = "low" | "medium" | "high";
export type ApiMarketingAttachmentType = "url" | "image" | "document" | "other";

export interface ApiMarketingGoalProgress {
  current_value: number;
  baseline_value?: number | null;
  target_value: number;
  progress_pct: number;
  remaining_value?: number | null;
  reached: boolean;
  metric_label: string;
  unit: "number" | "currency" | "percent" | string;
  calculated_at: string;
}

export interface ApiMarketingGoal {
  id: string;
  title: string;
  description?: string | null;
  metric_key: ApiMarketingGoalMetricKey;
  target_value: number;
  baseline_value?: number | null;
  comparison_direction: ApiMarketingComparisonDirection;
  period_start: string;
  period_end: string;
  status: ApiMarketingGoalStatus;
  priority: ApiMarketingPriority;
  campaign_id?: string | null;
  traffic_campaign_id?: string | null;
  coupon_id?: string | null;
  promotion_id?: string | null;
  product_id?: string | null;
  channel?: string | null;
  notes?: string | null;
  metadata: Record<string, unknown>;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
  progress: ApiMarketingGoalProgress;
}

export type ApiMarketingGoalInput = {
  title: string;
  description?: string | null;
  metric_key: ApiMarketingGoalMetricKey;
  target_value: number;
  baseline_value?: number | null;
  comparison_direction: ApiMarketingComparisonDirection;
  period_start: string;
  period_end: string;
  status?: ApiMarketingGoalStatus;
  priority?: ApiMarketingPriority;
  campaign_id?: string | null;
  traffic_campaign_id?: string | null;
  coupon_id?: string | null;
  promotion_id?: string | null;
  product_id?: string | null;
  channel?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
};

export interface ApiMarketingTimelineEvent {
  id: string;
  title: string;
  description?: string | null;
  event_type: string;
  event_date: string;
  impact_level: ApiMarketingTimelineImpact;
  category?: string | null;
  tags: string[];
  attachment_url?: string | null;
  attachment_type?: ApiMarketingAttachmentType | null;
  goal_id?: string | null;
  campaign_id?: string | null;
  traffic_campaign_id?: string | null;
  coupon_id?: string | null;
  promotion_id?: string | null;
  product_id?: string | null;
  metadata: Record<string, unknown>;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

export type ApiMarketingTimelineEventInput = {
  title: string;
  description?: string | null;
  event_type: string;
  event_date: string;
  impact_level?: ApiMarketingTimelineImpact;
  category?: string | null;
  tags?: string[];
  attachment_url?: string | null;
  attachment_type?: ApiMarketingAttachmentType | null;
  goal_id?: string | null;
  campaign_id?: string | null;
  traffic_campaign_id?: string | null;
  coupon_id?: string | null;
  promotion_id?: string | null;
  product_id?: string | null;
  metadata?: Record<string, unknown>;
};

export interface ApiMarketingGoalsResponse {
  goals: ApiMarketingGoal[];
}

export interface ApiMarketingTimelineResponse {
  timeline: ApiMarketingTimelineEvent[];
}

export interface ApiMarketingPlanningResponse {
  goals: ApiMarketingGoal[];
  timeline: ApiMarketingTimelineEvent[];
}

export type ApiMarketingIntelligenceParams = {
  period?: ApiMarketingIntelligencePeriod;
  date_from?: string;
  date_to?: string;
  limit?: number;
};

function marketingIntelligenceQuery(params?: ApiMarketingIntelligenceParams) {
  const qs = new URLSearchParams();
  if (params?.period) qs.set("period", params.period);
  if (params?.date_from) qs.set("date_from", params.date_from);
  if (params?.date_to) qs.set("date_to", params.date_to);
  if (params?.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  return query ? `?${query}` : "";
}

export const marketingIntelligenceApi = {
  dashboard: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligenceDashboard>(
      `/marketing-intelligence/dashboard${marketingIntelligenceQuery(params)}`,
    ),
  campaigns: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligenceCampaignsResponse>(
      `/marketing-intelligence/campaigns${marketingIntelligenceQuery(params)}`,
    ),
  channels: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligenceChannelsResponse>(
      `/marketing-intelligence/channels${marketingIntelligenceQuery(params)}`,
    ),
  funnel: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligenceFunnelResponse>(
      `/marketing-intelligence/funnel${marketingIntelligenceQuery(params)}`,
    ),
  products: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligenceProductsResponse>(
      `/marketing-intelligence/products${marketingIntelligenceQuery(params)}`,
    ),
  promotions: (params?: ApiMarketingIntelligenceParams) =>
    get<ApiMarketingIntelligencePromotionsResponse>(
      `/marketing-intelligence/promotions${marketingIntelligenceQuery(params)}`,
    ),
  planning: (params?: {
    status?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.limit) qs.set("limit", String(params.limit));
    const query = qs.toString();
    return get<ApiMarketingPlanningResponse>(
      `/marketing-intelligence/planning${query ? `?${query}` : ""}`,
    );
  },
  goals: (params?: { status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit) qs.set("limit", String(params.limit));
    const query = qs.toString();
    return get<ApiMarketingGoalsResponse>(
      `/marketing-intelligence/goals${query ? `?${query}` : ""}`,
    );
  },
  createGoal: (data: ApiMarketingGoalInput) =>
    post<ApiMarketingGoal>("/marketing-intelligence/goals", data),
  updateGoal: (id: string, data: Partial<ApiMarketingGoalInput>) =>
    put<ApiMarketingGoal>(`/marketing-intelligence/goals/${id}`, data),
  updateGoalStatus: (id: string, status: ApiMarketingGoalStatus) =>
    patch<ApiMarketingGoal>(`/marketing-intelligence/goals/${id}/status`, {
      status,
    }),
  deleteGoal: (id: string) => del<void>(`/marketing-intelligence/goals/${id}`),
  timeline: (params?: {
    date_from?: string;
    date_to?: string;
    event_type?: string;
    category?: string;
    impact_level?: string;
    search?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.date_from) qs.set("date_from", params.date_from);
    if (params?.date_to) qs.set("date_to", params.date_to);
    if (params?.event_type) qs.set("event_type", params.event_type);
    if (params?.category) qs.set("category", params.category);
    if (params?.impact_level) qs.set("impact_level", params.impact_level);
    if (params?.search) qs.set("search", params.search);
    if (params?.limit) qs.set("limit", String(params.limit));
    const query = qs.toString();
    return get<ApiMarketingTimelineResponse>(
      `/marketing-intelligence/timeline${query ? `?${query}` : ""}`,
    );
  },
  createTimelineEvent: (data: ApiMarketingTimelineEventInput) =>
    post<ApiMarketingTimelineEvent>("/marketing-intelligence/timeline", data),
  updateTimelineEvent: (
    id: string,
    data: Partial<ApiMarketingTimelineEventInput>,
  ) =>
    put<ApiMarketingTimelineEvent>(
      `/marketing-intelligence/timeline/${id}`,
      data,
    ),
  deleteTimelineEvent: (id: string) =>
    del<void>(`/marketing-intelligence/timeline/${id}`),
};

export interface DeliveryPerson {
  id: string;
  name: string;
  phone: string;
  vehicle_type: "motorcycle" | "bicycle" | "car" | "walking";
  status: "available" | "busy" | "offline";
  active: boolean;
  email?: string;
  cpf?: string;
  cnh?: string;
  pix_key?: string;
  daily_allowance_amount?: number | null;
  total_deliveries: number;
  average_rating: number;
  location_lat?: number;
  location_lng?: number;
  location_updated_at?: string;
  created_at: string;
  deleted_at?: string | null;
}

export interface OrderAddress {
  id: string;
  order_code?: string | null;
  delivery_name?: string;
  delivery_phone?: string;
  delivery_street?: string;
  delivery_city?: string;
  delivery_complement?: string;
  status?: string;
  payment_status?: string;
  subtotal?: number;
  shipping_fee?: number;
  total?: number;
  notes?: string;
  created_at?: string;
  paid_at?: string;
  pay_on_delivery?: boolean;
  delivery_payment_method?: "cash" | "card" | string | null;
  cash_needs_change?: boolean | null;
  cash_change_for?: number | null;
  payment?: {
    method?: string;
    status?: string;
    pay_on_delivery?: boolean;
    delivery_payment_method?: "cash" | "card" | string | null;
    cash_needs_change?: boolean | null;
    cash_change_for?: number | null;
  };
}

export interface DeliveryRecord {
  id: string;
  order_id: string;
  delivery_person_id?: string;
  status: string;
  assigned_at?: string;
  picked_up_at?: string;
  delivered_at?: string;
  estimated_minutes: number;
  confirmation_code?: string;
  confirmed_by_code_at?: string;
  rating?: number;
  rating_comment?: string;
  notes?: string;
  problem_report?: string | null;
  problem_reported_at?: string | null;
  problem_resolved_at?: string | null;
  admin_resolution_note?: string | null;
  created_at: string;
  updated_at: string;
  order?: OrderAddress;
}

export interface DriverDashboard {
  person: DeliveryPerson;
  queue: DeliveryRecord[];
  active_delivery?: DeliveryRecord | null;
  pending_earnings: number;
  paid_earnings: number;
  cancelled_earnings: number;
  total_deliveries: number;
}

export interface PersonOnDuty {
  person: DeliveryPerson;
  active_deliveries: DeliveryRecord[];
}

export interface LogisticsOverview {
  persons_on_duty: PersonOnDuty[];
  total_active: number;
}

export interface LogisticsSettings {
  id: string;
  auto_assign: boolean;
  max_concurrent_deliveries: number;
  default_estimated_minutes: number;
  confirmation_code_enabled: boolean;
  rate_per_delivery: number;
  daily_allowance_amount: number;
  updated_at?: string;
}

// ── Phase 3 types ─────────────────────────────────────────────────────────────

export interface DeliveryEarning {
  id: string;
  delivery_id: string;
  delivery_person_id: string;
  person_name?: string;
  person_phone?: string;
  amount: number;
  earning_type: "delivery" | "daily_allowance" | string;
  status: "pending" | "paid" | "cancelled";
  period_date?: string;
  paid_at?: string;
  paid_by?: string;
  notes?: string;
  created_at?: string;
}

export interface DriverAnalytics {
  person_id: string;
  person_name: string;
  person_phone: string;
  vehicle_type: string;
  total_deliveries: number;
  avg_duration_minutes: number | null;
  avg_rating: number | null;
  completion_rate: number;
  pending_earnings: number;
  paid_earnings: number;
}

export interface DeliveryAlert {
  alert_type?: "delay" | "problem";
  id: string;
  order_id: string;
  order_code?: string | null;
  delivery_person_id: string | null;
  person_name: string | null;
  person_phone: string | null;
  status: string;
  assigned_at: string | null;
  estimated_minutes: number;
  overdue_minutes: number;
  delivery_street?: string | null;
  delivery_name?: string | null;
  delivery_phone?: string | null;
  problem_report?: string | null;
  problem_reported_at?: string | null;
  problem_resolved_at?: string | null;
  admin_resolution_note?: string | null;
}

function driverAuthHeaders(): HeadersInit {
  const token = localStorage.getItem("driver_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function driverRequest<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...driverAuthHeaders() },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  if (!res.ok || json?.success === false) {
    const message =
      json?.error?.message || json?.detail || "Erro na operação do entregador.";
    throw new Error(message);
  }
  return ("data" in json ? json.data : json) as T;
}

export const deliveryApi = {
  // Admin — delivery persons
  listPersons: (
    options:
      | boolean
      | { availableOnly?: boolean; includeInactive?: boolean } = false,
  ) => {
    const availableOnly =
      typeof options === "boolean" ? options : !!options.availableOnly;
    const includeInactive =
      typeof options === "boolean" ? false : !!options.includeInactive;
    const qs = new URLSearchParams();
    if (availableOnly) qs.set("available_only", "true");
    if (includeInactive) qs.set("include_inactive", "true");
    const q = qs.toString();
    return get<DeliveryPerson[]>(`/delivery/persons${q ? `?${q}` : ""}`);
  },
  createPerson: (body: Record<string, unknown>) =>
    post<DeliveryPerson>("/delivery/persons", body),
  updatePerson: (id: string, body: Record<string, unknown>) =>
    put<DeliveryPerson>(`/delivery/persons/${id}`, body),
  setPersonStatus: (id: string, status: "available" | "offline") =>
    put<DeliveryPerson>(`/delivery/persons/${id}/status`, { status }),
  setPersonAccess: (id: string, active: boolean) =>
    put<DeliveryPerson>(`/delivery/persons/${id}/access`, { active }),
  deactivatePerson: (id: string) => del<void>(`/delivery/persons/${id}`),

  // Admin — deliveries
  assign: (
    order_id: string,
    delivery_person_id: string,
    estimated_minutes = 40,
  ) =>
    post<DeliveryRecord>("/delivery/assign", {
      order_id,
      delivery_person_id,
      estimated_minutes,
    }),
  listActive: () => get<DeliveryRecord[]>("/delivery/active"),
  adminComplete: (deliveryId: string, reason: string) =>
    post<DeliveryRecord>(
      `/delivery/${encodeURIComponent(deliveryId)}/admin-complete`,
      { reason },
    ),
  updateStatus: (
    deliveryId: string,
    status:
      | "picked_up"
      | "on_the_way"
      | "delivered"
      | "completed"
      | "failed"
      | "cancelled",
  ) =>
    put<DeliveryRecord>(`/delivery/${encodeURIComponent(deliveryId)}/status`, {
      status,
    }),
  resolveProblem: (deliveryId: string, resolution_note: string) =>
    post<DeliveryRecord>(`/delivery/${deliveryId}/resolve-problem`, {
      resolution_note,
    }),

  // Admin — settings
  getSettings: () => get<LogisticsSettings>("/delivery/settings"),
  updateSettings: (body: Partial<LogisticsSettings>) =>
    put<LogisticsSettings>("/delivery/settings", body),

  // Admin — map overview
  getOverview: () => get<LogisticsOverview>("/delivery/overview"),

  // Driver app
  driverLogin: (email: string, password: string) =>
    driverRequest<{ token: string; person: DeliveryPerson }>(
      "POST",
      "/delivery/driver/login",
      { email, password },
    ),
  driverMe: () => driverRequest<DeliveryPerson>("GET", "/delivery/driver/me"),
  driverDeliveries: () =>
    driverRequest<DeliveryRecord[]>("GET", "/delivery/driver/deliveries"),
  driverDashboard: () =>
    driverRequest<DriverDashboard>("GET", "/delivery/driver/dashboard"),
  driverEarnings: (params?: {
    status?: string;
    period_from?: string;
    period_to?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.period_from) qs.set("period_from", params.period_from);
    if (params?.period_to) qs.set("period_to", params.period_to);
    const q = qs.toString();
    return driverRequest<DeliveryEarning[]>(
      "GET",
      `/delivery/driver/earnings${q ? `?${q}` : ""}`,
    );
  },
  driverUpdateLocation: (lat: number, lng: number) =>
    driverRequest<DeliveryPerson>("PUT", "/delivery/driver/location", {
      lat,
      lng,
    }),
  driverStartDelivery: (deliveryId: string, notes?: string) =>
    driverRequest<DeliveryRecord>(
      "POST",
      `/delivery/driver/deliveries/${deliveryId}/start`,
      { notes },
    ),
  driverConfirmPayment: (deliveryId: string) =>
    driverRequest<DeliveryRecord>(
      "POST",
      `/delivery/driver/deliveries/${deliveryId}/confirm-payment`,
      {},
    ),
  driverCompleteDelivery: (
    deliveryId: string,
    notes?: string,
    payment_received = false,
  ) =>
    driverRequest<DeliveryRecord>(
      "POST",
      `/delivery/driver/deliveries/${deliveryId}/complete`,
      { notes, payment_received },
    ),
  driverReportProblem: (
    deliveryId: string,
    reason: string,
    description?: string,
  ) =>
    driverRequest<DeliveryRecord>(
      "POST",
      `/delivery/driver/deliveries/${deliveryId}/problem`,
      { reason, description },
    ),
  driverScanItem: (deliveryId: string, payload: string) =>
    driverRequest<{
      confirmed: boolean;
      idempotent: boolean;
      confirmation_id: string;
      delivery_id: string;
      order_item_id: string;
      label_volume_id: string;
      confirmed_count?: number;
      total_count?: number;
      all_items_confirmed?: boolean;
    }>(
      "POST",
      `/delivery/driver/deliveries/${encodeURIComponent(deliveryId)}/scan-item`,
      { payload },
    ),

  // Customer — rate a delivery
  rateDelivery: (deliveryId: string, rating: number, comment?: string) =>
    post<DeliveryRecord>(`/delivery/${deliveryId}/rate`, { rating, comment }),

  // Admin — Phase 3: earnings
  listEarnings: (params?: {
    person_id?: string;
    status?: string;
    period_from?: string;
    period_to?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.person_id) qs.set("person_id", params.person_id);
    if (params?.status) qs.set("status", params.status);
    if (params?.period_from) qs.set("period_from", params.period_from);
    if (params?.period_to) qs.set("period_to", params.period_to);
    const q = qs.toString();
    return get<DeliveryEarning[]>(`/delivery/earnings${q ? `?${q}` : ""}`);
  },
  payEarnings: (earning_ids: string[], paid_by = "admin") =>
    post<{ paid: number }>("/delivery/earnings/pay", { earning_ids, paid_by }),

  // Admin — Phase 3: analytics
  getAnalytics: (params?: {
    period_from?: string;
    period_to?: string;
    person_id?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.period_from) qs.set("period_from", params.period_from);
    if (params?.period_to) qs.set("period_to", params.period_to);
    if (params?.person_id) qs.set("person_id", params.person_id);
    const q = qs.toString();
    return get<DriverAnalytics[]>(`/delivery/analytics${q ? `?${q}` : ""}`);
  },

  // Admin — Phase 3: delay alerts
  getAlerts: () => get<DeliveryAlert[]>("/delivery/alerts"),

  // Admin — Phase 4: auto-assignment
  autoAssign: () =>
    post<Array<{ order_id: string; delivery_id: string; person_name: string }>>(
      "/delivery/auto-assign",
      {},
    ),

  // Admin — Phase 4: geocoding proxy (Nominatim, cached in DB)
  geocode: (q: string) =>
    get<{ lat: number | null; lng: number | null; cached: boolean }>(
      `/delivery/geocode?q=${encodeURIComponent(q)}`,
    ),
};

export const storeNotificationsApi = {
  list: () => get<ApiStoreNotification[]>("/store-notifications"),
  summary: () =>
    get<ApiStoreNotificationSummary>("/store-notifications/summary"),
  create: (data: ApiStoreNotificationInput) =>
    post<ApiStoreNotification>("/store-notifications", data),
  importFile: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return postForm<ApiStoreNotificationImportResult>(
      "/store-notifications/import",
      formData,
    );
  },
  update: (id: string, data: Partial<ApiStoreNotificationInput>) =>
    put<ApiStoreNotification>(`/store-notifications/${id}`, data),
  duplicate: (id: string) =>
    post<ApiStoreNotification>(`/store-notifications/${id}/duplicate`, {}),
  setStatus: (id: string, status: ApiStoreNotificationStatus) =>
    patch<ApiStoreNotification>(`/store-notifications/${id}/status`, {
      status,
    }),
  remove: (id: string) => del<void>(`/store-notifications/${id}`),
  settings: () =>
    get<ApiStoreNotificationSettings>("/store-notifications/settings"),
  updateSettings: (
    data: Omit<
      ApiStoreNotificationSettings,
      "id" | "created_at" | "updated_at"
    >,
  ) => put<ApiStoreNotificationSettings>("/store-notifications/settings", data),
  preview: (data: {
    display_name: string;
    product_name?: string | null;
    neighborhood?: string | null;
    template_text: string;
    relative_time?: string;
    purchase_minutes_ago?: number;
  }) => post<{ message: string }>("/store-notifications/preview", data),
  next: (
    page: ApiStoreNotificationPage,
    opts?: {
      customer_id?: string;
      anonymous_session_id?: string;
      seen_ids?: string;
    },
  ) => {
    const qs = new URLSearchParams({ page });
    if (opts?.customer_id) qs.set("customer_id", opts.customer_id);
    if (opts?.anonymous_session_id)
      qs.set("anonymous_session_id", opts.anonymous_session_id);
    if (opts?.seen_ids) qs.set("seen_ids", opts.seen_ids);
    return get<ApiStoreNotificationNextEnvelope>(
      `/store-notifications/next?${qs.toString()}`,
    );
  },
  recordImpression: (
    id: string,
    data: {
      page: ApiStoreNotificationPage;
      customer_id?: string;
      anonymous_session_id?: string;
    },
  ) =>
    post<{ recorded: boolean }>(`/store-notifications/${id}/impression`, data),
  listCaptured: () =>
    get<ApiStoreNotificationCaptured[]>("/store-notifications/captured"),
  discardCaptured: (id: string) =>
    del<void>(`/store-notifications/captured/${id}`),
  activateCaptured: (id: string, data: ApiStoreNotificationInput) =>
    post<ApiStoreNotification>(
      `/store-notifications/captured/${id}/activate`,
      data,
    ),
};

// ─── Upsell ───────────────────────────────────────────────────────────────────

export type UpsellTriggerType =
  | "product_in_cart"
  | "category"
  | "subcategory"
  | "min_value"
  | "min_quantity";
export type UpsellEventType = "viewed" | "accepted" | "rejected";

export interface ApiUpsellProductSize {
  id: string;
  label: string;
  price: number;
  is_default: boolean;
  active: boolean;
  sort_order: number;
}

export interface ApiUpsellProduct {
  id: string;
  name: string;
  description: string;
  price: number;
  icon: string;
  category: string | null;
  subcategory: string | null;
  category_id: string | null;
  subcategory_id: string | null;
  product_type: string | null;
  active: boolean;
  sizes: ApiUpsellProductSize[];
}

export interface ApiUpsellMetric {
  id: string;
  upsell_id: string;
  views: number;
  accepts: number;
  rejects: number;
  revenue: number;
  updated_at: string;
}

export interface ApiUpsell {
  id: string;
  internal_name: string;
  product_id: string;
  image_url: string | null;
  main_text: string;
  secondary_text: string | null;
  promotional_price: number | null;
  trigger_type: UpsellTriggerType;
  trigger_product_id: string | null;
  trigger_category: string | null;
  trigger_category_id: string | null;
  trigger_subcategory: string | null;
  trigger_subcategory_id: string | null;
  trigger_min_value: number | null;
  trigger_min_quantity: number | null;
  allowed_weekdays: string | null;
  start_time: string | null;
  end_time: string | null;
  priority: number;
  display_limit: number;
  active: boolean;
  created_at: string;
  updated_at: string;
  product: ApiUpsellProduct | null;
  trigger_product: ApiUpsellProduct | null;
  metrics: ApiUpsellMetric | null;
}

export interface ApiUpsellInput {
  internal_name: string;
  product_id: string;
  image_url?: string | null;
  main_text: string;
  secondary_text?: string | null;
  promotional_price?: number | null;
  trigger_type: UpsellTriggerType;
  trigger_product_id?: string | null;
  trigger_category?: string | null;
  trigger_category_id?: string | null;
  trigger_subcategory?: string | null;
  trigger_subcategory_id?: string | null;
  trigger_min_value?: number | null;
  trigger_min_quantity?: number | null;
  allowed_weekdays?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  priority?: number;
  display_limit?: number;
  active?: boolean;
}

export interface ApiUpsellCartItem {
  product_id: string;
  category?: string | null;
  category_id?: string | null;
  subcategory?: string | null;
  subcategory_id?: string | null;
  quantity: number;
}

export interface ApiUpsellEligibleIn {
  cart_items: ApiUpsellCartItem[];
  cart_total: number;
  session_id?: string | null;
}

export interface ApiUpsellEventIn {
  upsell_id: string;
  event_type: UpsellEventType;
  order_id?: string | null;
  session_id?: string | null;
  revenue?: number;
}

export interface ApiUpsellMetricsSummaryItem {
  upsell_id: string;
  internal_name: string;
  product_name: string;
  views: number;
  accepts: number;
  rejects: number;
  revenue: number;
  conversion_rate: number;
}

export interface ApiUpsellMetricsSummary {
  total_views: number;
  total_accepts: number;
  total_rejects: number;
  total_revenue: number;
  items: ApiUpsellMetricsSummaryItem[];
}

export const upsellsApi = {
  // public
  eligible: (body: ApiUpsellEligibleIn) =>
    post<ApiUpsell[]>("/upsells/eligible", body),
  event: (body: ApiUpsellEventIn) => post<void>("/upsells/events", body),
  // admin
  list: () => get<ApiUpsell[]>("/upsells"),
  metrics: () => get<ApiUpsellMetricsSummary>("/upsells/metrics"),
  create: (body: ApiUpsellInput) => post<ApiUpsell>("/upsells", body),
  update: (id: string, body: ApiUpsellInput) =>
    put<ApiUpsell>(`/upsells/${id}`, body),
  toggle: (id: string) => patch<ApiUpsell>(`/upsells/${id}/toggle`, {}),
  remove: (id: string) => del<void>(`/upsells/${id}`),
  reorder: (ids: string[]) => post<void>("/upsells/reorder", ids),
};

// Inventory foundation uses versioned Decimal-string contracts. Commands never retry automatically.
export interface FoundationUnit {
  id: string;
  name: string;
  symbol: string;
  code: string | null;
  dimension: "mass" | "volume" | "count" | null;
  conversion_factor: string | null;
  has_weight: boolean;
  active: boolean;
  version: number;
}
export interface FoundationBalance {
  item_id: string;
  location_id: string | null;
  lot_id: string | null;
  physical: string;
  usable: string;
  reserved: string;
  available: string;
  legacy_without_lot: boolean;
  unit_id: string | null;
  issues?: string[];
}
export interface FoundationLot {
  id: string;
  item_id: string;
  location_id: string;
  lot_code: string;
  status: "available" | "blocked" | "quarantine" | "consumed" | "discarded";
  version: number;
  received_at: string;
  expires_on: string | null;
  effective_expires_at: string | null;
  opened_at?: string | null;
  opening_rule?: string | null;
  container_code?: string | null;
}
export interface FoundationReservation {
  id: string;
  item_id: string;
  location_id: string;
  lot_id: string | null;
  quantity: string;
  status: string;
  version: number;
  source_id: string;
}
export interface FoundationPackaging {
  id: string;
  item_id: string;
  name: string;
  factor: string | null;
  variable_weight: boolean;
  version: number;
}
type FoundationPage<T> = { items: T[]; next_cursor: string | null };
const FOUNDATION_PATH = "/gestao/inventory/v1";
async function foundationList<T>(resource: string): Promise<FoundationPage<T>> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: FoundationPage<T> = await get(
      `${FOUNDATION_PATH}/${resource}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor))
      throw new Error("A consulta de estoque nao avancou. Atualize novamente.");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { items, next_cursor: null };
}

export const inventoryFoundationApi = {
  units: () => foundationList<FoundationUnit>("units"),
  balances: () =>
    get<FoundationPage<FoundationBalance>>(`${FOUNDATION_PATH}/balances`),
  reconciliation: () =>
    get<FoundationPage<FoundationBalance>>(`${FOUNDATION_PATH}/reconciliation`),
  lots: () => foundationList<FoundationLot>("lots"),
  openLot: (
    lotId: string,
    body: {
      expected_version: number;
      opened_at: string;
      opening_rule: string;
      container_code?: string | null;
    },
    key: string,
  ) =>
    request<FoundationLot>(
      "POST",
      `${FOUNDATION_PATH}/lots/${encodeURIComponent(lotId)}/open`,
      body,
      { "Idempotency-Key": key },
    ),
  setLotState: (
    lotId: string,
    body: {
      expected_version: number;
      status: "available" | "blocked" | "quarantine";
      reason: string;
    },
    key: string,
  ) =>
    request<FoundationLot>(
      "POST",
      `${FOUNDATION_PATH}/lots/${encodeURIComponent(lotId)}/state`,
      body,
      { "Idempotency-Key": key },
    ),
  reservations: () => foundationList<FoundationReservation>("reservations"),
  packagings: () => foundationList<FoundationPackaging>("packagings"),
  preview: (body: Record<string, unknown>) =>
    post<{ quantity: string; unit_id: string; rounding: string }>(
      `${FOUNDATION_PATH}/conversions/preview`,
      body,
    ),
  command: <T = Record<string, unknown>>(
    resource: string,
    body: Record<string, unknown>,
    key: string,
    method = "POST",
  ) =>
    request<T>(method, `${FOUNDATION_PATH}/${resource}`, body, {
      "Idempotency-Key": key,
    }),
};

// Fase 5: preparo e PCP usam contratos versionados e comandos idempotentes.
// A tela nunca altera status comercial diretamente; o backend coordena a
// transicao, o consumo e a transformacao em uma unica operacao autorizada.
export interface PreparationOrder {
  id: string;
  recipe_id: string;
  target_quantity: string;
  produced_quantity: string;
  lost_quantity: string;
  discarded_quantity: string;
  status: string;
  version: number;
  execution_id: string | null;
  recipe_name?: string | null;
  output_item_name?: string | null;
  output_unit_symbol?: string | null;
}

export interface PreparationRecipeDefinition {
  id: string;
  name: string;
  output_item_id: string;
  output_unit_id: string;
  yield_quantity: string;
  version_number: number;
  active: boolean;
}

export interface PreparationInputAllocation {
  item_id: string;
  /** The operational recipe unit is required for a structured preparation report. */
  unit_id?: string;
  quantity: string;
  location_id: string;
  lot_id?: string | null;
}

export interface PreparationReportInput {
  expected_version: number;
  produced_quantity?: string;
  approved_quantity?: string;
  lost_quantity?: string;
  discarded_quantity?: string;
  output_lot_id?: string | null;
  output_location_id?: string | null;
  output_lot_code?: string | null;
  expires_on?: string | null;
  portion_grams?: string | null;
  input_allocations: PreparationInputAllocation[];
  losses?: Array<Record<string, unknown>>;
  reason?: string | null;
  prepared_at?: string | null;
  notes?: string | null;
}

export interface PreparationRecipe {
  preparation_order_id: string;
  recipe_version_id: string | null;
  executable: boolean;
  output_item_id?: string | null;
  output_item_name?: string | null;
  target_quantity: string;
  output_unit_id: string;
  output_unit_symbol?: string | null;
  instructions?: string | null;
  preparation_steps: string[];
  ingredients: Array<{
    inventory_item_id: string;
    inventory_item_name?: string | null;
    quantity: string;
    unit_id: string;
    unit_symbol?: string | null;
    lot_id?: string | null;
  }>;
  warnings: Array<{ code: string; message: string }>;
}

export interface PreparationReportResult {
  preparation_order_id: string;
  execution_id: string;
  version: number;
  state: string;
  planned_quantity: string;
  produced_total: string;
  approved_total: string;
  discarded_total: string;
  remaining_quantity: string;
  output_unit_id: string;
  lot_id?: string | null;
  expires_at?: string | null;
  stock_operation_id?: string | null;
  completed_at?: string | null;
}

export interface PreparationLabelPreview {
  execution: {
    execution_id: string;
    product_name?: string | null;
    quantity: string;
    portion_grams?: string | null;
    lot_id?: string | null;
    lot_code?: string | null;
    expires_on?: string | null;
    prepared_at?: string | null;
    responsible_id?: string | null;
    qr_payload?: string | null;
    restaurant?: { name?: string | null; logo_url?: string | null };
  };
  printer: KdsLabelPrinter;
  template: KdsLabelTemplate;
}

export interface PreparationLabelPrintResult {
  job: KdsLabelPrintJob;
  preview: PreparationLabelPreview;
}

export interface PcpWeeklyPlan {
  id: string;
  tenant_id: string;
  week_start: string;
  status: string;
  source_window_start: string;
  source_window_end: string;
  suggestions: Array<{
    product_id: string;
    suggested_quantity: number;
    source: string;
    approved: boolean;
  }>;
  approved_by?: string | null;
  approved_at?: string | null;
}

export const pcpApi = {
  get: (weekStart: string) =>
    get<PcpWeeklyPlan>(`/pcp/weekly/${encodeURIComponent(weekStart)}`),
  generate: (body: { week_start: string; source_weeks: number }) =>
    post<PcpWeeklyPlan>("/pcp/weekly/generate", body),
  approve: (weekStart: string, expectedStatus: string) =>
    post<PcpWeeklyPlan>(
      `/pcp/weekly/${encodeURIComponent(weekStart)}/approve`,
      { expected_status: expectedStatus },
    ),
};

export interface ProductionPlanSimulation {
  id?: string;
  horizon_start: string;
  horizon_end: string;
  demand_source: string;
  generated_at?: string;
  requirements: Array<{
    inventory_item_id: string;
    inventory_item_name?: string | null;
    quantity: string;
    unit_id: string;
    available?: string;
    shortage?: string;
  }>;
  conflicts: Array<{
    code: string;
    message: string;
    inventory_item_id?: string | null;
  }>;
  proposed_orders: PreparationOrder[];
}

export const preparationApi = {
  listRecipes: (active = true) =>
    get<PreparationRecipeDefinition[]>(`/preparation/recipes?active=${active}`),
  listOrders: async (
    query = "",
  ): Promise<PreparationOrder[] | { items: PreparationOrder[] }> => {
    const value = await get<PreparationOrder[] | { items: PreparationOrder[] }>(
      `/preparation/orders${query ? `?${query.replace(/^\?/, "")}` : ""}`,
    );
    return value;
  },
  getOrder: (id: string) =>
    get<PreparationOrder>(`/preparation/orders/${encodeURIComponent(id)}`),
  recipe: (id: string) =>
    get<PreparationRecipe>(
      `/preparation/orders/${encodeURIComponent(id)}/recipe`,
    ),
  start: (id: string, expectedVersion: number, key: string) =>
    request<PreparationOrder>(
      "POST",
      `/preparation/orders/${encodeURIComponent(id)}/start`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": key },
    ),
  report: (id: string, body: PreparationReportInput, key: string) =>
    request<PreparationOrder>(
      "POST",
      `/preparation/orders/${encodeURIComponent(id)}/reports`,
      {
        ...body,
        input_allocations: body.input_allocations.map(
          ({ item_id, unit_id, quantity, location_id, lot_id }) => ({
            item_id,
            unit_id,
            quantity,
            location_id,
            lot_id,
          }),
        ),
      },
      { "Idempotency-Key": key },
    ),
  complete: (id: string, expectedVersion: number, key: string) =>
    request<PreparationOrder>(
      "POST",
      `/preparation/orders/${encodeURIComponent(id)}/complete`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": key },
    ),
  command: (
    id: string,
    command: "pause" | "resume" | "block",
    body: { expected_version: number; reason?: string | null },
    key: string,
  ) =>
    request<PreparationOrder>(
      "POST",
      `/preparation/orders/${encodeURIComponent(id)}/${command}`,
      body,
      { "Idempotency-Key": key },
    ),
  create: (body: Record<string, unknown>, key: string) =>
    request<PreparationOrder>("POST", "/preparation/orders", body, {
      "Idempotency-Key": key,
    }),
  manage: (
    id: string,
    command: "approve" | "schedule" | "reschedule" | "unblock" | "cancel",
    body: Record<string, unknown>,
    key: string,
  ) =>
    request<PreparationOrder>(
      "POST",
      `/preparation/orders/${encodeURIComponent(id)}/${command}`,
      body,
      { "Idempotency-Key": key },
    ),
  simulate: (body: Record<string, unknown>, key: string) =>
    request<ProductionPlanSimulation>(
      "POST",
      "/gestao/production-plans/simulations",
      body,
      { "Idempotency-Key": key },
    ),
  approvePlan: (
    id: string,
    body: { expected_version: number; reason: string },
    key: string,
  ) =>
    request<ProductionPlanSimulation>(
      "POST",
      `/gestao/production-plans/${encodeURIComponent(id)}/approve`,
      body,
      { "Idempotency-Key": key },
    ),
};

export const preparationLabelsApi = {
  preview: (
    executionId: string,
    printerId?: string | null,
    templateId?: string | null,
  ) => {
    const query = new URLSearchParams();
    if (printerId) query.set("printer_id", printerId);
    if (templateId) query.set("template_id", templateId);
    const suffix = query.toString();
    return get<PreparationLabelPreview>(
      `/kds/dispatch/preparation-executions/${encodeURIComponent(executionId)}/labels/preview${suffix ? `?${suffix}` : ""}`,
    );
  },
  print: (
    executionId: string,
    body: {
      printer_id?: string | null;
      template_id?: string | null;
      copies?: number;
      idempotency_key: string;
    },
  ) =>
    request<PreparationLabelPrintResult>(
      "POST",
      `/kds/dispatch/preparation-executions/${encodeURIComponent(executionId)}/labels/print`,
      body,
      { "Idempotency-Key": body.idempotency_key },
    ),
  reprint: (
    executionId: string,
    body: {
      printer_id?: string | null;
      template_id?: string | null;
      copies?: number;
      idempotency_key: string;
      reason: string;
    },
  ) =>
    request<PreparationLabelPrintResult>(
      "POST",
      `/kds/dispatch/preparation-executions/${encodeURIComponent(executionId)}/labels/reprint`,
      body,
      { "Idempotency-Key": body.idempotency_key },
    ),
};

export interface OperationalRecipeIngredient {
  id?: string;
  inventory_item_id: string;
  inventory_item_name?: string | null;
  /** Optional source metadata returned by newer recipe contracts. */
  supply_mode?: "direct" | "portion" | null;
  portion_config_id?: string | null;
  portion_config_version?: number | null;
  quantity: string;
  unit_id: string | null;
  unit_symbol?: string | null;
  entered_quantity?: string | null;
  entered_unit_id?: string | null;
  conversion_factor_snapshot?: string | null;
  waste_percent: string;
  position: number;
  notes?: string | null;
  public_name?: string | null;
  show_public: boolean;
  allow_removal: boolean;
}
export interface OperationalRecipeVersion {
  id: string;
  product_id: string;
  component_role: "flavor" | "base" | "crust" | "addon" | "packaging";
  reference_fraction: string;
  product_size_id?: string | null;
  product_size_label?: string | null;
  product_crust_type_id?: string | null;
  product_crust_type_name?: string | null;
  product_drink_variant_id?: string | null;
  product_drink_variant_name?: string | null;
  complement_key?: string | null;
  complement_name?: string | null;
  version_number: number;
  active: boolean;
  notes?: string | null;
  instructions?: string | null;
  preparation_steps: string[];
  reference_image_url?: string | null;
  items: OperationalRecipeIngredient[];
}
export type OperationalRecipeInput = Omit<
  OperationalRecipeVersion,
  | "id"
  | "product_id"
  | "version_number"
  | "product_size_label"
  | "product_crust_type_name"
  | "product_drink_variant_name"
  | "items"
> & {
  expected_version: number;
  items: (Omit<
    OperationalRecipeIngredient,
    | "id"
    | "quantity"
    | "inventory_item_name"
    | "unit_symbol"
    | "conversion_factor_snapshot"
  > & { quantity?: string })[];
};
export interface RecipeCompositionIngredient {
  inventory_item_id: string;
  name: string;
  quantity: string;
  unit_id: string | null;
  unit_symbol: string | null;
  recipe_version_id?: string | null;
  component_role: string;
  scope_product_id?: string | null;
  position: number;
  waste_percent: string;
}
export interface RecipeCompositionPreview {
  product_id: string;
  quantity: number;
  complete: boolean;
  missing: string[];
  recipe_version_ids: string[];
  common_components: RecipeCompositionIngredient[];
  flavors: {
    product_id: string;
    name: string;
    fraction: string;
    ingredients: RecipeCompositionIngredient[];
  }[];
  ingredients: RecipeCompositionIngredient[];
  removed_ingredients: RecipeCompositionIngredient[];
  substitutions: RecipeCompositionCustomization[];
  methods: {
    recipe_version_id: string;
    instructions: string | null;
    preparation_steps: string[];
    reference_image_url: string | null;
  }[];
  notes: string | null;
}
export interface RecipeCompositionCustomization {
  action: "remove" | "substitute";
  inventory_item_id: string;
  scope_product_id?: string | null;
  scope_component_role?: OperationalRecipeVersion["component_role"] | null;
  replacement_recipe_id?: string | null;
}

const recipePath = (productId: string) =>
  `${FOUNDATION_PATH}/products/${encodeURIComponent(productId)}/recipes`;
export const productRecipesApi = {
  list: (productId: string) =>
    get<{
      items: OperationalRecipeVersion[];
      latest_version: number;
      next_cursor: string | null;
    }>(recipePath(productId)),
  create: (productId: string, body: OperationalRecipeInput, key: string) =>
    request<OperationalRecipeVersion>("POST", recipePath(productId), body, {
      "Idempotency-Key": key,
    }),
  update: (
    productId: string,
    recipeId: string,
    body: OperationalRecipeInput,
    key: string,
  ) =>
    request<OperationalRecipeVersion>(
      "PUT",
      `${recipePath(productId)}/${encodeURIComponent(recipeId)}`,
      body,
      { "Idempotency-Key": key },
    ),
  archive: (
    productId: string,
    recipeId: string,
    expectedVersion: number,
    key: string,
  ) =>
    request<OperationalRecipeVersion>(
      "POST",
      `${recipePath(productId)}/${encodeURIComponent(recipeId)}/archive`,
      { expected_version: expectedVersion },
      { "Idempotency-Key": key },
    ),
  preview: (body: Record<string, unknown>) =>
    post<RecipeCompositionPreview>(
      `${FOUNDATION_PATH}/composition/preview`,
      body,
    ),
  uploadImage: async (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return requestForm<{ url: string }>(
      "POST",
      "/gestao/inventory/recipe-images",
      form,
    );
  },
  imageBlob: async (url: string): Promise<Blob> => {
    // Never send an authenticated request to an arbitrary URL from stored content.
    if (!/^\/api\/gestao\/inventory\/recipe-images\/[a-zA-Z0-9_-]+$/.test(url))
      throw new Error("Referencia de imagem privada invalida.");
    const path = url.replace(/^\/api/, "");
    const response = await fetch(`${API_BASES[0]}${path}`, {
      headers: authHeaders(),
      cache: "no-store",
    });
    if (!response.ok)
      throw new ApiRequestError(
        "Imagem de referencia indisponivel.",
        response.status,
      );
    if (!(response.headers.get("content-type") ?? "").startsWith("image/"))
      throw new Error("Imagem de referencia invalida.");
    return response.blob();
  },
};

// ── Print Pedido ─────────────────────────────────────────────────────────────

export type PrintOrderPlatform = "ifood" | "99food" | "keeta" | "unknown";
export type PrintOrderStatus =
  | "awaiting_review"
  | "ready"
  | "imported"
  | "duplicate"
  | "error"
  | "cancelled";
export type PrintOrderMatchStatus = "unmatched" | "review" | "matched";

export interface ApiPrintOrderItem {
  id?: string;
  external_product_id?: string | null;
  external_name: string;
  product_id?: string | null;
  quantity: number;
  selected_size?: string | null;
  flavor_names: string[];
  customizations: Record<string, unknown>;
  unit_price?: number | string | null;
  total_price?: number | string | null;
  match_status?: PrintOrderMatchStatus;
  match_reason?: string | null;
}

export interface ApiPrintOrderImport {
  id: string;
  tenant_id: string;
  platform: PrintOrderPlatform;
  store_identifier?: string | null;
  external_order_number: string | null;
  status: PrintOrderStatus;
  source_asset_id: string;
  source_filename?: string | null;
  source_content_type?: string | null;
  order_id: string | null;
  duplicate_of_id: string | null;
  parser_version?: string | null;
  review_notes: string[];
  items: ApiPrintOrderItem[];
  customer_name?: string | null;
  customer_phone?: string | null;
  delivery_street?: string | null;
  delivery_city?: string | null;
  delivery_complement?: string | null;
  fulfillment_type?: "delivery" | "pickup";
  payment_method?: string | null;
  printed_total?: number | string | null;
  financials?: {
    subtotal?: number | string | null;
    delivery_fee?: number | string | null;
    service_fee?: number | string | null;
    store_discount?: number | string | null;
    platform_discount?: number | string | null;
    total_paid?: number | string | null;
  };
  reconciliation?: {
    status?: string;
    expected_total?: number | string | null;
    printed_total?: number | string | null;
    delta?: number | string | null;
  };
  created_at: string;
}

export interface ApiPrintOrderReviewItem {
  external_name: string;
  product_id?: string | null;
  quantity: number;
  selected_size?: string | null;
  flavor_names: string[];
  customizations: Record<string, unknown>;
  unit_price?: number | string | null;
  total_price?: number | string | null;
}

export interface ApiPrintOrderReviewInput {
  platform?: PrintOrderPlatform | null;
  store_identifier?: string | null;
  external_order_number?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  delivery_street?: string | null;
  delivery_city?: string | null;
  delivery_complement?: string | null;
  fulfillment_type: "delivery" | "pickup";
  payment_method?: string | null;
  subtotal?: number | string | null;
  delivery_fee?: number | string | null;
  service_fee?: number | string | null;
  store_discount?: number | string | null;
  platform_discount?: number | string | null;
  total_paid?: number | string | null;
  printed_total?: number | string | null;
  items: ApiPrintOrderReviewItem[];
}

export interface ApiPrintOrderMapping {
  id?: string;
  tenant_id?: string;
  platform: PrintOrderPlatform;
  external_product_id?: string | null;
  external_name: string;
  normalized_external_name?: string;
  product_id: string;
  variation: Record<string, unknown>;
  status?: "approved" | "revoked";
  created_at?: string;
}

export const printOrderApi = {
  capture: (
    file: File,
    platform?: PrintOrderPlatform,
    extractedText?: string,
  ) => {
    const form = new FormData();
    form.append("file", file);
    if (platform) form.append("platform", platform);
    if (extractedText?.trim())
      form.append("extracted_text", extractedText.trim());
    return postForm<ApiPrintOrderImport>(
      "/operacoes/print-pedido/imports",
      form,
    );
  },
  list: () => get<ApiPrintOrderImport[]>("/operacoes/print-pedido/imports"),
  get: (importId: string) =>
    get<ApiPrintOrderImport>(
      `/operacoes/print-pedido/imports/${encodeURIComponent(importId)}`,
    ),
  review: (importId: string, body: ApiPrintOrderReviewInput) =>
    patch<ApiPrintOrderImport>(
      `/operacoes/print-pedido/imports/${encodeURIComponent(importId)}`,
      body,
    ),
  confirm: (importId: string, idempotencyKey: string) =>
    request<ApiPrintOrderImport>(
      "POST",
      `/operacoes/print-pedido/imports/${encodeURIComponent(importId)}/confirm`,
      undefined,
      { "Idempotency-Key": idempotencyKey },
    ),
  listMappings: () =>
    get<ApiPrintOrderMapping[]>("/operacoes/print-pedido/mappings"),
  createMapping: (
    body: Omit<
      ApiPrintOrderMapping,
      "id" | "tenant_id" | "normalized_external_name" | "status" | "created_at"
    >,
  ) => post<ApiPrintOrderMapping>("/operacoes/print-pedido/mappings", body),
};

export const printPedidoApi = printOrderApi;

// Tenant-scoped Print Server control-plane contract. The backend can expose
// each resource independently so the UI can refresh a single operational area.
export type PrintServerStationStatus =
  | "online"
  | "offline"
  | "degraded"
  | "unknown";
export type PrintServerPrinterStatus =
  | "ready"
  | "offline"
  | "error"
  | "unknown";
export type PrintServerJobStatus =
  | "pending"
  | "received"
  | "queued"
  | "processing"
  | "spooled"
  | "printed"
  | "error"
  | "cancelled"
  | "uncertain";

export interface ApiPrintServerStation {
  id: string;
  name: string;
  hostname?: string | null;
  status: PrintServerStationStatus;
  last_seen_at?: string | null;
  active: boolean;
  printer_count?: number;
}
export interface ApiPrintServerPrinter {
  id: string;
  name: string;
  station_id: string;
  station_name?: string | null;
  connection_type?: string | null;
  driver?: string | null;
  status: PrintServerPrinterStatus;
  print_type?: "thermal" | "label" | "document" | "unknown" | null;
  last_printed_at?: string | null;
  queued_jobs?: number;
}
export interface ApiPrintServerRule {
  id: string;
  name: string;
  event: string;
  sector: string;
  printer_ids: string[];
  copies: number;
  active: boolean;
}
export interface ApiPrintServerJob {
  id: string;
  external_id?: string | null;
  station_name?: string | null;
  printer_name?: string | null;
  sector?: string | null;
  document_type?: string | null;
  status: PrintServerJobStatus;
  attempts: number;
  created_at: string;
  updated_at?: string | null;
  error_message?: string | null;
}
export interface ApiPrintServerSummary {
  stations_online: number;
  stations_total: number;
  printers_ready: number;
  printers_total: number;
  pending_jobs: number;
  failed_jobs: number;
}
export interface ApiPrintServerOverview {
  summary: ApiPrintServerSummary;
  stations: ApiPrintServerStation[];
  printers: ApiPrintServerPrinter[];
  rules: ApiPrintServerRule[];
  queue: ApiPrintServerJob[];
}
export interface ApiPrintServerAgentRelease {
  available: boolean;
  version?: string | null;
  file_name?: string | null;
  download_url?: string | null;
  sha256?: string | null;
  size_bytes?: number | null;
  min_windows_version?: string | null;
  requirements?: string[] | null;
  release_notes?: string | null;
  published_at?: string | null;
}

export interface ApiPrintServerAgentDownload {
  blob: Blob;
  fileName: string;
}

export interface ApiPrintServerPairingCode {
  station_id: string;
  code: string;
  expires_in_minutes: number;
}

export const printServerApi = {
  overview: async () => {
    const raw = await get<{
      stations: number;
      printers: number;
      pending_jobs: number;
      processed_jobs: number;
      failed_jobs: number;
    }>("/admin/print-center/overview");
    const [stations, printers, rules, jobs] = await Promise.all([
      get<Array<Record<string, unknown>>>("/admin/print-center/stations"),
      get<Array<Record<string, unknown>>>("/admin/print-center/printers"),
      get<Array<Record<string, unknown>>>("/admin/print-center/rules"),
      get<Array<Record<string, unknown>>>("/admin/print-center/jobs"),
    ]);
    const printerById = new Map(
      printers.map((printer) => [String(printer.id), printer]),
    );
    const stationById = new Map(
      stations.map((station) => [String(station.id), station]),
    );
    return {
      summary: {
        stations_online: stations.filter((station) => station.connected).length,
        stations_total: stations.length,
        printers_ready: printers.filter((printer) => printer.status === "ready")
          .length,
        printers_total: printers.length,
        pending_jobs: raw.pending_jobs,
        failed_jobs: raw.failed_jobs,
      },
      stations: stations.map((station) => ({
        id: String(station.id),
        name: String(station.name),
        hostname: station.hostname as string | null,
        status: station.connected ? "online" : "offline",
        last_seen_at: station.last_seen_at as string | null,
        active: Boolean(station.active),
        printer_count: printers.filter(
          (printer) => printer.station_id === station.id,
        ).length,
      })),
      printers: printers.map((printer) => ({
        id: String(printer.id),
        name: String(printer.name),
        station_id: String(printer.station_id),
        station_name: String(
          stationById.get(String(printer.station_id))?.name ??
            printer.station_id,
        ),
        connection_type: printer.connection_type as string,
        driver: printer.driver_name as string | null,
        status: printer.status as PrintServerPrinterStatus,
        print_type: printer.printer_type as ApiPrintServerPrinter["print_type"],
        last_printed_at: printer.last_seen_at as string | null,
        queued_jobs: jobs.filter(
          (job) =>
            job.printer_id === printer.id &&
            [
              "pending",
              "received",
              "queued",
              "processing",
              "uncertain",
            ].includes(String(job.status)),
        ).length,
      })),
      rules: rules.map((rule) => ({
        id: String(rule.id),
        name: `${rule.sector} / ${rule.document_type}`,
        event: String(rule.document_type),
        sector: String(rule.sector),
        printer_ids: [String(rule.printer_id)],
        copies: Number(rule.copies),
        active: Boolean(rule.enabled),
      })),
      queue: jobs.map((job) => ({
        id: String(job.id),
        external_id: job.external_job_id as string,
        station_name: String(
          stationById.get(String(job.station_id))?.name ?? job.station_id ?? "",
        ),
        printer_name: String(
          printerById.get(String(job.printer_id))?.name ?? job.printer_id,
        ),
        sector: job.sector as string,
        document_type: job.document_type as string,
        status: job.status as PrintServerJobStatus,
        attempts: Number(job.attempts ?? 0),
        created_at: String(job.created_at),
        updated_at: job.updated_at as string | null,
        error_message: job.last_error as string | null,
      })),
    } satisfies ApiPrintServerOverview;
  },
  listStations: () =>
    get<ApiPrintServerStation[]>("/admin/print-center/stations"),
  listPrinters: () =>
    get<ApiPrintServerPrinter[]>("/admin/print-center/printers"),
  listRules: () => get<ApiPrintServerRule[]>("/admin/print-center/rules"),
  listQueue: () => get<ApiPrintServerJob[]>("/admin/print-center/jobs"),
  setStationActive: (stationId: string, active: boolean) =>
    patch<ApiPrintServerStation>(
      `/admin/print-center/stations/${encodeURIComponent(stationId)}`,
      { active },
    ),
  testPrinter: (printerId: string) =>
    post<{ accepted: boolean; job_id?: string }>(
      `/admin/print-center/printers/${encodeURIComponent(printerId)}/test`,
      {},
    ),
  retryJob: (jobId: string) =>
    post<ApiPrintServerJob>(
      `/admin/print-center/jobs/${encodeURIComponent(jobId)}/retry`,
      {},
    ),
  createPairingCode: (stationId: string, ttlMinutes = 15) =>
    post<ApiPrintServerPairingCode>(
      `/admin/print-center/stations/${encodeURIComponent(stationId)}/pairing-code`,
      { ttl_minutes: ttlMinutes },
    ),
  agentRelease: () =>
    get<ApiPrintServerAgentRelease>("/admin/print-center/agent-release"),
  downloadAgentInstaller: async (): Promise<ApiPrintServerAgentDownload> => {
    const response = await apiDownload(
      "/admin/print-center/agent-release/download",
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const disposition = response.headers.get("content-disposition") ?? "";
    const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const plainName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
    const fileName = encodedName
      ? decodeURIComponent(encodedName)
      : plainName || "GranTorinoPrintService-Setup.exe";
    return { blob: await response.blob(), fileName };
  },
};
