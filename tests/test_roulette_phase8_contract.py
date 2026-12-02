from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def _read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


def test_roulette_benefit_has_idempotent_redemption_and_tenant_keys():
    source = _read("backend/models/roulette.py")
    assert "UniqueConstraint(\"tenant_id\", \"benefit_id\"" in source
    assert "UniqueConstraint(\"tenant_id\", \"idempotency_key_hash\"" in source
    assert "ForeignKeyConstraint(" in source
    assert "roulette_redemptions" in source


def test_roulette_gift_enters_canonical_order_and_cmv_context():
    source = _read("backend/services/order_service.py")
    assert 'gift_reason="roulette"' in source
    assert "CmvOrderItemContext(order_item=roulette_order_item)" in source
    assert "commit_order_redemption" in source
    assert '"customer_charge": 0.0 if roulette_order_item else None' in source


def test_inventory_consumption_uses_order_cmv_snapshot_and_is_idempotent():
    source = _read("backend/services/inventory_service.py")
    assert "_required_items_from_cmv_snapshot(order.id)" in source
    assert 'source_type.in_(["order_sale", "foundation_order_sale"])' in source
    assert '"reason": "already_deducted"' in source


def test_unpaid_order_releases_reserved_roulette_redemption():
    source = _read("backend/services/payment_service.py") + _read("backend/services/order_service.py")
    assert "release_order_redemption" in source
    assert 'redemption.status = "released"' in _read("backend/services/roulette_service.py")


def test_phase8_metrics_are_tenant_scoped_and_committed_only():
    source = _read("backend/services/roulette_metrics_service.py")
    assert "RouletteCampaign.tenant_id == self.tenant_id" in source
    assert 'if redemption.status != "committed":' in source
    assert '"linked_orders"' in source


def test_roulette_campaign_has_explicit_activation_controls():
    service = _read("backend/services/roulette_admin_service.py")
    routes = _read("backend/routes/roulette.py")
    client = _read("client/lib/api.ts")
    screen = _read("client/pages/admin/marketing/MarketingRoulette.tsx")
    assert "def activate_campaign" in service
    assert "def deactivate_campaign" in service
    assert '"/admin/campaigns/{campaign_id}/activate"' in routes
    assert '"/admin/campaigns/{campaign_id}/deactivate"' in routes
    assert "adminActivate" in client and "adminDeactivate" in client
    assert "Desativar" in screen and "Ativar" in screen
