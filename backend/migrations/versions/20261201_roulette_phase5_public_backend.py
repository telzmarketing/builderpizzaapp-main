"""Make the published roulette segments authoritative for public spins."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261201_roulette_phase5_public_backend"
down_revision = "20261201_roulette_phase4_foundation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "roulette_segments",
        sa.Column("probability_weight", sa.Numeric(12, 6), nullable=False, server_default="1"),
    )
    op.create_check_constraint(
        "ck_roulette_segments_probability_weight",
        "roulette_segments",
        "probability_weight > 0",
    )
    op.add_column("roulette_spins", sa.Column("segment_id", sa.String(), nullable=True))
    # Existing spins remain readable; all new outcomes retain their exact response.
    op.add_column(
        "roulette_spins",
        sa.Column("outcome_snapshot", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )
    op.create_foreign_key(
        "fk_roulette_spins_segment",
        "roulette_spins",
        "roulette_segments",
        ["tenant_id", "segment_id"],
        ["tenant_id", "id"],
        ondelete="RESTRICT",
    )


def downgrade() -> None:
    op.drop_constraint("fk_roulette_spins_segment", "roulette_spins", type_="foreignkey")
    op.drop_column("roulette_spins", "outcome_snapshot")
    op.drop_column("roulette_spins", "segment_id")
    op.drop_constraint("ck_roulette_segments_probability_weight", "roulette_segments", type_="check")
    op.drop_column("roulette_segments", "probability_weight")
