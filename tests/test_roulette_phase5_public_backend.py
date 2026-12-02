"""Public roulette behavior using real SQLAlchemy sessions and isolated SQLite data.

PostgreSQL DDL is checked separately; SQLite does not prove row-lock concurrency.
"""
from copy import deepcopy
from decimal import Decimal
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Column, JSON, MetaData, String, Table, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

# Register relationships before instantiating mapped models.
import backend.main  # noqa: F401
from backend.core.exceptions import (
    IdempotencyConflict, IdempotencyKeyRequired, RouletteConfigurationConflict,
    RouletteLimitReached, RoulettePrizeUnavailable,
)
from backend.database import get_db
from backend.models.customer import Customer
from backend.models.idempotency import IdempotencyKey
from backend.models.roulette import (
    RouletteBenefit, RouletteCampaign, RouletteCampaignVersion,
    RoulettePrize, RouletteSegment, RouletteSpin,
)
from backend.routes import roulette as routes
from backend.schemas.roulette import RouletteCampaignPublicOut
from backend.services.roulette_service import RouletteService


TENANT = "roulette-tenant"
CUSTOMER = "roulette-customer"
MODELS = [RouletteCampaign, RouletteCampaignVersion, RoulettePrize, RouletteSegment,
          RouletteSpin, RouletteBenefit, IdempotencyKey, Customer]


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    # Clone DDL rather than changing application column types or global compilers.
    metadata = MetaData()
    for name in ("tenants", "admin_users", "products", "orders", "order_items", "coupons"):
        Table(name, metadata, Column("id", String, primary_key=True), Column("tenant_id", String))
    for model in MODELS:
        table = model.__table__.to_metadata(metadata)
        for column in table.columns:
            if isinstance(column.type, JSONB):
                column.type = JSON()
    metadata.create_all(engine)
    session = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)()
    session.add_all([
        Customer(id=CUSTOMER, tenant_id=TENANT, name="Cliente"),
        Customer(id="other-customer", tenant_id=TENANT, name="Outro cliente"),
        Customer(id="second-tenant-customer", tenant_id="second-tenant", name="Cliente outra loja"),
    ])
    session.commit()
    yield session
    session.close()
    engine.dispose()


def campaign(db, outcomes=("prize", "try_again", "no_prize"), *, max_spins=None, tenant=TENANT):
    row = RouletteCampaign(
        id=f"campaign-{tenant}", tenant_id=tenant, name="Roleta", status="active",
        published_version=1, max_spins_per_customer=max_spins,
    )
    prize = RoulettePrize(
        id=f"prize-{tenant}", tenant_id=tenant, campaign_id=row.id, name="10% publicado",
        prize_type="discount", probability_weight=Decimal("999"), quantity=1,
        discount_type="percentage", discount_value=Decimal("10"), active=True,
    )
    db.add_all([row, prize])
    db.flush()
    segments = []
    for index, outcome in enumerate(outcomes):
        segment = RouletteSegment(
            id=f"segment-{tenant}-{index}", tenant_id=tenant, campaign_id=row.id,
            segment_type=outcome, position=index * 3, probability_weight=Decimal(index + 1),
            prize_id=prize.id if outcome == "prize" else None,
            display_config={"label": outcome}, active=True,
        )
        db.add(segment)
        segments.append(segment)
    db.flush()
    # Match the publication contract written by RouletteAdminService.
    snapshot = {
        "campaign": {"id": row.id, "name": row.name},
        "segments": [{
            "id": segment.id, "campaign_id": row.id, "position": segment.position,
            "segment_type": segment.segment_type, "prize_id": segment.prize_id,
            "probability_weight": str(segment.probability_weight),
            "display_config": segment.display_config, "active": True,
        } for segment in reversed(segments)],
        "prizes": [{
            "id": prize.id, "campaign_id": row.id, "name": prize.name,
            "prize_type": "discount", "probability_weight": "999", "quantity": 1,
            "discount_type": "percentage", "discount_value": "10", "active": True,
        }],
    }
    version = RouletteCampaignVersion(
        id=f"version-{tenant}", tenant_id=tenant, campaign_id=row.id,
        version=1, status="published", snapshot=snapshot,
    )
    db.add(version)
    db.commit()
    return row, prize, segments, version


def spin(db, *, key="spin-key", customer=CUSTOMER, campaign_id=None, tenant=TENANT, session=None):
    return RouletteService(db, tenant).spin(
        customer_id=customer, key=key, campaign_id=campaign_id, session_id=session,
    )


