from __future__ import annotations

from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Literal, Optional
from datetime import datetime
from backend.models.order import OrderStatus


class FlavorIn(BaseModel):
    product_id: str
    name: str
    price: float
    icon: str


class OptionSelectionIn(BaseModel):
    group_id: str = Field(min_length=1, max_length=100)
    group_name: Optional[str] = None
    option_id: Optional[str] = None
    label: Optional[str] = None
    quantity: int = Field(default=1, ge=1, le=99)
    price_addition: float = Field(default=0, ge=0)


class CartItemIn(BaseModel):
    product_id: Optional[str] = None
    kit_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    quantity: int = Field(ge=1)
    selected_size: str = "Unico"
    selected_size_id: Optional[str] = None  # ID of the ProductSize row for server-side price validation
    flavor_division: int = Field(ge=1, le=3, default=1)
    flavors: list[FlavorIn] = Field(default_factory=list)
    final_price: float = 0.0
    add_ons: list[str] = []
    option_selections: list[OptionSelectionIn] = Field(default_factory=list, max_length=100)
    # Pizza crust selection
    selected_crust_type_id: Optional[str] = None
    selected_crust_type_name: Optional[str] = None
    selected_border_id: Optional[str] = None
    selected_border_name: Optional[str] = None
    # Drink variant selection
    selected_drink_variant_id: Optional[str] = None
    selected_drink_variant_name: Optional[str] = None
    notes: Optional[str] = None

    @model_validator(mode="after")
    def validate_product_or_kit(self):
        if bool(self.product_id) == bool(self.kit_id):
            raise ValueError("Informe produto ou combo fechado, nunca ambos.")
        return self


class DeliveryAddressIn(BaseModel):
    name: str
    phone: str
    street: str
    city: str
    neighborhood: Optional[str] = None
    zip_code: Optional[str] = None
    complement: Optional[str] = None
    distance_km: Optional[float] = None
    is_pickup: bool = False
    is_scheduled: bool = False
    scheduled_for: Optional[datetime] = None


class StrategicOfferSelectionIn(BaseModel):
    step_key: str = Field(min_length=1, max_length=160)
    item: CartItemIn


class StrategicOfferGroupIn(BaseModel):
    offer_id: str = Field(min_length=1, max_length=120)
    campaign_version: int = Field(ge=1)
    composition_revision: int = Field(ge=1)
    quantity: int = Field(default=1, ge=1, le=100)
    selections: list[StrategicOfferSelectionIn] = Field(min_length=1, max_length=500)


class CheckoutIn(BaseModel):
    expected_total: Optional[float] = Field(default=None, ge=0)
    items: list[CartItemIn]
    delivery: DeliveryAddressIn
    coupon_code: Optional[str] = None
    roulette_benefit_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    # Accepted by the shared payload so the protected manual-order route can
    # carry the operator discount through the canonical OrderService. Public
    # checkout rejects these values in the service unless explicitly allowed.
    discount_type: Optional[Literal["percentage", "fixed"]] = None
    discount_value: Optional[float] = Field(default=None, ge=0)
    customer_id: Optional[str] = None
    payment_method: str = "pix"
    delivery_payment_method: Optional[str] = None
    cash_needs_change: Optional[bool] = None
    cash_change_for: Optional[float] = Field(default=None, ge=0)
    campaign_id: Optional[str] = None
    strategic_offer_id: Optional[str] = Field(default=None, min_length=1, max_length=120)
    strategic_offer_groups: list[StrategicOfferGroupIn] = Field(default_factory=list, max_length=50)
    reservation_id: Optional[str] = Field(default=None, min_length=1, max_length=120)
    entry_channel: Literal["landing_page", "pdv", "operations", "phone", "whatsapp", "counter"] = "landing_page"
    utm_source: Optional[str] = None
    utm_medium: Optional[str] = None
    utm_campaign: Optional[str] = None
    utm_content: Optional[str] = None
    utm_term: Optional[str] = None
    session_id: Optional[str] = None
    landing_page: Optional[str] = None
    referrer: Optional[str] = None


