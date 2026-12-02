from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from pydantic import ValidationError
from sqlalchemy import or_
from sqlalchemy.orm import Session

from backend.core.exceptions import (
    IdempotencyKeyRequired,
    RouletteConfigurationConflict,
    RouletteLimitReached,
    RouletteNotAvailable,
    RoulettePrizeUnavailable,
)
from backend.models.roulette import (
    RouletteBenefit, RouletteCampaign, RouletteCampaignVersion, RoulettePrize,
    RouletteSegment, RouletteSpin,
)
from backend.models.order import Order, OrderItem
from backend.schemas.roulette import RoulettePrizeAdminOut, RouletteSegmentPublicOut, RouletteSpinOut
from backend.services.idempotency_service import IdempotencyService


class RouletteService:
    def __init__(self, db: Session, tenant_id: str):
        self.db = db
        self.tenant_id = tenant_id
        self.idempotency = IdempotencyService(db, tenant_id)

    def _active_campaign(self, campaign_id: str | None = None, *, lock: bool = False) -> RouletteCampaign:
        now = datetime.now(timezone.utc)
        query = self.db.query(RouletteCampaign).filter(
            RouletteCampaign.tenant_id == self.tenant_id,
            RouletteCampaign.status == "active",
            or_(RouletteCampaign.starts_at.is_(None), RouletteCampaign.starts_at <= now),
            or_(RouletteCampaign.ends_at.is_(None), RouletteCampaign.ends_at >= now),
        )
        if campaign_id:
            query = query.filter(RouletteCampaign.id == campaign_id)
        query = query.order_by(RouletteCampaign.starts_at.desc(), RouletteCampaign.id)
        if lock:
            query = query.with_for_update()
        campaigns = query.all()
        if not campaigns:
            raise RouletteNotAvailable("Nenhuma campanha da roleta está ativa para esta loja.")
        if len(campaigns) > 1:
            raise RouletteConfigurationConflict("Mais de uma campanha da roleta está ativa para esta loja.")
        return campaigns[0]

    def _published_configuration(self, campaign: RouletteCampaign) -> tuple[list[dict], dict[str, dict]]:
        """Read immutable publication data, never the editable draft configuration."""
        version = self.db.query(RouletteCampaignVersion).filter(
            RouletteCampaignVersion.tenant_id == self.tenant_id,
            RouletteCampaignVersion.campaign_id == campaign.id,
            RouletteCampaignVersion.version == campaign.published_version,
            RouletteCampaignVersion.status == "published",
        ).first() if campaign.published_version else None
        if version is None:
            raise RouletteConfigurationConflict("A campanha não possui uma versão publicada válida.")
        try:
            snapshot = version.snapshot or {}
            segments = [
                RouletteSegmentPublicOut.model_validate(row).model_dump()
                for row in snapshot["segments"] if row.get("active", True)
            ]
            prizes = {
                row["id"]: RoulettePrizeAdminOut.model_validate(row).model_dump()
                for row in snapshot["prizes"] if row.get("active", True)
            }
        except (ValidationError, KeyError, TypeError, AttributeError) as exc:
            raise RouletteConfigurationConflict("A configuração publicada da roleta é inválida.") from exc
        segments.sort(key=lambda row: (row["position"], row["id"]))
        if not segments or len({row["position"] for row in segments}) != len(segments) or len({row["id"] for row in segments}) != len(segments):
            raise RouletteConfigurationConflict("Os segmentos publicados estão ausentes ou possuem posições duplicadas.")
        segment_ids = {row[0] for row in self.db.query(RouletteSegment.id).filter(
            RouletteSegment.tenant_id == self.tenant_id,
            RouletteSegment.campaign_id == campaign.id,
        ).all()}
        prize_ids = {row[0] for row in self.db.query(RoulettePrize.id).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == campaign.id,
        ).all()}
        for segment in segments:
            prize_id = segment["prize_id"]
            valid_prize = prize_id in prizes and prize_id in prize_ids
            if segment["id"] not in segment_ids or (
                segment["segment_type"] == "prize" and not valid_prize
            ) or (segment["segment_type"] != "prize" and prize_id is not None):
                raise RouletteConfigurationConflict("Um segmento publicado possui referência inválida.")
        return segments, prizes

    def public_campaign(self) -> dict:
        campaign = self._active_campaign()
        segments, prizes = self._published_configuration(campaign)
        referenced = {segment["prize_id"] for segment in segments if segment["segment_type"] == "prize"}
        return {"campaign": campaign, "prizes": [prizes[key] for key in sorted(referenced)], "segments": segments}

    @staticmethod
    def _hash_key(value: str) -> str:
        return hashlib.sha256(value.encode("utf-8")).hexdigest()

    def _available_prizes(self, campaign: RouletteCampaign, customer_id: str, prizes: dict[str, dict]) -> dict[str, dict]:
        now = datetime.now(timezone.utc)
        available: dict[str, dict] = {}
        for prize in prizes.values():
            total_used = self.db.query(RouletteBenefit.id).filter(
                RouletteBenefit.tenant_id == self.tenant_id,
                RouletteBenefit.prize_id == prize["id"],
                RouletteBenefit.status.in_(("available", "reserved", "redeemed")),
                or_(RouletteBenefit.expires_at.is_(None), RouletteBenefit.expires_at > now),
            ).count()
            customer_used = self.db.query(RouletteBenefit.id).filter(
                RouletteBenefit.tenant_id == self.tenant_id,
                RouletteBenefit.prize_id == prize["id"],
                RouletteBenefit.customer_id == customer_id,
                RouletteBenefit.status.in_(("available", "reserved", "redeemed")),
                or_(RouletteBenefit.expires_at.is_(None), RouletteBenefit.expires_at > now),
            ).count()
            if prize["max_uses"] is not None and total_used >= prize["max_uses"]:
                continue
            if prize["max_uses_per_customer"] is not None and customer_used >= prize["max_uses_per_customer"]:
                continue
            available[prize["id"]] = prize
        return available

    @staticmethod
    def _pick_segment(segments: list[dict]) -> dict:
        if not segments:
            raise RoulettePrizeUnavailable("Nenhum resultado disponível para este cliente.")
        # Numeric(12, 6) weights map exactly to integer tickets, without float rounding.
        weights = [int(Decimal(str(row["probability_weight"])) * 1_000_000) for row in segments]
        if any(weight <= 0 for weight in weights):
            raise RouletteConfigurationConflict("Os pesos dos segmentos devem ser positivos.")
        target = secrets.randbelow(sum(weights))
        cursor = 0
        for segment, weight in zip(segments, weights):
            cursor += weight
            if target < cursor:
                return segment
        return segments[-1]

    @staticmethod
    def _benefit_payload(benefit: RouletteBenefit, snapshot: dict) -> dict:
        return {
            "id": benefit.id,
            "customer_id": benefit.customer_id,
            "status": benefit.status,
            "prize_type": snapshot["prize_type"],
            "prize_name": snapshot["name"],
            "product_id": snapshot.get("product_id"),
            "quantity": snapshot["quantity"],
            "discount_type": snapshot.get("discount_type"),
            "discount_value": snapshot.get("discount_value"),
            "expires_at": benefit.expires_at,
            "order_id": benefit.order_id,
            "order_item_id": benefit.order_item_id,
            "segment_position": snapshot.get("segment_position"),
            "segment_type": snapshot.get("segment_type"),
        }

    def _replay_spin(self, resource_id: str, *, customer_id: str, key: str) -> dict:
        spin = self.db.query(RouletteSpin).filter(
            RouletteSpin.tenant_id == self.tenant_id,
            RouletteSpin.id == resource_id,
            RouletteSpin.customer_id == customer_id,
            RouletteSpin.idempotency_key_hash == self._hash_key(key),
        ).first()
        if spin is None:
            # Before segment outcomes, completed keys pointed at benefits.
            benefit = self.db.query(RouletteBenefit).filter(
                RouletteBenefit.tenant_id == self.tenant_id,
                RouletteBenefit.id == resource_id,
                RouletteBenefit.customer_id == customer_id,
            ).first()
            if benefit is not None:
                spin = self.db.query(RouletteSpin).filter(
                    RouletteSpin.tenant_id == self.tenant_id,
                    RouletteSpin.id == benefit.spin_id,
                    RouletteSpin.customer_id == customer_id,
                    RouletteSpin.idempotency_key_hash == self._hash_key(key),
                ).first()
        if spin is None or spin.status != "completed":
            raise RouletteConfigurationConflict("O giro idempotente da roleta não foi encontrado.")
        response = (spin.outcome_snapshot or {}).get("response")
        if response:
            return RouletteSpinOut.model_validate(response).model_dump(mode="json")
        benefit = self.db.query(RouletteBenefit).filter(
            RouletteBenefit.tenant_id == self.tenant_id,
            RouletteBenefit.spin_id == spin.id,
            RouletteBenefit.customer_id == customer_id,
        ).first()
        if benefit is None:
            raise RouletteConfigurationConflict("O resultado histórico do giro não foi encontrado.")
        snapshot = benefit.benefit_snapshot or {}
        return RouletteSpinOut(
            spin_id=spin.id, outcome_type="prize", segment_id=spin.segment_id,
            segment_position=snapshot.get("segment_position"),
            benefit=self._benefit_payload(benefit, snapshot),
        ).model_dump(mode="json")

    def spin(self, *, customer_id: str, key: str, campaign_id: str | None, session_id: str | None) -> dict:
        key = (key or "").strip()
        if not key:
            raise IdempotencyKeyRequired()
        payload = {
            "customer_id": customer_id,
            "campaign_id": campaign_id,
            "session_id": session_id,
        }
        claim = self.idempotency.claim(key, "roulette.spin", payload)
        if claim.replay_resource_id:
            return self._replay_spin(claim.replay_resource_id, customer_id=customer_id, key=key)

        try:
            # The campaign row is the serialization point for per-campaign
            # spin/prize limits. Different idempotency keys must not race
            # through the same counters.
            campaign = self._active_campaign(campaign_id, lock=True)
            segments, published_prizes = self._published_configuration(campaign)
            spin_count = self.db.query(RouletteSpin.id).filter(
                RouletteSpin.tenant_id == self.tenant_id,
                RouletteSpin.campaign_id == campaign.id,
                RouletteSpin.customer_id == customer_id,
                RouletteSpin.status == "completed",
            ).count()
            if campaign.max_spins_per_customer is not None and spin_count >= campaign.max_spins_per_customer:
                raise RouletteLimitReached("O cliente atingiu o limite de giros desta campanha.")

            available = self._available_prizes(campaign, customer_id, published_prizes)
            segment = self._pick_segment([
                row for row in segments if row["segment_type"] != "prize" or row["prize_id"] in available
            ])
            spin = RouletteSpin(
                id=str(uuid.uuid4()), tenant_id=self.tenant_id, campaign_id=campaign.id,
                customer_id=customer_id, session_id=session_id,
                segment_id=segment["id"], prize_id=segment["prize_id"],
                status="completed", idempotency_key_hash=self._hash_key(key),
            )
            self.db.add(spin)
            # No ORM relationships: explicitly persist the parent before its benefit.
            self.db.flush()
            benefit = None
            if segment["segment_type"] == "prize":
                prize = available[segment["prize_id"]]
                now = datetime.now(timezone.utc)
                expires_at = now + timedelta(days=prize["expires_in_days"]) if prize["expires_in_days"] else None
                original_price = None
                if prize["product_id"]:
                    from backend.models.product import Product
                    product = self.db.query(Product).filter(
                        Product.id == prize["product_id"],
                        Product.tenant_id == self.tenant_id,
                        Product.active.is_(True),
                    ).first()
                    if product is None:
                        raise RoulettePrizeUnavailable("O produto do prêmio não está disponível.")
                    original_price = str(product.price)
                snapshot = {
                    "name": prize["name"], "prize_type": prize["prize_type"],
                    "quantity": prize["quantity"], "product_id": prize["product_id"],
                    "discount_type": prize["discount_type"],
                    "discount_value": str(prize["discount_value"]) if prize["discount_value"] is not None else None,
                    "original_price": original_price,
                    "configuration": prize["configuration_snapshot"],
                    "eligibility": prize["eligibility_snapshot"],
                    "segment_position": segment["position"], "segment_type": segment["segment_type"],
                }
                benefit = RouletteBenefit(
                    id=str(uuid.uuid4()), tenant_id=self.tenant_id, customer_id=customer_id,
                    spin_id=spin.id, prize_id=prize["id"], status="available",
                    benefit_snapshot=snapshot, expires_at=expires_at,
                )
                self.db.add(benefit)
                self.db.flush()
            response = RouletteSpinOut(
                spin_id=spin.id, outcome_type=segment["segment_type"],
                segment_id=segment["id"], segment_position=segment["position"],
                published_version=campaign.published_version,
                benefit=self._benefit_payload(benefit, benefit.benefit_snapshot) if benefit else None,
            ).model_dump(mode="json")
            spin.outcome_snapshot = {
                "response": response, "request": payload,
                "segment": RouletteSegmentPublicOut.model_validate(segment).model_dump(mode="json"),
            }
            # Result, optional benefit and key completion commit atomically.
            self.idempotency.complete(claim.record, spin.id, commit=False)
            self.db.commit()
            return response
        except Exception:
            self.idempotency.abandon(claim.record)
            raise

    def list_customer_benefits(self, customer_id: str) -> list[dict]:
        rows = self.db.query(RouletteBenefit).filter(
            RouletteBenefit.tenant_id == self.tenant_id,
            RouletteBenefit.customer_id == customer_id,
        ).order_by(RouletteBenefit.created_at.desc()).all()
        return [self._benefit_payload(row, row.benefit_snapshot or {}) for row in rows]

    def lock_benefit_for_order(self, *, benefit_id: str, customer_id: str) -> tuple[RouletteBenefit, dict]:
        benefit = self.db.query(RouletteBenefit).filter(
            RouletteBenefit.tenant_id == self.tenant_id,
            RouletteBenefit.id == benefit_id,
            RouletteBenefit.customer_id == customer_id,
        ).with_for_update().first()
        if benefit is None:
            raise RouletteNotAvailable("Benefício da roleta não encontrado para este cliente.")
        now = datetime.now(timezone.utc)
        if benefit.expires_at and benefit.expires_at <= now:
            if benefit.status in {"available", "reserved"}:
                benefit.status = "expired"
            raise RouletteNotAvailable("O benefício da roleta expirou.")
        if benefit.status != "available":
            raise RouletteLimitReached("O benefício da roleta já foi reservado ou utilizado.")
        snapshot = benefit.benefit_snapshot or {}
        if snapshot.get("prize_type") not in {"product_gift", "discount"}:
            raise RouletteConfigurationConflict("O tipo do benefício da roleta é inválido.")
        return benefit, snapshot

    def get_available_benefit(self, *, benefit_id: str, customer_id: str) -> tuple[RouletteBenefit, dict]:
        """Read-only validation used by checkout quotation."""
        benefit = self.db.query(RouletteBenefit).filter(
            RouletteBenefit.tenant_id == self.tenant_id,
            RouletteBenefit.id == benefit_id,
            RouletteBenefit.customer_id == customer_id,
        ).first()
        if benefit is None:
            raise RouletteNotAvailable("Beneficio da roleta nao encontrado para este cliente.")
        now = datetime.now(timezone.utc)
        if benefit.expires_at and benefit.expires_at <= now:
            raise RouletteNotAvailable("O beneficio da roleta expirou.")
        if benefit.status != "available":
            raise RouletteLimitReached("O beneficio da roleta ja foi reservado ou utilizado.")
        snapshot = benefit.benefit_snapshot or {}
        if snapshot.get("prize_type") not in {"product_gift", "discount"}:
            raise RouletteConfigurationConflict("O tipo do beneficio da roleta e invalido.")
        return benefit, snapshot

    def commit_order_redemption(
        self,
        *,
        benefit: RouletteBenefit,
        order: Order,
        order_item: OrderItem | None,
        payment_pending: bool,
        effect_snapshot: dict,
    ) -> RouletteRedemption:
        from backend.models.roulette import RouletteRedemption

        status = "reserved" if payment_pending else "committed"
        benefit.status = "reserved" if payment_pending else "redeemed"
        benefit.order_id = order.id
        benefit.order_item_id = order_item.id if order_item else None
        benefit.redeemed_at = None if payment_pending else datetime.now(timezone.utc)
        redemption = RouletteRedemption(
            id=str(uuid.uuid4()),
            tenant_id=self.tenant_id,
            benefit_id=benefit.id,
            order_id=order.id,
            order_item_id=order_item.id if order_item else None,
            status=status,
            idempotency_key_hash=self._hash_key(f"{benefit.id}:{order.id}"),
            effect_snapshot=effect_snapshot,
        )
        self.db.add(redemption)
        self.db.flush()
        return redemption

    def release_order_redemption(self, order_id: str) -> int:
        """Release roulette benefits reserved by an unpaid order, idempotently."""
        from backend.models.roulette import RouletteRedemption
        rows = self.db.query(RouletteRedemption).filter(
            RouletteRedemption.tenant_id == self.tenant_id,
            RouletteRedemption.order_id == order_id,
            RouletteRedemption.status == "reserved",
        ).with_for_update().all()
        for redemption in rows:
            redemption.status = "released"
            benefit = self.db.query(RouletteBenefit).filter(
                RouletteBenefit.tenant_id == self.tenant_id,
                RouletteBenefit.id == redemption.benefit_id,
            ).with_for_update().first()
            if benefit and benefit.status == "reserved":
                benefit.status = "available"
                benefit.order_id = None
                benefit.order_item_id = None
        if rows:
            self.db.flush()
        return len(rows)