def test_public_reads_only_published_active_segments_sorted_by_position(db):
    row, prize, segments, _ = campaign(db)
    segments[0].position = 20
    segments[0].probability_weight = 100
    segments[1].active = False
    prize.name = "Rascunho"
    db.add(RouletteSegment(
        id="draft-segment", tenant_id=TENANT, campaign_id=row.id, position=21,
        segment_type="no_prize", probability_weight=999, active=True,
    ))
    db.commit()
    result = RouletteService(db, TENANT).public_campaign()
    assert [s["position"] for s in result["segments"]] == [0, 3, 6]
    assert [s["probability_weight"] for s in result["segments"]] == [1, 2, 3]
    assert result["prizes"][0]["name"] == "10% publicado"


@pytest.mark.parametrize("ticket,index", [(0, 0), (999999, 0), (1000000, 1), (2999999, 1), (3000000, 2), (5999999, 2)])
def test_weights_and_positions_determine_outcome_not_legacy_prize_weight(db, monkeypatch, ticket, index):
    _, _, segments, _ = campaign(db)
    def draw(total):
        assert total == 6000000
        return ticket
    monkeypatch.setattr("backend.services.roulette_service.secrets.randbelow", draw)
    result = spin(db)
    persisted = db.query(RouletteSpin).one()
    assert result["segment_id"] == persisted.segment_id == segments[index].id
    assert result["segment_position"] == index * 3
    assert result["outcome_type"] == segments[index].segment_type
    assert result["published_version"] == 1
    assert persisted.outcome_snapshot["response"] == result
    assert db.query(RouletteBenefit).count() == (1 if index == 0 else 0)
    assert (result["benefit"] is not None) == (index == 0)


@pytest.mark.parametrize("outcome", ["try_again", "no_prize"])
def test_non_prize_consumes_attempt_and_replays_exactly_after_republication(db, outcome):
    row, _, segments, version = campaign(db, (outcome,), max_spins=1)
    first = spin(db)
    assert first["outcome_type"] == outcome
    assert first["benefit"] is None
    # Replay must not depend on current segment values, campaign status or version.
    segments[0].segment_type = "no_prize" if outcome == "try_again" else "try_again"
    segments[0].position = 9
    row.status = "paused"
    row.published_version = 2
    version.status = "retired"
    db.commit()
    assert spin(db) == first
    assert db.query(RouletteSpin).count() == 1
    assert db.query(RouletteBenefit).count() == 0
    row.status = "active"
    row.published_version = 1
    version.status = "published"
    db.commit()
    with pytest.raises(RouletteLimitReached):
        spin(db, key="new-key")


def test_prize_uses_published_terms_and_replay_does_not_recreate_redeemed_benefit(db):
    _, prize, _, _ = campaign(db, ("prize",))
    prize.discount_value = 80
    prize.name = "Rascunho"
    db.commit()
    first = spin(db, key="  normalized-key  ")
    benefit = db.query(RouletteBenefit).one()
    assert first["benefit"]["discount_value"] == "10"
    assert first["benefit"]["prize_name"] == "10% publicado"
    benefit.status = "redeemed"
    db.commit()
    assert spin(db, key="normalized-key") == first
    assert db.query(RouletteBenefit).one().status == "redeemed"
    assert db.query(RouletteSpin).count() == 1


@pytest.mark.parametrize("key", [None, "", "  ", "\t\r\n"])
def test_missing_key_rejected_before_any_write(db, key):
    with pytest.raises(IdempotencyKeyRequired):
        spin(db, key=key)
    assert db.query(IdempotencyKey).count() == 0
    assert db.query(RouletteSpin).count() == 0


@pytest.mark.parametrize("change", [{"customer": "other-customer"}, {"campaign_id": "another"}, {"session": "another"}])
def test_reusing_key_for_different_request_is_conflict(db, change):
    campaign(db, ("no_prize",))
    spin(db)
    with pytest.raises(IdempotencyConflict):
        spin(db, **change)
    assert db.query(RouletteSpin).count() == 1


def test_key_length_and_processing_claim_rejected_without_spin(db):
    campaign(db)
    with pytest.raises(IdempotencyConflict):
        spin(db, key="x" * 201)
    service = RouletteService(db, TENANT)
    service.idempotency.claim("spin-key", "roulette.spin", {
        "customer_id": CUSTOMER, "campaign_id": None, "session_id": None,
    })
    with pytest.raises(IdempotencyConflict):
        spin(db)
    assert db.query(RouletteSpin).count() == 0


