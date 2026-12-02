import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  Banknote,
  Check,
  ChevronLeft,
  Clock,
  Copy,
  CreditCard,
  Hash,
  Home,
  Loader2,
  MapPin,
  Phone,
  QrCode,
  Store,
  Tag,
  Truck,
  User,
  type LucideIcon,
} from "lucide-react";
import MoschettieriLogo from "@/components/MoschettieriLogo";
import {
  checkoutTrackingPayload,
  trackEvent,
  getTrackingData,
  firePixelEvent,
} from "@/lib/tracking";
import { pizzaSizeLabel } from "@/lib/pizzaSizes";
import { groupCartItems } from "@/lib/cartKits";
import { scheduleShippingQuote } from "@/lib/checkoutShipping";
import {
  safeCheckoutReturnPath,
  tenantStorageScope,
  useApp,
  type CartItem,
} from "@/context/AppContext";
import {
  couponsApi,
  customersApi,
  customerEventsApi,
  ordersApi,
  paymentsApi,
  shippingApi,
  storeOperationApi,
  strategicCampaignsApi,
  isAssetUrl,
  resolveAssetUrl,
  type ApiAddress,
  type ApiAsaasCreditCardPaymentInput,
  type ApiCouponGift,
  type ApiOrder,
  type ApiPayment,
  type ApiPaymentMethods,
  type ApiPaymentPublicConfig,
  type ApiShipping,
  type CheckoutIn,
  type StoreOperationStatus,
} from "@/lib/api";

type DeliveryMode = "delivery" | "pickup";
type SelectedPaymentMethod = "pix" | "card" | "delivery";
type DeliveryPaymentMethod = "card" | "cash";
type PaymentState =
  | "idle"
  | "loading"
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "error";

declare global {
  interface Window {
    MercadoPago?: new (
      publicKey: string,
      options?: Record<string, unknown>,
    ) => {
      createCardToken: (
        data: Record<string, string>,
      ) => Promise<{ id: string }>;
      getPaymentMethods: (data: {
        bin: string;
      }) => Promise<{
        results: Array<{ id: string; payment_type_id: string }>;
      }>;
    };
  }
}

function formatCardNumber(v: string) {
  return v
    .replace(/\D/g, "")
    .slice(0, 16)
    .replace(/(.{4})/g, "$1 ")
    .trim();
}
function formatExpiry(v: string) {
  const d = v.replace(/\D/g, "").slice(0, 4);
  return d.length >= 3 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}
function formatCpf(v: string) {
  const d = v.replace(/\D/g, "").slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}
function formatCpfCnpj(v: string) {
  const d = v.replace(/\D/g, "").slice(0, 14);
  if (d.length <= 11) return formatCpf(d);
  if (d.length <= 2) return d;
  if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
  if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
  if (d.length <= 12)
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}
function documentDigits(value: string) {
  return value.replace(/\D/g, "");
}
function validCpfCnpjDigits(value: string) {
  const digits = documentDigits(value);
  return digits.length === 11 || digits.length === 14;
}
function paymentExpiryMs(payment: ApiPayment | null) {
  if (!payment?.pix_expires_at) return Date.now() + 30 * 60 * 1000;
  const parsed = new Date(payment.pix_expires_at).getTime();
  return Number.isFinite(parsed) && parsed > Date.now()
    ? parsed
    : Date.now() + 30 * 60 * 1000;
}
function addressNumberFrom(value: string) {
  const afterComma = value
    .split(",")
    .slice(1)
    .join(",")
    .match(/\d+[a-zA-Z]?/);
  if (afterComma?.[0]) return afterComma[0];
  return value.match(/\d+[a-zA-Z]?/)?.[0] || "";
}

function checkoutItemFromCart(
  item: CartItem,
): import("@/lib/api").CheckoutItemIn {
  if (item.strategicGroup?.referenceType === "kit" && item.kit?.id) {
    return {
      kit_id: item.kit.id,
      quantity: 1,
      selected_size: "Combo",
      flavor_division: 1,
      flavors: [],
      final_price: item.finalPrice,
      add_ons: [],
    };
  }
  return {
    product_id: item.productId,
    quantity: item.quantity,
    selected_size: item.selectedSize,
    selected_size_id: item.selectedSizeId ?? null,
    flavor_division: item.flavorDivision,
    flavors: item.flavors.map((flavor) => ({
      product_id: flavor.productId,
      name: flavor.name,
      price: flavor.price,
      icon: flavor.icon,
    })),
    final_price: item.finalPrice,
    add_ons: item.selectedAddOns,
    selected_crust_type_id: item.selectedCrustType?.id ?? null,
    selected_crust_type_name: item.selectedCrustType?.name ?? null,
    selected_border_id: item.selectedBorder?.id ?? null,
    selected_border_name: item.selectedBorder?.name ?? null,
    selected_drink_variant_id: item.selectedDrinkVariant?.id ?? null,
    selected_drink_variant_name: item.selectedDrinkVariant?.name ?? null,
    notes: item.notes ?? null,
    option_selections: item.selectedOptions.map((option) => ({
      group_id: option.groupId,
      group_name: option.groupName,
      option_id: option.optionId,
      label: option.label,
      quantity: option.quantity,
      price_addition: option.priceAddition,
    })),
  };
}

// sessionStorage key that persists the locked order across page refreshes and back-navigation
const LOCKED_ORDER_KEY = "mo_locked_order_id";

function statusClass(state: PaymentState): string {
  if (state === "approved") return "text-green-400";
  if (["rejected", "expired", "error"].includes(state)) return "text-red-400";
  return "text-stone";
}

