"""Add versioned roulette segments and publication metadata."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261201_roulette_phase4_foundation"
down_revision = "20261201_roulette_phase3_limits"
branch_labels = None
depends_on = None


def _jsonb_default() -> sa.TextClause:
    return sa.text("'{}'::jsonb")


def upgrade() -> None:
    op.add_column("roulette_campaigns", sa.Column("published_version", sa.Integer(), nullable=True))
    op.add_column("roulette_campaigns", sa.Column("published_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "roulette_campaigns",
        sa.Column("published_by_admin_id", sa.String(), sa.ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column(
        "roulette_campaigns",
        sa.Column("publication_metadata", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
    )

    op.create_table(
        "roulette_campaign_versions",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("campaign_id", sa.String(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="draft"),
        sa.Column("snapshot", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_by_admin_id", sa.String(), sa.ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_campaign_versions_tenant_id"),
        sa.UniqueConstraint("tenant_id", "campaign_id", "version", name="uq_roulette_campaign_versions_number"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_campaign_versions_campaign",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("status IN ('draft', 'published', 'retired')", name="ck_roulette_campaign_versions_status"),
        sa.CheckConstraint("version > 0", name="ck_roulette_campaign_versions_version"),
    )
    op.create_index(
        "ix_roulette_campaign_versions_tenant_campaign",
        "roulette_campaign_versions",
        ["tenant_id", "campaign_id"],
    )

    op.create_table(
        "roulette_segments",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant_id", sa.String(), sa.ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("campaign_id", sa.String(), nullable=False),
        sa.Column("segment_type", sa.String(20), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("prize_id", sa.String(), nullable=True),
        sa.Column("display_config", postgresql.JSONB(), nullable=False, server_default=_jsonb_default()),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("tenant_id", "id", name="uq_roulette_segments_tenant_id"),
        sa.UniqueConstraint("tenant_id", "campaign_id", "position", name="uq_roulette_segments_position"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "campaign_id"],
            ["roulette_campaigns.tenant_id", "roulette_campaigns.id"],
            name="fk_roulette_segments_campaign",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "prize_id"],
            ["roulette_prizes.tenant_id", "roulette_prizes.id"],
            name="fk_roulette_segments_prize",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("segment_type IN ('prize', 'try_again', 'no_prize')", name="ck_roulette_segments_type"),
        sa.CheckConstraint("position >= 0", name="ck_roulette_segments_position"),
        sa.CheckConstraint(
            "(segment_type = 'prize' AND prize_id IS NOT NULL) OR "
            "(segment_type IN ('try_again', 'no_prize') AND prize_id IS NULL)",
            name="ck_roulette_segments_outcome",
        ),
    )
    op.create_index(
        "ix_roulette_segments_tenant_campaign_position",
        "roulette_segments",
        ["tenant_id", "campaign_id", "position"],
    )


def downgrade() -> None:
    op.drop_index("ix_roulette_segments_tenant_campaign_position", table_name="roulette_segments")
    op.drop_table("roulette_segments")
    op.drop_index("ix_roulette_campaign_versions_tenant_campaign", table_name="roulette_campaign_versions")
    op.drop_table("roulette_campaign_versions")
    op.drop_column("roulette_campaigns", "publication_metadata")
    op.drop_column("roulette_campaigns", "published_by_admin_id")
    op.drop_column("roulette_campaigns", "published_at")
    op.drop_column("roulette_campaigns", "published_version")
