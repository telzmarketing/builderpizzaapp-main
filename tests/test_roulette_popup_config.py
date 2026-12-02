"""Typed persisted roulette popup and immutable public publication behavior."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.database import get_db
from backend.models.roulette import RouletteCampaign, RouletteCampaignVersion
from backend.routes import roulette as routes
from backend.schemas.roulette import RouletteCampaignAdminIn, RoulettePopupConfig, RouletteSegmentAdminIn
from backend.services.roulette_admin_service import RouletteAdminService
from backend.services.roulette_service import RouletteService
from test_roulette_phase5_public_backend import db, TENANT  # noqa: F401 - isolated DB fixture


def make_campaign(db, **config):
    admin = RouletteAdminService(db, TENANT)
    created = admin.create_campaign(RouletteCampaignAdminIn(name="Popup", **config), "admin")
    admin.create_segment(created["id"], RouletteSegmentAdminIn(segment_type="try_again", position=0))
    return admin, created


def test_popup_roundtrip_reuses_canonical_fields_and_metadata(db):
    admin, created = make_campaign(db, popup_config={
        "image_url": "/uploads/roleta.webp", "title": "Ganhe prêmios", "text": "Participe!",
        "cta_text": "Quero girar", "delay_seconds": 12, "enabled": False,
        "target_route": "/roleta?origem=popup",
    }, publication_metadata={"visual_config": {"gold": True}, "unrelated": 42})
    persisted = db.query(RouletteCampaign).one()
    assert persisted.popup_delay_seconds == 12 and persisted.popup_enabled is False
    assert created["popup_config"]["target_route"] == "/roleta?origem=popup"
    assert persisted.publication_metadata["popup_config"]["image_url"] == "/uploads/roleta.webp"
    assert "delay_seconds" not in persisted.publication_metadata["popup_config"]
    # Saving another field does not reset popup content or unrelated metadata.
    updated = admin.update_campaign(created["id"], RouletteCampaignAdminIn(name="Renamed"))
    assert updated["popup_config"] == created["popup_config"]
    assert updated["publication_metadata"]["unrelated"] == 42
    assert updated["visual_config"] == {"gold": True}


def test_legacy_controls_remain_canonical_when_nested_popup_is_partial(db):
    _, created = make_campaign(db, popup_enabled=False, popup_delay_seconds=0, popup_config={"title": "Título"})
    assert created["popup_config"]["enabled"] is False
    assert created["popup_config"]["delay_seconds"] == 0
    assert created["popup_config"]["frequency_policy"] == "once_per_session"


def test_public_popup_uses_published_snapshot_until_republication(db):
    admin, created = make_campaign(db, popup_config={"title": "Publicado", "delay_seconds": 8})
    admin.publish_campaign(created["id"])
    version = db.query(RouletteCampaignVersion).one()
    snapshot = deepcopy(version.snapshot)
    admin.update_campaign(created["id"], RouletteCampaignAdminIn(
        name="Rascunho", status="paused", popup_config={"title": "Rascunho", "delay_seconds": 20, "enabled": False},
    ))
    # Keep this publication serving while editing the draft (status is operational).
    persisted = db.query(RouletteCampaign).one()
    persisted.status = "active"
    db.commit()
    public = RouletteService(db, TENANT).public_campaign()
    assert public["popup_config"]["title"] == "Publicado"
    assert public["popup_config"]["delay_seconds"] == 8
    assert public["popup_config"]["enabled"] is True
    assert version.snapshot == snapshot
    admin.publish_campaign(created["id"])
    assert RouletteService(db, TENANT).public_campaign()["popup_config"]["title"] == "Rascunho"
    assert version.snapshot == snapshot


@pytest.mark.parametrize("values", [
    {"image_url": "javascript:alert(1)"}, {"image_url": "data:image/svg+xml,test"},
    {"image_url": "//example.com/image.png"}, {"target_route": "https://example.com"},
    {"target_route": "//example.com"}, {"target_route": "/%2fexample.com"},
    {"target_route": "/\\example.com"}, {"delay_seconds": -1}, {"delay_seconds": 86401},
    {"frequency_policy": "every_second"}, {"title": " "}, {"cta_text": " "},
])
def test_invalid_popup_inputs_are_rejected(values):
    with pytest.raises(ValidationError):
        RoulettePopupConfig.model_validate(values)


def test_conflicting_controls_and_unsafe_metadata_are_rejected():
    with pytest.raises(ValidationError):
        RouletteCampaignAdminIn(name="Conflict", popup_delay_seconds=5, popup_config={"delay_seconds": 12})
    with pytest.raises(ValidationError):
        RouletteCampaignAdminIn(name="Invalid", publication_metadata={"popup_config": {"target_route": "javascript:bad"}})


def test_legacy_publication_without_popup_visuals_has_safe_defaults(db):
    admin, created = make_campaign(db, popup_delay_seconds=10)
    admin.publish_campaign(created["id"])
    version = db.query(RouletteCampaignVersion).one()
    snapshot = deepcopy(version.snapshot)
    snapshot.pop("popup_config")
    version.snapshot = snapshot
    db.commit()
    popup = RouletteService(db, TENANT).public_campaign()["popup_config"]
    assert popup["delay_seconds"] == 10
    assert popup["target_route"] == "/roleta"


def test_routes_expose_typed_admin_and_public_popup_and_reject_invalid_input(db, monkeypatch):
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = lambda: db
    for dependency in (routes.marketing_edit, routes.marketing_view, routes.marketing_publish):
        app.dependency_overrides[dependency] = lambda: SimpleNamespace(tenant_id=TENANT, user_id="admin")
    monkeypatch.setattr(routes, "_tenant_id", lambda request, session: TENANT)
    with TestClient(app) as client:
        response = client.post("/roulette/admin/campaigns", json={
            "name": "Popup", "popup_config": {"title": "Oferta", "cta": "Participar", "delay_seconds": 7},
        })
        assert response.status_code == 201
        data = response.json()
        assert data["popup_config"]["cta_text"] == "Participar"
        admin = RouletteAdminService(db, TENANT)
        admin.create_segment(data["id"], RouletteSegmentAdminIn(position=0, segment_type="no_prize"))
        admin.publish_campaign(data["id"])
        public = client.get("/roulette/active")
        assert public.status_code == 200
        assert public.json()["popup_config"] == data["popup_config"]
        assert public.json()["popup_delay_seconds"] == 7
        invalid = client.put(f"/roulette/admin/campaigns/{data['id']}", json={
            "name": "Invalid", "popup_config": {"image_url": "javascript:bad"},
        })
        assert invalid.status_code == 422
