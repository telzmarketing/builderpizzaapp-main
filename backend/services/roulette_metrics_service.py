"""Tenant-scoped, auditable indicators for Marketing roulette."""

from decimal import Decimal

from backend.core.exceptions import DomainError
from backend.models.roulette import (
    RouletteBenefit,
    RouletteCampaign,
    RoulettePrize,
    RouletteRedemption,
    RouletteSpin,
)


class RouletteMetricsService:
    def __init__(self, db, tenant_id: str):
        self.db = db
        self.tenant_id = tenant_id

    def campaign(self, campaign_id: str) -> dict:
        campaign = self.db.query(RouletteCampaign).filter(
            RouletteCampaign.id == campaign_id,
            RouletteCampaign.tenant_id == self.tenant_id,
        ).first()
        if not campaign:
            raise DomainError("Campanha da roleta não encontrada.", code="RouletteCampaignNotFound")

        prizes = self.db.query(RoulettePrize).filter(
            RoulettePrize.tenant_id == self.tenant_id,
            RoulettePrize.campaign_id == campaign_id,
        ).all()
        spins = self.db.query(RouletteSpin).filter(
            RouletteSpin.tenant_id == self.tenant_id,
            RouletteSpin.campaign_id == campaign_id,
        ).all()
        prize_ids = {prize.id for prize in prizes}
        benefits = self.db.query(RouletteBenefit).filter(
            RouletteBenefit.tenant_id == self.tenant_id,
            RouletteBenefit.prize_id.in_(prize_ids or {"__none__"}),
        ).all()
        benefit_ids = {benefit.id for benefit in benefits}
        redemptions = self.db.query(RouletteRedemption).filter(
            RouletteRedemption.tenant_id == self.tenant_id,
            RouletteRedemption.benefit_id.in_(benefit_ids or {"__none__"}),
        ).all()

        by_prize = {
            prize.id: {
                "prize_id": prize.id,
                "prize_name": prize.name,
                "spins": 0,
                "benefits": 0,
                "redeemed_benefits": 0,
                "committed_redemptions": 0,
            }
            for prize in prizes
        }
        for spin in spins:
            if spin.status == "completed" and spin.prize_id in by_prize:
                by_prize[spin.prize_id]["spins"] += 1
        for benefit in benefits:
            row = by_prize.get(benefit.prize_id)
            if row:
                row["benefits"] += 1
                row["redeemed_benefits"] += int(benefit.status == "redeemed")
        redemption_by_benefit = {redemption.benefit_id: redemption for redemption in redemptions}
        for benefit in benefits:
            redemption = redemption_by_benefit.get(benefit.id)
            if redemption and redemption.status == "committed" and benefit.prize_id in by_prize:
                by_prize[benefit.prize_id]["committed_redemptions"] += 1

        discount_amount = Decimal("0")
        gift_units = 0
        for redemption in redemptions:
            if redemption.status != "committed":
                continue
            effect = redemption.effect_snapshot or {}
            discount_amount += Decimal(str(effect.get("discount_amount") or "0"))
            gift_units += int(effect.get("quantity") or 0)

        status_count = lambda status: sum(1 for benefit in benefits if benefit.status == status)
        return {
            "campaign_id": campaign.id,
            "spins": sum(1 for spin in spins if spin.status == "completed"),
            "rejected_spins": sum(1 for spin in spins if spin.status == "rejected"),
            "benefits": len(benefits),
            "available_benefits": status_count("available"),
            "reserved_benefits": status_count("reserved"),
            "redeemed_benefits": status_count("redeemed"),
            "expired_benefits": status_count("expired"),
            "cancelled_benefits": status_count("cancelled"),
            "redemptions": len(redemptions),
            "committed_redemptions": sum(1 for row in redemptions if row.status == "committed"),
            "released_redemptions": sum(1 for row in redemptions if row.status == "released"),
            "linked_orders": len({row.order_id for row in redemptions if row.order_id}),
            "discount_amount": discount_amount,
            "gift_units": gift_units,
            "prizes": list(by_prize.values()),
        }
