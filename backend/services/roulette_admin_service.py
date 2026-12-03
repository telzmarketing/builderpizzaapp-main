from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from backend.core.exceptions import DomainError
from backend.core.tenant_ownership import identity_catalog_enforcement_enabled
from backend.models.product import Product
from backend.models.coupon import Coupon
from backend.models.roulette import RouletteCampaign, RouletteCampaignVersion, RoulettePrize, RouletteSegment
from backend.schemas.roulette import (
    RouletteCampaignAdminIn, RoulettePrizeAdminIn, RoulettePrizeAdminOut,
    RouletteSegmentAdminIn, RouletteSegmentAdminOut,
    RoulettePopupConfig,
)
from backend.services.roulette_coupon_service import RouletteCouponService


class RouletteAdminService:
    """Tenant-scoped administrative operations for Marketing roulette."""

    def __init__(self, db: Session, tenant_id: str):
        self.db = db
        self.tenant_id = tenant_id

    def _campaign(self, campaign_id: str) -> RouletteCampaign:
        row = self.db.query(RouletteCampaign).filter(
            RouletteCampaign.tenant_id == self.tenant_id,
            RouletteCampaign.id == campaign_id,
        ).first()
        if row is None:
            raise DomainError("Campanha da roleta nao encontrada.", code="RouletteCampaignNotFound")
        return row

    def prize_sources(self) -> dict:
        """Read-only Marketing lookup respecting the catalog's legacy/enforced mode."""
        enforce_tenant = identity_catalog_enforcement_enabled()
        gifts_query = self.db.query(Product).filter(
            Product.product_type == "brinde",
            Product.active.is_(True),
        )
        coupons_query = self.db.query(Coupon)
        if enforce_tenant:
            gifts_query = gifts_query.filter(Product.tenant_id == self.tenant_id)
            coupons_query = coupons_query.filter(Coupon.tenant_id == self.tenant_id)
        return {
            "gifts": gifts_query.order_by(Product.name, Product.id).all(),
            "coupons": coupons_query.order_by(Coupon.code, Coupon.id).all(),
        }

    @staticmethod
    def _popup_config(row: RouletteCampaign) -> RoulettePopupConfig:
        return RoulettePopupConfig.model_validate({
            **((row.publication_metadata or {}).get("popup_config") or {}),
            "enabled": row.popup_enabled, "delay_seconds": row.popup_delay_seconds,
            "frequency_policy": row.popup_frequency_policy,
        })

    @classmethod
    def _campaign_values(cls, body: RouletteCampaignAdminIn, row: RouletteCampaign | None = None) -> dict:
        values = body.model_dump(exclude={"popup_config", "publication_metadata"}, exclude_unset=row is not None)
        metadata = dict(row.publication_metadata or {}) if row is not None else {}
        if "publication_metadata" in body.model_fields_set:
            metadata.update(body.publication_metadata)
        raw = {
            **(metadata.get("popup_config") or {}),
            "enabled": values.get("popup_enabled", row.popup_enabled if row is not None else body.popup_enabled),
            "delay_seconds": values.get("popup_delay_seconds", row.popup_delay_seconds if row is not None else body.popup_delay_seconds),
            "frequency_policy": values.get("popup_frequency_policy", row.popup_frequency_policy if row is not None else body.popup_frequency_policy),
        }
        if body.popup_config is not None:
            raw.update(body.popup_config.model_dump(exclude_unset=True))
        popup = RoulettePopupConfig.model_validate(raw)
        metadata["popup_config"] = popup.model_dump(exclude={"enabled", "delay_seconds", "frequency_policy"})
        values.update(popup_enabled=popup.enabled, popup_delay_seconds=popup.delay_seconds,
                      popup_frequency_policy=popup.frequency_policy, publication_metadata=metadata)
        return values

    def _validate_campaign(self, body: RouletteCampaignAdminIn, *, campaign_id: str | None = None) -> None:
        if body.ends_at and body.starts_at and body.ends_at <= body.starts_at:
            raise DomainError("O encerramento deve ser posterior ao inicio.", code="RouletteCampaignWindowInvalid")
        if body.status == "active":
            query = self.db.query(RouletteCampaign).filter(
                RouletteCampaign.tenant_id == self.tenant_id,
                RouletteCampaign.status == "active",
            )
            if campaign_id:
                query = query.filter(RouletteCampaign.id != campaign_id)
            if query.first() is not None:
                raise DomainError("Ja existe outra campanha ativa para esta loja.", code="RouletteActiveCampaignConflict")

    @classmethod
    def _dump(cls, row, prizes: list | None = None) -> dict:
        return {
            "id": row.id, "name": row.name, "status": row.status,
            "starts_at": row.starts_at, "ends_at": row.ends_at,
            "popup_enabled": row.popup_enabled,
            "popup_delay_seconds": row.popup_delay_seconds,
            "popup_frequency_policy": row.popup_frequency_policy,
            "max_spins_per_customer": row.max_spins_per_customer,
            "created_by_admin_id": row.created_by_admin_id,
            "published_version": row.published_version,
            "published_at": row.published_at,
            "published_by_admin_id": row.published_by_admin_id,
            "publication_metadata": row.publication_metadata or {},
            "visual_config": (row.publication_metadata or {}).get("visual_config", {}),
            "popup_config": cls._popup_config(row).model_dump(),
            "prizes": [cls._prize_dump(prize) for prize in (prizes or [])],
            "segments": [cls._segment_dump(segment) for segment in getattr(row, "_roulette_segments", [])],
        }

    @staticmethod
    def _prize_dump(row) -> dict:
        return {
            "id": row.id, "name": row.name, "prize_type": row.prize_type,
            "quantity": row.quantity, "product_id": row.product_id,
            "coupon_id": row.coupon_id,
            "discount_type": row.discount_type, "discount_value": row.discount_value,
            "campaign_id": row.campaign_id, "probability_weight": row.probability_weight,
            "max_uses": row.max_uses, "max_uses_per_customer": row.max_uses_per_customer,
            "expires_in_days": row.expires_in_days,
            "eligibility_snapshot": row.eligibility_snapshot or {},
            "configuration_snapshot": row.configuration_snapshot or {},
            "active": row.active,
        }

    @staticmethod
    def _segment_dump(row) -> dict:
        return {
            "id": row.id, "campaign_id": row.campaign_id, "segment_type": row.segment_type,
            "position": row.position, "prize_id": row.prize_id,
            "probability_weight": row.probability_weight,
            "display_config": row.display_config or {}, "active": row.active,
        }

    def _segments(self, campaign_id: str) -> list[RouletteSegment]:
        return self.db.query(RouletteSegment).filter(
            RouletteSegment.tenant_id == self.tenant_id,
            RouletteSegment.campaign_id == campaign_id,
        ).order_by(RouletteSegment.position, RouletteSegment.id).all()

    def list_campaigns(self) -> list[dict]:
        rows = self.db.query(RouletteCampaign).filter(
            RouletteCampaign.tenant_id == self.tenant_id,
        ).order_by(RouletteCampaign.created_at.desc()).all()
        prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id.in_([row.id for row in rows]),
        ).order_by(RoulettePrize.created_at, RoulettePrize.id).all() if rows else []
        by_campaign = {}
        for prize in prizes:
            by_campaign.setdefault(prize.campaign_id, []).append(prize)
        result = []
        for row in rows:
            row._roulette_segments = self._segments(row.id)
            result.append(self._dump(row, by_campaign.get(row.id, [])))
        return result

    def get_campaign(self, campaign_id: str) -> dict:
        row = self._campaign(campaign_id)
        prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == row.id,
        ).order_by(RoulettePrize.created_at, RoulettePrize.id).all()
        row._roulette_segments = self._segments(row.id)
        return self._dump(row, prizes)

    def create_campaign(self, body: RouletteCampaignAdminIn, admin_id: str) -> dict:
        self._validate_campaign(body)
        row = RouletteCampaign(
            id=f"roulette-campaign-{uuid.uuid4().hex[:12]}",
            tenant_id=self.tenant_id,
            created_by_admin_id=admin_id,
            **self._campaign_values(body),
        )
        self.db.add(row)
        self.db.commit()
        return self.get_campaign(row.id)

    def update_campaign(self, campaign_id: str, body: RouletteCampaignAdminIn) -> dict:
        row = self._campaign(campaign_id)
        self._validate_campaign(body, campaign_id=row.id)
        for key, value in self._campaign_values(body, row).items():
            setattr(row, key, value)
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self.get_campaign(row.id)

    def publish_campaign(self, campaign_id: str, admin_id: str | None = None) -> dict:
        row = self._campaign(campaign_id)
        query = self.db.query(RouletteCampaign).filter(
            RouletteCampaign.tenant_id == self.tenant_id,
            RouletteCampaign.status == "active",
            RouletteCampaign.id != row.id,
        )
        if query.first() is not None:
            raise DomainError("Ja existe outra campanha ativa para esta loja.", code="RouletteActiveCampaignConflict")
        prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == row.id,
            RoulettePrize.active.is_(True),
        ).count()
        segments = self._segments(row.id)
        if segments:
            self._validate_segments(row.id, segments)
            if not any(segment.active for segment in segments):
                raise DomainError("A campanha precisa de ao menos um segmento ativo.", code="RouletteCampaignWithoutResults")
        elif prizes == 0:
            raise DomainError("A campanha precisa de ao menos um premio ativo.", code="RouletteCampaignWithoutPrizes")
        all_prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == row.id,
        ).order_by(RoulettePrize.created_at, RoulettePrize.id).all()
        published_prizes = []
        for prize in all_prizes:
            prize_data = self._prize_dump(prize)
            if prize.active and prize.prize_type == "coupon":
                self._validate_prize(row.id, RoulettePrizeAdminIn.model_validate(prize_data))
                prize_data["coupon_snapshot"] = RouletteCouponService(self.db, self.tenant_id).snapshot(prize.coupon_id)
            published_prizes.append(RoulettePrizeAdminOut.model_validate(prize_data).model_dump(mode="json"))
        now = datetime.now(timezone.utc)
        versions = self.db.query(RouletteCampaignVersion).filter(
            RouletteCampaignVersion.tenant_id == self.tenant_id,
            RouletteCampaignVersion.campaign_id == row.id,
        ).all()
        for version in versions:
            if version.status == "published":
                version.status = "retired"
        next_version = max((version.version for version in versions), default=0) + 1
        snapshot = {
            "campaign": {"id": row.id, "name": row.name, "popup_delay_seconds": row.popup_delay_seconds,
                         "popup_enabled": row.popup_enabled, "popup_frequency_policy": row.popup_frequency_policy,
                         "max_spins_per_customer": row.max_spins_per_customer},
            "popup_config": self._popup_config(row).model_dump(mode="json"),
            "segments": [RouletteSegmentAdminOut.model_validate(self._segment_dump(segment)).model_dump(mode="json") for segment in segments],
            "prizes": published_prizes,
        }
        self.db.add(RouletteCampaignVersion(
            id=f"roulette-campaign-version-{uuid.uuid4().hex[:12]}", tenant_id=self.tenant_id,
            campaign_id=row.id, version=next_version, status="published", snapshot=snapshot,
            published_at=now, published_by_admin_id=admin_id,
        ))
        row.status = "active"
        row.published_version = next_version
        row.published_at = now
        row.publication_metadata = {**(row.publication_metadata or {}), "version": next_version,
                                    "segment_count": len(segments), "result_count": prizes}
        row.updated_at = now
        self.db.commit()
        return self.get_campaign(row.id)

    def activate_campaign(self, campaign_id: str, admin_id: str | None = None) -> dict:
        """Activate a campaign without deleting or rewriting its history."""
        return self.publish_campaign(campaign_id, admin_id=admin_id)

    def deactivate_campaign(self, campaign_id: str) -> dict:
        row = self._campaign(campaign_id)
        if row.status != "active":
            return self.get_campaign(row.id)
        row.status = "paused"
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self.get_campaign(row.id)

    def list_prizes(self, campaign_id: str) -> list[dict]:
        self._campaign(campaign_id)
        rows = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == campaign_id,
        ).order_by(RoulettePrize.created_at, RoulettePrize.id).all()
        return [self._prize_dump(row) for row in rows]

    def _validate_prize(self, campaign_id: str, body: RoulettePrizeAdminIn) -> None:
        self._campaign(campaign_id)
        if body.prize_type == "coupon":
            if not body.coupon_id or body.product_id or body.discount_type or body.discount_value is not None or body.quantity != 1:
                raise DomainError("Prêmio de cupom exige um cupom existente e não aceita produto ou desconto manual.", code="RoulettePrizeConfigurationInvalid")
            RouletteCouponService(self.db, self.tenant_id).available(body.coupon_id)
            return
        if body.coupon_id:
            raise DomainError("Somente prêmio de cupom pode referenciar um cupom.", code="RoulettePrizeConfigurationInvalid")
        if body.prize_type == "product_gift":
            if not body.product_id or body.discount_type or body.discount_value is not None:
                raise DomainError("Brinde exige produto e nao aceita desconto.", code="RoulettePrizeConfigurationInvalid")
            product = self.db.query(Product).filter(
                Product.tenant_id == self.tenant_id,
                Product.id == body.product_id,
                Product.active.is_(True),
            ).first()
            if product is None:
                raise DomainError("Produto do brinde nao encontrado ou inativo.", code="RoulettePrizeProductInvalid")
        elif body.product_id or not body.discount_type or body.discount_value is None:
            raise DomainError("Desconto exige tipo e valor e nao aceita produto.", code="RoulettePrizeConfigurationInvalid")
        if body.discount_type == "percentage" and body.discount_value > 100:
            raise DomainError("Desconto percentual nao pode superar 100%.", code="RoulettePrizeConfigurationInvalid")

    def create_prize(self, campaign_id: str, body: RoulettePrizeAdminIn) -> dict:
        self._validate_prize(campaign_id, body)
        row = RoulettePrize(
            id=f"roulette-prize-{uuid.uuid4().hex[:12]}",
            tenant_id=self.tenant_id,
            campaign_id=campaign_id,
            **body.model_dump(),
        )
        self.db.add(row)
        self.db.commit()
        return self._prize_dump(row)

    def update_prize(self, prize_id: str, body: RoulettePrizeAdminIn) -> dict:
        row = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.id == prize_id,
        ).first()
        if row is None:
            raise DomainError("Premio da roleta nao encontrado.", code="RoulettePrizeNotFound")
        self._validate_prize(row.campaign_id, body)
        for key, value in body.model_dump().items():
            setattr(row, key, value)
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self._prize_dump(row)

    def _validate_segments(self, campaign_id: str, segments: list[RouletteSegment]) -> None:
        positions = [segment.position for segment in segments]
        if len(positions) != len(set(positions)):
            raise DomainError("As posicoes dos segmentos devem ser unicas.", code="RouletteSegmentPositionConflict")
        for segment in segments:
            if segment.segment_type not in {"prize", "try_again", "no_prize"}:
                raise DomainError("Tipo de segmento invalido.", code="RouletteSegmentTypeInvalid")
            if segment.segment_type == "prize":
                if not segment.prize_id:
                    raise DomainError("Segmento de premio exige um premio.", code="RouletteSegmentPrizeRequired")
                prize = self.db.query(RoulettePrize).filter(
                    RoulettePrize.tenant_id == self.tenant_id,
                    RoulettePrize.campaign_id == campaign_id,
                    RoulettePrize.id == segment.prize_id,
                ).first()
                if prize is None:
                    raise DomainError("Premio do segmento nao pertence a campanha.", code="RouletteSegmentPrizeInvalid")
                if not prize.active:
                    raise DomainError("Segmento de premio exige um premio ativo.", code="RouletteSegmentPrizeInactive")
            elif segment.prize_id:
                raise DomainError("Segmento sem premio nao pode apontar para premio.", code="RouletteSegmentPrizeUnexpected")

    def list_segments(self, campaign_id: str) -> list[dict]:
        self._campaign(campaign_id)
        return [self._segment_dump(row) for row in self._segments(campaign_id)]

    def create_segment(self, campaign_id: str, body: RouletteSegmentAdminIn) -> dict:
        self._campaign(campaign_id)
        existing = self._segments(campaign_id)
        if any(row.position == body.position for row in existing):
            raise DomainError("A posicao do segmento ja esta ocupada.", code="RouletteSegmentPositionConflict")
        row = RouletteSegment(
            id=f"roulette-segment-{uuid.uuid4().hex[:12]}", tenant_id=self.tenant_id,
            campaign_id=campaign_id, **body.model_dump(),
        )
        self._validate_segments(campaign_id, existing + [row])
        self.db.add(row)
        self.db.commit()
        return self._segment_dump(row)

    def update_segment(self, segment_id: str, body: RouletteSegmentAdminIn) -> dict:
        row = self.db.query(RouletteSegment).filter(
            RouletteSegment.tenant_id == self.tenant_id, RouletteSegment.id == segment_id,
        ).first()
        if row is None:
            raise DomainError("Segmento da roleta nao encontrado.", code="RouletteSegmentNotFound")
        for key, value in body.model_dump().items():
            setattr(row, key, value)
        self._validate_segments(row.campaign_id, self._segments(row.campaign_id))
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self._segment_dump(row)

    def delete_segment(self, segment_id: str) -> None:
        row = self.db.query(RouletteSegment).filter(
            RouletteSegment.tenant_id == self.tenant_id, RouletteSegment.id == segment_id,
        ).first()
        if row is None:
            raise DomainError("Segmento da roleta nao encontrado.", code="RouletteSegmentNotFound")
        self.db.delete(row)
        self.db.commit()

    def replace_segments(self, campaign_id: str, bodies: list[RouletteSegmentAdminIn]) -> list[dict]:
        self._campaign(campaign_id)
        rows = [RouletteSegment(
            id=f"roulette-segment-{uuid.uuid4().hex[:12]}", tenant_id=self.tenant_id,
            campaign_id=campaign_id, **body.model_dump(),
        ) for body in bodies]
        self._validate_segments(campaign_id, rows)
        self.db.query(RouletteSegment).filter(
            RouletteSegment.tenant_id == self.tenant_id,
            RouletteSegment.campaign_id == campaign_id,
        ).delete(synchronize_session=False)
        self.db.add_all(rows)
        self.db.commit()
        return [self._segment_dump(row) for row in sorted(rows, key=lambda item: (item.position, item.id))]

