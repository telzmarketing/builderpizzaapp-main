from datetime import datetime
from decimal import Decimal
from typing import Literal
from urllib.parse import unquote, urlsplit

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator
from backend.schemas.coupon import CouponOut


class RouletteGiftSourceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    active: bool
    product_type: str


class RoulettePrizeSourcesOut(BaseModel):
    gifts: list[RouletteGiftSourceOut]
    coupons: list[CouponOut]


class RoulettePopupConfig(BaseModel):
    """Store popup content plus the canonical campaign display controls."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)

    image_url: str | None = Field(default=None, max_length=2048)
    title: str = Field(default="Roleta da Sorte", min_length=1, max_length=200)
    text: str = Field(default="Gire e ganhe benefícios exclusivos!", max_length=2000)
    cta_text: str = Field(default="Girar roleta", min_length=1, max_length=100,
                          validation_alias=AliasChoices("cta_text", "cta", "button_text"))
    delay_seconds: int = Field(default=5, ge=0, le=86400)
    frequency_policy: Literal["once_per_session"] = "once_per_session"
    enabled: bool = True
    target_route: str = Field(default="/roleta", min_length=1, max_length=500)

    @field_validator("image_url")
    @classmethod
    def safe_image_url(cls, value: str | None) -> str | None:
        if not value:
            return None
        if any(ord(char) < 32 or char == "\\" for char in value):
            raise ValueError("Imagem deve usar HTTP(S) ou um caminho local da loja.")
        parsed = urlsplit(value)
        if parsed.scheme in {"http", "https"} and parsed.hostname and not parsed.username and not parsed.password:
            return value
        if not parsed.scheme and not parsed.netloc and value.startswith("/") and not unquote(value).startswith("//"):
            return value
        raise ValueError("Imagem deve usar HTTP(S) ou um caminho local da loja.")

    @field_validator("target_route")
    @classmethod
    def store_route_only(cls, value: str) -> str:
        parsed = urlsplit(value)
        decoded = unquote(value)
        if parsed.scheme or parsed.netloc or not value.startswith("/") or decoded.startswith("//") or any(
            ord(char) < 32 or char == "\\" for char in decoded
        ):
            raise ValueError("O destino do popup deve ser uma rota interna da loja.")
        return value


class RoulettePrizePublicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    prize_type: str
    quantity: int
    product_id: str | None = None
    coupon_id: str | None = None
    discount_type: str | None = None
    discount_value: Decimal | None = None


class RouletteSegmentPublicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    position: int = Field(ge=0)
    segment_type: str = Field(pattern="^(prize|try_again|no_prize)$")
    prize_id: str | None = None
    probability_weight: Decimal = Field(gt=0, max_digits=12, decimal_places=6)
    display_config: dict = Field(default_factory=dict)
    active: bool = True


class RouletteCampaignPublicOut(BaseModel):
    id: str
    name: str
    popup_enabled: bool
    popup_delay_seconds: int
    popup_frequency_policy: str
    published_version: int | None = None
    visual_config: dict = Field(default_factory=dict)
    popup_config: RoulettePopupConfig = Field(default_factory=RoulettePopupConfig)
    prizes: list[RoulettePrizePublicOut]
    segments: list["RouletteSegmentPublicOut"] = Field(default_factory=list)


class RouletteSpinIn(BaseModel):
    customer_id: str = Field(min_length=1, max_length=100)
    campaign_id: str | None = Field(default=None, max_length=100)
    session_id: str | None = Field(default=None, max_length=120)


class RouletteBenefitOut(BaseModel):
    id: str
    customer_id: str
    status: str
    prize_type: str
    prize_name: str
    product_id: str | None = None
    source_prize_type: str | None = None
    coupon_id: str | None = None
    coupon_code: str | None = None
    coupon_min_order_value: Decimal | None = None
    quantity: int
    discount_type: str | None = None
    discount_value: Decimal | None = None
    expires_at: datetime | None = None
    order_id: str | None = None
    order_item_id: str | None = None
    segment_position: int | None = None
    segment_type: str | None = None


class RouletteSpinOut(BaseModel):
    spin_id: str
    outcome_type: str = Field(pattern="^(prize|try_again|no_prize)$")
    # Historical spins predate persisted segments.
    segment_id: str | None = None
    segment_position: int | None = None
    published_version: int | None = None
    benefit: RouletteBenefitOut | None = None


class RouletteCampaignAdminIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    status: str = Field(default="draft", pattern="^(draft|paused|ended)$")
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    popup_enabled: bool = True
    popup_delay_seconds: int = Field(default=5, ge=0, le=86400)
    popup_frequency_policy: str = Field(default="once_per_session", pattern="^once_per_session$")
    max_spins_per_customer: int | None = Field(default=None, gt=0)
    publication_metadata: dict = Field(default_factory=dict)
    popup_config: RoulettePopupConfig | None = None

    @field_validator("publication_metadata")
    @classmethod
    def validate_popup_metadata(cls, value: dict) -> dict:
        if value.get("popup_config") is not None:
            RoulettePopupConfig.model_validate(value["popup_config"])
        return value

    @model_validator(mode="after")
    def consistent_popup_controls(self):
        if self.popup_config is not None:
            for canonical, nested in (("popup_enabled", "enabled"), ("popup_delay_seconds", "delay_seconds"),
                                      ("popup_frequency_policy", "frequency_policy")):
                if canonical in self.model_fields_set and nested in self.popup_config.model_fields_set and getattr(self, canonical) != getattr(self.popup_config, nested):
                    raise ValueError(f"{canonical} conflita com popup_config.{nested}.")
        return self


class RouletteCampaignAdminOut(RouletteCampaignPublicOut):
    status: str
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    max_spins_per_customer: int | None = None
    created_by_admin_id: str | None = None
    published_version: int | None = None
    published_at: datetime | None = None
    published_by_admin_id: str | None = None
    publication_metadata: dict = Field(default_factory=dict)
    segments: list["RouletteSegmentAdminOut"] = Field(default_factory=list)


class RouletteSegmentAdminIn(BaseModel):
    segment_type: str = Field(pattern="^(prize|try_again|no_prize)$")
    position: int = Field(ge=0)
    probability_weight: Decimal = Field(default=1, gt=0, max_digits=12, decimal_places=6)
    prize_id: str | None = Field(default=None, max_length=100)
    display_config: dict = Field(default_factory=dict)
    active: bool = True


class RouletteSegmentAdminOut(RouletteSegmentAdminIn):
    id: str
    campaign_id: str


class RouletteSegmentsAdminIn(BaseModel):
    segments: list[RouletteSegmentAdminIn] = Field(default_factory=list)


class RoulettePrizeAdminIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    prize_type: str = Field(pattern="^(product_gift|discount|coupon)$")
    probability_weight: Decimal = Field(gt=0, max_digits=12, decimal_places=6)
    quantity: int = Field(default=1, gt=0)
    max_uses: int | None = Field(default=None, gt=0)
    max_uses_per_customer: int | None = Field(default=None, gt=0)
    product_id: str | None = Field(default=None, max_length=100)
    coupon_id: str | None = Field(default=None, min_length=1, max_length=100)
    discount_type: str | None = Field(default=None, pattern="^(percentage|fixed)$")
    discount_value: Decimal | None = Field(default=None, gt=0, max_digits=20, decimal_places=2)
    expires_in_days: int | None = Field(default=None, ge=1, le=3650)
    eligibility_snapshot: dict = Field(default_factory=dict)
    configuration_snapshot: dict = Field(default_factory=dict)
    active: bool = True


class RoulettePrizeAdminOut(RoulettePrizePublicOut):
    campaign_id: str
    probability_weight: Decimal
    max_uses: int | None = None
    max_uses_per_customer: int | None = None
    expires_in_days: int | None = None
    eligibility_snapshot: dict = Field(default_factory=dict)
    configuration_snapshot: dict = Field(default_factory=dict)
    coupon_snapshot: dict = Field(default_factory=dict)
    active: bool


class RoulettePrizeMetricsOut(BaseModel):
    prize_id: str
    prize_name: str
    spins: int = 0
    benefits: int = 0
    redeemed_benefits: int = 0
    committed_redemptions: int = 0


class RouletteCampaignMetricsOut(BaseModel):
    campaign_id: str
    spins: int = 0
    rejected_spins: int = 0
    benefits: int = 0
    available_benefits: int = 0
    reserved_benefits: int = 0
    redeemed_benefits: int = 0
    expired_benefits: int = 0
    cancelled_benefits: int = 0
    redemptions: int = 0
    committed_redemptions: int = 0
    released_redemptions: int = 0
    linked_orders: int = 0
    discount_amount: Decimal = Decimal("0")
    gift_units: int = 0
    prizes: list[RoulettePrizeMetricsOut] = Field(default_factory=list)
