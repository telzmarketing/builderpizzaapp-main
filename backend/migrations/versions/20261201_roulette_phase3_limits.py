"""Add persisted roulette spin and prize usage limits."""

from alembic import op
import sqlalchemy as sa


revision = "20261201_roulette_phase3_limits"
down_revision = "20261201_roulette_phase2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("roulette_campaigns", sa.Column("max_spins_per_customer", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_roulette_campaigns_max_spins",
        "roulette_campaigns",
        "max_spins_per_customer IS NULL OR max_spins_per_customer > 0",
    )
    op.add_column("roulette_prizes", sa.Column("max_uses", sa.Integer(), nullable=True))
    op.add_column("roulette_prizes", sa.Column("max_uses_per_customer", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_roulette_prizes_max_uses",
        "roulette_prizes",
        "max_uses IS NULL OR max_uses > 0",
    )
    op.create_check_constraint(
        "ck_roulette_prizes_max_uses_per_customer",
        "roulette_prizes",
        "max_uses_per_customer IS NULL OR max_uses_per_customer > 0",
    )


def downgrade() -> None:
    op.drop_constraint("ck_roulette_prizes_max_uses_per_customer", "roulette_prizes", type_="check")
    op.drop_constraint("ck_roulette_prizes_max_uses", "roulette_prizes", type_="check")
    op.drop_column("roulette_prizes", "max_uses_per_customer")
    op.drop_column("roulette_prizes", "max_uses")
    op.drop_constraint("ck_roulette_campaigns_max_spins", "roulette_campaigns", type_="check")
    op.drop_column("roulette_campaigns", "max_spins_per_customer")
