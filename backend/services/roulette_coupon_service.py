"""Canonical coupon adapter for roulette financial prizes.

CouponService owns eligibility checks. Roulette owns immutable award terms and
records canonical usage in the order transaction, without record_usage's commit.
"""
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from sqlalchemy.orm import Session

from backend.core.exceptions import RouletteConfigurationConflict, RoulettePrizeUnavailable
from backend.core.tenant_context import TenantContext, TenantSource
from backend.models.coupon import Coupon, CouponType
from backend.schemas.coupon import CouponApplyIn
from backend.services.coupon_service import CouponService


class RouletteCouponService:
    def __init__(self, db: Session, tenant_id: str):
        self.db = db
        self.tenant_id = tenant_id
        self.canonical = CouponService(db, TenantContext(tenant_id=tenant_id, source=TenantSource.JOB))
        # Roulette is always tenant-scoped, even while legacy catalog flags are off.
        self.canonical._tenant_enabled = True

    def available(self, coupon_id: str, *, customer_id: str | None = None, lock: bool = False, frozen: dict | None = None) -> Coupon:
        query = self.db.query(Coupon).filter(Coupon.tenant_id == self.tenant_id, Coupon.id == coupon_id)
        if lock:
            query = query.populate_existing().with_for_update()
        coupon = query.first()
        if coupon is None or not coupon.active:
            raise RoulettePrizeUnavailable("Cupom da roleta não encontrado nesta loja ou inativo.")
        now = datetime.now(timezone.utc)
        starts_at = CouponService._as_utc(coupon.starts_at)
        ends_at = CouponService._as_utc(coupon.ends_at or coupon.expiry_date)
        if (starts_at and starts_at > now) or (ends_at and ends_at < now):
            raise RoulettePrizeUnavailable("Cupom da roleta fora da validade.")
        if coupon.max_uses is not None and (coupon.used_count or 0) >= coupon.max_uses:
            raise RoulettePrizeUnavailable("Cupom da roleta esgotado.")
        try:
            amount = Decimal(str(coupon.discount_value))
            valid = amount.is_finite() and amount > 0
        except (InvalidOperation, ValueError, TypeError):
            valid = False
        if not valid or coupon.coupon_type not in (CouponType.fixed, CouponType.percentage) or (
            coupon.coupon_type == CouponType.percentage and amount > 100
        ):
            raise RouletteConfigurationConflict("Cupom da roleta exige desconto financeiro válido.")
        if coupon.free_shipping or coupon.gift_enabled:
            raise RouletteConfigurationConflict("A roleta aceita cupons financeiros; frete e brinde de cupom exigem integração específica.")
        if frozen is not None:
            self.validate_snapshot(frozen, coupon_id)
            try:
                end = frozen.get("ends_at") or frozen.get("expiry_date")
                if end and CouponService._as_utc(datetime.fromisoformat(end)) < now:
                    raise RoulettePrizeUnavailable("Cupom publicado da roleta expirado.")
            except (TypeError, ValueError) as exc:
                raise RouletteConfigurationConflict("Validade publicada do cupom inválida.") from exc
            if frozen.get("max_uses") is not None and (coupon.used_count or 0) >= frozen["max_uses"]:
                raise RoulettePrizeUnavailable("Limite publicado do cupom atingido.")
        if customer_id:
            limits = [coupon.max_uses_per_customer]
            if frozen is not None:
                limits.append(frozen.get("max_uses_per_customer"))
            limits = [value for value in limits if value is not None]
            if limits and self.canonical._count_customer_uses(coupon.id, customer_id, None) >= min(limits):
                raise RoulettePrizeUnavailable("Cliente atingiu o limite de uso deste cupom.")
            eligibility = self.canonical._validate_trigger_eligibility(
                coupon, CouponApplyIn(code=coupon.code, order_subtotal=0, customer_id=customer_id),
            )
            if eligibility is not None:
                raise RoulettePrizeUnavailable(eligibility.message)
            if frozen is not None and frozen.get("trigger_automation_id") != coupon.trigger_automation_id:
                published = Coupon(tenant_id=self.tenant_id, trigger_automation_id=frozen.get("trigger_automation_id"))
                eligibility = self.canonical._validate_trigger_eligibility(
                    published, CouponApplyIn(code=coupon.code, order_subtotal=0, customer_id=customer_id),
                )
                if eligibility is not None:
                    raise RoulettePrizeUnavailable(eligibility.message)
        return coupon

    def snapshot(self, coupon_id: str) -> dict:
        coupon = self.available(coupon_id)
        def date(value):
            return CouponService._as_utc(value).isoformat() if value else None
        return {
            "id": coupon.id, "tenant_id": self.tenant_id, "code": coupon.code,
            "coupon_type": coupon.coupon_type.value,
            "discount_value": str(Decimal(str(coupon.discount_value))),
            "min_order_value": str(Decimal(str(coupon.min_order_value or 0))),
            "starts_at": date(coupon.starts_at), "ends_at": date(coupon.ends_at),
            "expiry_date": date(coupon.expiry_date),
            "max_uses": coupon.max_uses, "max_uses_per_customer": coupon.max_uses_per_customer,
            "trigger_automation_id": coupon.trigger_automation_id,
            "free_shipping": False, "gift_enabled": False, "stackable": bool(coupon.stackable),
        }

    def validate_snapshot(self, snapshot: dict, coupon_id: str) -> dict:
        try:
            value = Decimal(str(snapshot["discount_value"]))
            minimum = Decimal(str(snapshot["min_order_value"]))
            valid = (
                bool(coupon_id) and snapshot["id"] == coupon_id and snapshot["tenant_id"] == self.tenant_id
                and bool(snapshot["code"]) and snapshot["coupon_type"] in ("fixed", "percentage")
                and value.is_finite() and value > 0 and minimum.is_finite() and minimum >= 0
                and not snapshot.get("free_shipping") and not snapshot.get("gift_enabled")
                and (snapshot["coupon_type"] != "percentage" or value <= 100)
            )
        except (KeyError, TypeError, InvalidOperation, ValueError):
            valid = False
        if not valid:
            raise RouletteConfigurationConflict("Snapshot publicado do cupom da roleta inválido.")
        return snapshot

    def validate_redemption(self, snapshot: dict, coupon_id: str, *, customer_id: str, subtotal: float) -> Coupon:
        self.validate_snapshot(snapshot, coupon_id)
        coupon = self.available(coupon_id, customer_id=customer_id, lock=True, frozen=snapshot)
        if Decimal(str(subtotal)) < Decimal(snapshot["min_order_value"]):
            raise RoulettePrizeUnavailable("Pedido não atingiu o valor mínimo do cupom publicado.")
        # Enforce canonical current eligibility too; frozen financial terms never change.
        result = self.canonical.apply(CouponApplyIn(
            code=coupon.code, order_subtotal=subtotal, customer_id=customer_id,
        ))
        if not result.valid or result.coupon_id != coupon_id:
            raise RoulettePrizeUnavailable(result.message)
        return coupon