def test_same_key_is_independent_per_tenant(db):
    campaign(db, ("try_again",))
    campaign(db, ("no_prize",), tenant="second-tenant")
    first = spin(db)
    second = spin(db, tenant="second-tenant", customer="second-tenant-customer")
    assert first["outcome_type"] == "try_again"
    assert second["outcome_type"] == "no_prize"
    assert first["spin_id"] != second["spin_id"]
    assert spin(db) == first


@pytest.mark.parametrize("outcome", ["prize", "try_again", "no_prize"])
def test_failure_before_commit_rolls_back_spin_benefit_and_claim(db, monkeypatch, outcome):
    campaign(db, (outcome,))
    service = RouletteService(db, TENANT)
    def fail(*args, **kwargs):
        assert kwargs["commit"] is False
        raise RuntimeError("injected completion failure")
    monkeypatch.setattr(service.idempotency, "complete", fail)
    with pytest.raises(RuntimeError, match="injected"):
        service.spin(customer_id=CUSTOMER, key="spin-key", campaign_id=None, session_id=None)
    assert db.query(RouletteSpin).count() == 0
    assert db.query(RouletteBenefit).count() == 0
    assert db.query(IdempotencyKey).count() == 0
    assert spin(db)["outcome_type"] == outcome


def test_completion_and_spin_are_visible_together_at_business_commit(db, monkeypatch):
    campaign(db, ("no_prize",))
    original_commit = db.commit
    commits = []
    def commit():
        db.flush()
        commits.append((db.query(RouletteSpin).count(), db.query(IdempotencyKey).one().status))
        original_commit()
    monkeypatch.setattr(db, "commit", commit)
    result = spin(db)
    assert commits == [(0, "processing"), (1, "completed")]
    assert db.query(IdempotencyKey).one().resource_id == result["spin_id"]


@pytest.mark.parametrize("committed", [False, True])
def test_business_commit_failure_is_either_rolled_back_or_replayable(db, monkeypatch, committed):
    campaign(db, ("prize",))
    original_commit = db.commit
    calls = 0
    def commit():
        nonlocal calls
        calls += 1
        if calls == 2:
            if committed:
                original_commit()
            raise RuntimeError("injected commit failure")
        original_commit()
    monkeypatch.setattr(db, "commit", commit)
    with pytest.raises(RuntimeError, match="commit failure"):
        spin(db)
    assert db.query(RouletteSpin).count() == int(committed)
    assert db.query(RouletteBenefit).count() == int(committed)
    assert db.query(IdempotencyKey).count() == int(committed)
    result = spin(db)
    assert result["outcome_type"] == "prize"
    assert db.query(RouletteSpin).count() == db.query(RouletteBenefit).count() == 1


def test_non_prize_campaign_needs_no_prizes(db):
    _, prize, _, version = campaign(db, ("try_again",))
    snapshot = deepcopy(version.snapshot)
    snapshot["prizes"] = []
    version.snapshot = snapshot
    db.delete(prize)
    db.commit()
    assert RouletteService(db, TENANT).public_campaign()["prizes"] == []
    assert spin(db)["outcome_type"] == "try_again"
    assert db.query(RouletteBenefit).count() == 0


def test_replays_pre_segment_benefit_resource_without_new_attempt(db):
    campaign(db, ("prize",))
    result = spin(db)
    persisted = db.query(RouletteSpin).one()
    benefit = db.query(RouletteBenefit).one()
    persisted.outcome_snapshot = {}
    persisted.segment_id = None
    db.query(IdempotencyKey).one().resource_id = benefit.id
    db.commit()
    replay = spin(db)
    assert replay["spin_id"] == result["spin_id"]
    assert replay["benefit"]["id"] == benefit.id
    assert replay["outcome_type"] == "prize"
    assert replay["segment_id"] is None
    assert db.query(RouletteSpin).count() == 1


@pytest.mark.parametrize("corruption", ["missing", "empty", "weight", "duplicate", "foreign_segment", "foreign_prize"])
def test_invalid_publication_fails_closed(db, corruption):
    row, _, _, version = campaign(db)
    snapshot = deepcopy(version.snapshot)
    if corruption == "missing":
        row.published_version = 7
    elif corruption == "empty":
        snapshot["segments"] = []
    elif corruption == "weight":
        snapshot["segments"][0]["probability_weight"] = "0"
    elif corruption == "duplicate":
        snapshot["segments"][0]["position"] = snapshot["segments"][1]["position"]
    elif corruption == "foreign_segment":
        snapshot["segments"][0]["id"] = "foreign-segment"
    elif corruption == "foreign_prize":
        snapshot["segments"][-1]["prize_id"] = "foreign-prize"
    version.snapshot = snapshot
    db.commit()
    with pytest.raises(RouletteConfigurationConflict):
        spin(db)
    assert db.query(RouletteSpin).count() == 0
    assert db.query(IdempotencyKey).count() == 0


