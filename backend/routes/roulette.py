from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request
from sqlalchemy.orm import Session

from backend.core.exceptions import DomainError
from backend.core.response import err, ok
from backend.core.rbac_authorization import AuthorizedTenantActor, require_rbac_permission
from backend.core.tenant_context import TenantContextMissing
from backend.core.tenant_runtime import resolve_public_tenant_context
from backend.database import get_db
from backend.models.customer import Customer
from backend.routes.customer_access import require_customer_or_admin
from backend.schemas.roulette import (
    RouletteBenefitOut,
    RouletteCampaignPublicOut,
    RoulettePrizePublicOut,
    RouletteSpinIn,
    RouletteSpinOut,
    RouletteCampaignAdminIn, RouletteCampaignAdminOut,
    RoulettePrizeAdminIn, RoulettePrizeAdminOut, RouletteSegmentsAdminIn,
    RouletteSegmentAdminIn, RouletteSegmentAdminOut,
    RouletteSegmentPublicOut,
    RouletteCampaignMetricsOut,
    RoulettePrizeSourcesOut,
)
from backend.services.roulette_service import RouletteService
from backend.services.roulette_admin_service import RouletteAdminService
from backend.services.roulette_metrics_service import RouletteMetricsService


router = APIRouter(prefix="/roulette", tags=["roulette"])
marketing_view = require_rbac_permission("marketing", "view")
marketing_edit = require_rbac_permission("marketing", "edit")
marketing_publish = require_rbac_permission("marketing", "publish")


def _tenant_id(request: Request, db: Session) -> str:
    context = resolve_public_tenant_context(request, db)
    if context is None or not context.tenant_id:
        raise TenantContextMissing("A roleta exige uma loja identificada por tenant.")
    return context.tenant_id


@router.get("/active", response_model=RouletteCampaignPublicOut)
def active_campaign(request: Request, db: Session = Depends(get_db)):
    try:
        result = RouletteService(db, _tenant_id(request, db)).public_campaign()
        campaign = result["campaign"]
        prizes = result["prizes"]
        segments = result.get("segments", [])
        popup = result["popup_config"]
        return RouletteCampaignPublicOut(
            id=campaign.id,
            name=campaign.name,
            popup_enabled=popup["enabled"],
            popup_delay_seconds=popup["delay_seconds"],
            popup_frequency_policy=popup["frequency_policy"],
            popup_config=popup,
            published_version=campaign.published_version,
            visual_config=(campaign.publication_metadata or {}).get("visual_config", {}),
            prizes=[RoulettePrizePublicOut.model_validate(prize) for prize in prizes],
            segments=[RouletteSegmentPublicOut.model_validate(segment) for segment in segments],
        )
    except DomainError as exc:
        return err(exc)


@router.post("/spins", response_model=RouletteSpinOut)
def spin(
    body: RouletteSpinIn,
    request: Request,
    db: Session = Depends(get_db),
    authorization: str | None = Header(default=None),
    x_customer_phone: str | None = Header(default=None),
    x_customer_email: str | None = Header(default=None),
    idempotency_key: str = Header(..., alias="Idempotency-Key", min_length=1, max_length=200, pattern=r"\S"),
):
    tenant_id = _tenant_id(request, db)
    customer = db.query(Customer).filter(
        Customer.id == body.customer_id,
        Customer.tenant_id == tenant_id,
    ).first()
    if not customer:
        return err(DomainError("Cliente não encontrado.", code="CustomerNotFound"))
    require_customer_or_admin(
        customer,
        db,
        authorization,
        x_customer_phone,
        x_customer_email,
        expected_tenant_id=tenant_id,
    )
    try:
        result = RouletteService(db, tenant_id).spin(
            customer_id=customer.id,
            key=idempotency_key,
            campaign_id=body.campaign_id,
            session_id=body.session_id,
        )
        return result
    except DomainError as exc:
        return err(exc)


@router.get("/benefits/{customer_id}", response_model=list[RouletteBenefitOut])
def customer_benefits(
    customer_id: str,
    request: Request,
    db: Session = Depends(get_db),
    authorization: str | None = Header(default=None),
    x_customer_phone: str | None = Header(default=None),
    x_customer_email: str | None = Header(default=None),
):
    tenant_id = _tenant_id(request, db)
    customer = db.query(Customer).filter(
        Customer.id == customer_id,
        Customer.tenant_id == tenant_id,
    ).first()
    if not customer:
        return err(DomainError("Cliente não encontrado.", code="CustomerNotFound"))
    require_customer_or_admin(
        customer,
        db,
        authorization,
        x_customer_phone,
        x_customer_email,
        expected_tenant_id=tenant_id,
    )
    return RouletteService(db, tenant_id).list_customer_benefits(customer_id)


