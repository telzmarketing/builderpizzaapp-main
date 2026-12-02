from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import CheckConstraint, UniqueConstraint

from backend.models.roulette import RouletteCampaignVersion, RouletteSegment


ROOT = Path(__file__).resolve().parents[1]


def _migration_sql() -> str:
    path = ROOT / "backend/migrations/versions/20261201_roulette_phase4_foundation.py"
    spec = spec_from_file_location("roulette_phase4_foundation", path)
    migration = module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(migration)
    output = StringIO()
    context = MigrationContext.configure(
        dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        migration.upgrade()
    return output.getvalue()


def test_segment_contract_has_position_and_typed_outcomes():
    checks = {constraint.name: str(constraint.sqltext) for constraint in RouletteSegment.__table__.constraints if isinstance(constraint, CheckConstraint)}
    uniques = {constraint.name for constraint in RouletteSegment.__table__.constraints if isinstance(constraint, UniqueConstraint)}
    assert "segment_type IN ('prize', 'try_again', 'no_prize')" in checks["ck_roulette_segments_type"]
    assert "position >= 0" in checks["ck_roulette_segments_position"]
    assert "ck_roulette_segments_outcome" in checks
    assert "uq_roulette_segments_position" in uniques
    assert RouletteSegment.__table__.c.display_config.nullable is False


def test_campaign_version_contract_preserves_publication_history():
    checks = {constraint.name: str(constraint.sqltext) for constraint in RouletteCampaignVersion.__table__.constraints if isinstance(constraint, CheckConstraint)}
    assert "published" in checks["ck_roulette_campaign_versions_status"]
    assert "retired" in checks["ck_roulette_campaign_versions_status"]
    assert "uq_roulette_campaign_versions_number" in {
        constraint.name for constraint in RouletteCampaignVersion.__table__.constraints if isinstance(constraint, UniqueConstraint)
    }


def test_phase4_migration_is_additive_and_has_database_guards():
    sql = _migration_sql()
    assert "ALTER TABLE roulette_campaigns ADD COLUMN published_version INTEGER" in sql
    assert "CREATE TABLE roulette_campaign_versions" in sql
    assert "CREATE TABLE roulette_segments" in sql
    assert "UNIQUE (tenant_id, campaign_id, position)" in sql
    assert "segment_type IN ('prize', 'try_again', 'no_prize')" in sql
    assert "position >= 0" in sql


def test_admin_service_exposes_segment_validation_and_versioned_publish():
    source = (ROOT / "backend/services/roulette_admin_service.py").read_text(encoding="utf-8")
    routes = (ROOT / "backend/routes/roulette.py").read_text(encoding="utf-8")
    assert "def _validate_segments" in source
    assert "RouletteSegmentPositionConflict" in source
    assert "RouletteCampaignVersion" in source
    assert '"/admin/campaigns/{campaign_id}/segments"' in routes
    assert '"/admin/segments/{segment_id}"' in routes
