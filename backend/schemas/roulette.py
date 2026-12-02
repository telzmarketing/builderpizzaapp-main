from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class RoulettePrizePublicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    prize_type: str
    quantity: int
    product_id: str | None = None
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
    prize_type: str = Field(pattern="^(product_gift|discount)$")
    probability_weight: Decimal = Field(gt=0, max_digits=12, decimal_places=6)
    quantity: int = Field(default=1, gt=0)
    max_uses: int | None = Field(default=None, gt=0)
    max_uses_per_customer: int | None = Field(default=None, gt=0)
    product_id: str | None = Field(default=None, max_length=100)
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