@router.get("/admin/prize-sources", response_model=RoulettePrizeSourcesOut)
def admin_prize_sources(actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    return RoulettePrizeSourcesOut.model_validate(RouletteAdminService(db, actor.tenant_id).prize_sources())


@router.get("/admin/campaigns", response_model=list[RouletteCampaignAdminOut])
def admin_list_campaigns(actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    return [RouletteCampaignAdminOut.model_validate(row) for row in RouletteAdminService(db, actor.tenant_id).list_campaigns()]


@router.get("/admin/campaigns/{campaign_id}", response_model=RouletteCampaignAdminOut)
def admin_get_campaign(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).get_campaign(campaign_id))
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns", response_model=RouletteCampaignAdminOut, status_code=201)
def admin_create_campaign(body: RouletteCampaignAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).create_campaign(body, actor.user_id))
    except DomainError as exc:
        return err(exc)


@router.put("/admin/campaigns/{campaign_id}", response_model=RouletteCampaignAdminOut)
def admin_update_campaign(campaign_id: str, body: RouletteCampaignAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).update_campaign(campaign_id, body))
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns/{campaign_id}/publish", response_model=RouletteCampaignAdminOut)
def admin_publish_campaign(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_publish), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).publish_campaign(campaign_id, admin_id=actor.user_id))
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns/{campaign_id}/activate", response_model=RouletteCampaignAdminOut)
def admin_activate_campaign(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_publish), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).activate_campaign(campaign_id, admin_id=actor.user_id))
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns/{campaign_id}/deactivate", response_model=RouletteCampaignAdminOut)
def admin_deactivate_campaign(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RouletteCampaignAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).deactivate_campaign(campaign_id))
    except DomainError as exc:
        return err(exc)


@router.get("/admin/campaigns/{campaign_id}/metrics", response_model=RouletteCampaignMetricsOut)
def admin_campaign_metrics(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    try:
        return RouletteMetricsService(db, actor.tenant_id).campaign(campaign_id)
    except DomainError as exc:
        return err(exc)


@router.get("/admin/campaigns/{campaign_id}/prizes", response_model=list[RoulettePrizeAdminOut])
def admin_list_prizes(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    try:
        return [RoulettePrizeAdminOut.model_validate(row) for row in RouletteAdminService(db, actor.tenant_id).list_prizes(campaign_id)]
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns/{campaign_id}/prizes", response_model=RoulettePrizeAdminOut, status_code=201)
def admin_create_prize(campaign_id: str, body: RoulettePrizeAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RoulettePrizeAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).create_prize(campaign_id, body))
    except DomainError as exc:
        return err(exc)


@router.put("/admin/prizes/{prize_id}", response_model=RoulettePrizeAdminOut)
def admin_update_prize(prize_id: str, body: RoulettePrizeAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RoulettePrizeAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).update_prize(prize_id, body))
    except DomainError as exc:
        return err(exc)


@router.get("/admin/campaigns/{campaign_id}/segments", response_model=list[RouletteSegmentAdminOut])
def admin_list_segments(campaign_id: str, actor: AuthorizedTenantActor = Depends(marketing_view), db: Session = Depends(get_db)):
    try:
        return [RouletteSegmentAdminOut.model_validate(row) for row in RouletteAdminService(db, actor.tenant_id).list_segments(campaign_id)]
    except DomainError as exc:
        return err(exc)


@router.post("/admin/campaigns/{campaign_id}/segments", response_model=RouletteSegmentAdminOut, status_code=201)
def admin_create_segment(campaign_id: str, body: RouletteSegmentAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RouletteSegmentAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).create_segment(campaign_id, body))
    except DomainError as exc:
        return err(exc)


@router.put("/admin/segments/{segment_id}", response_model=RouletteSegmentAdminOut)
def admin_update_segment(segment_id: str, body: RouletteSegmentAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return RouletteSegmentAdminOut.model_validate(RouletteAdminService(db, actor.tenant_id).update_segment(segment_id, body))
    except DomainError as exc:
        return err(exc)


@router.delete("/admin/segments/{segment_id}")
def admin_delete_segment(segment_id: str, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        RouletteAdminService(db, actor.tenant_id).delete_segment(segment_id)
        return None
    except DomainError as exc:
        return err(exc)


@router.put("/admin/campaigns/{campaign_id}/segments", response_model=list[RouletteSegmentAdminOut])
def admin_replace_segments(campaign_id: str, body: RouletteSegmentsAdminIn, actor: AuthorizedTenantActor = Depends(marketing_edit), db: Session = Depends(get_db)):
    try:
        return [RouletteSegmentAdminOut.model_validate(row) for row in RouletteAdminService(db, actor.tenant_id).replace_segments(campaign_id, body.segments)]
    except DomainError as exc:
        return err(exc)
