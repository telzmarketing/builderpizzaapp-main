"""Create tenant-scoped Marketing roulette contracts."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261201_roulette_phase2"
down_revision = "20261127_strategic_campaign_automations_c12"
branch_labels = None
depends_on = None


def _jsonb_default() -> sa.TextClause:
    return sa.text("'{}'::jsonb")


def upgrade() -> None:
    op.create_table(
        "roulette_campaigns",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="draft"),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("popup_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("popup_delay_seconds", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("popup_frequency_policy", sa.String(40), nullable=False, server_default="once_per_session"),
        sa.Column("created_by_admin_id", sa.String(), sa.ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_campaigns_tenant_id"),
        sa.CheckConstraint("status IN ('draft', 'active', 'paused', 'ended')", name="ck_roulette_campaigns_status"),
        sa.CheckConstraint("popup_delay_seconds >= 0 AND popup_delay_seconds <= 86400", name="ck_roulette_campaigns_popup_delay"),
        sa.CheckConstraint("popup_frequency_policy = 'once_per_session'", name="ck_roulette_campaigns_popup_frequency_policy"),
    )
    op.create_index("ix_roulette_campaigns_tenant_status", "roulette_campaigns", ["tenant_id", "status"])

    op.create_table(
        "roulette_prizes",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("campaign_id", sa.String(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("prize_type", sa.String(30), nullable=False),
        sa.Column("probability_weight", sa.Numeric(12, 6), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("product_id", sa.String(), sa.ForeignKey("products.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("discount_type", sa.String(20), nullable=True),
        sa.Column("discount_value", sa.Numeric(20, 2), nullable=True),
        sa.Column("expires_in_days", sa.Integer(), nullable=True),
        sa.Column("eligibility_snapshot", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("configuration_snapshot", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_prizes_tenant_id"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_prizes_campaign",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("prize_type IN ('product_gift', 'discount')", name="ck_roulette_prizes_type"),
        sa.CheckConstraint("probability_weight > 0", name="ck_roulette_prizes_probability_weight"),
        sa.CheckConstraint("quantity > 0", name="ck_roulette_prizes_quantity"),
        sa.CheckConstraint(
            "(prize_type = 'product_gift' AND product_id IS NOT NULL AND discount_type IS NULL AND discount_value IS NULL) "
            "OR (prize_type = 'discount' AND product_id IS NULL AND discount_type IN ('percentage', 'fixed') AND discount_value > 0)",
            name="ck_roulette_prizes_effect",
        ),
    )
    op.create_index("ix_roulette_prizes_tenant_campaign", "roulette_prizes", ["tenant_id", "campaign_id"])

    op.create_table(
        "roulette_spins",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("campaign_id", sa.String(), nullable=False),
        sa.Column("customer_id", sa.String(), sa.ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("session_id", sa.String(120), nullable=True),
        sa.Column("prize_id", sa.String(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="completed"),
        sa.Column("idempotency_key_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_spins_tenant_id"),
        sa.UniqueConstraint("tenant_id", "idempotency_key_hash", name="uq_roulette_spins_idempotency"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_spins_campaign",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "prize_id"],
            ["roulette_prizes.tenant_id", "roulette_prizes.id"],
            name="fk_roulette_spins_prize",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("status IN ('completed', 'rejected')", name="ck_roulette_spins_status"),
    )
    op.create_index("ix_roulette_spins_tenant_customer_created", "roulette_spins", ["tenant_id", "customer_id", "created_at"])

    op.create_table(
        "roulette_benefits",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("customer_id", sa.String(), sa.ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("spin_id", sa.String(), nullable=False),
        sa.Column("prize_id", sa.String(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="available"),
        sa.Column("benefit_snapshot", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("order_id", sa.String(), nullable=True),
        sa.Column("order_item_id", sa.String(), nullable=True),
        sa.Column("cancelled_reason", sa.Text(), nullable=True),
        sa.Column("redeemed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_benefits_tenant_id"),
        sa.UniqueConstraint("tenant_id", "spin_id", name="uq_roulette_benefits_spin"),
        sa.ForeignKeyConstraint(["tenant_id", "spin_id"], ["roulette_spins.tenant_id", "roulette_spins.id"], name="fk_roulette_benefits_spin", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id", "prize_id"], ["roulette_prizes.tenant_id", "roulette_prizes.id"], name="fk_roulette_benefits_prize", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id", "order_id"], ["orders.tenant_id", "orders.id"], name="fk_roulette_benefits_order", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id", "order_item_id"], ["order_items.tenant_id", "order_items.id"], name="fk_roulette_benefits_order_item", ondelete="RESTRICT"),
        sa.CheckConstraint("status IN ('available', 'reserved', 'redeemed', 'expired', 'cancelled')", name="ck_roulette_benefits_status"),
    )
    op.create_index("ix_roulette_benefits_tenant_customer_status", "roulette_benefits", ["tenant_id", "customer_id", "status"])

    op.create_table(
        "roulette_redemptions",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("benefit_id", sa.String(), nullable=False),
        sa.Column("order_id", sa.String(), nullable=False),
        sa.Column("order_item_id", sa.String(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="reserved"),
        sa.Column("idempotency_key_hash", sa.String(64), nullable=False),
        sa.Column("effect_snapshot", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_redemptions_tenant_id"),
        sa.UniqueConstraint("tenant_id", "benefit_id", name="uq_roulette_redemptions_benefit"),
        sa.UniqueConstraint("tenant_id", "idempotency_key_hash", name="uq_roulette_redemptions_idempotency"),
        sa.ForeignKeyConstraint(["tenant_id", "benefit_id"], ["roulette_benefits.tenant_id", "roulette_benefits.id"], name="fk_roulette_redemptions_benefit", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id", "order_id"], ["orders.tenant_id", "orders.id"], name="fk_roulette_redemptions_order", ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id", "order_item_id"], ["order_items.tenant_id", "order_items.id"], name="fk_roulette_redemptions_order_item", ondelete="RESTRICT"),
        sa.CheckConstraint("status IN ('reserved', 'committed', 'released', 'cancelled')", name="ck_roulette_redemptions_status"),
    )
    op.create_index("ix_roulette_redemptions_tenant_order", "roulette_redemptions", ["tenant_id", "order_id"])


def downgrade() -> None:
    op.drop_index("ix_roulette_redemptions_tenant_order", table_name="roulette_redemptions")
    op.drop_table("roulette_redemptions")
    op.drop_index("ix_roulette_benefits_tenant_customer_status", table_name="roulette_benefits")
    op.drop_table("roulette_benefits")
    op.drop_index("ix_roulette_spins_tenant_customer_created", table_name="roulette_spins")
    op.drop_table("roulette_spins")
    op.drop_index("ix_roulette_prizes_tenant_campaign", table_name="roulette_prizes")
    op.drop_table("roulette_prizes")
    op.drop_index("ix_roulette_campaigns_tenant_status", table_name="roulette_campaigns")
    op.drop_table("roulette_campaigns")
