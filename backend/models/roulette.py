"""Persistent contracts for the Marketing roulette capability."""

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB

from backend.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class RouletteCampaign(Base):
    __tablename__ = "roulette_campaigns"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_roulette_campaigns_tenant_id"),
        Index("ix_roulette_campaigns_tenant_status", "tenant_id", "status"),
        CheckConstraint(
            "status IN ('draft', 'active', 'paused', 'ended')",
            name="ck_roulette_campaigns_status",
        ),
        CheckConstraint(
            "popup_delay_seconds >= 0 AND popup_delay_seconds <= 86400",
            name="ck_roulette_campaigns_popup_delay",
        ),
        CheckConstraint(
            "popup_frequency_policy = 'once_per_session'",
            name="ck_roulette_campaigns_popup_frequency_policy",
        ),
        CheckConstraint(
            "max_spins_per_customer IS NULL OR max_spins_per_customer > 0",
            name="ck_roulette_campaigns_max_spins",
        ),
    )

    id = Column(String, primary_key=True)
    tenant_id = Column(String, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False)
    name = Column(String(200), nullable=False)
    status = Column(String(20), nullable=False, default="draft", server_default="draft")
    starts_at = Column(DateTime(timezone=True), nullable=True)
    ends_at = Column(DateTime(timezone=True), nullable=True)
    popup_enabled = Column(Boolean, nullable=False, default=True, server_default="true")
    popup_delay_seconds = Column(Integer, nullable=False, default=5, server_default="5")
    popup_frequency_policy = Column(
        String(40), nullable=False, default="once_per_session", server_default="once_per_session"
    )
    max_spins_per_customer = Column(Integer, nullable=True)
    created_by_admin_id = Column(String, ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, server_default="now()")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow, server_default="now()")


class RoulettePrize(Base):
    __tablename__ = "roulette_prizes"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_roulette_prizes_tenant_id"),
        ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_prizes_campaign",
            ondelete="CASCADE",
        ),
        Index("ix_roulette_prizes_tenant_campaign", "tenant_id", "campaign_id"),
        CheckConstraint(
            "prize_type IN ('product_gift', 'discount')",
            name="ck_roulette_prizes_type",
        ),
        CheckConstraint("probability_weight > 0", name="ck_roulette_prizes_probability_weight"),
        CheckConstraint("quantity > 0", name="ck_roulette_prizes_quantity"),
        CheckConstraint("max_uses IS NULL OR max_uses > 0", name="ck_roulette_prizes_max_uses"),
        CheckConstraint(
            "max_uses_per_customer IS NULL OR max_uses_per_customer > 0",
            name="ck_roulette_prizes_max_uses_per_customer",
        ),
        CheckConstraint(
            "(prize_type = 'product_gift' AND product_id IS NOT NULL AND discount_type IS NULL AND discount_value IS NULL) "
            "OR (prize_type = 'discount' AND product_id IS NULL AND discount_type IN ('percentage', 'fixed') AND discount_value > 0)",
            name="ck_roulette_prizes_effect",
        ),
    )

    id = Column(String, primary_key=True)
    tenant_id = Column(String, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False)
    campaign_id = Column(String, nullable=False)
    name = Column(String(200), nullable=False)
    prize_type = Column(String(30), nullable=False)
    probability_weight = Column(Numeric(12, 6), nullable=False)
    quantity = Column(Integer, nullable=False, default=1, server_default="1")
    max_uses = Column(Integer, nullable=True)
    max_uses_per_customer = Column(Integer, nullable=True)
    product_id = Column(String, ForeignKey("products.id", ondelete="RESTRICT"), nullable=True)
    discount_type = Column(String(20), nullable=True)
    discount_value = Column(Numeric(20, 2), nullable=True)
    expires_in_days = Column(Integer, nullable=True)
    eligibility_snapshot = Column(JSONB, nullable=False, default=dict, server_default="{}")
    configuration_snapshot = Column(JSONB, nullable=False, default=dict, server_default="{}")
    active = Column(Boolean, nullable=False, default=True, server_default="true")
    created_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, server_default="now()")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow, server_default="now()")