export default function Checkout() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    cart,
    cartSubtotal,
    clearCart,
    siteContent,
    customer,
    customerLogout,
  } = useApp();
  const cartGroups = useMemo(() => groupCartItems(cart), [cart]);
  const strategicCartGroup = cartGroups.find(
    (group): group is Extract<(typeof cartGroups)[number], { kind: "strategic" }> => group.kind === "strategic",
  );
  const strategicReservationItem = strategicCartGroup?.items[0];
  const strategicReservationCampaignId = strategicReservationItem?.strategicCampaignId ?? null;
  const strategicReservationOfferId = strategicReservationItem?.strategicOfferId ?? null;
  const strategicReservationSlotId = strategicReservationItem?.strategicScheduledSlotId ?? null;
  const [strategicCommercialConfig, setStrategicCommercialConfig] = useState<
    import("@/lib/api").StrategicCommercialConfig | null
  >(null);
  const strategicCampaignSlugs = [
    ...new Set(cart.map((item) => item.strategicCampaignSlug).filter(Boolean)),
  ];
  const strategicCampaignSlug =
    strategicCampaignSlugs.length === 1 ? strategicCampaignSlugs[0] : null;
  useEffect(() => {
    if (!strategicCampaignSlug) {
      setStrategicCommercialConfig(null);
      return;
    }
    strategicCampaignsApi
      .publicBySlug(strategicCampaignSlug)
      .then((campaign) =>
        setStrategicCommercialConfig(campaign.commercial_config),
      )
      .catch(() => setStrategicCommercialConfig(null));
  }, [strategicCampaignSlug]);
  const strategicRequiresSchedule =
    !!strategicCommercialConfig &&
    (strategicCommercialConfig.sales_mode === "preorder" ||
      strategicCommercialConfig.require_scheduled_order);
  const strategicAllowsClosedStore =
    !!strategicCommercialConfig &&
    strategicCommercialConfig.allow_when_store_closed;
  const c = siteContent.pages.checkout;

  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>(() => {
    try {
      const raw = sessionStorage.getItem(`telz:checkout-draft:v1:${tenantStorageScope()}`);
      const parsed = raw ? JSON.parse(raw) as { deliveryMode?: DeliveryMode } : null;
      return parsed?.deliveryMode === "pickup" ? "pickup" : "delivery";
    } catch {
      return "delivery";
    }
  });
  const [selectedAddressId, setSelectedAddressId] = useState<
    string | "new" | null
  >(null);
  const [form, setForm] = useState({
    name: customer?.name ?? "",
    phone: customer?.phone ?? "",
    address: "",
    neighborhood: "",
    city: "",
    zip_code: "",
    complement: "",
  });
  const [couponCode, setCouponCode] = useState("");
  const [couponDiscount, setCouponDiscount] = useState(0);
  const [couponFreeShipping, setCouponFreeShipping] = useState(false);
  const [couponGift, setCouponGift] = useState<ApiCouponGift | null>(null);
  const [couponMsg, setCouponMsg] = useState("");
  const [couponApplied, setCouponApplied] = useState(false);
  const [rouletteBenefitId] = useState(() => searchParams.get("roulette_benefit_id") || "");
  const [shippingResult, setShippingResult] = useState<ApiShipping | null>(
    null,
  );
  const [shippingLoading, setShippingLoading] = useState(false);
  const [shippingError, setShippingError] = useState("");
  const [shippingRetry, setShippingRetry] = useState(0);
  const [errors, setErrors] = useState<Partial<typeof form>>({});
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState("");
  const [reviewedQuote, setReviewedQuote] = useState<{
    key: string;
    total: number;
    items: Array<{ unit_price: number }>;
  } | null>(null);
  useEffect(() => {
    setReviewedQuote(null);
  }, [cart, deliveryMode, form, couponCode]);
  const [createdOrder, setCreatedOrder] = useState<ApiOrder | null>(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] =
    useState<SelectedPaymentMethod>("pix");
  const [deliveryPaymentMethod, setDeliveryPaymentMethod] =
    useState<DeliveryPaymentMethod>("card");
  const [cashNeedsChange, setCashNeedsChange] = useState(false);
  const [cashChangeFor, setCashChangeFor] = useState("");
  const [paymentMethods, setPaymentMethods] =
    useState<ApiPaymentMethods | null>(null);
  const [paymentPublicConfig, setPaymentPublicConfig] =
    useState<ApiPaymentPublicConfig | null>(null);
  const [paymentConfigLoading, setPaymentConfigLoading] = useState(true);
  const [payment, setPayment] = useState<ApiPayment | null>(null);
  const [paymentState, setPaymentState] = useState<PaymentState>("idle");
  const [paymentMessage, setPaymentMessage] = useState("");
  const [storeStatus, setStoreStatus] = useState<StoreOperationStatus | null>(
    null,
  );
  const strategicNeedsScheduleWhileClosed =
    !!storeStatus && !storeStatus.is_open && strategicAllowsClosedStore;
  const [scheduledFor, setScheduledFor] = useState(() => {
    try {
      const strategicScheduledFor = sessionStorage.getItem("telz:strategic-scheduled-for");
      if (strategicScheduledFor) return strategicScheduledFor;
      const raw = sessionStorage.getItem(`telz:checkout-draft:v1:${tenantStorageScope()}`);
      const parsed = raw ? JSON.parse(raw) as { scheduledFor?: string } : null;
      return typeof parsed?.scheduledFor === "string"
        ? parsed.scheduledFor
        : sessionStorage.getItem("telz:strategic-scheduled-for") ?? "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem(
        `telz:checkout-draft:v1:${tenantStorageScope()}`,
        JSON.stringify({ deliveryMode, scheduledFor }),
      );
    } catch {
      // Session storage is optional; checkout state remains in memory.
    }
  }, [deliveryMode, scheduledFor]);
  const [checkoutAddresses, setCheckoutAddresses] = useState<
    ApiAddress[] | null
  >(null);
  const [cardNumber, setCardNumber] = useState("");
  const [cardName, setCardName] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvv, setCardCvv] = useState("");
  const [cardCpf, setCardCpf] = useState("");
  const [pixCpfCnpj, setPixCpfCnpj] = useState("");
  const [cardFunction, setCardFunction] = useState<"credit" | "debit">(
    "credit",
  );
  const [cardInstallments, setCardInstallments] = useState(1);
  const [cardSubmitting, setCardSubmitting] = useState(false);
  const [cardError, setCardError] = useState("");
  const [pixExpiresAt, setPixExpiresAt] = useState<number | null>(null);
  const [pixSecondsLeft, setPixSecondsLeft] = useState<number | null>(null);
  const paymentMethodsRef = useRef<ApiPaymentMethods | null>(null);
  const pixProvider =
    paymentPublicConfig?.methods.pix.provider ||
    paymentMethods?.pix_provider ||
    payment?.provider ||
    "";
  const pixConfig = paymentPublicConfig?.methods.pix;
  const pixAvailable = paymentPublicConfig
    ? pixConfig?.enabled === true &&
      pixConfig.implementation_status === "available"
    : paymentMethods?.pix_provider === "pagarme"
      ? false
      : paymentMethods?.accept_pix !== false;
  const isAsaasPix = pixProvider === "asaas";
  const isPagarmePix = pixProvider === "pagarme";
  const pixNeedsDocument = isAsaasPix || isPagarmePix;
  const pixGatewayName = isAsaasPix
    ? "ASAAS"
    : isPagarmePix
      ? "Pagar.me"
      : "Mercado Pago";
  const pixDocument = documentDigits(pixCpfCnpj || cardCpf);
  const displayPixQrCode = payment?.qr_code || payment?.pix_qr_code || "";
  const displayPixPayload = payment?.qr_code_text || payment?.pix_payload || "";
  const creditCardConfig = paymentPublicConfig?.methods.credit_card;
  const maxCardInstallments = Math.max(
    1,
    Number(creditCardConfig?.max_installments || 1),
  );
  const debitCardConfig = paymentPublicConfig?.methods.debit_card;
  const creditCardMercadoPagoAvailable = paymentPublicConfig
    ? creditCardConfig?.enabled === true &&
      creditCardConfig.provider === "mercado_pago" &&
      creditCardConfig.implementation_status === "available"
    : paymentMethods?.credit_card_provider !== "asaas" &&
      paymentMethods?.credit_card_provider !== "pagarme" &&
      paymentMethods?.accept_credit_card !== false;
  const creditCardAsaasAvailable = paymentPublicConfig
    ? creditCardConfig?.enabled === true &&
      creditCardConfig.provider === "asaas" &&
      creditCardConfig.implementation_status === "available"
    : false;
  const creditCardPagarmeAvailable = paymentPublicConfig
    ? creditCardConfig?.enabled === true &&
      creditCardConfig.provider === "pagarme" &&
      creditCardConfig.implementation_status === "available" &&
      Boolean(creditCardConfig.public_key)
    : false;
  const creditCardAvailable =
    creditCardMercadoPagoAvailable ||
    creditCardAsaasAvailable ||
    creditCardPagarmeAvailable;
  const debitCardMercadoPagoAvailable = paymentPublicConfig
    ? debitCardConfig?.enabled === true &&
      debitCardConfig.provider === "mercado_pago" &&
      debitCardConfig.implementation_status === "available"
    : paymentMethods?.accept_debit_card !== false;
  const onlineCardAvailable =
    creditCardAvailable || debitCardMercadoPagoAvailable;
  const selectedCardAvailable =
    cardFunction === "debit"
      ? debitCardMercadoPagoAvailable
      : creditCardAvailable;
  const isAsaasCard = cardFunction === "credit" && creditCardAsaasAvailable;
  const isPagarmeCard = cardFunction === "credit" && creditCardPagarmeAvailable;
  const cardGatewayName = isAsaasCard
    ? "ASAAS"
    : isPagarmeCard
      ? "Pagar.me"
      : "Mercado Pago";
  const cardUnavailableReason =
    creditCardConfig?.reason ||
    debitCardConfig?.reason ||
    "Cartao online indisponivel neste checkout.";

  // Guard: if a payment was already initiated for a previous session, redirect to order tracking immediately.
  useEffect(() => {
    const lockedId = sessionStorage.getItem(LOCKED_ORDER_KEY);
    if (!lockedId) return;
    let cancelled = false;
    ordersApi
      .paymentStatus(lockedId)
      .then((status) => {
        if (cancelled) return;
        if (status.checkout_locked) {
          navigate(`/order-tracking?orderId=${lockedId}`, { replace: true });
        } else {
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
        }
      })
      .catch(() => {
        if (!cancelled) sessionStorage.removeItem(LOCKED_ORDER_KEY);
      });
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Intercept browser back-button once an order has been created and payment initiated.
  useEffect(() => {
    if (!createdOrder) return;
    // Push an extra history entry so the first "back" press lands here and we can intercept it.
    window.history.pushState({ moCheckoutLocked: true }, "");
    const handlePop = () => {
      navigate(`/order-tracking?orderId=${createdOrder.id}`, { replace: true });
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, [createdOrder?.id, navigate]);

  useEffect(() => {
    if (selectedPaymentMethod !== "card") return;
    if (
      cardFunction === "credit" &&
      !creditCardAvailable &&
      debitCardMercadoPagoAvailable
    ) {
      setCardFunction("debit");
    }
    if (
      cardFunction === "debit" &&
      !debitCardMercadoPagoAvailable &&
      creditCardAvailable
    ) {
      setCardFunction("credit");
    }
  }, [
    selectedPaymentMethod,
    cardFunction,
    creditCardAvailable,
    debitCardMercadoPagoAvailable,
  ]);

  useEffect(() => {
    if (cardInstallments > maxCardInstallments) setCardInstallments(1);
  }, [cardInstallments, maxCardInstallments]);

  const savedAddresses = checkoutAddresses ?? customer?.addresses ?? [];
  const savedAddressSignature = savedAddresses
    .map((addr) =>
      [
        addr.id,
        addr.is_default,
        addr.street,
        addr.number ?? "",
        addr.neighborhood ?? "",
        addr.city,
        addr.zip_code ?? "",
        addr.complement ?? "",
      ].join(":"),
    )
    .join("|");

  const applyAddress = (addrId: string | "new") => {
    setSelectedAddressId(addrId);
    if (addrId === "new") {
      setForm((prev) => ({
        ...prev,
        address: "",
        neighborhood: "",
        city: "",
        zip_code: "",
        complement: "",
      }));
      return;
    }
    const addr = savedAddresses.find((a) => a.id === addrId);
    if (addr) {
      setForm((prev) => ({
        ...prev,
        address: `${addr.street}${addr.number ? `, ${addr.number}` : ""}`,
        neighborhood: addr.neighborhood || "",
        city: addr.city,
        zip_code: addr.zip_code || "",
        complement: addr.complement || "",
      }));
    }
  };

  useEffect(() => {
    if (!customer) return;
    setForm((prev) => ({
      ...prev,
      name: prev.name || customer.name,
      phone: prev.phone || (customer.phone ?? ""),
    }));
  }, [customer?.id, customer?.name, customer?.phone]);

  useEffect(() => {
    if (!customer?.id) {
      setCheckoutAddresses(null);
      setSelectedAddressId(null);
      return;
    }

    let cancelled = false;
    setCheckoutAddresses(customer.addresses ?? []);
    customersApi
      .listAddresses(customer.id)
      .then((addresses) => {
        if (!cancelled) setCheckoutAddresses(addresses);
      })
      .catch(() => {
        if (!cancelled) setCheckoutAddresses(customer.addresses ?? []);
      });

    return () => {
      cancelled = true;
    };
  }, [customer?.id]);

  useEffect(() => {
    if (!customer || deliveryMode !== "delivery" || savedAddresses.length === 0)
      return;
    if (selectedAddressId === "new") return;

    const selectedStillExists = selectedAddressId
      ? savedAddresses.some((addr) => addr.id === selectedAddressId)
      : false;
    const def =
      savedAddresses.find((addr) => addr.is_default) ?? savedAddresses[0];
    applyAddress(
      selectedStillExists && selectedAddressId ? selectedAddressId : def.id,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id, deliveryMode, selectedAddressId, savedAddressSignature]);

  useEffect(() => {
    const td = getTrackingData();
    customerEventsApi
      .register({
        event_type: "checkout_started",
        event_name: "Iniciou checkout",
        customer_id: customer?.id ?? null,
        session_id: td.session_id,
        page_url: window.location.href,
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    storeOperationApi
      .status()
      .then(setStoreStatus)
      .catch(() => setStoreStatus(null));
    const publicConfigRequest = paymentsApi
      .publicConfig()
      .then(setPaymentPublicConfig)
      .catch(() => setPaymentPublicConfig(null));
    const methodsRequest = paymentsApi
      .methods()
      .then((methods) => {
        setPaymentMethods(methods);
        paymentMethodsRef.current = methods;
        if (
          !methods.accept_pix &&
          (methods.accept_credit_card || methods.accept_debit_card)
        ) {
          setSelectedPaymentMethod("card");
        } else if (
          !methods.accept_pix &&
          !methods.accept_credit_card &&
          !methods.accept_debit_card &&
          methods.accept_cash
        ) {
          setSelectedPaymentMethod("delivery");
        }
      })
      .catch(() => setPaymentMethods(null));
    Promise.allSettled([publicConfigRequest, methodsRequest]).finally(() =>
      setPaymentConfigLoading(false),
    );
  }, []);

  useEffect(() => {
    if (deliveryMode === "pickup") {
      setShippingLoading(false);
      setShippingError("");
      setShippingResult({
        shipping_price: 0,
        shipping_type: "pickup",
        rule_name: "Retirada no local",
        free: true,
        estimated_time: 15,
        available: true,
        message: "",
      });
      return;
    }
    if (!form.city.trim() || !form.address.trim()) {
      setShippingResult(null);
      setShippingLoading(false);
      setShippingError("");
      return;
    }
    return scheduleShippingQuote(
      () =>
        shippingApi.calculate(
          form.city,
          cartSubtotal,
          form.neighborhood || undefined,
          form.zip_code || undefined,
          false,
          false,
          form.address || undefined,
        ),
      {
        result: setShippingResult,
        loading: setShippingLoading,
        error: setShippingError,
      },
    );
  }, [
    form.address,
    form.city,
    form.neighborhood,
    form.zip_code,
    cartSubtotal,
    deliveryMode,
    shippingRetry,
  ]);

  useEffect(() => {
    if (!createdOrder) return;
    if (selectedPaymentMethod === "delivery") return;
    const deadline = Date.now() + 30 * 60 * 1000; // 30 min
    const id = setInterval(async () => {
      if (Date.now() > deadline) {
        clearInterval(id);
        sessionStorage.removeItem(LOCKED_ORDER_KEY);
        setPaymentState("expired");
        setPaymentMessage("Tempo de pagamento esgotado. Tente novamente.");
        return;
      }
      try {
        const status = await ordersApi.paymentStatus(createdOrder.id);
        if (status.qr_code || status.qr_code_text || status.payment_url) {
          setPayment((prev) =>
            prev
              ? {
                  ...prev,
                  qr_code: status.qr_code ?? prev.qr_code,
                  qr_code_text: status.qr_code_text ?? prev.qr_code_text,
                  pix_payload: status.pix_payload ?? prev.pix_payload,
                  pix_qr_code: status.pix_qr_code ?? prev.pix_qr_code,
                  pix_expires_at: status.pix_expires_at ?? prev.pix_expires_at,
                  payment_url: status.payment_url ?? prev.payment_url,
                }
              : prev,
          );
          if (status.pix_expires_at) {
            const expiresAt = new Date(status.pix_expires_at).getTime();
            if (Number.isFinite(expiresAt)) setPixExpiresAt(expiresAt);
          }
        }
        if (
          status.payment_status === "approved" ||
          status.payment_status === "paid" ||
          status.pedido_status === "pago" ||
          status.pedido_status === "paid"
        ) {
          setPaymentState("approved");
          setPaymentMessage("Pagamento aprovado! Pedido enviado para preparo.");
          trackEvent("order_paid", createdOrder.total, {
            order_id: createdOrder.id,
          });
          firePixelEvent("Purchase", {
            value: createdOrder.total,
            order_id: createdOrder.id,
          });
          const _tdPaid = getTrackingData();
          customerEventsApi
            .register({
              event_type: "order_paid",
              event_name: "Pagamento confirmado",
              order_id: createdOrder.id,
              customer_id: customer?.id ?? null,
              session_id: _tdPaid.session_id,
            })
            .catch(() => {});
          clearCart();
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          clearInterval(id);
          setTimeout(
            () => navigate(`/order-tracking?orderId=${createdOrder.id}`),
            1200,
          );
        } else if (
          status.payment_status === "rejected" ||
          status.pedido_status === "pagamento_recusado"
        ) {
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          setPaymentState("rejected");
          setPaymentMessage(
            "O Mercado Pago recusou o cartao de credito. Escolha PIX ou pagamento na entrega para continuar com este pedido.",
          );
          clearInterval(id);
        } else if (
          ["cancelled", "expired"].includes(status.payment_status) ||
          status.pedido_status === "pagamento_expirado"
        ) {
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          setPaymentState("expired");
          setPaymentMessage(
            "Pagamento expirado ou cancelado. Tente novamente.",
          );
          clearCart();
          clearInterval(id);
        }
      } catch {
        /* keep polling */
      }
    }, 8000);
    return () => clearInterval(id);
  }, [createdOrder, selectedPaymentMethod, clearCart, navigate]);

  // Countdown do PIX (30 min = 1800s)
  useEffect(() => {
    if (!pixExpiresAt) return;
    const tick = () => {
      const left = Math.max(0, Math.round((pixExpiresAt - Date.now()) / 1000));
      setPixSecondsLeft(left);
      if (left === 0) {
        setPaymentState("expired");
        setPaymentMessage(
          "PIX expirado. Gere um novo PIX, mude a forma de pagamento ou cancele o pedido.",
        );
        clearCart();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [pixExpiresAt, clearCart]);

  const promotionBlocksCoupons = cart.some(
    (item) => item.promotionApplied && item.promotionBlocksOtherCoupons,
  );
  const promotionFreeShipping = cart.some(
    (item) => item.promotionApplied && item.promotionFreeShipping,
  );
  const promotionGifts = useMemo<ApiCouponGift[]>(() => {
    const gifts = new Map<string, ApiCouponGift>();
    cart.forEach((item) => {
      if (
        !item.promotionApplied ||
        !item.promotionGiftEnabled ||
        !item.promotionGiftProductId ||
        !item.promotionGiftName
      )
        return;
      const key = `${item.promotionId ?? "promotion"}-${item.promotionGiftProductId}`;
      const quantity =
        Math.max(1, item.promotionGiftQuantity ?? 1) * item.quantity;
      const current = gifts.get(key);
      if (current) {
        current.quantity += quantity;
        return;
      }
      gifts.set(key, {
        product_id: item.promotionGiftProductId,
        name: item.promotionGiftName,
        icon: item.promotionGiftIcon ?? "🎁",
        quantity,
        unit_price: 0,
        original_price: 0,
        is_gift: true,
        gift_reason: "product_promotion",
        promotion_id: item.promotionId ?? null,
        promotion_name: item.promotionName ?? null,
      });
    });
    return Array.from(gifts.values());
  }, [cart]);

  useEffect(() => {
    if (!promotionBlocksCoupons || !couponApplied) return;
    setCouponCode("");
    setCouponDiscount(0);
    setCouponFreeShipping(false);
    setCouponGift(null);
    setCouponApplied(false);
    setCouponMsg(
      "Este carrinho tem produto em promocao que bloqueia outros cupons.",
    );
  }, [promotionBlocksCoupons, couponApplied]);

  if (!customer && !createdOrder) {
    const returnPath = safeCheckoutReturnPath(`${window.location.pathname}${window.location.search}${window.location.hash}`) || "/checkout";
    navigate(`/conta?redirect=${encodeURIComponent(returnPath)}`, { replace: true });
    return null;
  }

  if (cart.length === 0 && !createdOrder) {
    navigate("/");
    return null;
  }

  const deliveryFee = shippingResult?.shipping_price ?? 0;
  const shippingAvailable =
    !shippingLoading && !shippingError && shippingResult?.available === true;
  const deliveryFeeFinal =
    couponFreeShipping ||
    promotionFreeShipping ||
    deliveryMode === "pickup" ||
    shippingResult?.free
      ? 0
      : deliveryFee;
  const total =
    reviewedQuote?.total ?? cartSubtotal + deliveryFeeFinal - couponDiscount;

  const handleChange = (field: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
    if (apiError) setApiError("");
  };

  const validate = () => {
    const errs: Partial<typeof form> = {};
    if (!form.name.trim()) errs.name = "Nome obrigatorio";
    if (!form.phone.trim()) errs.phone = "Telefone obrigatorio";
    if (deliveryMode === "delivery") {
      if (!form.address.trim()) errs.address = "Endereco obrigatorio";
      if (!form.city.trim()) errs.city = "Cidade obrigatoria";
    }
    return errs;
  };

  const handleApplyCoupon = async () => {
    if (!couponCode.trim()) return;
    if (promotionBlocksCoupons) {
      setCouponMsg(
        "Este carrinho tem produto em promocao que bloqueia outros cupons.",
      );
      return;
    }
    setCouponMsg("");
    try {
      const result = await couponsApi.apply(
        couponCode.trim(),
        cartSubtotal,
        customer?.id,
        form.phone,
        deliveryFee,
      );
      if (result.valid) {
        setCouponDiscount(result.discount_amount);
        setCouponFreeShipping(result.free_shipping_applied);
        setCouponGift(result.gift);
        setCouponApplied(true);
        setCouponMsg(result.message);
      } else {
        setCouponDiscount(0);
        setCouponFreeShipping(false);
        setCouponGift(null);
        setCouponApplied(false);
        setCouponMsg(result.message);
      }
    } catch {
      setCouponMsg("Erro ao validar cupom.");
    }
  };

  const handleRemoveCoupon = () => {
    setCouponCode("");
    setCouponApplied(false);
    setCouponMsg("");
    setCouponDiscount(0);
    setCouponFreeShipping(false);
    setCouponGift(null);
  };

  const handleConfirm = async () => {
    if (paymentConfigLoading) {
      setApiError("Aguarde enquanto carregamos as formas de pagamento.");
      return;
    }
    const mustSchedule =
      strategicRequiresSchedule ||
      strategicNeedsScheduleWhileClosed ||
      (!!storeStatus &&
        !storeStatus.is_open &&
        storeStatus.allow_scheduled_orders);
    const campaignMayOrderWhileClosed =
      strategicAllowsClosedStore;
    if (
      storeStatus &&
      !storeStatus.is_open &&
      !storeStatus.allow_scheduled_orders &&
      !campaignMayOrderWhileClosed
    ) {
      setApiError(storeStatus.message || "Loja fechada no momento.");
      return;
    }
    if (mustSchedule && !scheduledFor) {
      setApiError(
        "Escolha um horario futuro disponivel para agendar o pedido.",
      );
      return;
    }
    if (!shippingAvailable && deliveryMode === "delivery") {
      setApiError(
        shippingError ||
          (shippingLoading
            ? "Aguarde o cálculo do frete."
            : shippingResult?.message ||
              "Informe o endereço completo e aguarde a confirmação do frete."),
      );
      return;
    }
    if (paymentMethods) {
      const pixDisabled = selectedPaymentMethod === "pix" && !pixAvailable;
      const cardDisabled =
        selectedPaymentMethod === "card" && !onlineCardAvailable;
      const deliveryDisabled =
        selectedPaymentMethod === "delivery" && !paymentMethods.accept_cash;
      if (pixDisabled || cardDisabled || deliveryDisabled) {
        setApiError("Forma de pagamento indisponivel no momento.");
        return;
      }
    }
    if (
      selectedPaymentMethod === "pix" &&
      pixNeedsDocument &&
      !validCpfCnpjDigits(pixCpfCnpj)
    ) {
      setApiError("Informe CPF ou CNPJ valido para gerar o Pix.");
      return;
    }
    if (
      selectedPaymentMethod === "delivery" &&
      deliveryPaymentMethod === "cash" &&
      cashNeedsChange
    ) {
      const changeFor = Number(cashChangeFor.replace(",", "."));
      if (!Number.isFinite(changeFor) || changeFor <= total) {
        setApiError("Informe um valor de troco maior que o total do pedido.");
        return;
      }
    }
    const newErrors = validate();
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      setApiError("Revise os campos destacados antes de finalizar o pedido.");
      return;
    }

    setLoading(true);
    setApiError("");
    trackEvent("checkout_start", cartSubtotal);
    firePixelEvent("InitiateCheckout", { value: cartSubtotal });
    const tracking = checkoutTrackingPayload();
    const ungroupedStrategicItems = cart.filter(
      (item) => item.strategicOfferId && !item.strategicGroup?.instanceId,
    );
    const strategicOfferIds = new Set(
      ungroupedStrategicItems
        .map((item) => item.strategicOfferId)
        .filter(Boolean),
    );
    const strategicOfferId =
      cart.length === 1 && strategicOfferIds.size === 1
        ? [...strategicOfferIds][0]
        : undefined;
    const strategicOfferGroups = cartGroups
      .filter(
        (
          group,
        ): group is Extract<
          (typeof cartGroups)[number],
          { kind: "strategic" }
        > => group.kind === "strategic",
      )
      .map((group) => ({
        offer_id: group.items[0].strategicOfferId!,
        campaign_version: group.strategic.campaignVersion,
        composition_revision: group.strategic.compositionRevision,
        quantity: group.strategic.quantity ?? 1,
        selections: group.items.map((item) => ({
          step_key: item.strategicGroup?.stepKey || "",
          item: checkoutItemFromCart(item),
        })),
      }));
    const changeFor = Number(cashChangeFor.replace(",", "."));
    const payload: CheckoutIn = {
      items: cartGroups.flatMap((group) => {
        if (group.kind === "strategic") return [];
        if (group.kind === "kit") {
          const first = group.items[0];
          const component = group.kit.components.find(
            (entry) => entry.productId === first.productId,
          );
          const kitQuantity =
            component && first.quantity % component.quantity === 0
              ? first.quantity / component.quantity
              : 0;
          if (!kitQuantity)
            throw new Error(
              "A composição do combo no carrinho é inválida. Remova e adicione o combo novamente.",
            );
          return {
            kit_id: group.kit.id,
            quantity: kitQuantity,
            selected_size: "Combo",
            flavor_division: 1,
            flavors: [],
            final_price: first.finalPrice,
            add_ons: [],
          };
        }
        return [checkoutItemFromCart(group.item)];
      }),
      delivery: {
        name: form.name,
        phone: form.phone,
        street: deliveryMode === "pickup" ? "Retirada no local" : form.address,
        city: form.city || "Retirada",
        neighborhood:
          deliveryMode === "pickup"
            ? undefined
            : form.neighborhood || undefined,
        zip_code:
          deliveryMode === "pickup" ? undefined : form.zip_code || undefined,
        complement: form.complement || undefined,
        distance_km:
          deliveryMode === "pickup"
            ? null
            : (shippingResult?.distance_km ?? null),
        is_pickup: deliveryMode === "pickup",
        is_scheduled: mustSchedule,
        scheduled_for: mustSchedule
          ? new Date(scheduledFor).toISOString()
          : null,
      },
      payment_method:
        selectedPaymentMethod === "pix"
          ? "pix"
          : selectedPaymentMethod === "card"
            ? cardFunction === "debit"
              ? "debit_card"
              : "credit_card"
            : "pay_on_delivery",
      ...(selectedPaymentMethod === "delivery"
        ? {
            delivery_payment_method: deliveryPaymentMethod,
            cash_needs_change:
              deliveryPaymentMethod === "cash" ? cashNeedsChange : null,
            cash_change_for:
              deliveryPaymentMethod === "cash" && cashNeedsChange
                ? changeFor
                : null,
          }
        : {}),
      ...tracking,
      ...(couponApplied && couponCode && !promotionBlocksCoupons
        ? { coupon_code: couponCode }
        : {}),
      ...(rouletteBenefitId ? { roulette_benefit_id: rouletteBenefitId } : {}),
      ...(customer ? { customer_id: customer.id } : {}),
      ...(strategicOfferId ? { strategic_offer_id: strategicOfferId } : {}),
      ...(strategicOfferGroups.length
        ? { strategic_offer_groups: strategicOfferGroups }
        : {}),
      entry_channel: "landing_page",
    };

    try {
      const quote = await ordersApi.quoteCheckout(payload);
      const quoteKey = JSON.stringify({
        payload,
        total: quote.total,
        prices: quote.items.map((item) => item.unit_price),
      });
      const changed =
        Math.abs(
          quote.total - (cartSubtotal + deliveryFeeFinal - couponDiscount),
        ) > 0.01;
      if (changed && reviewedQuote?.key !== quoteKey) {
        setReviewedQuote({
          key: quoteKey,
          total: quote.total,
          items: quote.items,
        });
        setApiError(
          `Os valores foram atualizados. Novo total: R$ ${quote.total.toFixed(2)}. Revise os valores abaixo e confirme novamente para continuar.`,
        );
        return;
      }
      let reservationId: string | undefined;
      if (
        mustSchedule &&
        strategicReservationCampaignId &&
        strategicReservationOfferId &&
        strategicReservationSlotId &&
        customer
      ) {
        const reservationKeyStorage = `telz:strategic-reservation:${strategicReservationCampaignId}:${strategicReservationOfferId}:${strategicReservationSlotId}:${customer.id}`;
        const idempotencyKey = sessionStorage.getItem(reservationKeyStorage) ?? crypto.randomUUID();
        sessionStorage.setItem(reservationKeyStorage, idempotencyKey);
        const reservation = await strategicCampaignsApi.createPublicReservation(
          strategicReservationCampaignId,
          {
            slot_id: strategicReservationSlotId,
            offer_id: strategicReservationOfferId,
            customer_reference: customer.id,
            quantity: strategicCartGroup?.strategic.quantity ?? 1,
            payment_mode: "no_payment",
            amount_total: quote.total,
            amount_paid: 0,
            hold_minutes: 15,
            idempotency_key: idempotencyKey,
          },
        );
        reservationId = reservation.id;
      }
      const order = await ordersApi.checkout({
        ...payload,
        ...(reservationId ? { reservation_id: reservationId } : {}),
        expected_total: quote.total,
      });
      trackEvent("order_created", order.total, { order_id: order.id });
      const _td = getTrackingData();
      customerEventsApi
        .register({
          event_type: "order_created",
          event_name: "Pedido criado",
          order_id: order.id,
          customer_id: customer?.id ?? null,
          session_id: _td.session_id,
        })
        .catch(() => {});
      setCreatedOrder(order);
      setPayment(null);
      if (selectedPaymentMethod === "pix") {
        sessionStorage.setItem(LOCKED_ORDER_KEY, order.id);
        setPaymentState("loading");
        setPaymentMessage("Gerando PIX seguro...");
        const pixPayment = await paymentsApi.createPix(
          order.id,
          order.total,
          pixNeedsDocument ? pixDocument : undefined,
        );
        setPayment(pixPayment);
        setPixExpiresAt(paymentExpiryMs(pixPayment));
        setPaymentState("pending");
        setPaymentMessage(
          pixPayment.qr_code_text
            ? "PIX gerado. Pague pelo QR Code ou copia-e-cola."
            : `PIX criado. Aguardando retorno do QR Code do ${pixGatewayName}.`,
        );
      } else {
        if (selectedPaymentMethod === "card") {
          sessionStorage.setItem(LOCKED_ORDER_KEY, order.id);
          setPaymentState("pending");
          setPaymentMessage("Preencha os dados do cartao para concluir.");
        } else {
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          setPaymentState("approved");
          setPaymentMessage(
            "Pedido finalizado. O pagamento sera feito na entrega.",
          );
          navigate(`/order-tracking?orderId=${order.id}`, { replace: true });
          clearCart();
          return;
        }
      }
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Erro ao criar pedido. Tente novamente.";
      if (
        msg.includes("Conta não encontrada") ||
        msg.includes("CustomerNotFound")
      ) {
        customerLogout();
        navigate("/conta?redirect=/checkout", { replace: true });
        return;
      }
      setApiError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleCardPay = async () => {
    if (!createdOrder) return;
    setCardError("");
    if (!selectedCardAvailable) {
      setCardError(cardUnavailableReason);
      return;
    }
    setCardSubmitting(true);
    let submittedSensitiveCardData = false;
    try {
      const [expMonth, expYearShort] = cardExpiry.split("/");
      const expYear =
        expYearShort?.length === 2 ? `20${expYearShort}` : expYearShort;
      const cardDigits = cardNumber.replace(/\s/g, "");
      const cpfDigits = cardCpf.replace(/\D/g, "");

      if (isAsaasCard) {
        const postalCode = documentDigits(form.zip_code);
        const addressNumber = addressNumberFrom(form.address);
        if (!validCpfCnpjDigits(cardCpf)) {
          setCardError("Informe CPF ou CNPJ valido do titular do cartao.");
          return;
        }
        if (postalCode.length !== 8 || !addressNumber) {
          setCardError(
            "Informe CEP e numero do endereco para validar o titular no ASAAS.",
          );
          return;
        }

        submittedSensitiveCardData = true;
        const phoneDigits = documentDigits(form.phone);
        const holderInfo: ApiAsaasCreditCardPaymentInput["creditCardHolderInfo"] =
          {
            name: cardName.trim(),
            email:
              customer?.email ||
              `cliente.${createdOrder.id.slice(0, 8).toLowerCase()}@delivery.moschettieri.com.br`,
            cpfCnpj: cpfDigits,
            postalCode,
            addressNumber,
            addressComplement: form.complement || null,
            phone: phoneDigits || null,
            mobilePhone: phoneDigits || null,
          };

        const createdPayment = await paymentsApi.createAsaasCreditCard(
          createdOrder.id,
          {
            amount: createdOrder.total,
            installments: cardInstallments,
            creditCard: {
              holderName: cardName.trim(),
              number: cardDigits,
              expiryMonth: expMonth,
              expiryYear: expYear,
              ccv: cardCvv,
            },
            creditCardHolderInfo: holderInfo,
          },
        );

        setPayment(createdPayment);
        if (
          createdPayment.status === "rejected" ||
          createdPayment.status === "cancelled"
        ) {
          setPaymentState("rejected");
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          setPaymentMessage(
            "O ASAAS recusou o cartao. Revise os dados ou escolha outra forma de pagamento.",
          );
        } else {
          setPaymentState("pending");
          setPaymentMessage(
            "Pagamento enviado ao ASAAS. Aguardando confirmacao do banco.",
          );
        }
        return;
      }

      if (isPagarmeCard) {
        const publicKey = creditCardConfig?.public_key?.trim();
        if (!publicKey)
          throw new Error("Chave publica Pagar.me nao configurada.");
        submittedSensitiveCardData = true;
        const token = await paymentsApi.tokenizePagarmeCard(publicKey, {
          number: cardDigits,
          holder_name: cardName.trim(),
          exp_month: expMonth,
          exp_year: expYear,
          cvv: cardCvv,
        });
        const createdPayment = await paymentsApi.createPagarmeCreditCard(
          createdOrder.id,
          token.id,
          cardInstallments,
        );
        setPayment(createdPayment);
        if (
          createdPayment.status === "rejected" ||
          createdPayment.status === "cancelled"
        ) {
          setPaymentState("rejected");
          sessionStorage.removeItem(LOCKED_ORDER_KEY);
          setPaymentMessage(
            "O Pagar.me recusou o cartao. Revise os dados ou escolha outra forma de pagamento.",
          );
        } else {
          setPaymentState("pending");
          setPaymentMessage(
            "Pagamento enviado ao Pagar.me. Aguardando confirmacao do banco.",
          );
        }
        return;
      }

      if (!window.MercadoPago) {
        await new Promise<void>((resolve, reject) => {
          const existing = document.querySelector<HTMLScriptElement>(
            "script[src='https://sdk.mercadopago.com/js/v2']",
          );
          if (existing) {
            existing.addEventListener("load", () => resolve(), { once: true });
            return;
          }
          const s = document.createElement("script");
          s.src = "https://sdk.mercadopago.com/js/v2";
          s.onload = () => resolve();
          s.onerror = () => reject(new Error("SDK Mercado Pago indisponivel."));
          document.head.appendChild(s);
        });
      }
      const { public_key: publicKey } = await paymentsApi.publicKey();
      if (!publicKey) throw new Error("Chave publica nao configurada.");
      if (!window.MercadoPago) throw new Error("SDK nao carregado.");

      const mp = new window.MercadoPago(publicKey, { locale: "pt-BR" });

      const bin = cardNumber.replace(/\s/g, "").slice(0, 6);
      let paymentMethodId = "";
      let paymentTypeId =
        cardFunction === "debit" ? "debit_card" : "credit_card";
      try {
        const methods = await mp.getPaymentMethods({ bin });
        if (methods.results?.length) {
          const preferred =
            methods.results.find((m) => m.payment_type_id === paymentTypeId) ??
            methods.results[0];
          paymentMethodId = preferred.id;
          paymentTypeId = preferred.payment_type_id;
        }
      } catch {
        /* será omitido do body se vazio */
      }

      submittedSensitiveCardData = true;
      const token = await mp.createCardToken({
        cardNumber: cardDigits,
        cardholderName: cardName.trim(),
        cardExpirationMonth: expMonth,
        cardExpirationYear: expYear,
        securityCode: cardCvv,
        identificationType: cpfDigits.length > 11 ? "CNPJ" : "CPF",
        identificationNumber: cpfDigits,
      });

      const createdPayment = await paymentsApi.createFromBrick(
        createdOrder.id,
        {
          token: token.id,
          ...(paymentMethodId ? { payment_method_id: paymentMethodId } : {}),
          payment_type_id: paymentTypeId,
          installments: cardFunction === "credit" ? cardInstallments : 1,
          transaction_amount: createdOrder.total,
          payer: {
            email: `cliente.${createdOrder.id.slice(0, 8)}@delivery.moschettieri.com.br`,
            ...(cpfDigits
              ? { identification: { type: "CPF", number: cpfDigits } }
              : {}),
          },
        },
      );

      setPayment(createdPayment);
      if (
        createdPayment.status === "rejected" ||
        createdPayment.status === "cancelled"
      ) {
        setPaymentState("rejected");
        sessionStorage.removeItem(LOCKED_ORDER_KEY);
        setPaymentMessage(
          "O Mercado Pago recusou o cartao de credito. Escolha PIX ou pagamento na entrega para continuar com este pedido.",
        );
      } else {
        setPaymentState("pending");
        setPaymentMessage(
          "Pagamento enviado. Aguardando confirmacao do banco.",
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setCardError(
        msg ||
          "Erro ao processar cartao. Verifique os dados e tente novamente.",
      );
    } finally {
      if (submittedSensitiveCardData) {
        setCardNumber("");
        setCardName("");
        setCardExpiry("");
        setCardCvv("");
        setCardCpf("");
      }
      setCardSubmitting(false);
    }
  };

  const handleSwitchToPix = async () => {
    if (!createdOrder) return;
    if (pixNeedsDocument && !validCpfCnpjDigits(pixCpfCnpj || cardCpf)) {
      setPaymentState("error");
      setPaymentMessage("Informe CPF ou CNPJ valido para gerar o Pix.");
      return;
    }
    setSelectedPaymentMethod("pix");
    sessionStorage.setItem(LOCKED_ORDER_KEY, createdOrder.id);
    setPaymentState("loading");
    setPaymentMessage("Gerando PIX seguro...");
    setCardError("");
    try {
      const pixPayment = await paymentsApi.createPix(
        createdOrder.id,
        createdOrder.total,
        pixNeedsDocument ? pixDocument : undefined,
      );
      setPayment(pixPayment);
      setPixExpiresAt(paymentExpiryMs(pixPayment));
      setPaymentState("pending");
      setPaymentMessage(
        pixPayment.qr_code_text
          ? "PIX gerado. Pague pelo QR Code ou copia-e-cola."
          : `PIX criado. Aguardando retorno do QR Code do ${pixGatewayName}.`,
      );
    } catch (err) {
      setPaymentState("error");
      setPaymentMessage(
        err instanceof Error
          ? err.message
          : "Erro ao gerar PIX. Tente novamente.",
      );
    }
  };

  const handleSwitchToPayOnDelivery = async () => {
    if (!createdOrder) return;
    if (deliveryPaymentMethod === "cash" && cashNeedsChange) {
      const changeFor = Number(cashChangeFor.replace(",", "."));
      if (!Number.isFinite(changeFor) || changeFor <= createdOrder.total) {
        setPaymentMessage(
          "Informe um valor de troco maior que o total do pedido.",
        );
        return;
      }
    }
    setSelectedPaymentMethod("delivery");
    setPaymentState("loading");
    setPaymentMessage("Alterando para pagamento na entrega...");
    setCardError("");
    try {
      const deliveryPayment = await paymentsApi.switchToPayOnDelivery(
        createdOrder.id,
        {
          delivery_payment_method: deliveryPaymentMethod,
          cash_needs_change:
            deliveryPaymentMethod === "cash" ? cashNeedsChange : null,
          cash_change_for:
            deliveryPaymentMethod === "cash" && cashNeedsChange
              ? Number(cashChangeFor.replace(",", "."))
              : null,
        },
      );
      setPayment(deliveryPayment);
      sessionStorage.removeItem(LOCKED_ORDER_KEY);
      setPaymentState("approved");
      setPaymentMessage(
        "Pedido confirmado. O pagamento sera feito na entrega.",
      );
      clearCart();
      setTimeout(
        () => navigate(`/order-tracking?orderId=${createdOrder.id}`),
        900,
      );
    } catch (err) {
      setSelectedPaymentMethod("card");
      setPaymentState("rejected");
      setPaymentMessage(
        err instanceof Error
          ? err.message
          : "Nao foi possivel alterar para pagamento na entrega.",
      );
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-surface-01 to-surface-00">
      <div className="bg-brand-dark px-4 py-3 flex justify-between items-center sticky top-0 z-30">
        <button
          onClick={() => navigate("/cart")}
          className="translate-y-4 text-parchment hover:text-cream transition-colors lg:translate-y-2"
        >
          <ChevronLeft size={24} />
        </button>
        <button
          onClick={() => navigate("/")}
          aria-label="Ir para a home da loja"
          className="translate-y-4 lg:translate-y-2"
        >
          <MoschettieriLogo className="text-cream text-base scale-[1.31] origin-center" />
        </button>
        <div className="w-6" />
      </div>

      <div className="px-4 pt-6 pb-36 space-y-6">
        {strategicRequiresSchedule ||
        strategicNeedsScheduleWhileClosed ||
        (storeStatus &&
          !storeStatus.is_open &&
          storeStatus.allow_scheduled_orders)
          ? !createdOrder && (
              <section className="bg-surface-02 border border-surface-03 rounded-xl p-4">
                <h2 className="text-cream font-bold text-lg mb-2 flex items-center gap-2">
                  <Clock size={20} className="text-gold" />
                  Pedido agendado
                </h2>
                <p className="text-stone text-sm mb-3">
                  {strategicRequiresSchedule
                    ? "Esta campanha exige pedido antecipado em horario futuro."
                    : "A loja esta fechada, mas aceita pedidos agendados para horarios disponiveis."}
                </p>
                <input
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                  className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream outline-none focus:border-gold"
                />
              </section>
            )
          : null}

        <section>
          <h2 className="text-cream font-bold text-lg mb-3 flex items-center gap-2">
            <Truck size={20} className="text-gold" />
            Tipo de entrega
          </h2>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: "delivery", label: "Delivery", icon: Truck },
                { value: "pickup", label: "Retirada", icon: Store },
              ] as { value: DeliveryMode; label: string; icon: LucideIcon }[]
            ).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                onClick={() => setDeliveryMode(value)}
                disabled={!!createdOrder}
                className={`flex flex-col items-center gap-1 py-3 rounded-xl border text-sm font-medium transition-colors ${
                  deliveryMode === value
                    ? "border-gold bg-gold/10 text-gold-light"
                    : "border-surface-03 bg-surface-02 text-stone hover:border-brand-mid"
                }`}
              >
                <Icon size={18} />
                {label}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-cream font-bold text-lg mb-4 flex items-center gap-2">
            {deliveryMode === "delivery" ? (
              <MapPin size={20} className="text-gold" />
            ) : (
              <User size={20} className="text-gold" />
            )}
            {deliveryMode === "delivery" ? c.deliveryTitle : "Seus dados"}
          </h2>
          <div className="space-y-3">
            <Field
              icon={User}
              placeholder={c.fields.name}
              value={form.name}
              disabled={!!createdOrder}
              onChange={(v) => handleChange("name", v)}
              error={errors.name}
            />
            <Field
              icon={Phone}
              placeholder={c.fields.phone}
              value={form.phone}
              disabled={!!createdOrder}
              onChange={(v) => handleChange("phone", v)}
              error={errors.phone}
            />
            {deliveryMode === "delivery" && (
              <>
                {/* Saved address selector */}
                {savedAddresses.length > 0 && !createdOrder && (
                  <div className="space-y-2">
                    <p className="text-stone text-xs font-medium ml-0.5">
                      Escolher endereço
                    </p>
                    <div className="space-y-2">
                      {savedAddresses.map((addr) => (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() => applyAddress(addr.id)}
                          className={`w-full flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                            selectedAddressId === addr.id
                              ? "border-gold bg-gold/10"
                              : "border-surface-03 bg-surface-02 hover:border-brand-mid"
                          }`}
                        >
                          <MapPin
                            size={14}
                            className={`mt-0.5 flex-shrink-0 ${selectedAddressId === addr.id ? "text-gold" : "text-stone"}`}
                          />
                          <div className="flex-1 min-w-0">
                            {addr.label && (
                              <p className="text-gold text-xs font-semibold leading-none mb-0.5">
                                {addr.label}
                              </p>
                            )}
                            <p className="text-cream text-xs break-words">
                              {addr.street}
                              {addr.number ? `, ${addr.number}` : ""}
                            </p>
                            <p className="text-stone text-[11px] break-words">
                              {[addr.neighborhood, addr.city, addr.zip_code]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                          </div>
                          {selectedAddressId === addr.id && (
                            <Check
                              size={14}
                              className="text-gold flex-shrink-0 mt-0.5"
                            />
                          )}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => applyAddress("new")}
                        className={`w-full flex items-center gap-2 p-3 rounded-xl border text-left transition-all ${
                          selectedAddressId === "new"
                            ? "border-gold bg-gold/10"
                            : "border-dashed border-surface-03 hover:border-brand-mid"
                        }`}
                      >
                        <span className="text-gold text-lg leading-none">
                          +
                        </span>
                        <span className="text-stone text-xs">
                          Novo endereço
                        </span>
                      </button>
                    </div>
                  </div>
                )}
                {/* Address form — always visible for guests, visible when "new" selected for logged-in */}
                {(savedAddresses.length === 0 ||
                  selectedAddressId === "new" ||
                  !customer) && (
                  <>
                    <Field
                      icon={Home}
                      placeholder={c.fields.address}
                      value={form.address}
                      disabled={!!createdOrder}
                      onChange={(v) => handleChange("address", v)}
                      error={errors.address}
                    />
                    <Field
                      icon={MapPin}
                      placeholder="Bairro"
                      value={form.neighborhood}
                      disabled={!!createdOrder}
                      onChange={(v) => handleChange("neighborhood", v)}
                    />
                    <Field
                      icon={MapPin}
                      placeholder={c.fields.city}
                      value={form.city}
                      disabled={!!createdOrder}
                      onChange={(v) => handleChange("city", v)}
                      error={errors.city}
                    />
                    <Field
                      icon={Hash}
                      placeholder="CEP (opcional)"
                      value={form.zip_code}
                      disabled={!!createdOrder}
                      onChange={(v) => handleChange("zip_code", v)}
                    />
                    <Field
                      icon={Home}
                      placeholder={c.fields.complement}
                      value={form.complement}
                      disabled={!!createdOrder}
                      onChange={(v) => handleChange("complement", v)}
                    />
                  </>
                )}
              </>
            )}
          </div>
        </section>

        {deliveryMode === "delivery" && shippingLoading && (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-stone"
          >
            <Loader2 size={16} className="animate-spin" /> Calculando frete para
            este endereço...
          </p>
        )}
        {deliveryMode === "delivery" && shippingError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300"
          >
            <p>{shippingError}</p>
            <button
              type="button"
              className="mt-2 min-h-11 rounded-lg border px-3 font-bold"
              onClick={() => setShippingRetry((value) => value + 1)}
            >
              Tentar calcular novamente
            </button>
          </div>
        )}
        {shippingResult && (
          <div
            className={`rounded-xl px-4 py-3 flex items-start gap-3 ${
              !shippingResult.available
                ? "bg-red-500/10 border border-red-500/30"
                : shippingResult.free
                  ? "bg-green-500/10 border border-green-500/30"
                  : "bg-surface-02 border border-surface-03"
            }`}
          >
            {shippingLoading ? (
              <Loader2
                size={16}
                className="text-stone animate-spin mt-0.5 flex-shrink-0"
              />
            ) : !shippingResult.available ? (
              <AlertCircle
                size={16}
                className="text-red-400 mt-0.5 flex-shrink-0"
              />
            ) : (
              <Check
                size={16}
                className="text-green-400 mt-0.5 flex-shrink-0"
              />
            )}
            <div className="flex-1">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <p
                  className={`min-w-0 break-words text-sm font-medium ${!shippingResult.available ? "text-red-400" : shippingResult.free ? "text-green-400" : "text-cream"}`}
                >
                  {!shippingResult.available
                    ? shippingResult.message || "Regiao nao atendida"
                    : shippingResult.free
                      ? "Frete gratis"
                      : `R$ ${shippingResult.shipping_price.toFixed(2)}`}
                </p>
                {shippingResult.available &&
                  shippingResult.estimated_time > 0 && (
                    <div className="flex shrink-0 items-center gap-1 text-stone text-xs">
                      <Clock size={12} />
                      <span>{shippingResult.estimated_time} min</span>
                    </div>
                  )}
              </div>
            </div>
          </div>
        )}

        {!createdOrder && (
          <section>
            <h2 className="text-cream font-bold text-lg mb-3 flex items-center gap-2">
              <Tag size={20} className="text-gold" />
              Cupom de desconto
            </h2>
            {promotionBlocksCoupons && (
              <p className="text-amber-300 text-xs mb-2">
                Produto em promocao neste carrinho bloqueia outros cupons.
              </p>
            )}
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Codigo do cupom"
                value={couponCode}
                onChange={(e) => {
                  setCouponCode(e.target.value.toUpperCase());
                  setCouponApplied(false);
                  setCouponMsg("");
                  setCouponDiscount(0);
                  setCouponFreeShipping(false);
                  setCouponGift(null);
                }}
                disabled={promotionBlocksCoupons}
                className="flex-1 bg-surface-02 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/70 outline-none focus:border-gold text-sm uppercase"
              />
              <button
                onClick={couponApplied ? handleRemoveCoupon : handleApplyCoupon}
                disabled={
                  promotionBlocksCoupons ||
                  (!couponApplied && !couponCode.trim())
                }
                className="px-4 py-3 bg-gold hover:bg-gold/90 rounded-xl text-cream font-bold text-sm transition-colors disabled:opacity-50"
              >
                {couponApplied ? "Remover" : "Aplicar"}
              </button>
            </div>
            {couponMsg && (
              <p
                className={`text-xs mt-2 ml-1 ${couponApplied ? "text-green-400" : "text-red-400"}`}
              >
                {couponMsg}
              </p>
            )}
          </section>
        )}

        {!createdOrder && (
          <section>
            <h2 className="text-cream font-bold text-lg mb-3 flex items-center gap-2">
              {selectedPaymentMethod === "pix" ? (
                <QrCode size={20} className="text-gold" />
              ) : selectedPaymentMethod === "card" ? (
                <CreditCard size={20} className="text-gold" />
              ) : (
                <Banknote size={20} className="text-gold" />
              )}
              Forma de pagamento
            </h2>
            <p className="mb-3 rounded-xl border border-surface-03 bg-surface-02 px-3 py-2 text-xs leading-relaxed text-parchment">
              {selectedPaymentMethod === "pix"
                ? `Pagamento Pix seguro via ${pixGatewayName}. Seus dados sao protegidos durante toda a transacao.`
                : selectedPaymentMethod === "card"
                  ? `Pagamento com cartao seguro via ${cardGatewayName}. Nao armazenamos os dados do seu cartao.`
                  : "Pagamento realizado na entrega do pedido."}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    value: "pix",
                    label: "PIX",
                    icon: QrCode,
                    helper: "QR Code na tela",
                  },
                  {
                    value: "card",
                    label: "Cartao",
                    icon: CreditCard,
                    helper: "Credito ou debito",
                  },
                  {
                    value: "delivery",
                    label: "Na entrega",
                    icon: Banknote,
                    helper: "Cartao ou dinheiro",
                  },
                ] as {
                  value: SelectedPaymentMethod;
                  label: string;
                  icon: LucideIcon;
                  helper: string;
                }[]
              ).map(({ value, label, icon: Icon, helper }) => {
                const disabled =
                  paymentConfigLoading ||
                  (value === "pix"
                    ? !pixAvailable
                    : value === "card"
                      ? paymentMethods
                        ? !onlineCardAvailable
                        : false
                      : paymentMethods?.accept_cash === false);
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => !disabled && setSelectedPaymentMethod(value)}
                    disabled={disabled}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      selectedPaymentMethod === value
                        ? "border-gold bg-gold/10 text-gold-light"
                        : "border-surface-03 bg-surface-02 text-stone hover:border-brand-mid"
                    }`}
                  >
                    <Icon size={20} className="flex-shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-sm font-bold">{label}</span>
                      <span className="block text-xs opacity-80">
                        {paymentConfigLoading
                          ? "Carregando..."
                          : disabled
                            ? "Indisponivel"
                            : helper}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {selectedPaymentMethod === "pix" && pixNeedsDocument && (
              <div className="mt-3">
                <Field
                  icon={Hash}
                  placeholder="CPF/CNPJ para gerar o Pix"
                  value={pixCpfCnpj}
                  disabled={!!createdOrder}
                  onChange={(v) => setPixCpfCnpj(formatCpfCnpj(v))}
                  error={
                    pixCpfCnpj && !validCpfCnpjDigits(pixCpfCnpj)
                      ? "Informe 11 ou 14 digitos."
                      : undefined
                  }
                />
              </div>
            )}
            {selectedPaymentMethod === "delivery" && (
              <div className="mt-3 rounded-xl border border-surface-03 bg-surface-02 p-3">
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { value: "card", label: "Cartao" },
                      { value: "cash", label: "Dinheiro" },
                    ] as { value: DeliveryPaymentMethod; label: string }[]
                  ).map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setDeliveryPaymentMethod(value)}
                      className={`rounded-xl border px-3 py-2 text-sm font-bold transition-colors ${
                        deliveryPaymentMethod === value
                          ? "border-gold bg-gold/10 text-gold-light"
                          : "border-surface-03 bg-surface-03 text-stone"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {deliveryPaymentMethod === "cash" && (
                  <div className="mt-3 space-y-3">
                    <label className="flex items-center gap-2 text-sm font-semibold text-parchment">
                      <input
                        type="checkbox"
                        checked={cashNeedsChange}
                        onChange={(e) => setCashNeedsChange(e.target.checked)}
                        className="h-4 w-4 accent-gold"
                      />
                      Vou precisar de troco
                    </label>
                    {cashNeedsChange && (
                      <input
                        type="text"
                        inputMode="decimal"
                        value={cashChangeFor}
                        onChange={(e) =>
                          setCashChangeFor(
                            e.target.value.replace(/[^\d,.]/g, ""),
                          )
                        }
                        placeholder="Troco para quanto?"
                        className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm"
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        <section>
          <h2 className="text-cream font-bold text-lg mb-4">
            {c.summaryTitle}
          </h2>
          <div className="space-y-3">
            {cartGroups.map((group) => {
              const items = group.kind === "item" ? [group.item] : group.items;
              const item = items[0];
              const total = items.reduce((sum, current) => {
                return sum + current.finalPrice * current.quantity;
              }, 0);
              const isMulti = item.flavorDivision > 1;
              const displayName =
                group.kind === "kit"
                  ? group.kit.name
                  : group.kind === "strategic"
                    ? group.strategic.name
                    : isMulti
                      ? item.flavors.map((f) => f.name).join(" + ")
                      : item.productData.name;
              const iconSrc = item.flavors[0]?.icon ?? item.productData.icon;
              const hasImage = isAssetUrl(iconSrc);
              return (
                <div
                  key={group.key}
                  className="bg-surface-02 rounded-xl p-4 flex min-w-0 items-center gap-4"
                >
                  <div className="w-12 h-12 rounded-xl bg-surface-03 flex-shrink-0 flex items-center justify-center text-xl overflow-hidden">
                    {hasImage ? (
                      <img
                        src={resolveAssetUrl(iconSrc)}
                        alt={displayName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>{iconSrc || "🍕"}</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-cream font-semibold text-sm break-words">
                      {displayName}
                    </p>
                    {group.kind === "kit" ? (
                      <>
                        <p className="text-gold-light text-[11px] font-semibold mt-0.5">
                          Kit promocional · composição fechada
                        </p>
                        <ul className="text-stone text-[11px] mt-1 space-y-0.5">
                          {group.kit.components.map((component) => (
                            <li key={`${group.key}-${component.productId}`}>
                              {component.quantity}x {component.name}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : group.kind === "strategic" ? (
                      <>
                        <p className="mt-0.5 text-[11px] font-semibold text-gold-light">
                          Oferta estratégica · unidade comercial
                        </p>
                        <ul className="mt-1 space-y-0.5 text-[11px] text-stone">
                          {group.items.map((component) => (
                            <li key={component.cartItemId}>
                              {component.quantity}x {component.productData.name}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <>
                        <p className="text-stone text-xs">
                          {item.quantity}x - {pizzaSizeLabel(item.selectedSize)}
                        </p>
                        {item.selectedOptions.length > 0 && (
                          <p className="text-stone text-[11px] mt-0.5">
                            {item.selectedOptions
                              .map(
                                (option) =>
                                  `${option.groupName}: ${option.label}${option.quantity && option.quantity > 1 ? ` (${option.quantity}x)` : ""}`,
                              )
                              .join(" · ")}
                          </p>
                        )}
                      </>
                    )}
                    {group.kind === "item" &&
                      item.promotionApplied &&
                      item.promotionName && (
                        <p className="text-emerald-300 text-[11px] font-semibold mt-0.5">
                          {item.promotionName} aplicada
                        </p>
                      )}
                  </div>
                  <p className="text-gold font-bold text-sm flex-shrink-0">
                    R$ {total.toFixed(2)}
                  </p>
                </div>
              );
            })}
            {couponGift && (
              <div className="bg-green-500/10 rounded-xl p-4 flex items-center gap-4 border border-green-500/30">
                <div className="w-12 h-12 rounded-xl bg-surface-03 flex-shrink-0 flex items-center justify-center text-xl overflow-hidden">
                  {isAssetUrl(couponGift.icon) ? (
                    <img
                      src={resolveAssetUrl(couponGift.icon)}
                      alt={couponGift.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span>{couponGift.icon || "🎁"}</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <p className="text-cream font-semibold text-sm truncate">
                      {couponGift.name}
                    </p>
                    <span className="rounded-full bg-green-500/20 px-2 py-0.5 text-[10px] font-bold text-green-300">
                      Brinde
                    </span>
                  </div>
                  <p className="text-stone text-xs">
                    {couponGift.quantity}x - Cupom {couponGift.coupon_code}
                  </p>
                </div>
                <p className="text-green-400 font-bold text-sm flex-shrink-0">
                  R$ 0,00
                </p>
              </div>
            )}
            {promotionGifts.map((gift) => (
              <div
                key={`${gift.promotion_id}-${gift.product_id}`}
                className="bg-green-500/10 rounded-xl p-4 flex items-center gap-4 border border-green-500/30"
              >
                <div className="w-12 h-12 rounded-xl bg-surface-03 flex-shrink-0 flex items-center justify-center text-xl overflow-hidden">
                  {isAssetUrl(gift.icon) ? (
                    <img
                      src={resolveAssetUrl(gift.icon)}
                      alt={gift.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span>{gift.icon || "🎁"}</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <p className="text-cream font-semibold text-sm truncate">
                      {gift.name}
                    </p>
                    <span className="rounded-full bg-green-500/20 px-2 py-0.5 text-[10px] font-bold text-green-300">
                      Brinde
                    </span>
                  </div>
                  <p className="text-stone text-xs">
                    {gift.quantity}x - Promocao {gift.promotion_name}
                  </p>
                </div>
                <p className="text-green-400 font-bold text-sm flex-shrink-0">
                  R$ 0,00
                </p>
              </div>
            ))}

            <div className="bg-surface-02 rounded-xl p-4 space-y-3 border border-surface-03">
              <Line label="Subtotal:" value={`R$ ${cartSubtotal.toFixed(2)}`} />
              <Line
                label="Taxa de entrega:"
                value={
                  deliveryMode === "delivery" && !shippingAvailable
                    ? "A confirmar"
                    : deliveryFeeFinal === 0
                      ? "Gratis"
                      : `R$ ${deliveryFee.toFixed(2)}`
                }
              />
              {promotionFreeShipping && (
                <Line label="Frete gratis da promocao:" value="Aplicado" good />
              )}
              {couponDiscount > 0 && (
                <Line
                  label="Desconto cupom:"
                  value={`-R$ ${couponDiscount.toFixed(2)}`}
                  good
                />
              )}
              <div className="border-t border-surface-03 pt-3 flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 break-words text-cream font-bold">
                  Total:
                </span>
                <span className="text-gold font-bold text-lg">
                  R$ {Math.max(0, total).toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        </section>

        {createdOrder && (
          <section className="bg-surface-02 rounded-xl p-4 border border-surface-03">
            <h2 className="text-cream font-bold text-lg mb-3">
              {selectedPaymentMethod === "delivery"
                ? "Pagamento na entrega"
                : selectedPaymentMethod === "pix"
                  ? `Pagamento Pix ${pixGatewayName}`
                  : "Pagamento Mercado Pago"}
            </h2>
            <p className={`text-sm mb-3 ${statusClass(paymentState)}`}>
              {paymentMessage || "Aguardando pagamento."}
            </p>
            {selectedPaymentMethod === "delivery" ? (
              <div className="rounded-xl border border-gold/25 bg-gold/10 px-4 py-3 text-sm text-parchment">
                {deliveryPaymentMethod === "cash"
                  ? cashNeedsChange
                    ? `Pagamento em dinheiro. Troco para R$ ${Number(cashChangeFor.replace(",", ".")).toFixed(2)}.`
                    : "Pagamento em dinheiro sem troco."
                  : "Pagamento com cartao na entrega."}
              </div>
            ) : selectedPaymentMethod === "pix" ? (
              <div className="space-y-4">
                {/* Timer de validade do PIX */}
                {paymentState === "pending" &&
                  pixSecondsLeft !== null &&
                  pixSecondsLeft > 0 && (
                    <div
                      className={`flex items-center justify-between rounded-xl px-4 py-2 text-xs font-medium ${
                        pixSecondsLeft < 300
                          ? "bg-red-500/10 border border-red-500/30 text-red-400"
                          : "bg-surface-03 text-stone"
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <Clock size={12} />
                        Validade do PIX
                      </span>
                      <span
                        className={`font-mono font-bold ${pixSecondsLeft < 300 ? "text-red-400" : "text-cream"}`}
                      >
                        {String(Math.floor(pixSecondsLeft / 60)).padStart(
                          2,
                          "0",
                        )}
                        :{String(pixSecondsLeft % 60).padStart(2, "0")}
                      </span>
                    </div>
                  )}

                {/* PIX expirado */}
                {paymentState === "expired" && (
                  <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-4 space-y-3">
                    <p className="text-red-400 text-sm font-semibold flex items-center gap-2">
                      <AlertCircle size={16} />
                      PIX expirado sem pagamento.
                    </p>
                    <p className="text-stone text-xs">
                      O pedido foi cancelado automaticamente. Você pode fazer um
                      novo pedido quando quiser.
                    </p>
                    <button
                      onClick={() => navigate("/")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold hover:bg-gold/90 active:scale-95 text-cream font-bold py-3 transition-colors text-sm"
                    >
                      Voltar à loja
                    </button>
                  </div>
                )}

                {paymentState !== "expired" && (
                  <>
                    {displayPixQrCode && paymentState !== "approved" && (
                      <div className="mx-auto w-full max-w-[260px] rounded-xl bg-white p-3">
                        <img
                          src={displayPixQrCode}
                          alt="QR Code PIX"
                          className="h-auto w-full rounded-lg"
                        />
                      </div>
                    )}
                    {displayPixPayload && paymentState !== "approved" && (
                      <div className="space-y-2">
                        <label className="text-xs font-medium text-stone">
                          Codigo copia-e-cola
                        </label>
                        <textarea
                          readOnly
                          value={displayPixPayload}
                          rows={4}
                          className="w-full resize-none rounded-xl border border-surface-03 bg-surface-03 px-3 py-2 text-xs text-cream outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            navigator.clipboard?.writeText(displayPixPayload)
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold px-4 py-3 text-sm font-bold text-cream transition-colors hover:bg-gold/90"
                        >
                          <Copy size={16} />
                          Copiar codigo PIX
                        </button>
                      </div>
                    )}
                    {paymentState !== "loading" &&
                      !displayPixPayload &&
                      paymentState !== "approved" && (
                        <div className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
                          O {pixGatewayName} ainda nao retornou o QR Code. A
                          tela continua verificando o pagamento.
                        </div>
                      )}
                  </>
                )}
              </div>
            ) : (
              paymentState !== "approved" && (
                <div className="space-y-3">
                  {/* Cartão recusado — oferecer PIX */}
                  {paymentState === "rejected" && (
                    <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-4 space-y-3">
                      <p className="text-red-400 text-sm font-semibold flex items-center gap-2">
                        <AlertCircle size={16} />
                        {cardGatewayName} recusou o cartao.
                      </p>
                      <p className="text-stone text-xs">
                        Este pedido continua aberto. Escolha PIX ou pagamento na
                        entrega para continuar.
                      </p>
                      {pixNeedsDocument && (
                        <Field
                          icon={Hash}
                          placeholder="CPF/CNPJ para gerar o Pix"
                          value={pixCpfCnpj}
                          onChange={(v) => setPixCpfCnpj(formatCpfCnpj(v))}
                          error={
                            pixCpfCnpj && !validCpfCnpjDigits(pixCpfCnpj)
                              ? "Informe 11 ou 14 digitos."
                              : undefined
                          }
                        />
                      )}
                      <button
                        onClick={handleSwitchToPix}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-600 hover:bg-green-500 active:scale-95 text-white font-bold py-3 transition-colors"
                      >
                        <QrCode size={18} />
                        Pagar via PIX agora
                      </button>
                      <div className="rounded-xl border border-surface-03 bg-surface-03/70 p-3 space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              { value: "card", label: "Cartao na entrega" },
                              { value: "cash", label: "Dinheiro" },
                            ] as {
                              value: DeliveryPaymentMethod;
                              label: string;
                            }[]
                          ).map(({ value, label }) => (
                            <button
                              key={value}
                              type="button"
                              onClick={() => setDeliveryPaymentMethod(value)}
                              className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                                deliveryPaymentMethod === value
                                  ? "border-gold bg-gold/10 text-gold-light"
                                  : "border-surface-03 bg-surface-02 text-stone"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {deliveryPaymentMethod === "cash" && (
                          <div className="space-y-2">
                            <label className="flex items-center gap-2 text-xs font-semibold text-parchment">
                              <input
                                type="checkbox"
                                checked={cashNeedsChange}
                                onChange={(e) =>
                                  setCashNeedsChange(e.target.checked)
                                }
                                className="h-4 w-4 accent-gold"
                              />
                              Vou precisar de troco
                            </label>
                            {cashNeedsChange && (
                              <input
                                type="text"
                                inputMode="decimal"
                                value={cashChangeFor}
                                onChange={(e) =>
                                  setCashChangeFor(
                                    e.target.value.replace(/[^\d,.]/g, ""),
                                  )
                                }
                                placeholder="Troco para quanto?"
                                className="w-full bg-surface-02 border border-surface-03 rounded-xl px-3 py-2 text-cream placeholder-stone/60 outline-none focus:border-gold text-xs"
                              />
                            )}
                          </div>
                        )}
                        <button
                          onClick={handleSwitchToPayOnDelivery}
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold hover:bg-gold/90 active:scale-95 text-cream font-bold py-3 transition-colors"
                        >
                          <Banknote size={18} />
                          Pagar na entrega
                        </button>
                      </div>
                      <button
                        onClick={() => {
                          setPaymentState("pending");
                          setPaymentMessage(
                            "Preencha os dados do cartao para concluir.",
                          );
                          setCardError("");
                        }}
                        className="w-full text-center text-stone text-xs underline underline-offset-2"
                      >
                        Tentar com outro cartao
                      </button>
                    </div>
                  )}
                  {/* Formulário do cartão — oculto quando recusado */}
                  {!onlineCardAvailable && (
                    <div className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
                      {cardUnavailableReason}
                    </div>
                  )}
                  {paymentState !== "rejected" && onlineCardAvailable && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {(["credit", "debit"] as const).map((fn) => (
                          <button
                            key={fn}
                            type="button"
                            disabled={
                              fn === "credit"
                                ? !creditCardAvailable
                                : !debitCardMercadoPagoAvailable
                            }
                            onClick={() => setCardFunction(fn)}
                            className={`py-2 rounded-xl border text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                              cardFunction === fn
                                ? "border-gold bg-gold/10 text-gold-light"
                                : "border-surface-03 bg-surface-03 text-stone"
                            }`}
                          >
                            {fn === "credit" ? "Crédito" : "Débito"}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-col gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-number"
                          placeholder="Numero do cartao"
                          value={cardNumber}
                          onChange={(e) =>
                            setCardNumber(formatCardNumber(e.target.value))
                          }
                          maxLength={19}
                          className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm tracking-widest"
                        />
                        <input
                          type="text"
                          autoComplete="cc-name"
                          placeholder="Nome no cartao (como no cartao)"
                          value={cardName}
                          onChange={(e) =>
                            setCardName(e.target.value.toUpperCase())
                          }
                          className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm uppercase"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-exp"
                            placeholder="Validade MM/AA"
                            value={cardExpiry}
                            onChange={(e) =>
                              setCardExpiry(formatExpiry(e.target.value))
                            }
                            maxLength={5}
                            className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm"
                          />
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-csc"
                            placeholder="CVV"
                            value={cardCvv}
                            onChange={(e) =>
                              setCardCvv(
                                e.target.value.replace(/\D/g, "").slice(0, 4),
                              )
                            }
                            maxLength={4}
                            className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm"
                          />
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder={
                            isAsaasCard
                              ? "CPF/CNPJ do titular"
                              : "CPF do titular (opcional)"
                          }
                          value={cardCpf}
                          onChange={(e) =>
                            setCardCpf(
                              isAsaasCard
                                ? formatCpfCnpj(e.target.value)
                                : formatCpf(e.target.value),
                            )
                          }
                          maxLength={isAsaasCard ? 18 : 14}
                          className="w-full bg-surface-03 border border-surface-03 rounded-xl px-4 py-3 text-cream placeholder-stone/60 outline-none focus:border-gold text-sm"
                        />
                        {cardFunction === "credit" &&
                          maxCardInstallments > 1 && (
                            <select
                              value={cardInstallments}
                              onChange={(e) =>
                                setCardInstallments(Number(e.target.value))
                              }
                              className="w-full rounded-xl border border-surface-03 bg-surface-03 px-4 py-3 text-sm text-cream outline-none focus:border-gold"
                              aria-label="Parcelas"
                            >
                              {Array.from(
                                { length: maxCardInstallments },
                                (_, index) => index + 1,
                              ).map((installment) => (
                                <option key={installment} value={installment}>
                                  {installment === 1
                                    ? "1x a vista"
                                    : `${installment}x no cartao`}
                                </option>
                              ))}
                            </select>
                          )}
                      </div>
                      {(isAsaasCard || isPagarmeCard) && (
                        <p className="rounded-xl border border-surface-03 bg-surface-02 px-3 py-2 text-xs leading-relaxed text-stone">
                          Nao armazenamos os dados do seu cartao. Eles sao
                          usados apenas para processar esta compra com
                          seguranca.
                        </p>
                      )}
                      {cardError && (
                        <p className="text-red-400 text-xs ml-1">{cardError}</p>
                      )}
                      <button
                        onClick={handleCardPay}
                        disabled={
                          cardSubmitting ||
                          !selectedCardAvailable ||
                          !cardNumber ||
                          !cardName ||
                          !cardExpiry ||
                          !cardCvv
                        }
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold hover:bg-gold/90 active:scale-95 text-cream font-bold py-4 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {cardSubmitting ? (
                          <Loader2 size={20} className="animate-spin" />
                        ) : (
                          <CreditCard size={20} />
                        )}
                        {cardSubmitting ? "Processando..." : "Pagar com cartao"}
                      </button>
                      <p className="text-center text-stone text-xs">
                        Pagamento seguro via {cardGatewayName}. Seus dados de
                        cartao nao sao armazenados.
                      </p>
                    </>
                  )}
                </div>
              )
            )}
            {paymentState === "loading" && (
              <div className="flex items-center justify-center py-4 text-stone gap-2">
                <Loader2 size={18} className="animate-spin" />
                Processando...
              </div>
            )}
          </section>
        )}

        {apiError && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3">
            <p className="text-red-400 text-sm text-center">{apiError}</p>
          </div>
        )}
      </div>

      {!createdOrder && (
        <div className="fixed bottom-0 left-0 right-0 bg-surface-00 border-t border-surface-02 px-4 py-4">
          <button
            onClick={handleConfirm}
            disabled={
              loading ||
              (!shippingAvailable && deliveryMode === "delivery") ||
              (!!storeStatus &&
                !storeStatus.is_open &&
                !storeStatus.allow_scheduled_orders &&
                !strategicAllowsClosedStore)
            }
            className="w-full bg-gold hover:bg-gold/90 disabled:opacity-60 disabled:cursor-not-allowed text-cream font-bold py-4 px-4 rounded-full text-center transition-colors text-lg active:scale-95 flex items-center justify-center gap-2"
          >
            {loading && <Loader2 size={20} className="animate-spin" />}
            {loading
              ? "Processando..."
              : storeStatus &&
                  !storeStatus.is_open &&
                  !storeStatus.allow_scheduled_orders &&
                  !strategicAllowsClosedStore
                ? "Loja fechada"
                : c.confirmButton}
          </button>
        </div>
      )}
    </div>
  );
}

function Field({
  icon: Icon,
  placeholder,
  value,
  disabled,
  onChange,
  error,
}: {
  icon: LucideIcon;
  placeholder: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  error?: string;
}) {
  return (
    <div>
      <div
        className={`flex min-w-0 items-center gap-3 bg-surface-02 rounded-xl px-4 py-3 border transition-colors ${
          error
            ? "border-red-500/70"
            : "border-surface-03 focus-within:border-gold"
        }`}
      >
        <Icon size={18} className="text-stone flex-shrink-0" />
        <input
          type="text"
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-cream placeholder-stone/70 outline-none text-sm disabled:opacity-60"
        />
      </div>
      {error && <p className="text-red-400 text-xs mt-1 ml-1">{error}</p>}
    </div>
  );
}

function Line({
  label,
  value,
  good,
}: {
  label: string;
  value: string;
  good?: boolean;
}) {
  return (
    <div
      className={`flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 text-sm ${good ? "text-green-400" : "text-parchment"}`}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span>{value}</span>
    </div>
  );
}
