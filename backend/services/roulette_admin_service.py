from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from backend.core.exceptions import DomainError
from backend.models.product import Product
from backend.models.roulette import RouletteCampaign, RoulettePrize
from backend.schemas.roulette import RouletteCampaignAdminIn, RoulettePrizeAdminIn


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
            "prizes": [cls._prize_dump(prize) for prize in (prizes or [])],
        }

    @staticmethod
    def _prize_dump(row) -> dict:
        return {
            "id": row.id, "name": row.name, "prize_type": row.prize_type,
            "quantity": row.quantity, "product_id": row.product_id,
            "discount_type": row.discount_type, "discount_value": row.discount_value,
            "campaign_id": row.campaign_id, "probability_weight": row.probability_weight,
            "max_uses": row.max_uses, "max_uses_per_customer": row.max_uses_per_customer,
            "expires_in_days": row.expires_in_days,
            "eligibility_snapshot": row.eligibility_snapshot or {},
            "configuration_snapshot": row.configuration_snapshot or {},
            "active": row.active,
        }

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
        return [self._dump(row, by_campaign.get(row.id, [])) for row in rows]

    def get_campaign(self, campaign_id: str) -> dict:
        row = self._campaign(campaign_id)
        prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == row.id,
        ).order_by(RoulettePrize.created_at, RoulettePrize.id).all()
        return self._dump(row, prizes)

    def create_campaign(self, body: RouletteCampaignAdminIn, admin_id: str) -> dict:
        self._validate_campaign(body)
        row = RouletteCampaign(
            id=f"roulette-campaign-{uuid.uuid4().hex[:12]}",
            tenant_id=self.tenant_id,
            created_by_admin_id=admin_id,
            **body.model_dump(),
        )
        self.db.add(row)
        self.db.commit()
        return self.get_campaign(row.id)

    def update_campaign(self, campaign_id: str, body: RouletteCampaignAdminIn) -> dict:
        row = self._campaign(campaign_id)
        self._validate_campaign(body, campaign_id=row.id)
        for key, value in body.model_dump().items():
            setattr(row, key, value)
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self.get_campaign(row.id)

    def publish_campaign(self, campaign_id: str) -> dict:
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
        if prizes == 0:
            raise DomainError("A campanha precisa de ao menos um premio ativo.", code="RouletteCampaignWithoutPrizes")
        row.status = "active"
        row.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        return self.get_campaign(row.id)

    def activate_campaign(self, campaign_id: str) -> dict:
        """Activate a campaign without deleting or rewriting its history."""
        return self.publish_campaign(campaign_id)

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