class ManualOrderIn(CheckoutIn):
    """Authenticated operator order using the canonical checkout contract."""
    customer_id: Optional[str] = Field(default=None, min_length=1, max_length=100)
    # Manual operator orders originate at the counter; delivery/pickup is the
    # fulfillment mode. Salon orders keep their dedicated contract and route.
    sales_channel: Literal["counter"] = "counter"
    fulfillment_type: Literal["delivery", "pickup"] = "delivery"
    payment_status: Literal["pending", "approved", "paid"] = "pending"
    order_origin: Literal["own", "partner_99", "ifood", "keeta"] = "own"
    partner_order_number: Optional[str] = Field(default=None, min_length=1, max_length=120)

    @field_validator("order_origin", mode="before")
    @classmethod
    def normalize_order_origin(cls, value: str | None) -> str:
        aliases = {
            "own": "own",
            "propria": "own",
            "venda_propria": "own",
            "99": "partner_99",
            "99food": "partner_99",
            "partner_99": "partner_99",
            "ifood": "ifood",
            "keeta": "keeta",
        }
        normalized = str(value or "own").strip().lower()
        return aliases.get(normalized, normalized)

    @model_validator(mode="after")
    def validate_origin_fields(self) -> "ManualOrderIn":
        if self.order_origin == "own" and not self.customer_id:
            raise ValueError("Venda propria exige um cliente pesquisado ou cadastrado.")
        if self.order_origin != "own" and not self.partner_order_number:
            raise ValueError("Pedidos de aplicativo exigem o numero do pedido no parceiro.")
        return self


class OrderItemFlavorOut(BaseModel):
    id: str
    product_id: str
    flavor_name: str
    flavor_price: float
    position: int

    model_config = {"from_attributes": True}


class OrderItemOut(BaseModel):
    id: str
    product_id: str
    commercial_group_id: Optional[str] = None
    commercial_group_position: Optional[int] = None
    source_subcategory_id: Optional[str] = None
    quantity: int
    selected_size: str
    selected_size_id: Optional[str] = None
    flavor_division: int
    flavor_count: int = 1
    selected_crust_type_id: Optional[str] = None
    selected_crust_type: Optional[str] = None
    selected_border_id: Optional[str] = None
    selected_border_name: Optional[str] = None
    selected_drink_variant_id: Optional[str] = None
    selected_drink_variant: Optional[str] = None
    notes: Optional[str] = None
    add_ons: list[str] = []
    option_selections: list[OptionSelectionIn] = []
    unit_price: float
    total_price: float
    standard_unit_price: Optional[float] = None
    applied_unit_price: Optional[float] = None
    original_price: Optional[float] = None
    is_gift: bool = False
    gift_reason: Optional[str] = None
    coupon_id: Optional[str] = None
    coupon_code: Optional[str] = None
    promotion_id: Optional[str] = None
    promotion_name: Optional[str] = None
    promotion_discount: float = 0.0
    promotion_blocked: bool = False
    promotion_block_reason: Optional[str] = None
    flavors: list[OrderItemFlavorOut] = []

    model_config = {"from_attributes": True}