def test_exhausted_prize_does_not_prevent_non_prize_outcome(db, monkeypatch):
    _, _, _, version = campaign(db, ("prize", "no_prize"))
    snapshot = deepcopy(version.snapshot)
    snapshot["prizes"][0]["max_uses"] = 1
    version.snapshot = snapshot
    db.commit()
    monkeypatch.setattr("backend.services.roulette_service.secrets.randbelow", lambda total: 0)
    assert spin(db)["outcome_type"] == "prize"
    result = spin(db, key="second-key")
    assert result["outcome_type"] == "no_prize"
    assert db.query(RouletteBenefit).count() == 1


def test_no_available_result_abandons_claim_without_consuming_attempt(db):
    _, _, _, version = campaign(db, ("prize",))
    snapshot = deepcopy(version.snapshot)
    snapshot["prizes"][0]["max_uses_per_customer"] = 1
    version.snapshot = snapshot
    db.commit()
    first = spin(db)
    with pytest.raises(RoulettePrizeUnavailable):
        spin(db, key="exhausted")
    assert db.query(RouletteSpin).count() == 1
    assert db.query(IdempotencyKey).count() == 1
    assert spin(db) == first


def test_corrupted_replay_resource_cannot_return_other_customer_result(db):
    campaign(db, ("no_prize",))
    own = spin(db)
    other = spin(db, key="other-key", customer="other-customer")
    record = db.query(IdempotencyKey).filter(IdempotencyKey.resource_id == own["spin_id"]).one()
    record.resource_id = other["spin_id"]
    db.commit()
    with pytest.raises(RouletteConfigurationConflict):
        spin(db)
    assert db.query(RouletteSpin).count() == 2


@pytest.fixture
def client(db, monkeypatch):
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = lambda: db
    monkeypatch.setattr(routes, "_tenant_id", lambda request, session: TENANT)
    monkeypatch.setattr(routes, "require_customer_or_admin", lambda *args, **kwargs: None)
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize("headers", [{}, {"Idempotency-Key": ""}, {"Idempotency-Key": "   "}, {"Idempotency-Key": "x" * 201}])
def test_route_requires_non_blank_bounded_key(client, db, headers):
    response = client.post("/roulette/spins", json={"customer_id": CUSTOMER}, headers=headers)
    assert response.status_code == 422
    assert db.query(RouletteSpin).count() == 0


def test_public_routes_serialize_published_segments_and_no_benefit_replay(client, db):
    campaign(db, ("try_again",))
    response = client.get("/roulette/active")
    assert response.status_code == 200
    public = RouletteCampaignPublicOut.model_validate(response.json())
    assert public.segments[0].segment_type == "try_again"
    assert public.prizes == []
    first = client.post("/roulette/spins", json={"customer_id": CUSTOMER}, headers={"Idempotency-Key": "key"})
    assert first.status_code == 200
    replay = client.post("/roulette/spins", json={"customer_id": CUSTOMER}, headers={"Idempotency-Key": "key"})
    assert replay.json() == first.json()
    assert first.json()["outcome_type"] == "try_again"
    assert first.json()["benefit"] is None


def test_phase5_postgres_upgrade_and_downgrade_ddl():
    path = Path(__file__).resolve().parents[1] / "backend/migrations/versions/20261201_roulette_phase5_public_backend.py"
    spec = spec_from_file_location("roulette_phase5", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    output = StringIO()
    context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
    with Operations.context(context):
        module.upgrade()
        module.downgrade()
    sql = output.getvalue()
    assert "probability_weight NUMERIC(12, 6) DEFAULT '1' NOT NULL" in sql
    assert "CHECK (probability_weight > 0)" in sql
    assert "ADD COLUMN segment_id VARCHAR" in sql
    assert "ADD COLUMN outcome_snapshot JSONB" in sql
    assert "FOREIGN KEY(tenant_id, segment_id) REFERENCES roulette_segments (tenant_id, id) ON DELETE RESTRICT" in sql
    assert "DROP COLUMN outcome_snapshot" in sql
