"""Coupon references, publication and the canonical checkout discount contract."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path
from types import SimpleNamespace

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Column, JSON, MetaData, String, Table, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

import backend.main  # noqa: F401 - register SQLAlchemy relationships
from backend.core.exceptions import DomainError, RouletteConfigurationConflict, RoulettePrizeUnavailable
from backend.core.tenant_context import TenantContext, TenantSource
from backend.models.coupon import Coupon, CouponType, CouponUsage
from backend.models.customer import Customer
from backend.models.idempotency import IdempotencyKey
from backend.models.order import Order
from backend.models.product import Product
from backend.models.roulette import (
    RouletteBenefit, RouletteCampaign, RouletteCampaignVersion, RoulettePrize,
    RouletteRedemption, RouletteSegment, RouletteSpin,
)
from backend.schemas.order import CheckoutIn
from backend.schemas.coupon import CouponApplyIn
from backend.schemas.roulette import RoulettePrizeAdminIn, RouletteSegmentAdminIn
from backend.services.order_service import OrderService
from backend.services.product_pricing_service import ProductPriceResult
from backend.services.roulette_admin_service import RouletteAdminService
from backend.services.roulette_coupon_service import RouletteCouponService
from backend.services.roulette_service import RouletteService
from backend.services.shipping_service import ShippingService
from backend.services.store_operation_service import StoreOperationService

TENANT = "coupon-tenant"
CUSTOMER = "coupon-customer"


@pytest.mark.parametrize("multi_tenant_auth", [False, True])
def test_prize_sources_are_tenant_scoped_and_include_only_active_gift_products(db, monkeypatch, multi_tenant_auth):
    monkeypatch.setattr(
        "backend.core.tenant_ownership.get_settings",
        lambda: SimpleNamespace(
            MULTI_TENANT_AUTH_ENABLED=multi_tenant_auth,
            TENANT_IDENTITY_CATALOG_ENFORCEMENT_ENABLED=True,
        ),
    )
    coupon(db)
    coupon(db, id="foreign-coupon", code="FOREIGN", tenant_id="foreign")
    coupon(db, id="unowned-coupon", code="UNOWNED", tenant_id=None)
    coupon(db, id="inactive-coupon", code="INACTIVE", active=False)
    for product_id, tenant, kind, active in [
        ("gift", TENANT, "brinde", True), ("inactive-gift", TENANT, "brinde", False),
        ("foreign-gift", "foreign", "brinde", True), ("unowned-gift", None, "brinde", True),
        ("regular-pizza", TENANT, "pizza", True),
    ]:
        db.add(Product(id=product_id, tenant_id=tenant, name=product_id, description="", price=0,
                       product_type=kind, active=active))
    db.commit()
    from backend.routes.roulette import admin_prize_sources
    result = admin_prize_sources(actor=SimpleNamespace(tenant_id=TENANT), db=db)
    assert [row.id for row in result.gifts] == ["gift"]
    assert {row.id for row in result.coupons} == {"coupon", "inactive-coupon"}
    assert set(result.gifts[0].model_dump()) == {"id", "name", "active", "product_type"}
    assert result.coupons[0].coupon_type in ("percentage", "fixed")
    assert RouletteAdminService(db, "empty-tenant").prize_sources() == {"gifts": [], "coupons": []}


@pytest.mark.parametrize("multi_tenant_auth", [False, True])
def test_prize_sources_support_legacy_catalog_rows_without_tenant_ids(db, monkeypatch, multi_tenant_auth):
    monkeypatch.setattr(
        "backend.core.tenant_ownership.get_settings",
        lambda: SimpleNamespace(
            MULTI_TENANT_AUTH_ENABLED=multi_tenant_auth,
            TENANT_IDENTITY_CATALOG_ENFORCEMENT_ENABLED=False,
        ),
    )
    coupon(db, id="legacy-coupon", code="LEGACY", tenant_id=None)
    coupon(db, id="owned-coupon", code="OWNED", tenant_id=TENANT)
    for product_id, tenant, kind, active in [
        ("legacy-gift", None, "brinde", True), ("owned-gift", TENANT, "brinde", True),
        ("inactive-gift", None, "brinde", False), ("regular-pizza", None, "pizza", True),
    ]:
        db.add(Product(
            id=product_id, tenant_id=tenant, name=product_id, description="",
            price=0, product_type=kind, active=active,
        ))
    db.commit()

    sources = RouletteAdminService(db, "tenant-legacy-default").prize_sources()
    assert [row.id for row in sources["gifts"]] == ["legacy-gift", "owned-gift"]
    assert [row.id for row in sources["coupons"]] == ["legacy-coupon", "owned-coupon"]


def test_marketing_reader_can_load_prize_sources_without_cardapio_permission(db, monkeypatch):
    from fastapi import HTTPException
    from starlette.requests import Request
    from backend.core import rbac_authorization
    from backend.models.membership import TenantMembership
    from backend.models.rbac import Role, RbacModule, RbacPermission, RolePermission, UserPermission
    from backend.routes import products, roulette

    for model in (Role, RbacModule, RbacPermission, RolePermission, TenantMembership, UserPermission):
        model.__table__.create(db.bind, checkfirst=True)
    db.add_all([
        Role(id="marketing-role", tenant_id=TENANT, name="Marketing"),
        RbacModule(id="marketing-module", key="marketing", name="Marketing"),
        RbacModule(id="catalog-module", key="cardapio", name="Cardapio"),
        RbacPermission(id="view-permission", key="view", name="Ver"),
        RolePermission(id="marketing-view", tenant_id=TENANT, role_id="marketing-role",
                       module_id="marketing-module", permission_id="view-permission", allowed=True),
    ])
    db.commit()
    context = TenantContext(tenant_id=TENANT, source=TenantSource.JOB)
    monkeypatch.setattr(rbac_authorization, "resolve_panel_tenant_context", lambda *args: context)
    admin = SimpleNamespace(id="marketing-user", role_id="marketing-role", name="Marketing")
    monkeypatch.setattr(products, "_require_admin", lambda *args: admin)
    request = Request({"type": "http", "headers": []})
    with pytest.raises(HTTPException) as failure:
        products._require_catalog_admin(request, db)
    assert failure.value.status_code == 403
    actor = roulette.marketing_view(request=request, db=db, admin=admin)
    assert roulette.admin_prize_sources(actor=actor, db=db).gifts == []
    route = next(route for route in roulette.router.routes if route.path == "/roulette/admin/prize-sources")
    assert any(dependency.call is roulette.marketing_view for dependency in route.dependant.dependencies)
    grant = db.get(RolePermission, "marketing-view")
    grant.allowed = False
    db.commit()
    with pytest.raises(HTTPException) as failure:
        roulette.marketing_view(request=request, db=db, admin=admin)
    assert failure.value.status_code == 403


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    models = [Coupon, CouponUsage, Customer, Order, Product, IdempotencyKey, RouletteCampaign,
              RouletteCampaignVersion, RoulettePrize, RouletteSegment, RouletteSpin,
              RouletteBenefit, RouletteRedemption]
    metadata = MetaData()
    for model in models:
        table = model.__table__.to_metadata(metadata)
        for column in table.columns:
            if isinstance(column.type, JSONB):
                column.type = JSON()
    # External modules are represented only as FK targets; their behavior isn't mocked.
    for model in models:
        for fk in model.__table__.foreign_keys:
            if fk.column.table.name not in metadata.tables:
                Table(fk.column.table.name, metadata, Column("id", String, primary_key=True), Column("tenant_id", String))
    metadata.create_all(engine)
    session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()
    session.add(Customer(id=CUSTOMER, tenant_id=TENANT, name="Cliente", phone="11912345678"))
    session.add(RouletteCampaign(id="roulette", tenant_id=TENANT, name="Roleta", status="draft"))
    session.commit()
    yield session
    session.close()
    engine.dispose()


def coupon(db, **changes):
    values = {"id": "coupon", "tenant_id": TENANT, "code": "EXISTING10", "coupon_type": CouponType.percentage,
              "discount_value": 10, "active": True, "min_order_value": 0, "used_count": 0}
    values.update(changes)
    row = Coupon(**values)
    db.add(row)
    db.commit()
    return row


def publish(db, **coupon_changes):
    canonical = coupon(db, **coupon_changes)
    admin = RouletteAdminService(db, TENANT)
    prize = admin.create_prize("roulette", RoulettePrizeAdminIn(
        name="Cupom existente", prize_type="coupon", coupon_id=canonical.id, probability_weight=1,
    ))
    admin.create_segment("roulette", RouletteSegmentAdminIn(
        segment_type="prize", prize_id=prize["id"], position=0,
    ))
    admin.publish_campaign("roulette")
    return canonical, prize


def award(db, key="spin"):
    return RouletteService(db, TENANT).spin(customer_id=CUSTOMER, key=key, campaign_id="roulette", session_id=None)


def order(db, *, order_id="order", subtotal=100):
    row = Order(id=order_id, tenant_id=TENANT, customer_id=CUSTOMER, subtotal=subtotal,
                shipping_fee=0, discount=subtotal / 10, total=subtotal * .9,
                entry_channel="landing_page", delivery_phone="11912345678")
    db.add(row)
    db.flush()
    return row


def redeem(db, benefit, purchase, *, pending=False):
    return RouletteService(db, TENANT).commit_order_redemption(
        benefit=benefit, order=purchase, order_item=None, payment_pending=pending,
        effect_snapshot={"discount_amount": purchase.discount},
    )


@pytest.mark.parametrize("changes", [
    {"tenant_id": "foreign"}, {"tenant_id": None}, {"active": False},
    {"starts_at": datetime.now(timezone.utc) + timedelta(days=1)},
    {"ends_at": datetime.now(timezone.utc) - timedelta(days=1)},
    {"expiry_date": datetime.now(timezone.utc) - timedelta(days=1)},
    {"max_uses": 1, "used_count": 1},
    {"discount_value": 0}, {"discount_value": 101}, {"free_shipping": True}, {"gift_enabled": True},
])
def test_rejects_unavailable_foreign_or_unsupported_coupons(db, changes):
    canonical = coupon(db, **changes)
    with pytest.raises(DomainError):
        RouletteAdminService(db, TENANT).create_prize("roulette", RoulettePrizeAdminIn(
            name="Inválido", prize_type="coupon", coupon_id=canonical.id, probability_weight=1,
        ))
    assert db.query(RoulettePrize).count() == 0


@pytest.mark.parametrize("values", [
    {}, {"coupon_id": "missing"}, {"coupon_id": "coupon", "discount_type": "fixed", "discount_value": 5},
    {"coupon_id": "coupon", "product_id": "pizza"}, {"coupon_id": "coupon", "quantity": 2},
])
def test_coupon_requires_reference_without_manual_effect(db, values):
    coupon(db)
    with pytest.raises(DomainError):
        RouletteAdminService(db, TENANT).create_prize("roulette", RoulettePrizeAdminIn(
            name="Inválido", prize_type="coupon", probability_weight=1, **values,
        ))


def test_database_and_service_keep_other_prize_types_exclusive(db):
    canonical = coupon(db)
    admin = RouletteAdminService(db, TENANT)
    with pytest.raises(DomainError):
        admin.create_prize("roulette", RoulettePrizeAdminIn(
            name="Mix", prize_type="discount", coupon_id=canonical.id,
            probability_weight=1, discount_type="fixed", discount_value=5,
        ))
    db.add(RoulettePrize(id="bad", tenant_id=TENANT, campaign_id="roulette", name="Mix",
                         prize_type="coupon", coupon_id=canonical.id, probability_weight=1,
                         quantity=1, discount_type="fixed", discount_value=5))
    with pytest.raises(IntegrityError):
        db.flush()
    db.rollback()


def test_publication_freezes_coupon_and_respin_uses_published_terms(db):
    canonical, prize = publish(db)
    version = db.query(RouletteCampaignVersion).one()
    frozen = deepcopy(version.snapshot)
    canonical.discount_value = 90
    canonical.code = "CHANGED90"
    db.query(RoulettePrize).filter_by(id=prize["id"]).one().name = "Rascunho"
    db.commit()
    response = award(db)
    benefit = db.query(RouletteBenefit).one()
    assert response["benefit"]["prize_type"] == "discount"
    assert response["benefit"]["source_prize_type"] == "coupon"
    assert response["benefit"]["coupon_id"] == canonical.id
    assert response["benefit"]["coupon_code"] == "EXISTING10"
    assert Decimal(response["benefit"]["discount_value"]) == 10
    assert benefit.benefit_snapshot["coupon_snapshot"] == frozen["prizes"][0]["coupon_snapshot"]
    assert version.snapshot == frozen
    assert award(db) == response
    assert canonical.used_count == 0
    assert db.query(CouponUsage).count() == 0
    RouletteAdminService(db, TENANT).publish_campaign("roulette")
    assert version.snapshot == frozen
    assert Decimal(award(db, "new")["benefit"]["discount_value"]) == 90


def test_publication_revalidates_coupon_before_retiring_version(db):
    canonical, _ = publish(db)
    original = deepcopy(db.query(RouletteCampaignVersion).one().snapshot)
    canonical.active = False
    db.commit()
    with pytest.raises(RoulettePrizeUnavailable):
        RouletteAdminService(db, TENANT).publish_campaign("roulette")
    version = db.query(RouletteCampaignVersion).one()
    assert version.status == "published"
    assert version.snapshot == original


@pytest.mark.parametrize("pending", [False, True])
def test_redemption_records_canonical_usage_atomically_once(db, pending):
    canonical, _ = publish(db, max_uses=1, max_uses_per_customer=1)
    awarded = award(db)
    service = RouletteService(db, TENANT)
    benefit, snapshot = service.lock_benefit_for_order(benefit_id=awarded["benefit"]["id"], customer_id=CUSTOMER)
    assert snapshot["prize_type"] == "discount"
    purchase = order(db)
    result = redeem(db, benefit, purchase, pending=pending)
    assert redeem(db, benefit, purchase, pending=pending).id == result.id
    assert canonical.used_count == 1
    assert purchase.coupon_id == canonical.id
    assert db.query(CouponUsage).one().order_id == purchase.id
    assert result.effect_snapshot["coupon_id"] == canonical.id
    assert benefit.status == ("reserved" if pending else "redeemed")
    db.rollback()
    assert db.query(CouponUsage).count() == 0
    assert db.query(RouletteRedemption).count() == 0
    assert db.query(Coupon).one().used_count == 0
    assert db.query(RouletteBenefit).one().status == "available"


def test_canonical_customer_limit_is_shared_with_other_coupon_orders(db):
    canonical, _ = publish(db, max_uses_per_customer=1)
    awarded = award(db)
    db.add(CouponUsage(id="external-use", coupon_id=canonical.id, customer_id=CUSTOMER, order_id="external-order"))
    db.commit()
    with pytest.raises(RoulettePrizeUnavailable):
        RouletteService(db, TENANT).get_available_benefit(benefit_id=awarded["benefit"]["id"], customer_id=CUSTOMER)


def test_final_redemption_enforces_published_minimum_and_immutability(db):
    canonical, _ = publish(db, min_order_value=100)
    awarded = award(db)
    canonical.min_order_value = 0
    db.commit()
    benefit = db.query(RouletteBenefit).one()
    with pytest.raises(RoulettePrizeUnavailable, match="mínimo"):
        redeem(db, benefit, order(db, subtotal=50))
    assert canonical.used_count == 0
    assert benefit.status == "available"
    assert db.query(CouponUsage).count() == 0
    assert Decimal(awarded["benefit"]["coupon_min_order_value"]) == 100


def test_runtime_deactivation_keeps_spin_replay_but_blocks_redemption(db):
    canonical, _ = publish(db)
    awarded = award(db)
    canonical.active = False
    db.commit()
    assert award(db) == awarded
    with pytest.raises(RoulettePrizeUnavailable):
        RouletteService(db, TENANT).get_available_benefit(benefit_id=awarded["benefit"]["id"], customer_id=CUSTOMER)
    with pytest.raises(RoulettePrizeUnavailable):
        award(db, "unavailable")
    assert db.query(RouletteSpin).count() == 1


def test_quote_checkout_uses_frozen_discount_and_has_no_coupon_usage(db, monkeypatch):
    canonical, _ = publish(db)
    result = award(db)
    canonical.discount_value = 90
    db.commit()
    checkout = OrderService(db, TenantContext(tenant_id=TENANT, source=TenantSource.JOB))
    monkeypatch.setattr(checkout, "_get_config", lambda: SimpleNamespace())
    monkeypatch.setattr(checkout, "_expand_combo_items", lambda items, groups: (items, {}, groups))
    monkeypatch.setattr(checkout, "_validate_item", lambda *args, **kwargs: (
        100.0, [], ProductPriceResult(standard_price=100.0, final_price=100.0), None, None,
    ))
    monkeypatch.setattr(checkout, "_validate_inventory_items", lambda *args: None)
    monkeypatch.setattr(StoreOperationService, "validate_order_allowed", lambda *args, **kwargs: None)
    monkeypatch.setattr(ShippingService, "calculate", lambda *args, **kwargs: SimpleNamespace(
        available=True, shipping_price=0, model_dump=lambda: {},
    ))
    quote = checkout.quote_checkout(CheckoutIn(
        customer_id=CUSTOMER, roulette_benefit_id=result["benefit"]["id"],
        items=[{"product_id": "pizza", "quantity": 1}],
        delivery={"name": "Cliente", "phone": "11912345678", "street": "Rua", "city": "SP", "is_pickup": True},
    ))
    assert quote["discount"] == 10
    assert quote["total"] == 90
    assert canonical.used_count == db.query(CouponUsage).count() == 0


def test_tenant_scoping_is_forced_even_with_legacy_flag_disabled(db, monkeypatch):
    monkeypatch.setattr("backend.services.coupon_service.identity_catalog_enforcement_enabled", lambda: False)
    ours = coupon(db)
    coupon(db, id="foreign", tenant_id="foreign", discount_value=90)
    adapter = RouletteCouponService(db, TENANT)
    with pytest.raises(RoulettePrizeUnavailable):
        adapter.available("foreign")
    result = adapter.canonical.apply(CouponApplyIn(
        code=ours.code, customer_id=CUSTOMER, order_subtotal=100,
    ))
    assert result.valid and result.coupon_id == ours.id and result.discount_amount == 10


@pytest.mark.parametrize("field,value", [("tenant_id", "foreign"), ("id", "foreign"), ("discount_value", "NaN"), ("coupon_type", "invalid")])
def test_invalid_published_coupon_snapshot_fails_closed(db, field, value):
    publish(db)
    version = db.query(RouletteCampaignVersion).one()
    snapshot = deepcopy(version.snapshot)
    snapshot["prizes"][0]["coupon_snapshot"][field] = value
    version.snapshot = snapshot
    db.commit()
    with pytest.raises(RouletteConfigurationConflict):
        award(db)
    assert db.query(RouletteSpin).count() == 0
    assert db.query(RouletteBenefit).count() == 0


def test_frozen_coupon_limit_cannot_be_relaxed_by_live_edit(db):
    canonical, _ = publish(db, max_uses=1)
    awarded = award(db)
    canonical.max_uses = None
    canonical.used_count = 1
    db.commit()
    with pytest.raises(RoulettePrizeUnavailable):
        RouletteService(db, TENANT).get_available_benefit(benefit_id=awarded["benefit"]["id"], customer_id=CUSTOMER)


def test_legacy_product_gift_and_manual_discount_publications_still_work(db):
    db.add(Product(id="gift", tenant_id=TENANT, name="Refrigerante", description="2L", price=12, active=True))
    db.commit()
    admin = RouletteAdminService(db, TENANT)
    gift = admin.create_prize("roulette", RoulettePrizeAdminIn(
        name="Refrigerante", prize_type="product_gift", product_id="gift", probability_weight=1,
    ))
    segment = admin.create_segment("roulette", RouletteSegmentAdminIn(
        position=0, segment_type="prize", prize_id=gift["id"],
    ))
    admin.publish_campaign("roulette")
    assert award(db)["benefit"]["prize_type"] == "product_gift"
    discount = admin.create_prize("roulette", RoulettePrizeAdminIn(
        name="Desconto", prize_type="discount", discount_type="fixed", discount_value=5, probability_weight=1,
    ))
    admin.update_segment(segment["id"], RouletteSegmentAdminIn(position=0, segment_type="prize", prize_id=discount["id"]))
    admin.publish_campaign("roulette")
    assert award(db, "discount")["benefit"]["prize_type"] == "discount"


def test_migration_additive_tenant_fk_and_guarded_downgrade():
    path = Path(__file__).resolve().parents[1] / "backend/migrations/versions/20261202_roulette_coupons.py"
    spec = spec_from_file_location("roulette_coupons", path)
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    output = StringIO()
    context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
    with Operations.context(context):
        migration.upgrade()
        migration.downgrade()
    sql = output.getvalue()
    assert "ADD COLUMN coupon_id VARCHAR" in sql
    assert "FOREIGN KEY(tenant_id, coupon_id) REFERENCES coupons (tenant_id, id) ON DELETE RESTRICT" in sql
    assert "prize_type IN ('product_gift', 'discount', 'coupon')" in sql
    assert "RAISE EXCEPTION" in sql