class OrderOut(BaseModel):
    id: str
    composition_revision: int = 0
    order_code: Optional[str] = None
    customer_id: Optional[str]
    delivery_name: Optional[str]
    delivery_phone: Optional[str]
    delivery_street: Optional[str]
    delivery_city: Optional[str]
    delivery_complement: Optional[str]
    status: OrderStatus
    subtotal: float
    shipping_fee: float
    delivery_fee_original: float = 0.0
    delivery_fee_discount: float = 0.0
    delivery_fee_final: float = 0.0
    free_shipping_applied: bool = False
    discount: float
    manual_discount_type: Optional[Literal["percentage", "fixed"]] = None
    manual_discount_value: Optional[float] = None
    total: float
    app_finance_gross_amount: Optional[float] = None
    app_finance_deductions: Optional[float] = None
    app_finance_net_amount: Optional[float] = None
    app_finance_rules: Optional[list[dict]] = None
    estimated_time: int
    loyalty_points_earned: int
    is_scheduled: bool = False
    scheduled_for: Optional[datetime] = None
    coupon_id: Optional[str]
    external_reference: Optional[str] = None
    order_origin: Literal["own", "partner_99", "ifood", "keeta"] = "own"
    partner_order_number: Optional[str] = None
    order_identification: Optional["OrderIdentificationOut"] = None
    campaign_id: Optional[str] = None
    strategic_campaign_id: Optional[str] = None
    strategic_offer_id: Optional[str] = None
    strategic_offer_snapshot: Optional[dict] = None
    entry_channel: str = "landing_page"
    utm_source: Optional[str] = None
    utm_medium: Optional[str] = None
    utm_campaign: Optional[str] = None
    utm_content: Optional[str] = None
    utm_term: Optional[str] = None
    session_id: Optional[str] = None
    landing_page: Optional[str] = None
    referrer: Optional[str] = None
    sales_channel: str = "delivery"
    fulfillment_type: str = "delivery"
    table_id: Optional[str] = None
    table_session_id: Optional[str] = None
    items: list[OrderItemOut] = []
    created_at: datetime
    updated_at: datetime
    paid_at: Optional[datetime] = None
    preparation_started_at: Optional[datetime] = None
    ready_for_pickup_at: Optional[datetime] = None
    out_for_delivery_at: Optional[datetime] = None
    delivered_at: Optional[datetime] = None
    target_delivery_minutes: int = 45
    total_time_minutes: Optional[int] = None
    preparation_time_minutes: Optional[int] = None
    delivery_time_minutes: Optional[int] = None

    model_config = {"from_attributes": True}


class OrderIdentificationOut(BaseModel):
    code: Literal["own", "partner_99", "ifood", "keeta"]
    display_name: str
    logo_url: Optional[str] = None
    partner_order_number: Optional[str] = None


class OrderStatusUpdate(BaseModel):
    status: OrderStatus


class OrderFulfillmentUpdate(BaseModel):
    fulfillment_type: Literal["delivery", "pickup"]


class OrderAmendmentIn(BaseModel):
    """Replace the editable order snapshot in one audited transaction."""

    model_config = {"extra": "forbid", "str_strip_whitespace": True, "allow_inf_nan": False}

    expected_revision: int = Field(ge=0)
    expected_total: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    reason: str = Field(min_length=3, max_length=500)
    items: list[CartItemIn] = Field(min_length=1, max_length=100)
    delivery: Optional[DeliveryAddressIn] = None
    payment_method: Optional[str] = None
    delivery_payment_method: Optional[str] = None
    cash_needs_change: Optional[bool] = None
    cash_change_for: Optional[float] = Field(default=None, ge=0)


class OrderAmendmentOut(BaseModel):
    id: str
    order_id: str
    revision: int
    actor_id: str
    actor_name: str
    reason: str
    state: str
    before_snapshot: dict
    after_snapshot: dict
    created_at: datetime

    model_config = {"from_attributes": True}


class TestOrderPurgeIn(BaseModel):
    order_id: str = Field(min_length=1, max_length=100)
    confirmation: Literal["PURGE_TEST_ORDER"]
    reason: str = Field(min_length=10, max_length=500)


class ConfirmedSimulationPurgeIn(BaseModel):
    order_id: str = Field(min_length=1, max_length=100)
    confirmation: Literal["PURGE_CONFIRMED_SIMULATION"]
    reason: str = Field(min_length=10, max_length=500)


class TestOrderPurgeOut(BaseModel):
    status: Literal["purged", "already_purged"]
    order_id: str
    deleted_payment: bool
    deleted_order_items: int


class OrderWhatsAppNotificationSettingsIn(BaseModel):
    enabled: bool = False
    recipient_admin_ids: list[str] = Field(default_factory=list)
    message_template: Optional[str] = Field(default=None, max_length=500)