class RouletteSpin(Base):
    __tablename__ = "roulette_spins"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_roulette_spins_tenant_id"),
        UniqueConstraint("tenant_id", "idempotency_key_hash", name="uq_roulette_spins_idempotency"),
        ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_spins_campaign",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "prize_id"],
            ["roulette_prizes.tenant_id", "roulette_prizes.id"],
            name="fk_roulette_spins_prize",
            ondelete="RESTRICT",
        ),
        Index("ix_roulette_spins_tenant_customer_created", "tenant_id", "customer_id", "created_at"),
        CheckConstraint("status IN ('completed', 'rejected')", name="ck_roulette_spins_status"),
    )

    id = Column(String, primary_key=True)
    tenant_id = Column(String, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False)
    campaign_id = Column(String, nullable=False)
    customer_id = Column(String, ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False)
    session_id = Column(String(120), nullable=True)
    prize_id = Column(String, nullable=True)
    status = Column(String(20), nullable=False, default="completed", server_default="completed")
    idempotency_key_hash = Column(String(64), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, server_default="now()")


class RouletteBenefit(Base):
    __tablename__ = "roulette_benefits"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_roulette_benefits_tenant_id"),
        UniqueConstraint("tenant_id", "spin_id", name="uq_roulette_benefits_spin"),
        ForeignKeyConstraint(
            ["tenant_id", "spin_id"],
            ["roulette_spins.tenant_id", "roulette_spins.id"],
            name="fk_roulette_benefits_spin",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "prize_id"],
            ["roulette_prizes.tenant_id", "roulette_prizes.id"],
            name="fk_roulette_benefits_prize",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "order_id"],
            ["orders.tenant_id", "orders.id"],
            name="fk_roulette_benefits_order",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "order_item_id"],
            ["order_items.tenant_id", "order_items.id"],
            name="fk_roulette_benefits_order_item",
            ondelete="RESTRICT",
        ),
        Index("ix_roulette_benefits_tenant_customer_status", "tenant_id", "customer_id", "status"),
        CheckConstraint(
            "status IN ('available', 'reserved', 'redeemed', 'expired', 'cancelled')",
            name="ck_roulette_benefits_status",
        ),
    )

    id = Column(String, primary_key=True)
    tenant_id = Column(String, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False)
    customer_id = Column(String, ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False)
    spin_id = Column(String, nullable=False)
    prize_id = Column(String, nullable=False)
    status = Column(String(20), nullable=False, default="available", server_default="available")
    benefit_snapshot = Column(JSONB, nullable=False, default=dict, server_default="{}")
    expires_at = Column(DateTime(timezone=True), nullable=True)
    order_id = Column(String, nullable=True)
    order_item_id = Column(String, nullable=True)
    cancelled_reason = Column(Text, nullable=True)
    redeemed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, server_default="now()")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow, server_default="now()")


class RouletteRedemption(Base):
    __tablename__ = "roulette_redemptions"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_roulette_redemptions_tenant_id"),
        UniqueConstraint("tenant_id", "benefit_id", name="uq_roulette_redemptions_benefit"),
        UniqueConstraint("tenant_id", "idempotency_key_hash", name="uq_roulette_redemptions_idempotency"),
        ForeignKeyConstraint(
            ["tenant_id", "benefit_id"],
            ["roulette_benefits.tenant_id", "roulette_benefits.id"],
            name="fk_roulette_redemptions_benefit",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "order_id"],
            ["orders.tenant_id", "orders.id"],
            name="fk_roulette_redemptions_order",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "order_item_id"],
            ["order_items.tenant_id", "order_items.id"],
            name="fk_roulette_redemptions_order_item",
            ondelete="RESTRICT",
        ),
        Index("ix_roulette_redemptions_tenant_order", "tenant_id", "order_id"),
        CheckConstraint(
            "status IN ('reserved', 'committed', 'released', 'cancelled')",
            name="ck_roulette_redemptions_status",
        ),
    )

    id = Column(String, primary_key=True)
    tenant_id = Column(String, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False)
    benefit_id = Column(String, nullable=False)
    order_id = Column(String, nullable=False)
    order_item_id = Column(String, nullable=True)
    status = Column(String(20), nullable=False, default="reserved", server_default="reserved")
    idempotency_key_hash = Column(String(64), nullable=False)
    effect_snapshot = Column(JSONB, nullable=False, default=dict, server_default="{}")
    created_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, server_default="now()")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow, server_default="now()")

