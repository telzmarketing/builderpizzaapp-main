"""Allow roulette prizes to reference canonical tenant coupons."""
from alembic import op
import sqlalchemy as sa

revision = "20261202_roulette_coupons"
down_revision = "20261201_roulette_phase5_public_backend"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("roulette_prizes", sa.Column("coupon_id", sa.String(), nullable=True))
    op.create_foreign_key(
        "fk_roulette_prizes_coupon", "roulette_prizes", "coupons",
        ["tenant_id", "coupon_id"], ["tenant_id", "id"], ondelete="RESTRICT",
    )
    op.drop_constraint("ck_roulette_prizes_type", "roulette_prizes", type_="check")
    op.drop_constraint("ck_roulette_prizes_effect", "roulette_prizes", type_="check")
    op.create_check_constraint("ck_roulette_prizes_type", "roulette_prizes", "prize_type IN ('product_gift', 'discount', 'coupon')")
    op.create_check_constraint("ck_roulette_prizes_effect", "roulette_prizes", (
        "(prize_type = 'product_gift' AND product_id IS NOT NULL AND coupon_id IS NULL AND discount_type IS NULL AND discount_value IS NULL) "
        "OR (prize_type = 'discount' AND product_id IS NULL AND coupon_id IS NULL AND discount_type IN ('percentage', 'fixed') AND discount_value > 0) "
        "OR (prize_type = 'coupon' AND coupon_id IS NOT NULL AND product_id IS NULL AND discount_type IS NULL AND discount_value IS NULL)"
    ))


def downgrade():
    # Preserve business records instead of silently stripping coupon prizes.
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM roulette_prizes WHERE prize_type = 'coupon') THEN
            RAISE EXCEPTION 'Cannot downgrade roulette coupons while coupon prizes exist';
        END IF;
    END $$;""")
    op.drop_constraint("ck_roulette_prizes_effect", "roulette_prizes", type_="check")
    op.drop_constraint("ck_roulette_prizes_type", "roulette_prizes", type_="check")
    op.drop_constraint("fk_roulette_prizes_coupon", "roulette_prizes", type_="foreignkey")
    op.drop_column("roulette_prizes", "coupon_id")
    op.create_check_constraint("ck_roulette_prizes_type", "roulette_prizes", "prize_type IN ('product_gift', 'discount')")
    op.create_check_constraint("ck_roulette_prizes_effect", "roulette_prizes", (
        "(prize_type = 'product_gift' AND product_id IS NOT NULL AND discount_type IS NULL AND discount_value IS NULL) "
        "OR (prize_type = 'discount' AND product_id IS NULL AND discount_type IN ('percentage', 'fixed') AND discount_value > 0)"
    ))
