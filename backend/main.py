"""
PizzaApp — FastAPI backend entry point.

Start with:
    uvicorn backend.main:app --reload --port 8000

Or directly:
    python -m backend.main
"""
import asyncio
import json
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

_logger = logging.getLogger(__name__)

from backend.config import get_settings
from backend.database import create_all_tables, SessionLocal, engine
from backend.routes import products, orders, payments, shipping, coupons, loyalty, customers, promotions, admin, delivery, auth, admin_auth, campaigns, strategic_campaigns, webhooks, store_operation, customer_reviews
from backend.routes import print_order as print_order_routes
from backend.routes import marketplace_settlements as marketplace_settlement_routes
from backend.routes import ai_credentials as ai_credentials_routes
from backend.routes import promotion_landings as promotion_landings_routes
from backend.routes import chatbot as chatbot_routes, admin_chatbot as admin_chatbot_routes
from backend.routes import upload as upload_routes
from backend.routes import upload_optimized as upload_optimized_routes
from backend.routes import theme as theme_routes
from backend.routes import home_config as home_config_routes
from backend.routes import site_config as site_config_routes
from backend.routes import paid_traffic as paid_traffic_routes
from backend.routes import lgpd as lgpd_routes
from backend.routes import exit_popup as exit_popup_routes
from backend.routes import admin_users as admin_users_routes
from backend.routes import crm as crm_routes
from backend.routes import marketing as marketing_routes
from backend.routes import roulette as roulette_routes
from backend.routes import whatsapp_marketing as whatsapp_marketing_routes
from backend.routes import customer_contact_risk as customer_contact_risk_routes
from backend.routes import email_marketing as email_marketing_routes
from backend.routes import automations as automations_routes
from backend.routes import ads_oauth as ads_oauth_routes
from backend.routes import marketing_workflow as marketing_workflow_routes
from backend.routes import marketing_intelligence as marketing_intelligence_routes
from backend.routes import rbac as rbac_routes
from backend.routes import customer_events as customer_events_routes
from backend.routes import bi as bi_routes
from backend.routes import store_notifications as store_notifications_routes
from backend.routes import upsells as upsells_routes
from backend.routes import agente_whatsapp as agente_whatsapp_routes
from backend.routes import whatsapp_gateway as whatsapp_gateway_routes
from backend.routes import salao as salao_routes
from backend.routes import salao_page as salao_page_routes
from backend.routes import gestao as gestao_routes
from backend.routes import inventory as inventory_routes
from backend.routes import inventory_foundation as inventory_foundation_routes
from backend.routes import inventory_portions as inventory_portions_routes
from backend.routes import inventory_receipts as inventory_receipts_routes
from backend.routes import inventory_traceability as inventory_traceability_routes
from backend.routes import preparation as preparation_routes
from backend.routes import pcp as pcp_routes
from backend.routes import recipe_images as recipe_image_routes
from backend.routes import recipe_composition as recipe_composition_routes
from backend.routes import cmv as cmv_routes
from backend.routes import finance as finance_routes
from backend.routes import purchase_requisitions as purchase_requisition_routes
from backend.routes import purchase_quotations as purchase_quotation_routes
from backend.routes import purchase_receipts as purchase_receipt_routes
from backend.routes import purchase_dashboard as purchase_dashboard_routes
from backend.routes import fiscal as fiscal_routes
from backend.routes import platform_tenants as platform_tenants_routes
from backend.routes import company_domains as company_domains_routes
from backend.routes import platform_users as platform_users_routes
from backend.routes import platform_settings as platform_settings_routes
from backend.routes import platform_session as platform_session_routes
from backend.routes import platform_health as platform_health_routes
from backend.routes import platform_integrations as platform_integrations_routes
from backend.routes import platform_jobs as platform_jobs_routes
from backend.routes import platform_gateway as platform_gateway_routes
from backend.routes import platform_errors as platform_errors_routes
from backend.routes import platform_storage as platform_storage_routes
from backend.routes import platform_backups as platform_backups_routes
from backend.routes import kds as kds_routes
from backend.routes import production_effects as production_effects_routes
from backend.routes import kds_audit as kds_audit_routes
from backend.routes import labels as labels_routes
from backend.routes import order_board as order_board_routes
from backend.routes import gestor as gestor_routes
from backend.routes import partner_identification as partner_identification_routes
from backend.routes import production_vision as production_vision_routes
from backend.routes import catalog_global as catalog_global_routes
from backend.routes import print_center as print_center_routes
from backend.routes import print_agent as print_agent_routes

settings = get_settings()

REQUEST_IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$")


def _trusted_request_identifier(value: str | None) -> str | None:
    """Accept only bounded, log-safe identifiers supplied by a client/proxy."""
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    return normalized if REQUEST_IDENTIFIER_RE.fullmatch(normalized) else None


def _request_state_identifier(request: Request, name: str) -> str | None:
    state = getattr(request, "state", None)
    return _trusted_request_identifier(getattr(state, name, None))


class CachedStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        if ".recipe-private" in path.replace("\\", "/").split("/"):
            return JSONResponse(status_code=404, content={"detail": "Arquivo nao encontrado."})
        response = await super().get_response(path, scope)
        response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        return response


@asynccontextmanager
async def lifespan(app: FastAPI):
    # ── Startup ───────────────────────────────────────────────────────────────
    # Production schema changes belong to Alembic. The legacy bootstrap remains
    # opt-in for disposable development databases only.
    if settings.STARTUP_SCHEMA_BOOTSTRAP_ENABLED:
        create_all_tables()
        _run_migrations()

    # Seed initial data
    from backend.core.seed import seed_all
    with SessionLocal() as db:
        seed_all(db)

    # Register event bus handlers (ERP sync, push notifications)
    from backend.core.events import (
        bus,
        OrderCreated, OrderStatusChanged, OrderCancelled,
        PaymentConfirmed, PaymentFailed, PaymentReversed, InventoryPurchaseConfirmed, DeliveryAssigned, DeliveryCompleted,
        erp_order_created_handler, erp_order_status_handler,
        erp_payment_confirmed_handler, erp_delivery_completed_handler,
        push_notification_handler,
    )
    bus.subscribe(OrderCreated, erp_order_created_handler)
    bus.subscribe(OrderCreated, push_notification_handler)
    bus.subscribe(OrderStatusChanged, erp_order_status_handler)
    bus.subscribe(OrderStatusChanged, push_notification_handler)
    bus.subscribe(PaymentConfirmed, erp_payment_confirmed_handler)
    bus.subscribe(PaymentConfirmed, push_notification_handler)
    bus.subscribe(DeliveryAssigned, push_notification_handler)
    bus.subscribe(DeliveryCompleted, erp_delivery_completed_handler)
    bus.subscribe(DeliveryCompleted, push_notification_handler)

    def _event_tenant_id(event) -> str:
        tenant_id = getattr(event, "tenant_id", None)
        if tenant_id:
            return tenant_id
        if (
            get_settings().TENANT_BACKGROUND_CONTEXT_ENABLED
            or get_settings().MULTI_TENANT_WAVE7_ORM_ENABLED
        ):
            from backend.core.tenant_context import TenantContextMissing

            raise TenantContextMissing("Evento assíncrono sem tenant confiavel.")
        return "default"

    def _finance_event_service(db, event):
        """Bind the persisted event tenant before Wave 7 consumes financial data."""
        from backend.core.tenant_context import TenantSource, trusted_process_context
        from backend.services.finance_service import FinanceService

        tenant_id = _event_tenant_id(event)
        return FinanceService(
            db,
            tenant_id,
            trusted_process_context(tenant_id, source=TenantSource.JOB),
        )

    def _log_finance_tenant_context_failure(event_name: str, event, **identifiers):
        """Record fail-closed tenant errors before preserving the event-bus re-raise."""
        tenant_id = getattr(event, "tenant_id", None)
        _logger.warning(
            "Finance projection blocked by tenant context event=%s tenant_id=%s",
            event_name,
            tenant_id,
            exc_info=True,
            extra={
                "finance_event_type": event_name,
                "finance_tenant_id": tenant_id,
                **{f"finance_{key}": value for key, value in identifiers.items()},
            },
        )

    def _record_finance_projection_failure(event_name: str, event, exc: Exception, **identifiers):
        """Persist a redacted tenant-scoped failure for recovery visibility."""
        try:
            with SessionLocal() as failure_db:
                from backend.services.platform_errors_service import PlatformErrorService
                from backend.services.finance_projection_queue import FinanceProjectionQueue

                PlatformErrorService(failure_db).capture_exception(
                    exc,
                    source="finance_projection",
                    tenant_id=getattr(event, "tenant_id", None),
                    severity="critical",
                    error_code="FinanceProjectionFailed",
                    context={"component": "finance", "operation": event_name, **identifiers},
                )
                tenant_id = getattr(event, "tenant_id", None)
                if tenant_id:
                    FinanceProjectionQueue(failure_db, tenant_id).enqueue(
                        event_type=event_name,
                        dedupe_key=f"{event_name}:{getattr(event, 'payment_id', None) or getattr(event, 'purchase_id', None) or identifiers.get('order_id') or identifiers.get('purchase_id')}",
                        aggregate_type="payment" if getattr(event, "payment_id", None) else "purchase" if getattr(event, "purchase_id", None) else "order",
                        aggregate_id=getattr(event, "payment_id", None) or getattr(event, "purchase_id", None) or identifiers.get("order_id"),
                        source_type="domain_event",
                        source_id=getattr(event, "payment_id", None) or getattr(event, "purchase_id", None) or identifiers.get("order_id"),
                        payload={
                            "event": event_name,
                            **{key: value for key, value in vars(event).items() if key != "tenant_id"},
                            **identifiers,
                            "error": str(exc)[:500],
                        },
                        correlation_id=getattr(event, "correlation_id", None),
                    )
                    failure_db.commit()
        except Exception:
            _logger.exception("Could not persist finance projection failure event=%s", event_name)

    def _finance_payment_confirmed_handler(event: PaymentConfirmed):
        try:
            with SessionLocal() as db:
                outcome = _finance_event_service(db, event).sync_payment_confirmed(
                    payment_id=event.payment_id,
                    order_id=event.order_id,
                    amount=event.amount,
                    gateway=event.gateway,
                    transaction_id=event.transaction_id,
                )
                if outcome.get("reason") not in {"ok", "already_synced", "disabled"}:
                    raise RuntimeError(f"Projecao PaymentConfirmed nao concluida: {outcome.get('reason')}")
        except TenantContextError:
            _record_finance_projection_failure(
                "PaymentConfirmed", event, TenantContextError("Contexto de tenant ausente na projeção financeira."),
                payment_id=event.payment_id, order_id=event.order_id,
            )
            _log_finance_tenant_context_failure(
                "PaymentConfirmed",
                event,
                payment_id=event.payment_id,
                order_id=event.order_id,
            )
            raise
        except Exception as exc:
            _record_finance_projection_failure(
                "PaymentConfirmed", event, exc,
                payment_id=event.payment_id, order_id=event.order_id,
            )
            _logger.exception(
                "Finance projection failed for PaymentConfirmed payment_id=%s order_id=%s tenant_id=%s",
                event.payment_id,
                event.order_id,
                event.tenant_id,
            )

    bus.subscribe(PaymentConfirmed, _finance_payment_confirmed_handler)

    def _finance_payment_reversed_handler(event: PaymentReversed):
        try:
            with SessionLocal() as db:
                outcome = _finance_event_service(db, event).sync_payment_reversed(
                    payment_id=event.payment_id,
                    order_id=event.order_id,
                    amount=event.amount,
                    gateway=event.gateway,
                    transaction_id=event.transaction_id,
                    reason=event.reason,
                )
                if outcome.get("reason") not in {"ok", "already_reversed", "no_receivable", "no_settlement", "already_synced", "partial_reversal_requires_reconciliation"}:
                    raise RuntimeError(f"Projecao PaymentReversed nao concluida: {outcome.get('reason')}")
        except TenantContextError:
            _record_finance_projection_failure(
                "PaymentReversed", event, TenantContextError("Contexto de tenant ausente na projeção financeira."),
                payment_id=event.payment_id, order_id=event.order_id,
            )
            _log_finance_tenant_context_failure(
                "PaymentReversed",
                event,
                payment_id=event.payment_id,
                order_id=event.order_id,
            )
            raise
        except Exception as exc:
            _record_finance_projection_failure(
                "PaymentReversed", event, exc,
                payment_id=event.payment_id, order_id=event.order_id,
            )
            _logger.exception(
                "Finance projection failed for PaymentReversed payment_id=%s order_id=%s tenant_id=%s",
                event.payment_id,
                event.order_id,
                event.tenant_id,
            )

    bus.subscribe(PaymentReversed, _finance_payment_reversed_handler)

    def _finance_purchase_confirmed_handler(event: InventoryPurchaseConfirmed):
        try:
            with SessionLocal() as db:
                outcome = _finance_event_service(db, event).sync_purchase_confirmed(purchase_id=event.purchase_id)
                if outcome.get("reason") not in {"ok", "already_synced", "disabled", "purchase_not_confirmed", "purchase_receipt_requires_reconciliation"}:
                    raise RuntimeError(f"Projecao InventoryPurchaseConfirmed nao concluida: {outcome.get('reason')}")
        except TenantContextError:
            _record_finance_projection_failure(
                "InventoryPurchaseConfirmed", event, TenantContextError("Contexto de tenant ausente na projeção financeira."),
                purchase_id=event.purchase_id,
            )
            _log_finance_tenant_context_failure(
                "InventoryPurchaseConfirmed",
                event,
                purchase_id=event.purchase_id,
            )
            raise
        except Exception as exc:
            _record_finance_projection_failure(
                "InventoryPurchaseConfirmed", event, exc,
                purchase_id=event.purchase_id,
            )
            _logger.exception(
                "Finance projection failed for InventoryPurchaseConfirmed purchase_id=%s tenant_id=%s",
                event.purchase_id,
                event.tenant_id,
            )

    bus.subscribe(InventoryPurchaseConfirmed, _finance_purchase_confirmed_handler)

    async def _finance_projection_worker() -> None:
        """Retry failed financial projections without blocking request flows."""
        while True:
            try:
                with SessionLocal() as db:
                    from backend.models.finance_projection import FinanceProjectionEvent
                    from backend.services.finance_projection_queue import FinanceProjectionQueue
                    from sqlalchemy import distinct

                    tenant_ids = [tenant_id for tenant_id, in db.query(distinct(FinanceProjectionEvent.tenant_id)).filter(
                        FinanceProjectionEvent.status.in_(("pending", "failed", "processing")),
                    ).all() if tenant_id]

                    def handle(row):
                        payload = json.loads(row.payload_json or "{}")
                        with SessionLocal() as event_db:
                            from backend.core.tenant_context import TenantContext, TenantSource
                            from backend.services.finance_service import FinanceService

                            finance = FinanceService(
                                event_db,
                                row.tenant_id,
                                TenantContext(tenant_id=row.tenant_id, source=TenantSource.JOB),
                            )
                            if row.event_type == "PaymentConfirmed":
                                finance.sync_payment_confirmed(
                                    payment_id=payload["payment_id"], order_id=payload["order_id"],
                                    amount=float(payload["amount"]), gateway=payload.get("gateway") or "unknown",
                                    transaction_id=payload.get("transaction_id"),
                                )
                            elif row.event_type == "PaymentReversed":
                                finance.sync_payment_reversed(
                                    payment_id=payload["payment_id"], order_id=payload["order_id"],
                                    amount=float(payload["amount"]), gateway=payload.get("gateway") or "unknown",
                                    transaction_id=payload.get("transaction_id"), reason=payload.get("reason"),
                                )
                            elif row.event_type == "InventoryPurchaseConfirmed":
                                finance.sync_purchase_confirmed(purchase_id=payload["purchase_id"])
                            else:
                                raise ValueError(f"Evento financeiro nao suportado: {row.event_type}")

                    for tenant_id in tenant_ids:
                        FinanceProjectionQueue(db, tenant_id).process_pending(handle, limit=25)
            except asyncio.CancelledError:
                raise
            except Exception:
                _logger.exception("Falha no worker de projecao financeira")
            await asyncio.sleep(30)

    # AGENTE WHATSAPP Phase 6: queue order status messages without sending externally.
    def _agente_whatsapp_status_handler(event):
        try:
            with SessionLocal() as db:
                from backend.core.events import (
                    DeliveryAssigned as EvDeliveryAssigned,
                    DeliveryCompleted as EvDeliveryCompleted,
                    OrderCancelled as EvOrderCancelled,
                    OrderCreated as EvOrderCreated,
                    OrderStatusChanged as EvOrderStatusChanged,
                    PaymentConfirmed as EvPaymentConfirmed,
                    PaymentFailed as EvPaymentFailed,
                )
                from backend.services.agente_whatsapp_status_service import AgenteWhatsAppStatusService

                service = AgenteWhatsAppStatusService(db)
                if isinstance(event, EvOrderCreated):
                    service.handle_order_created(event)
                elif isinstance(event, EvPaymentConfirmed):
                    service.handle_payment_confirmed(event)
                elif isinstance(event, EvPaymentFailed):
                    service.handle_payment_failed(event)
                elif isinstance(event, EvOrderStatusChanged):
                    service.handle_order_status_changed(event)
                elif isinstance(event, EvOrderCancelled):
                    service.handle_order_cancelled(event)
                elif isinstance(event, EvDeliveryAssigned):
                    service.handle_delivery_assigned(event)
                elif isinstance(event, EvDeliveryCompleted):
                    service.handle_delivery_completed(event)
                db.commit()
        except TenantContextError:
            raise
        except Exception:
            pass

    bus.subscribe(OrderCreated, _agente_whatsapp_status_handler)
    bus.subscribe(PaymentConfirmed, _agente_whatsapp_status_handler)
    bus.subscribe(PaymentFailed, _agente_whatsapp_status_handler)
    bus.subscribe(OrderStatusChanged, _agente_whatsapp_status_handler)
    bus.subscribe(OrderCancelled, _agente_whatsapp_status_handler)
    bus.subscribe(DeliveryAssigned, _agente_whatsapp_status_handler)
    bus.subscribe(DeliveryCompleted, _agente_whatsapp_status_handler)

    def _delivery_driver_whatsapp_handler(event: DeliveryAssigned):
        try:
            with SessionLocal() as db:
                from backend.services.delivery_driver_whatsapp_service import DeliveryDriverWhatsAppService

                DeliveryDriverWhatsAppService(db).handle_delivery_assigned(event)
                db.commit()
        except TenantContextError:
            raise
        except Exception:
            pass

    bus.subscribe(DeliveryAssigned, _delivery_driver_whatsapp_handler)

    # Driver assignment must not consume a ready order before Dispatch has
    # checked, packed and released it. Automatic assignment remains available
    # as an explicit logistics operation, but is intentionally not subscribed
    # to kitchen status changes.

    agente_whatsapp_worker_task = None
    finance_projection_worker_task = asyncio.create_task(_finance_projection_worker())
    if settings.AGENTE_WHATSAPP_WORKER_ENABLED:
        from backend.services.agente_whatsapp_worker import run_agente_whatsapp_outbox_worker

        agente_whatsapp_worker_task = asyncio.create_task(
            run_agente_whatsapp_outbox_worker(
                SessionLocal,
                interval_seconds=settings.AGENTE_WHATSAPP_WORKER_INTERVAL_SECONDS,
                batch_size=settings.AGENTE_WHATSAPP_WORKER_BATCH_SIZE,
            )
        )

    try:
        yield
    finally:
        if agente_whatsapp_worker_task:
            agente_whatsapp_worker_task.cancel()
            with suppress(asyncio.CancelledError):
                await agente_whatsapp_worker_task
        finance_projection_worker_task.cancel()
        with suppress(asyncio.CancelledError):
            await finance_projection_worker_task
    # ── Shutdown ──────────────────────────────────────────────────────────────


def _run_migrations():
    """Idempotent schema migrations — runs on every startup.

    Each statement runs in its own connection+transaction so a single failure
    never poisons the PostgreSQL session and aborts all subsequent migrations.
    """
    os.makedirs("uploads", exist_ok=True)

    from sqlalchemy import text
    stmts = [
        # ── Existing migrations ───────────────────────────────────────────
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS max_uses_per_customer INTEGER",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS campaign_id VARCHAR REFERENCES campaigns(id) ON DELETE SET NULL",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS free_shipping BOOLEAN DEFAULT FALSE",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS gift_enabled BOOLEAN DEFAULT FALSE",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS gift_product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS gift_quantity INTEGER DEFAULT 1",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS stackable BOOLEAN DEFAULT FALSE",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS public_profile BOOLEAN DEFAULT FALSE",
        "ALTER TABLE products ALTER COLUMN icon TYPE TEXT",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS category VARCHAR(100)",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS subcategory VARCHAR(100)",
        "ALTER TABLE promotions ALTER COLUMN icon TYPE TEXT",
        "ALTER TABLE promotions ADD COLUMN IF NOT EXISTS validity_text VARCHAR(200)",
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        # ── Product sizes ─────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS product_sizes (id VARCHAR PRIMARY KEY, product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE, label VARCHAR(50) NOT NULL, description VARCHAR(200), price FLOAT NOT NULL, is_default BOOLEAN DEFAULT FALSE, sort_order INTEGER DEFAULT 0, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW())",
        "UPDATE product_sizes SET label = 'Pizza Broto', description = '25cm - 4 pedaços' WHERE LOWER(label) IN ('brotinho', 'pizza broto')",
        "UPDATE product_sizes SET description = '35cm - 8 pedaços' WHERE LOWER(label) = 'pizza grande'",
        # ── Chatbot tables (fallback if create_all_tables fails) ──────────
        "CREATE TABLE IF NOT EXISTS chatbot_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', ativo BOOLEAN DEFAULT TRUE, nome_bot VARCHAR(100) DEFAULT 'Assistente', mensagem_inicial TEXT DEFAULT 'Olá! Como posso ajudar?', cor_primaria VARCHAR(20) DEFAULT '#f97316', posicao_widget VARCHAR(20) DEFAULT 'bottom-right', horario_funcionamento TEXT, mensagem_fora_horario TEXT DEFAULT 'Estamos fora do horário de atendimento.', tempo_disparo_auto INTEGER DEFAULT 0, fallback_humano_ativo BOOLEAN DEFAULT TRUE, provedor_ia VARCHAR(20) DEFAULT 'claude', modelo_ia VARCHAR(100) DEFAULT 'claude-sonnet-4-20250514', temperatura FLOAT DEFAULT 0.7, max_tokens INTEGER DEFAULT 1024, prompt_base TEXT DEFAULT '', regras_fixas TEXT DEFAULT '', tom_de_voz TEXT DEFAULT '', objetivo TEXT DEFAULT '', instrucoes_transferencia TEXT DEFAULT '', limitacoes_proibicoes TEXT DEFAULT '', updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS chatbot_faq (id VARCHAR PRIMARY KEY, pergunta TEXT NOT NULL, resposta TEXT NOT NULL, categoria VARCHAR(100) DEFAULT 'geral', prioridade INTEGER DEFAULT 0, ativo BOOLEAN DEFAULT TRUE, vinculo_produto_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE chatbot_faq ADD COLUMN IF NOT EXISTS busca_vetor TSVECTOR",
        "CREATE TABLE IF NOT EXISTS chatbot_conversations (id VARCHAR PRIMARY KEY, session_id VARCHAR UNIQUE NOT NULL, cliente_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, visitor_fingerprint VARCHAR(100), pagina_origem VARCHAR(500), user_agent TEXT, ip_hash VARCHAR(64), status VARCHAR(20) DEFAULT 'aberta', tags TEXT, iniciada_em TIMESTAMPTZ DEFAULT NOW(), encerrada_em TIMESTAMPTZ, assumida_por_user_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL, intencao_detectada VARCHAR(200), resumo_conversa TEXT)",
        "CREATE TABLE IF NOT EXISTS chatbot_messages (id VARCHAR PRIMARY KEY, conversation_id VARCHAR NOT NULL REFERENCES chatbot_conversations(id) ON DELETE CASCADE, sender VARCHAR(20) NOT NULL, mensagem TEXT NOT NULL, tipo VARCHAR(20) DEFAULT 'text', tokens_consumidos INTEGER, provedor_usado VARCHAR(50), latencia_ms INTEGER, timestamp TIMESTAMPTZ DEFAULT NOW(), metadata_json TEXT)",
        "CREATE TABLE IF NOT EXISTS chatbot_handoffs (id VARCHAR PRIMARY KEY, conversation_id VARCHAR NOT NULL REFERENCES chatbot_conversations(id) ON DELETE CASCADE, admin_user_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL, motivo TEXT, assumido_em TIMESTAMPTZ DEFAULT NOW(), encerrado_em TIMESTAMPTZ)",
        "CREATE TABLE IF NOT EXISTS chatbot_knowledge_docs (id VARCHAR PRIMARY KEY, titulo VARCHAR(200) NOT NULL, conteudo TEXT NOT NULL, categoria VARCHAR(100) DEFAULT 'geral', ativo BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS chatbot_automations (id VARCHAR PRIMARY KEY, nome VARCHAR(200) NOT NULL, gatilho VARCHAR(50) NOT NULL, condicao_json TEXT, mensagem TEXT NOT NULL, ativo BOOLEAN DEFAULT TRUE, delay_segundos INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        # ── GIN index for FAQ full-text search (optional, best-effort) ────
        "CREATE INDEX IF NOT EXISTS ix_chatbot_faq_busca_vetor ON chatbot_faq USING gin (busca_vetor) WHERE busca_vetor IS NOT NULL",
        # ── Theme settings ────────────────────────────────────────────────
        'CREATE TABLE IF NOT EXISTS theme_settings (id VARCHAR PRIMARY KEY DEFAULT \'default\', "primary" VARCHAR(20) NOT NULL DEFAULT \'#f97316\', secondary VARCHAR(20) NOT NULL DEFAULT \'#2d3d56\', background_main VARCHAR(20) NOT NULL DEFAULT \'#0c1220\', background_alt VARCHAR(20) NOT NULL DEFAULT \'#111827\', background_card VARCHAR(20) NOT NULL DEFAULT \'#1e2a3b\', text_primary VARCHAR(20) NOT NULL DEFAULT \'#f8fafc\', text_secondary VARCHAR(20) NOT NULL DEFAULT \'#e2e8f0\', text_muted VARCHAR(20) NOT NULL DEFAULT \'#94a3b8\', status_success VARCHAR(20) NOT NULL DEFAULT \'#22c55e\', status_error VARCHAR(20) NOT NULL DEFAULT \'#ef4444\', status_warning VARCHAR(20) NOT NULL DEFAULT \'#f59e0b\', status_info VARCHAR(20) NOT NULL DEFAULT \'#3b82f6\', border VARCHAR(20) NOT NULL DEFAULT \'#2d3d56\', interaction_hover VARCHAR(20) NOT NULL DEFAULT \'#fb923c\', interaction_active VARCHAR(20) NOT NULL DEFAULT \'#ea6f10\', interaction_focus VARCHAR(20) NOT NULL DEFAULT \'#f97316\', navbar VARCHAR(20) NOT NULL DEFAULT \'#111827\', footer VARCHAR(20) NOT NULL DEFAULT \'#0c1220\', sidebar VARCHAR(20) NOT NULL DEFAULT \'#111827\', modal VARCHAR(20) NOT NULL DEFAULT \'#1e2a3b\', overlay VARCHAR(20) NOT NULL DEFAULT \'#000000\', badge VARCHAR(20) NOT NULL DEFAULT \'#f97316\', tag VARCHAR(20) NOT NULL DEFAULT \'#2d3d56\', home_banner_background VARCHAR(20) NOT NULL DEFAULT \'#1f2937\', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())',
        "INSERT INTO theme_settings (id) VALUES ('default') ON CONFLICT DO NOTHING",
        "ALTER TABLE theme_settings ADD COLUMN IF NOT EXISTS home_banner_background VARCHAR(20) NOT NULL DEFAULT '#1f2937'",
        # ── Chatbot automations: corrige mismatch de colunas da migration original ─
        # A migration criou condicao_json/delay_segundos; o modelo usa condicao/prioridade/updated_at
        "ALTER TABLE chatbot_automations ADD COLUMN IF NOT EXISTS condicao TEXT DEFAULT '{}'",
        "ALTER TABLE chatbot_automations ADD COLUMN IF NOT EXISTS prioridade INTEGER DEFAULT 0",
        "ALTER TABLE chatbot_automations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "ALTER TABLE chatbot_settings ADD COLUMN IF NOT EXISTS ia_ativo BOOLEAN DEFAULT TRUE",
        # chatbot_messages: migration criou metadata_json mas modelo usa contexto_usado
        "ALTER TABLE chatbot_messages ADD COLUMN IF NOT EXISTS contexto_usado TEXT",
        # Chatbot handoffs: migration usou admin_user_id, modelo usa operador_id
        "ALTER TABLE chatbot_handoffs ADD COLUMN IF NOT EXISTS operador_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL",
        # Chatbot knowledge docs: migration não incluiu busca_vetor
        "ALTER TABLE chatbot_knowledge_docs ADD COLUMN IF NOT EXISTS busca_vetor TSVECTOR",
        # ── Product type + crust/drink variant tables ─────────────────────
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS product_type VARCHAR(20)",
        "CREATE TABLE IF NOT EXISTS product_categories (id VARCHAR PRIMARY KEY, name VARCHAR(100) NOT NULL UNIQUE, active BOOLEAN DEFAULT TRUE, sort_order INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS parent_id VARCHAR REFERENCES product_categories(id) ON DELETE CASCADE",
        "CREATE INDEX IF NOT EXISTS ix_product_categories_parent_id ON product_categories(parent_id)",
        "ALTER TABLE multi_flavors_config ADD COLUMN IF NOT EXISTS flavor_category_filters JSONB NOT NULL DEFAULT '[]'::jsonb",
        "CREATE TABLE IF NOT EXISTS product_crust_types (id VARCHAR PRIMARY KEY, product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE, name VARCHAR(100) NOT NULL, price_addition FLOAT DEFAULT 0.0, active BOOLEAN DEFAULT TRUE, sort_order INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS product_drink_variants (id VARCHAR PRIMARY KEY, product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE, name VARCHAR(100) NOT NULL, price_addition FLOAT DEFAULT 0.0, active BOOLEAN DEFAULT TRUE, sort_order INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS product_promotions (id VARCHAR PRIMARY KEY, product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE, name VARCHAR(200) NOT NULL, active BOOLEAN DEFAULT TRUE, valid_weekdays TEXT NOT NULL DEFAULT '[]', start_time VARCHAR(5), end_time VARCHAR(5), start_date DATE, end_date DATE, discount_type VARCHAR(30) NOT NULL DEFAULT 'fixed_price', default_value FLOAT, timezone VARCHAR(80) NOT NULL DEFAULT 'America/Sao_Paulo', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_product_promotions_product_id ON product_promotions(product_id)",
        "ALTER TABLE product_promotions ADD COLUMN IF NOT EXISTS free_shipping BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE product_promotions ADD COLUMN IF NOT EXISTS gift_enabled BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE product_promotions ADD COLUMN IF NOT EXISTS gift_product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL",
        "ALTER TABLE product_promotions ADD COLUMN IF NOT EXISTS gift_quantity INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE product_promotions ADD COLUMN IF NOT EXISTS blocks_other_coupons BOOLEAN NOT NULL DEFAULT FALSE",
        "CREATE TABLE IF NOT EXISTS product_promotion_combinations (id VARCHAR PRIMARY KEY, promotion_id VARCHAR NOT NULL REFERENCES product_promotions(id) ON DELETE CASCADE, product_size_id VARCHAR REFERENCES product_sizes(id) ON DELETE CASCADE, product_crust_type_id VARCHAR REFERENCES product_crust_types(id) ON DELETE CASCADE, active BOOLEAN DEFAULT TRUE, promotional_value FLOAT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_product_promotion_combination UNIQUE (promotion_id, product_size_id, product_crust_type_id))",
        "CREATE INDEX IF NOT EXISTS ix_product_promotion_combinations_promotion_id ON product_promotion_combinations(promotion_id)",
        "CREATE INDEX IF NOT EXISTS ix_product_promotion_combinations_product_size_id ON product_promotion_combinations(product_size_id)",
        "CREATE INDEX IF NOT EXISTS ix_product_promotion_combinations_product_crust_type_id ON product_promotion_combinations(product_crust_type_id)",
        # ── Order item variation columns ──────────────────────────────────
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS selected_size_id VARCHAR",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS selected_crust_type_id VARCHAR",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS flavor_count INTEGER DEFAULT 1",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS selected_crust_type VARCHAR(100)",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS selected_drink_variant VARCHAR(100)",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS notes TEXT",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS standard_unit_price FLOAT",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS applied_unit_price FLOAT",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS promotion_id VARCHAR",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS promotion_name VARCHAR(200)",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS promotion_discount FLOAT DEFAULT 0",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS promotion_blocked BOOLEAN DEFAULT FALSE",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS promotion_block_reason VARCHAR(300)",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS original_price FLOAT",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS is_gift BOOLEAN DEFAULT FALSE",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS gift_reason VARCHAR(100)",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS coupon_id VARCHAR",
        "ALTER TABLE order_items ADD COLUMN IF NOT EXISTS coupon_code VARCHAR(50)",
        # Salao & Reservas foundation
        "CREATE TABLE IF NOT EXISTS restaurant_tables (id VARCHAR PRIMARY KEY, number VARCHAR(30) NOT NULL UNIQUE, name VARCHAR(120), capacity INTEGER NOT NULL DEFAULT 2, location VARCHAR(120), status VARCHAR(30) NOT NULL DEFAULT 'available', active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_restaurant_tables_number ON restaurant_tables(number)",
        "CREATE INDEX IF NOT EXISTS ix_restaurant_tables_status ON restaurant_tables(status)",
        "CREATE TABLE IF NOT EXISTS reservations (id VARCHAR PRIMARY KEY, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, customer_name VARCHAR(200) NOT NULL, customer_phone VARCHAR(40) NOT NULL, customer_email VARCHAR(200), table_id VARCHAR REFERENCES restaurant_tables(id) ON DELETE SET NULL, reservation_date DATE NOT NULL, reservation_time TIME NOT NULL, guests_count INTEGER NOT NULL DEFAULT 2, status VARCHAR(30) NOT NULL DEFAULT 'pending', notes TEXT, source VARCHAR(40) NOT NULL DEFAULT 'salao', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_reservations_customer_id ON reservations(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_reservations_table_id ON reservations(table_id)",
        "CREATE INDEX IF NOT EXISTS ix_reservations_date_status ON reservations(reservation_date, status)",
        "CREATE TABLE IF NOT EXISTS table_sessions (id VARCHAR PRIMARY KEY, table_id VARCHAR NOT NULL REFERENCES restaurant_tables(id) ON DELETE RESTRICT, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ, status VARCHAR(30) NOT NULL DEFAULT 'open', subtotal FLOAT NOT NULL DEFAULT 0, service_fee FLOAT NOT NULL DEFAULT 0, discount FLOAT NOT NULL DEFAULT 0, total FLOAT NOT NULL DEFAULT 0, waiter_name VARCHAR(120), notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_table_sessions_table_id ON table_sessions(table_id)",
        "CREATE INDEX IF NOT EXISTS ix_table_sessions_customer_id ON table_sessions(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_table_sessions_status ON table_sessions(status)",
        "CREATE TABLE IF NOT EXISTS table_session_items (id VARCHAR PRIMARY KEY, table_session_id VARCHAR NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE, product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE RESTRICT, product_name VARCHAR(200) NOT NULL, quantity INTEGER NOT NULL DEFAULT 1, unit_price FLOAT NOT NULL DEFAULT 0, total_price FLOAT NOT NULL DEFAULT 0, notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_table_session_items_table_session_id ON table_session_items(table_session_id)",
        "CREATE INDEX IF NOT EXISTS ix_table_session_items_product_id ON table_session_items(product_id)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS sales_channel VARCHAR(30) NOT NULL DEFAULT 'delivery'",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS table_id VARCHAR REFERENCES restaurant_tables(id) ON DELETE SET NULL",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS table_session_id VARCHAR REFERENCES table_sessions(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_orders_sales_channel ON orders(sales_channel)",
        "CREATE INDEX IF NOT EXISTS ix_orders_table_session_id ON orders(table_session_id)",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS visible_delivery BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS visible_dine_in BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS delivery_price FLOAT",
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS dine_in_price FLOAT",
        # Pagina publica do Salao
        "CREATE TABLE IF NOT EXISTS salao_page_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', enabled BOOLEAN NOT NULL DEFAULT TRUE, hero_eyebrow VARCHAR(200) NOT NULL DEFAULT 'Restaurante italiano em Sao Paulo', hero_title VARCHAR(200) NOT NULL DEFAULT 'Moschettieri', hero_subtitle VARCHAR(300) NOT NULL DEFAULT 'pizza, sala e experiencia.', hero_description TEXT NOT NULL DEFAULT 'Uma pagina institucional para o salao, reservas e apresentacao premium do restaurante, separada da loja delivery e integrada ao mesmo ecossistema.', primary_cta_label VARCHAR(120) NOT NULL DEFAULT 'Reservar mesa', secondary_cta_label VARCHAR(120) NOT NULL DEFAULT 'Ver cardapio', hero_background_image TEXT NOT NULL DEFAULT '/salao/hero-ambience.jpg', hero_plate_image TEXT NOT NULL DEFAULT '/salao/hero-plate.png', experience_eyebrow VARCHAR(120) NOT NULL DEFAULT 'A casa', experience_title VARCHAR(300) NOT NULL DEFAULT 'Uma experiencia pensada para o salao.', experience_text TEXT NOT NULL DEFAULT 'O canal do salao nasce separado da loja delivery: outro visual, outra navegacao e outro objetivo comercial, mantendo o mesmo ERP, CRM, BI e base operacional.', experience_cards_json TEXT NOT NULL DEFAULT '[]', menu_eyebrow VARCHAR(120) NOT NULL DEFAULT 'Cardapio do salao', menu_title VARCHAR(300) NOT NULL DEFAULT 'Destaques da mesa.', menu_items_json TEXT NOT NULL DEFAULT '[]', reservation_eyebrow VARCHAR(120) NOT NULL DEFAULT 'Reservas', reservation_title VARCHAR(300) NOT NULL DEFAULT 'Reserve sua mesa.', reservation_text TEXT NOT NULL DEFAULT 'Solicite sua reserva online. A equipe confirma disponibilidade e horario pelo canal de contato informado.', reservation_background_image TEXT NOT NULL DEFAULT '/salao/reservation.jpg', address VARCHAR(300) NOT NULL DEFAULT 'Santana, Sao Paulo - SP', hours VARCHAR(300) NOT NULL DEFAULT 'Funcionamento configuravel pelo modulo Pagina Salao.', phone VARCHAR(120) NOT NULL DEFAULT 'Contato e WhatsApp integrados ao ecossistema.', whatsapp_url TEXT NOT NULL DEFAULT '', seo_title VARCHAR(200) NOT NULL DEFAULT 'Moschettieri | Restaurante', seo_description TEXT NOT NULL DEFAULT 'Restaurante Moschettieri: experiencia premium de salao, cardapio institucional e reservas online.', site_text_overrides_json TEXT NOT NULL DEFAULT '{}', site_image_overrides_json TEXT NOT NULL DEFAULT '{}', blog_posts_json TEXT NOT NULL DEFAULT '[]', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE salao_page_settings ADD COLUMN IF NOT EXISTS site_text_overrides_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE salao_page_settings ADD COLUMN IF NOT EXISTS site_image_overrides_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE salao_page_settings ADD COLUMN IF NOT EXISTS blog_posts_json TEXT NOT NULL DEFAULT '[]'",
        "INSERT INTO salao_page_settings (id, enabled, hero_eyebrow, hero_title, hero_subtitle, hero_description, primary_cta_label, secondary_cta_label, hero_background_image, hero_plate_image, experience_eyebrow, experience_title, experience_text, experience_cards_json, menu_eyebrow, menu_title, menu_items_json, reservation_eyebrow, reservation_title, reservation_text, reservation_background_image, address, hours, phone, whatsapp_url, seo_title, seo_description, site_text_overrides_json, site_image_overrides_json, blog_posts_json, created_at, updated_at) VALUES ('default', TRUE, 'Restaurante italiano em Sao Paulo', 'Moschettieri', 'pizza, sala e experiencia.', 'Uma pagina institucional para o salao, reservas e apresentacao premium do restaurante, separada da loja delivery e integrada ao mesmo ecossistema.', 'Reservar mesa', 'Ver cardapio', '/salao/hero-ambience.jpg', '/salao/hero-plate.png', 'A casa', 'Uma experiencia pensada para o salao.', 'O canal do salao nasce separado da loja delivery: outro visual, outra navegacao e outro objetivo comercial, mantendo o mesmo ERP, CRM, BI e base operacional.', '[]', 'Cardapio do salao', 'Destaques da mesa.', '[]', 'Reservas', 'Reserve sua mesa.', 'Solicite sua reserva online. A equipe confirma disponibilidade e horario pelo canal de contato informado.', '/salao/reservation.jpg', 'Santana, Sao Paulo - SP', 'Funcionamento configuravel pelo modulo Pagina Salao.', 'Contato e WhatsApp integrados ao ecossistema.', '', 'Moschettieri | Restaurante', 'Restaurante Moschettieri: experiencia premium de salao, cardapio institucional e reservas online.', '{}', '{}', '[]', NOW(), NOW()) ON CONFLICT DO NOTHING",
        # ── Home catalog config ───────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS home_catalog_config (id VARCHAR PRIMARY KEY DEFAULT 'default', mode VARCHAR(20) NOT NULL DEFAULT 'all', selected_categories TEXT DEFAULT '[]', selected_product_ids TEXT DEFAULT '[]', show_promotions BOOLEAN DEFAULT TRUE, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO home_catalog_config (id) VALUES ('default') ON CONFLICT DO NOTHING",
        # ── Loyalty Engine Pro — new tables ──────────────────────────────
        "CREATE TABLE IF NOT EXISTS loyalty_benefits (id VARCHAR PRIMARY KEY, level_id VARCHAR NOT NULL REFERENCES loyalty_levels(id) ON DELETE CASCADE, benefit_type VARCHAR(30) NOT NULL, label VARCHAR(200) NOT NULL, description TEXT, value FLOAT DEFAULT 0.0, min_order_value FLOAT DEFAULT 0.0, expires_in_days INTEGER, usage_limit INTEGER DEFAULT 1, stackable BOOLEAN DEFAULT FALSE, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS loyalty_benefit_usage (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, benefit_id VARCHAR NOT NULL REFERENCES loyalty_benefits(id) ON DELETE CASCADE, order_id VARCHAR REFERENCES orders(id) ON DELETE SET NULL, used_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS loyalty_cycles (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, start_date TIMESTAMPTZ NOT NULL, end_date TIMESTAMPTZ NOT NULL, points_earned INTEGER DEFAULT 0, points_used INTEGER DEFAULT 0, points_expired INTEGER DEFAULT 0, points_rolled_over INTEGER DEFAULT 0, level_reached VARCHAR REFERENCES loyalty_levels(id) ON DELETE SET NULL, status VARCHAR(20) DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW(), closed_at TIMESTAMPTZ)",
        "CREATE TABLE IF NOT EXISTS referrals (id VARCHAR PRIMARY KEY, referrer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, referred_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, referral_code VARCHAR(20) UNIQUE NOT NULL, status VARCHAR(20) DEFAULT 'pending', reward_points INTEGER DEFAULT 10, created_at TIMESTAMPTZ DEFAULT NOW(), completed_at TIMESTAMPTZ)",
        "CREATE TABLE IF NOT EXISTS loyalty_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', enabled BOOLEAN NOT NULL DEFAULT TRUE, points_per_real FLOAT NOT NULL DEFAULT 1.0, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO loyalty_settings (id, enabled, points_per_real) VALUES ('default', TRUE, 1.0) ON CONFLICT DO NOTHING",
        # ── Loyalty Engine Pro — extend customer_loyalty ─────────────────
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS cycle_start_date TIMESTAMPTZ",
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS cycle_end_date TIMESTAMPTZ",
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS rollover_points INTEGER DEFAULT 0",
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS lifetime_points INTEGER DEFAULT 0",
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ",
        "ALTER TABLE customer_loyalty ADD COLUMN IF NOT EXISTS benefit_expiration_date TIMESTAMPTZ",
        # ── Loyalty transactions — new types ─────────────────────────────
        "ALTER TABLE loyalty_transactions ADD COLUMN IF NOT EXISTS description VARCHAR(300)",
        # Payment Brick / Mercado Pago
        "ALTER TYPE orderstatus ADD VALUE IF NOT EXISTS 'aguardando_pagamento'",
        "ALTER TYPE orderstatus ADD VALUE IF NOT EXISTS 'pago'",
        "ALTER TYPE orderstatus ADD VALUE IF NOT EXISTS 'pagamento_recusado'",
        "ALTER TYPE orderstatus ADD VALUE IF NOT EXISTS 'pagamento_expirado'",
        "ALTER TYPE orderstatus ADD VALUE IF NOT EXISTS 'ready_for_pickup'",
        "ALTER TYPE paymentstatus ADD VALUE IF NOT EXISTS 'approved'",
        "ALTER TYPE paymentstatus ADD VALUE IF NOT EXISTS 'rejected'",
        "ALTER TYPE paymentstatus ADD VALUE IF NOT EXISTS 'cancelled'",
        "ALTER TYPE paymentstatus ADD VALUE IF NOT EXISTS 'expired'",
        "ALTER TYPE paymentmethod ADD VALUE IF NOT EXISTS 'debit_card'",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS external_reference VARCHAR(120)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_orders_external_reference ON orders (external_reference) WHERE external_reference IS NOT NULL",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider VARCHAR(50) DEFAULT 'mock'",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS mercado_pago_payment_id VARCHAR(100)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payments_mercado_pago_payment_id ON payments (mercado_pago_payment_id) WHERE mercado_pago_payment_id IS NOT NULL",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS external_reference VARCHAR(120)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS raw_response TEXT",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS pay_on_delivery BOOLEAN DEFAULT FALSE",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS delivery_payment_method VARCHAR(20)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS cash_needs_change BOOLEAN",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS cash_change_for DOUBLE PRECISION",
        "CREATE TABLE IF NOT EXISTS payment_events (id VARCHAR PRIMARY KEY, provider VARCHAR(50) NOT NULL DEFAULT 'mercado_pago', event_type VARCHAR(100), mercado_pago_payment_id VARCHAR(100), external_reference VARCHAR(120), raw_payload TEXT NOT NULL, processed_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_payment_id VARCHAR(160)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_customer_id VARCHAR(160)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_status VARCHAR(80)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency VARCHAR(3) DEFAULT 'BRL'",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS installments INTEGER",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS card_brand VARCHAR(40)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS card_brand_logo VARCHAR(80)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS pix_payload TEXT",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS pix_qr_code TEXT",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS pix_expires_at TIMESTAMPTZ",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_error_code VARCHAR(120)",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_error_message TEXT",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
        "ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ",
        "UPDATE payments SET provider_payment_id = mercado_pago_payment_id WHERE provider_payment_id IS NULL AND mercado_pago_payment_id IS NOT NULL",
        "UPDATE payments SET currency = 'BRL' WHERE currency IS NULL",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payments_provider_payment_id ON payments(provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS ix_payments_provider_customer_id ON payments(provider, provider_customer_id) WHERE provider_customer_id IS NOT NULL",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS provider_event_id VARCHAR(200)",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS provider_payment_id VARCHAR(160)",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS payload_hash VARCHAR(64)",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS processing_status VARCHAR(30) DEFAULT 'received'",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS error_message TEXT",
        "ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ",
        "UPDATE payment_events SET provider_payment_id = mercado_pago_payment_id WHERE provider_payment_id IS NULL AND mercado_pago_payment_id IS NOT NULL",
        "UPDATE payment_events SET processing_status = 'processed' WHERE processing_status IS NULL AND processed_at IS NOT NULL",
        "UPDATE payment_events SET processing_status = 'received' WHERE processing_status IS NULL",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payment_events_provider_event_id ON payment_events(provider, provider_event_id) WHERE provider_event_id IS NOT NULL",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_payment_events_provider_payload_hash ON payment_events(provider, payload_hash) WHERE provider_event_id IS NULL AND payload_hash IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS ix_payment_events_provider_payment_id ON payment_events(provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL",
        "CREATE TABLE IF NOT EXISTS payment_provider_customers (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, provider VARCHAR(50) NOT NULL, provider_customer_id VARCHAR(160) NOT NULL, external_reference VARCHAR(160), raw_response_sanitized TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_payment_provider_customer UNIQUE (customer_id, provider), CONSTRAINT uq_payment_provider_customer_external_id UNIQUE (provider, provider_customer_id))",
        "CREATE INDEX IF NOT EXISTS ix_payment_provider_customers_provider ON payment_provider_customers(provider)",
        "CREATE INDEX IF NOT EXISTS ix_payment_provider_customers_external_reference ON payment_provider_customers(provider, external_reference) WHERE external_reference IS NOT NULL",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS pix_provider VARCHAR(50) NOT NULL DEFAULT 'mercado_pago'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS credit_card_provider VARCHAR(50) NOT NULL DEFAULT 'mercado_pago'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_enabled BOOLEAN DEFAULT TRUE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_environment VARCHAR(20) NOT NULL DEFAULT 'sandbox'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_pix_enabled BOOLEAN DEFAULT TRUE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_credit_card_enabled BOOLEAN DEFAULT TRUE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_max_installments INTEGER DEFAULT 6",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_last_health_check_at TIMESTAMPTZ",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_last_health_check_status VARCHAR(30) NOT NULL DEFAULT 'not_tested'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS mp_last_health_check_message TEXT",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_enabled BOOLEAN DEFAULT FALSE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_environment VARCHAR(20) NOT NULL DEFAULT 'sandbox'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_api_key VARCHAR(500)",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_webhook_token VARCHAR(300)",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_pix_enabled BOOLEAN DEFAULT FALSE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_credit_card_enabled BOOLEAN DEFAULT FALSE",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_max_installments INTEGER DEFAULT 1",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_tokenization_status VARCHAR(30) NOT NULL DEFAULT 'not_validated'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_last_health_check_at TIMESTAMPTZ",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_last_health_check_status VARCHAR(30) NOT NULL DEFAULT 'not_tested'",
        "ALTER TABLE payment_gateway_config ADD COLUMN IF NOT EXISTS asaas_last_health_check_message TEXT",
        # Paid traffic core tables (also needed by public store tracking)
        """CREATE TABLE IF NOT EXISTS traffic_campaigns (
            id VARCHAR PRIMARY KEY,
            name VARCHAR(200) NOT NULL,
            platform VARCHAR(30) NOT NULL DEFAULT 'manual',
            status VARCHAR(30) NOT NULL DEFAULT 'draft',
            daily_budget FLOAT,
            total_budget FLOAT,
            start_date DATE,
            end_date DATE,
            product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL,
            coupon_id VARCHAR REFERENCES coupons(id) ON DELETE SET NULL,
            destination_url TEXT,
            notes TEXT,
            active_weekdays VARCHAR(20),
            pixel_id VARCHAR,
            pixel_events VARCHAR(500),
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_traffic_campaigns_platform_status ON traffic_campaigns(platform, status)",
        "CREATE INDEX IF NOT EXISTS ix_traffic_campaigns_product_id ON traffic_campaigns(product_id)",
        """CREATE TABLE IF NOT EXISTS campaign_links (
            id VARCHAR PRIMARY KEY,
            campaign_id VARCHAR NOT NULL REFERENCES traffic_campaigns(id) ON DELETE CASCADE,
            name VARCHAR(200),
            destination_url TEXT NOT NULL,
            final_url TEXT NOT NULL,
            utm_source VARCHAR(100),
            utm_medium VARCHAR(100),
            utm_campaign VARCHAR(200),
            utm_content VARCHAR(200),
            utm_term VARCHAR(200),
            active BOOLEAN DEFAULT TRUE,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_campaign_links_campaign_id ON campaign_links(campaign_id)",
        "CREATE INDEX IF NOT EXISTS ix_campaign_links_utm_campaign ON campaign_links(utm_campaign)",
        """CREATE TABLE IF NOT EXISTS tracking_sessions (
            id VARCHAR PRIMARY KEY,
            campaign_id VARCHAR REFERENCES traffic_campaigns(id) ON DELETE SET NULL,
            utm_source VARCHAR(100),
            utm_medium VARCHAR(100),
            utm_campaign VARCHAR(200),
            utm_content VARCHAR(200),
            utm_term VARCHAR(200),
            landing_page TEXT,
            referrer TEXT,
            first_seen_at TIMESTAMPTZ DEFAULT NOW(),
            last_seen_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_tracking_sessions_campaign_id ON tracking_sessions(campaign_id)",
        "CREATE INDEX IF NOT EXISTS ix_tracking_sessions_utm_campaign ON tracking_sessions(utm_campaign)",
        """CREATE TABLE IF NOT EXISTS tracking_events (
            id VARCHAR PRIMARY KEY,
            session_id VARCHAR REFERENCES tracking_sessions(id) ON DELETE SET NULL,
            campaign_id VARCHAR REFERENCES traffic_campaigns(id) ON DELETE SET NULL,
            event_type VARCHAR(60) NOT NULL,
            value FLOAT,
            path TEXT,
            utm_source VARCHAR(100),
            utm_medium VARCHAR(100),
            utm_campaign VARCHAR(200),
            utm_content VARCHAR(200),
            utm_term VARCHAR(200),
            raw_payload TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_tracking_events_session_id ON tracking_events(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_tracking_events_campaign_id ON tracking_events(campaign_id)",
        "CREATE INDEX IF NOT EXISTS ix_tracking_events_type_created ON tracking_events(event_type, created_at)",
        "CREATE TABLE IF NOT EXISTS campaign_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', attribution_window_days INTEGER DEFAULT 7, attribution_model VARCHAR(30) DEFAULT 'last_click', default_margin FLOAT DEFAULT 0.3, target_roas FLOAT DEFAULT 2.0, tracking_enabled BOOLEAN DEFAULT TRUE, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO campaign_settings (id) VALUES ('default') ON CONFLICT DO NOTHING",
        # Paid traffic attribution
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS campaign_id VARCHAR REFERENCES traffic_campaigns(id) ON DELETE SET NULL",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_source VARCHAR(100)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_medium VARCHAR(100)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_campaign VARCHAR(200)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_content VARCHAR(200)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_term VARCHAR(200)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS session_id VARCHAR(120)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS landing_page TEXT",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS referrer TEXT",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_scheduled BOOLEAN DEFAULT FALSE",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ",
        "CREATE INDEX IF NOT EXISTS ix_orders_campaign_id ON orders(campaign_id)",
        "CREATE INDEX IF NOT EXISTS ix_orders_session_id ON orders(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_orders_utm_campaign ON orders(utm_campaign)",
        "INSERT INTO campaign_settings (id) VALUES ('default') ON CONFLICT DO NOTHING",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_id VARCHAR(200)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash TEXT",
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS active_days VARCHAR(20)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_customers_google_id ON customers(google_id) WHERE google_id IS NOT NULL",
        # ── LGPD consent fields on customers ─────────────────────────────
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS lgpd_consent BOOLEAN DEFAULT FALSE",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS lgpd_consent_at TIMESTAMPTZ",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS lgpd_policy_version VARCHAR(20)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS marketing_email_consent BOOLEAN DEFAULT FALSE",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS marketing_whatsapp_consent BOOLEAN DEFAULT FALSE",
        # Customer identity/channel foundation for AGENTE WHATSAPP.
        "CREATE TABLE IF NOT EXISTS customer_auth (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, auth_provider VARCHAR(40) NOT NULL DEFAULT 'password', identifier VARCHAR(255), password_hash TEXT, provider_subject VARCHAR(255), status VARCHAR(30) NOT NULL DEFAULT 'active', last_login_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_customer_auth_customer_provider UNIQUE (customer_id, auth_provider), CONSTRAINT uq_customer_auth_provider_identifier UNIQUE (auth_provider, identifier))",
        "CREATE INDEX IF NOT EXISTS ix_customer_auth_customer_id ON customer_auth(customer_id)",
        "CREATE TABLE IF NOT EXISTS customer_channels (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, channel VARCHAR(40) NOT NULL, identifier VARCHAR(255) NOT NULL, normalized_identifier VARCHAR(255) NOT NULL, is_primary BOOLEAN NOT NULL DEFAULT FALSE, verified_at TIMESTAMPTZ, marketing_consent BOOLEAN NOT NULL DEFAULT FALSE, source VARCHAR(100), metadata_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_customer_channel_identifier UNIQUE (channel, normalized_identifier))",
        "CREATE INDEX IF NOT EXISTS ix_customer_channels_customer_id ON customer_channels(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_customer_channels_channel ON customer_channels(channel)",
        "CREATE TABLE IF NOT EXISTS customer_preferences (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE, preferred_channel VARCHAR(40), preferred_contact_time VARCHAR(40), language VARCHAR(10) NOT NULL DEFAULT 'pt_BR', accepts_ai_service BOOLEAN NOT NULL DEFAULT TRUE, accepts_order_status BOOLEAN NOT NULL DEFAULT TRUE, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO customer_channels (id, customer_id, channel, identifier, normalized_identifier, is_primary, marketing_consent, source, metadata_json, created_at, updated_at) SELECT 'cchan-email-' || substr(md5(c.id || '-email'), 1, 20), c.id, 'email', c.email, lower(c.email), CASE WHEN c.phone IS NULL OR c.phone = '' THEN TRUE ELSE FALSE END, COALESCE(c.marketing_email_consent, FALSE), COALESCE(c.source, 'legacy'), '{}', NOW(), NOW() FROM customers c WHERE c.email IS NOT NULL AND c.email <> '' ON CONFLICT DO NOTHING",
        "INSERT INTO customer_channels (id, customer_id, channel, identifier, normalized_identifier, is_primary, marketing_consent, source, metadata_json, created_at, updated_at) SELECT 'cchan-phone-' || substr(md5(c.id || '-phone'), 1, 20), c.id, 'phone', c.phone, regexp_replace(c.phone, '[^0-9]', '', 'g'), TRUE, COALESCE(c.marketing_whatsapp_consent, FALSE), COALESCE(c.source, 'legacy'), '{}', NOW(), NOW() FROM customers c WHERE c.phone IS NOT NULL AND c.phone <> '' AND regexp_replace(c.phone, '[^0-9]', '', 'g') <> '' ON CONFLICT DO NOTHING",
        "INSERT INTO customer_channels (id, customer_id, channel, identifier, normalized_identifier, is_primary, marketing_consent, source, metadata_json, created_at, updated_at) SELECT 'cchan-wpp-' || substr(md5(c.id || '-whatsapp'), 1, 22), c.id, 'whatsapp', c.phone, regexp_replace(c.phone, '[^0-9]', '', 'g'), TRUE, COALESCE(c.marketing_whatsapp_consent, FALSE), COALESCE(c.source, 'legacy'), '{}', NOW(), NOW() FROM customers c WHERE c.phone IS NOT NULL AND c.phone <> '' AND regexp_replace(c.phone, '[^0-9]', '', 'g') <> '' ON CONFLICT DO NOTHING",
        "INSERT INTO customer_auth (id, customer_id, auth_provider, identifier, password_hash, status) SELECT 'cauth-pass-' || substr(md5(c.id || '-password'), 1, 20), c.id, 'password', lower(c.email), c.password_hash, CASE WHEN c.password_hash IS NULL THEN 'inactive' ELSE 'active' END FROM customers c WHERE c.email IS NOT NULL AND c.email <> '' ON CONFLICT DO NOTHING",
        "INSERT INTO customer_preferences (id, customer_id, preferred_channel, language, accepts_ai_service, accepts_order_status, metadata_json, created_at, updated_at) SELECT 'cpref-' || substr(md5(c.id || '-preferences'), 1, 26), c.id, CASE WHEN c.phone IS NOT NULL AND c.phone <> '' THEN 'whatsapp' ELSE 'email' END, 'pt_BR', TRUE, TRUE, '{}', NOW(), NOW() FROM customers c ON CONFLICT DO NOTHING",
        # Core AGENTE WHATSAPP tables.
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_sessions (id VARCHAR PRIMARY KEY, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, phone VARCHAR(30) NOT NULL, provider VARCHAR(40) NOT NULL DEFAULT 'official', provider_contact_id VARCHAR(255), status VARCHAR(30) NOT NULL DEFAULT 'open', origin VARCHAR(40) NOT NULL DEFAULT 'manual', current_intent VARCHAR(120), last_message_at TIMESTAMPTZ, assigned_admin_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL, ai_enabled BOOLEAN NOT NULL DEFAULT TRUE, automation_blocked BOOLEAN NOT NULL DEFAULT FALSE, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS provider VARCHAR(40) NOT NULL DEFAULT 'official'",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS provider_contact_id VARCHAR(255)",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS origin VARCHAR(40) NOT NULL DEFAULT 'manual'",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS current_intent VARCHAR(120)",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS assigned_admin_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS ai_enabled BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS automation_blocked BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS metadata_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_sessions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_sessions_phone ON agente_whatsapp_sessions(phone)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_sessions_status ON agente_whatsapp_sessions(status)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_ai_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', enabled BOOLEAN NOT NULL DEFAULT TRUE, provider VARCHAR(40) NOT NULL DEFAULT 'internal', model VARCHAR(120) NOT NULL DEFAULT 'internal-rules-v1', temperature FLOAT NOT NULL DEFAULT 0.4, max_tokens INTEGER NOT NULL DEFAULT 800, prompt_base TEXT NOT NULL DEFAULT '', business_rules TEXT NOT NULL DEFAULT '', tone_of_voice TEXT NOT NULL DEFAULT '', objective TEXT NOT NULL DEFAULT '', transfer_instructions TEXT NOT NULL DEFAULT '', forbidden_topics TEXT NOT NULL DEFAULT '', allowed_tools_json TEXT NOT NULL DEFAULT '{}', openai_api_key TEXT, anthropic_api_key TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS provider VARCHAR(40) NOT NULL DEFAULT 'internal'",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS model VARCHAR(120) NOT NULL DEFAULT 'internal-rules-v1'",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS temperature FLOAT NOT NULL DEFAULT 0.4",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS max_tokens INTEGER NOT NULL DEFAULT 800",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS prompt_base TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS business_rules TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS tone_of_voice TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS objective TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS transfer_instructions TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS forbidden_topics TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS allowed_tools_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS openai_api_key TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS anthropic_api_key TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_ai_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "INSERT INTO agente_whatsapp_ai_settings (id, enabled, provider, model, temperature, max_tokens, prompt_base, business_rules, tone_of_voice, objective, transfer_instructions, forbidden_topics, allowed_tools_json, updated_at) VALUES ('default', TRUE, 'internal', 'internal-rules-v1', 0.4, 800, 'Voce e o AGENTE WHATSAPP oficial da loja. Atenda com objetividade, venda com naturalidade e use somente dados vindos das ferramentas reais.', 'Nunca invente preco, promocao, status de pedido, frete, cupom ou forma de pagamento. Para criar pedido ou pagamento real, exija confirmacao explicita do cliente.', 'Humano, cordial, direto e comercial, sem textos longos.', 'Vender, atender, recuperar vendas e acompanhar pedidos pelo WhatsApp.', 'Transferir para humano quando houver reclamacao grave, pagamento divergente ou pedido fora das regras.', 'Nao prometer prazo, desconto, brinde ou disponibilidade sem ferramenta real.', '{\"mode\":\"all_registered_tools\"}', NOW()) ON CONFLICT DO NOTHING",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_messages (id VARCHAR PRIMARY KEY, session_id VARCHAR NOT NULL REFERENCES agente_whatsapp_sessions(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, direction VARCHAR(20) NOT NULL, sender_type VARCHAR(20) NOT NULL, message_type VARCHAR(30) NOT NULL DEFAULT 'text', body TEXT, media_url TEXT, provider_message_id VARCHAR(255), provider_status VARCHAR(40), error TEXT, raw_payload_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW(), delivered_at TIMESTAMPTZ, read_at TIMESTAMPTZ)",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS media_url TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(255)",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS provider_status VARCHAR(40)",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS error TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS raw_payload_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_messages_session_id ON agente_whatsapp_messages(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_messages_provider_message_id ON agente_whatsapp_messages(provider_message_id)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_agente_whatsapp_messages_provider_message_id ON agente_whatsapp_messages(provider_message_id) WHERE provider_message_id IS NOT NULL",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_outbox (id VARCHAR PRIMARY KEY, message_id VARCHAR NOT NULL UNIQUE REFERENCES agente_whatsapp_messages(id) ON DELETE CASCADE, session_id VARCHAR NOT NULL REFERENCES agente_whatsapp_sessions(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, phone VARCHAR(30) NOT NULL, provider VARCHAR(40) NOT NULL DEFAULT 'official', status VARCHAR(30) NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3, idempotency_key VARCHAR(180) NOT NULL UNIQUE, payload_json TEXT NOT NULL DEFAULT '{}', provider_message_id VARCHAR(255), error TEXT, next_attempt_at TIMESTAMPTZ, locked_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS provider VARCHAR(40) NOT NULL DEFAULT 'official'",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(180)",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS payload_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(255)",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS error TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_outbox ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_session_id ON agente_whatsapp_outbox(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_customer_id ON agente_whatsapp_outbox(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_phone ON agente_whatsapp_outbox(phone)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_status_next_attempt ON agente_whatsapp_outbox(status, next_attempt_at)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_provider_message_id ON agente_whatsapp_outbox(provider_message_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_outbox_created_at ON agente_whatsapp_outbox(created_at DESC)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_provider_states (id VARCHAR PRIMARY KEY, provider VARCHAR(40) NOT NULL UNIQUE, status VARCHAR(30) NOT NULL DEFAULT 'active', consecutive_failures INTEGER NOT NULL DEFAULT 0, failure_threshold INTEGER NOT NULL DEFAULT 5, last_failure_at TIMESTAMPTZ, last_success_at TIMESTAMPTZ, paused_at TIMESTAMPTZ, paused_until TIMESTAMPTZ, paused_reason TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'active'",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS failure_threshold INTEGER NOT NULL DEFAULT 5",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS last_failure_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS last_success_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS paused_until TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS paused_reason TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_provider_states ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_provider_states_provider ON agente_whatsapp_provider_states(provider)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_provider_states_status ON agente_whatsapp_provider_states(status)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_provider_states_paused_until ON agente_whatsapp_provider_states(paused_until)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_internal_alerts (id VARCHAR PRIMARY KEY, alert_type VARCHAR(80) NOT NULL, level VARCHAR(30) NOT NULL DEFAULT 'warning', status VARCHAR(30) NOT NULL DEFAULT 'active', title VARCHAR(200) NOT NULL, message TEXT NOT NULL, dedupe_key VARCHAR(220) NOT NULL UNIQUE, payload_json TEXT NOT NULL DEFAULT '{}', first_seen_at TIMESTAMPTZ DEFAULT NOW(), last_seen_at TIMESTAMPTZ DEFAULT NOW(), acknowledged_at TIMESTAMPTZ, resolved_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS level VARCHAR(30) NOT NULL DEFAULT 'warning'",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'active'",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS title VARCHAR(200) NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS message TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(220)",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS payload_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ DEFAULT NOW()",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW()",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_internal_alerts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_internal_alerts_alert_type ON agente_whatsapp_internal_alerts(alert_type)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_internal_alerts_level ON agente_whatsapp_internal_alerts(level)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_internal_alerts_status ON agente_whatsapp_internal_alerts(status)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_internal_alerts_last_seen_at ON agente_whatsapp_internal_alerts(last_seen_at DESC)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_events (id VARCHAR PRIMARY KEY, session_id VARCHAR REFERENCES agente_whatsapp_sessions(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, order_id VARCHAR REFERENCES orders(id) ON DELETE SET NULL, event_type VARCHAR(100) NOT NULL, source VARCHAR(80) NOT NULL DEFAULT 'agente_whatsapp', payload_json TEXT NOT NULL DEFAULT '{}', processed_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_events_session_id ON agente_whatsapp_events(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_events_event_type ON agente_whatsapp_events(event_type)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_context (id VARCHAR PRIMARY KEY, session_id VARCHAR NOT NULL UNIQUE REFERENCES agente_whatsapp_sessions(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, short_context_json TEXT NOT NULL DEFAULT '{}', long_context_json TEXT NOT NULL DEFAULT '{}', preferences_json TEXT NOT NULL DEFAULT '{}', behavior_json TEXT NOT NULL DEFAULT '{}', last_intent VARCHAR(120), sentiment VARCHAR(40), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_metrics (id VARCHAR PRIMARY KEY, date DATE NOT NULL, sessions_opened INTEGER NOT NULL DEFAULT 0, messages_inbound INTEGER NOT NULL DEFAULT 0, messages_outbound INTEGER NOT NULL DEFAULT 0, ai_responses INTEGER NOT NULL DEFAULT 0, human_takeovers INTEGER NOT NULL DEFAULT 0, orders_created INTEGER NOT NULL DEFAULT 0, revenue FLOAT NOT NULL DEFAULT 0, avg_response_time_seconds FLOAT NOT NULL DEFAULT 0, abandoned_sessions INTEGER NOT NULL DEFAULT 0, recovered_carts INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_metrics_date ON agente_whatsapp_metrics(date)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_campaigns (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, status VARCHAR(40) NOT NULL DEFAULT 'draft', campaign_type VARCHAR(60) NOT NULL DEFAULT 'manual', audience_json TEXT NOT NULL DEFAULT '{}', template_id VARCHAR, scheduled_at TIMESTAMPTZ, sent_count INTEGER NOT NULL DEFAULT 0, delivered_count INTEGER NOT NULL DEFAULT 0, read_count INTEGER NOT NULL DEFAULT 0, replied_count INTEGER NOT NULL DEFAULT 0, conversion_count INTEGER NOT NULL DEFAULT 0, revenue FLOAT NOT NULL DEFAULT 0, created_by VARCHAR(200), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_campaigns_status ON agente_whatsapp_campaigns(status)",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_stories (id VARCHAR PRIMARY KEY, campaign_id VARCHAR REFERENCES agente_whatsapp_campaigns(id) ON DELETE SET NULL, title VARCHAR(300) NOT NULL, media_type VARCHAR(20) NOT NULL, media_url TEXT NOT NULL, caption TEXT, cta_text VARCHAR(120), cta_url TEXT, status VARCHAR(40) NOT NULL DEFAULT 'draft', scheduled_at TIMESTAMPTZ, published_at TIMESTAMPTZ, provider_story_id VARCHAR(255), metrics_json TEXT NOT NULL DEFAULT '{}', created_by VARCHAR(200), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_stories_status ON agente_whatsapp_stories(status)",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS campaign_id VARCHAR REFERENCES agente_whatsapp_campaigns(id) ON DELETE SET NULL",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS cta_text VARCHAR(120)",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS cta_url TEXT",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS provider_story_id VARCHAR(255)",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS metrics_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS created_by VARCHAR(200)",
        "ALTER TABLE IF EXISTS agente_whatsapp_stories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()",
        "CREATE TABLE IF NOT EXISTS agente_whatsapp_tool_calls (id VARCHAR PRIMARY KEY, session_id VARCHAR REFERENCES agente_whatsapp_sessions(id) ON DELETE SET NULL, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, tool_name VARCHAR(120) NOT NULL, status VARCHAR(30) NOT NULL DEFAULT 'success', arguments_json TEXT NOT NULL DEFAULT '{}', result_json TEXT NOT NULL DEFAULT '{}', error TEXT, latency_ms INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_tool_calls_session_id ON agente_whatsapp_tool_calls(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_tool_calls_customer_id ON agente_whatsapp_tool_calls(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_tool_calls_tool_name ON agente_whatsapp_tool_calls(tool_name)",
        "CREATE INDEX IF NOT EXISTS ix_agente_whatsapp_tool_calls_created_at ON agente_whatsapp_tool_calls(created_at DESC)",
        # ── Address label ─────────────────────────────────────────────────
        "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS label VARCHAR(100)",
        # ── LGPD policies table ───────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS lgpd_policies (id VARCHAR PRIMARY KEY, version VARCHAR(20) NOT NULL, title VARCHAR(300) NOT NULL DEFAULT 'Política de Privacidade e Proteção de Dados', intro_text TEXT, data_controller_text TEXT, data_collected_text TEXT, data_usage_text TEXT, data_retention_text TEXT, rights_text TEXT, contact_text TEXT, marketing_email_label VARCHAR(500) DEFAULT 'Desejo receber promoções e novidades por e-mail', marketing_whatsapp_label VARCHAR(500) DEFAULT 'Desejo receber promoções e novidades pelo WhatsApp', is_active BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        # ── Fix home_catalog_config show_promotions NULL rows ─────────────
        "UPDATE home_catalog_config SET show_promotions = TRUE WHERE show_promotions IS NULL",
        # ── Exit popup config ─────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS exit_popup_config (id VARCHAR PRIMARY KEY DEFAULT 'default', enabled BOOLEAN DEFAULT FALSE, title VARCHAR(200) DEFAULT 'Espera! Temos uma oferta para você 🍕', subtitle TEXT DEFAULT 'Use o cupom abaixo e ganhe desconto no seu pedido!', coupon_code VARCHAR(50), button_text VARCHAR(100) DEFAULT 'Usar cupom agora', image_url TEXT, show_once_per_session BOOLEAN DEFAULT TRUE, trigger_delay_seconds INTEGER DEFAULT 10, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO exit_popup_config (id) VALUES ('default') ON CONFLICT DO NOTHING",
        "ALTER TABLE IF EXISTS exit_popup_config ADD COLUMN IF NOT EXISTS trigger_delay_seconds INTEGER DEFAULT 10",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO MARKETING & CRM — Fase 1
        # ══════════════════════════════════════════════════════════════════════

        # ── Customer enhancements ─────────────────────────────────────────────
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS birth_date DATE",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags TEXT DEFAULT '[]'",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS crm_status VARCHAR(50) DEFAULT 'lead'",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS source VARCHAR(100)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS notes TEXT",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS first_order_at TIMESTAMPTZ",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_order_at TIMESTAMPTZ",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS total_orders INTEGER DEFAULT 0",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS total_spent FLOAT DEFAULT 0.0",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS avg_ticket FLOAT DEFAULT 0.0",

        # ── Customer groups ───────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS customer_groups (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, description TEXT, group_type VARCHAR(20) NOT NULL DEFAULT 'manual', color VARCHAR(20) DEFAULT '#f97316', icon VARCHAR(50), active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS customer_group_rules (id VARCHAR PRIMARY KEY, group_id VARCHAR NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE, field VARCHAR(100) NOT NULL, operator VARCHAR(30) NOT NULL, value TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS customer_group_members (id VARCHAR PRIMARY KEY, group_id VARCHAR NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, added_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_group_member UNIQUE(group_id, customer_id))",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS segment_type VARCHAR(40)",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS refresh_mode VARCHAR(30) NOT NULL DEFAULT 'manual'",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS last_computed_at TIMESTAMPTZ",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS member_count INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS definition_version INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE customer_segments ADD COLUMN IF NOT EXISTS metric_snapshot_json TEXT NOT NULL DEFAULT '{}'",
        "CREATE INDEX IF NOT EXISTS ix_customer_segments_type_status ON customer_segments(segment_type, status)",
        "CREATE TABLE IF NOT EXISTS business_insights (id VARCHAR PRIMARY KEY, dedupe_key VARCHAR(300) NOT NULL UNIQUE, insight_type VARCHAR(40) NOT NULL, title VARCHAR(300) NOT NULL, description TEXT NOT NULL, impact_level VARCHAR(20) NOT NULL DEFAULT 'medium', recommendation TEXT NOT NULL, actionable BOOLEAN NOT NULL DEFAULT TRUE, status VARCHAR(20) NOT NULL DEFAULT 'active', period VARCHAR(30) NOT NULL DEFAULT '30d', date_from DATE, date_to DATE, source VARCHAR(40) NOT NULL DEFAULT 'rules', metadata_json TEXT NOT NULL DEFAULT '{}', created_by VARCHAR(200), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), resolved_at TIMESTAMPTZ)",
        "CREATE INDEX IF NOT EXISTS ix_business_insights_period ON business_insights(period, date_from, date_to)",
        "CREATE INDEX IF NOT EXISTS ix_business_insights_status_created ON business_insights(status, created_at DESC)",
        "CREATE INDEX IF NOT EXISTS ix_business_insights_type_impact ON business_insights(insight_type, impact_level)",
        "CREATE TABLE IF NOT EXISTS product_performance (id VARCHAR PRIMARY KEY, metric_date DATE NOT NULL, product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, product_name_snapshot VARCHAR(200) NOT NULL, category_snapshot VARCHAR(100), total_orders INTEGER NOT NULL DEFAULT 0, quantity_sold INTEGER NOT NULL DEFAULT 0, total_revenue FLOAT NOT NULL DEFAULT 0, margin_estimate FLOAT, is_top_20_percent BOOLEAN NOT NULL DEFAULT FALSE, last_updated TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_product_performance_date_product UNIQUE (metric_date, product_id))",
        "CREATE INDEX IF NOT EXISTS ix_product_performance_metric_date ON product_performance(metric_date DESC)",
        "CREATE INDEX IF NOT EXISTS ix_product_performance_product ON product_performance(product_id)",
        "CREATE INDEX IF NOT EXISTS ix_product_performance_top20 ON product_performance(metric_date DESC, is_top_20_percent)",

        # ── Customer timeline / events ────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS customer_timeline (id VARCHAR PRIMARY KEY, customer_id VARCHAR NOT NULL REFERENCES customers(id) ON DELETE CASCADE, event_type VARCHAR(80) NOT NULL, title VARCHAR(300) NOT NULL, description TEXT, metadata_json TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_customer_timeline_customer_id ON customer_timeline(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_customer_timeline_event_type ON customer_timeline(event_type)",
        "CREATE INDEX IF NOT EXISTS ix_customer_timeline_created_at ON customer_timeline(created_at DESC)",

        # ── CRM Pipelines ─────────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS crm_pipelines (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, description TEXT, pipeline_type VARCHAR(30) DEFAULT 'custom', active BOOLEAN DEFAULT TRUE, sort_order INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS crm_stages (id VARCHAR PRIMARY KEY, pipeline_id VARCHAR NOT NULL REFERENCES crm_pipelines(id) ON DELETE CASCADE, name VARCHAR(200) NOT NULL, description TEXT, color VARCHAR(20) DEFAULT '#2d3d56', sort_order INTEGER DEFAULT 0, auto_move_rule TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_crm_stages_pipeline_id ON crm_stages(pipeline_id)",
        "CREATE TABLE IF NOT EXISTS crm_cards (id VARCHAR PRIMARY KEY, pipeline_id VARCHAR NOT NULL REFERENCES crm_pipelines(id) ON DELETE CASCADE, stage_id VARCHAR NOT NULL REFERENCES crm_stages(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, title VARCHAR(300) NOT NULL, description TEXT, value FLOAT, source VARCHAR(100), responsible VARCHAR(200), tags TEXT DEFAULT '[]', last_interaction_at TIMESTAMPTZ, next_follow_up_at TIMESTAMPTZ, sort_order INTEGER DEFAULT 0, archived BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_crm_cards_pipeline_id ON crm_cards(pipeline_id)",
        "CREATE INDEX IF NOT EXISTS ix_crm_cards_stage_id ON crm_cards(stage_id)",
        "CREATE INDEX IF NOT EXISTS ix_crm_cards_customer_id ON crm_cards(customer_id)",

        # ── CRM Tasks ─────────────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS crm_tasks (id VARCHAR PRIMARY KEY, card_id VARCHAR REFERENCES crm_cards(id) ON DELETE SET NULL, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, title VARCHAR(300) NOT NULL, description TEXT, task_type VARCHAR(50) DEFAULT 'other', responsible VARCHAR(200), due_date TIMESTAMPTZ, priority VARCHAR(20) DEFAULT 'medium', status VARCHAR(20) DEFAULT 'pending', completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_crm_tasks_customer_id ON crm_tasks(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_crm_tasks_status ON crm_tasks(status)",
        # CRM card notes + history
        "CREATE TABLE IF NOT EXISTS crm_card_notes (id VARCHAR PRIMARY KEY, card_id VARCHAR NOT NULL REFERENCES crm_cards(id) ON DELETE CASCADE, author VARCHAR(200) DEFAULT 'Admin', body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_crm_card_notes_card_id ON crm_card_notes(card_id)",
        "CREATE TABLE IF NOT EXISTS crm_card_history (id VARCHAR PRIMARY KEY, card_id VARCHAR NOT NULL REFERENCES crm_cards(id) ON DELETE CASCADE, event_type VARCHAR(80) NOT NULL, description TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_crm_card_history_card_id ON crm_card_history(card_id)",

        # ── Marketing Campaigns (unified) ─────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS marketing_campaigns (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, campaign_type VARCHAR(50) NOT NULL, channel VARCHAR(50), status VARCHAR(30) DEFAULT 'draft', product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, coupon_id VARCHAR REFERENCES coupons(id) ON DELETE SET NULL, group_id VARCHAR REFERENCES customer_groups(id) ON DELETE SET NULL, budget FLOAT, spend FLOAT DEFAULT 0, revenue FLOAT DEFAULT 0, leads INTEGER DEFAULT 0, orders_count INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, impressions INTEGER DEFAULT 0, start_date DATE, end_date DATE, target_url TEXT, description TEXT, metadata_json TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_marketing_campaigns_status ON marketing_campaigns(status)",
        "CREATE INDEX IF NOT EXISTS ix_marketing_campaigns_channel ON marketing_campaigns(channel)",

        # ── Visitor profiles & sessions ───────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS visitor_profiles (id VARCHAR PRIMARY KEY, fingerprint VARCHAR(128) UNIQUE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, ip_hash VARCHAR(64), city VARCHAR(100), state VARCHAR(50), country VARCHAR(50), device_type VARCHAR(30), browser VARCHAR(80), os VARCHAR(80), first_seen_at TIMESTAMPTZ DEFAULT NOW(), last_seen_at TIMESTAMPTZ DEFAULT NOW(), total_sessions INTEGER DEFAULT 0, total_pageviews INTEGER DEFAULT 0, total_orders INTEGER DEFAULT 0)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_profiles_fingerprint ON visitor_profiles(fingerprint)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_profiles_customer_id ON visitor_profiles(customer_id)",
        "ALTER TABLE visitor_profiles ADD COLUMN IF NOT EXISTS latitude FLOAT",
        "ALTER TABLE visitor_profiles ADD COLUMN IF NOT EXISTS longitude FLOAT",
        "ALTER TABLE visitor_profiles ADD COLUMN IF NOT EXISTS neighborhood VARCHAR(120)",
        "ALTER TABLE visitor_profiles ADD COLUMN IF NOT EXISTS location_accuracy_m FLOAT",
        "ALTER TABLE visitor_profiles ADD COLUMN IF NOT EXISTS location_captured_at TIMESTAMPTZ",
        "CREATE INDEX IF NOT EXISTS ix_visitor_profiles_neighborhood ON visitor_profiles(neighborhood)",
        "CREATE TABLE IF NOT EXISTS visitor_sessions (id VARCHAR PRIMARY KEY, visitor_id VARCHAR NOT NULL REFERENCES visitor_profiles(id) ON DELETE CASCADE, utm_source VARCHAR(100), utm_medium VARCHAR(100), utm_campaign VARCHAR(200), utm_content VARCHAR(200), utm_term VARCHAR(200), landing_page TEXT, referrer TEXT, started_at TIMESTAMPTZ DEFAULT NOW(), ended_at TIMESTAMPTZ, pageviews INTEGER DEFAULT 0)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_sessions_visitor_id ON visitor_sessions(visitor_id)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_sessions_started_at ON visitor_sessions(started_at DESC)",
        "CREATE TABLE IF NOT EXISTS visitor_events (id VARCHAR PRIMARY KEY, visitor_id VARCHAR NOT NULL REFERENCES visitor_profiles(id) ON DELETE CASCADE, session_id VARCHAR REFERENCES visitor_sessions(id) ON DELETE SET NULL, event_type VARCHAR(80) NOT NULL, page TEXT, product_id VARCHAR, metadata_json TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_visitor_events_visitor_id ON visitor_events(visitor_id)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_events_event_type ON visitor_events(event_type)",
        "CREATE INDEX IF NOT EXISTS ix_visitor_events_created_at ON visitor_events(created_at DESC)",

        # ── Tracking links ────────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS tracking_links (id VARCHAR PRIMARY KEY, slug VARCHAR(100) UNIQUE NOT NULL, destination_url TEXT NOT NULL, campaign_id VARCHAR REFERENCES marketing_campaigns(id) ON DELETE SET NULL, product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, coupon_id VARCHAR REFERENCES coupons(id) ON DELETE SET NULL, utm_source VARCHAR(100), utm_medium VARCHAR(100), utm_campaign VARCHAR(200), clicks INTEGER DEFAULT 0, unique_clicks INTEGER DEFAULT 0, orders_count INTEGER DEFAULT 0, revenue FLOAT DEFAULT 0, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_tracking_links_slug ON tracking_links(slug)",
        "CREATE TABLE IF NOT EXISTS tracking_clicks (id VARCHAR PRIMARY KEY, link_id VARCHAR NOT NULL REFERENCES tracking_links(id) ON DELETE CASCADE, visitor_id VARCHAR REFERENCES visitor_profiles(id) ON DELETE SET NULL, ip_hash VARCHAR(64), user_agent TEXT, referrer TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_tracking_clicks_link_id ON tracking_clicks(link_id)",

        # ── Marketing settings ────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS marketing_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', tracking_enabled BOOLEAN DEFAULT TRUE, ip_anonymization BOOLEAN DEFAULT TRUE, online_visitor_minutes INTEGER DEFAULT 5, data_retention_days INTEGER DEFAULT 365, attribution_window_days INTEGER DEFAULT 30, default_utm_source VARCHAR(100), default_utm_medium VARCHAR(100), tracking_domain VARCHAR(300), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO marketing_settings (id) VALUES ('default') ON CONFLICT DO NOTHING",
        "UPDATE marketing_settings SET tracking_enabled = TRUE, updated_at = NOW() WHERE id = 'default'",

        # ── Integration credentials (encrypted at app level) ──────────────────
        "CREATE TABLE IF NOT EXISTS integration_connections (id VARCHAR PRIMARY KEY, integration_type VARCHAR(50) NOT NULL, status VARCHAR(20) DEFAULT 'disconnected', credentials_json TEXT, last_sync_at TIMESTAMPTZ, last_error TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_integration_type UNIQUE(integration_type))",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('meta_ads', 'meta_ads') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('google_ads', 'google_ads') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('tiktok_ads', 'tiktok_ads') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('whatsapp_cloud', 'whatsapp_cloud') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('whatsapp_qr', 'whatsapp_qr') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('whatsapp_unofficial', 'whatsapp_unofficial') ON CONFLICT DO NOTHING",
        "INSERT INTO integration_connections (id, integration_type) VALUES ('smtp', 'smtp') ON CONFLICT DO NOTHING",

        # ── Seed default CRM pipeline (Delivery) ──────────────────────────────
        "INSERT INTO crm_pipelines (id, name, description, pipeline_type, sort_order) VALUES ('delivery', 'Funil Delivery', 'Pipeline padrão para delivery', 'delivery', 0) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_novo', 'delivery', 'Novo cliente', '#6366f1', 0) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_visualizou', 'delivery', 'Visualizou produto', '#8b5cf6', 1) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_carrinho', 'delivery', 'Adicionou ao carrinho', '#f59e0b', 2) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_abandonou', 'delivery', 'Abandonou carrinho', '#ef4444', 3) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_primeiro', 'delivery', 'Primeiro pedido', '#10b981', 4) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_entregue', 'delivery', 'Pedido entregue', '#22c55e', 5) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_recorrente', 'delivery', 'Cliente recorrente', '#f97316', 6) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_inativo', 'delivery', 'Cliente inativo', '#94a3b8', 7) ON CONFLICT DO NOTHING",
        "INSERT INTO crm_stages (id, pipeline_id, name, color, sort_order) VALUES ('st_reativacao', 'delivery', 'Reativação', '#3b82f6', 8) ON CONFLICT DO NOTHING",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO MARKETING — WhatsApp, Email & Automações
        # ══════════════════════════════════════════════════════════════════════

        # ── WhatsApp Marketing ────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS whatsapp_templates (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, body TEXT NOT NULL, category VARCHAR(50) DEFAULT 'marketing', language VARCHAR(10) DEFAULT 'pt_BR', active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_templates_active ON whatsapp_templates(active)",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS provider VARCHAR(30) DEFAULT 'official'",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS media_type VARCHAR(20)",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS media_url TEXT",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS caption TEXT",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS mimetype VARCHAR(120)",
        "ALTER TABLE whatsapp_templates ADD COLUMN IF NOT EXISTS file_name VARCHAR(255)",
        "CREATE TABLE IF NOT EXISTS whatsapp_contact_lists (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_contact_lists_active ON whatsapp_contact_lists(active)",
        "CREATE TABLE IF NOT EXISTS whatsapp_contact_list_items (id VARCHAR PRIMARY KEY, list_id VARCHAR NOT NULL REFERENCES whatsapp_contact_lists(id) ON DELETE CASCADE, name VARCHAR(200) NOT NULL, phone VARCHAR(20) NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_contact_list_items_list_id ON whatsapp_contact_list_items(list_id)",
        "CREATE TABLE IF NOT EXISTS whatsapp_messages (id VARCHAR PRIMARY KEY, template_id VARCHAR REFERENCES whatsapp_templates(id) ON DELETE SET NULL, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, phone VARCHAR(20) NOT NULL, body_sent TEXT, status VARCHAR(20) DEFAULT 'pending', wamid VARCHAR(200), error TEXT, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_messages_customer_id ON whatsapp_messages(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_messages_status ON whatsapp_messages(status)",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_messages_created_at ON whatsapp_messages(created_at DESC)",
        # WhatsApp campaigns + config
        "CREATE TABLE IF NOT EXISTS whatsapp_campaigns (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, status VARCHAR(30) NOT NULL DEFAULT 'draft', template_id VARCHAR REFERENCES whatsapp_templates(id) ON DELETE SET NULL, group_id VARCHAR, scheduled_at TIMESTAMPTZ, sent_count INTEGER DEFAULT 0, delivered_count INTEGER DEFAULT 0, read_count INTEGER DEFAULT 0, error_count INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_whatsapp_campaigns_status ON whatsapp_campaigns(status)",
        "ALTER TABLE whatsapp_campaigns ADD COLUMN IF NOT EXISTS contact_list_id VARCHAR REFERENCES whatsapp_contact_lists(id) ON DELETE SET NULL",
        "CREATE TABLE IF NOT EXISTS whatsapp_config (id VARCHAR PRIMARY KEY DEFAULT 'default', connection_type VARCHAR(30) DEFAULT 'official', status VARCHAR(20) DEFAULT 'disconnected', messages_per_minute INTEGER DEFAULT 10, interval_seconds INTEGER DEFAULT 3, daily_limit INTEGER DEFAULT 1000, webhook_url VARCHAR(500) DEFAULT '', updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO whatsapp_config (id) VALUES ('default') ON CONFLICT DO NOTHING",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS campaign_id VARCHAR REFERENCES whatsapp_campaigns(id) ON DELETE SET NULL",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS provider VARCHAR(30) DEFAULT 'official'",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS message_type VARCHAR(30) DEFAULT 'text'",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_type VARCHAR(20)",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_url TEXT",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS caption TEXT",
        "ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS recipient_name VARCHAR(200)",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS evolution_base_url VARCHAR(500) DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS evolution_api_key TEXT DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS evolution_instance VARCHAR(120) DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS uazapi_base_url VARCHAR(500) DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS uazapi_token TEXT DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS uazapi_instance VARCHAR(120) DEFAULT ''",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS interval_min_seconds INTEGER DEFAULT 3",
        "ALTER TABLE whatsapp_config ADD COLUMN IF NOT EXISTS interval_max_seconds INTEGER DEFAULT 8",

        # ── Email Marketing ───────────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS email_templates (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, subject VARCHAR(500) NOT NULL, body_html TEXT NOT NULL, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_email_templates_active ON email_templates(active)",
        "ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'marketing'",
        "CREATE TABLE IF NOT EXISTS email_campaigns (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, status VARCHAR(30) NOT NULL DEFAULT 'draft', template_id VARCHAR REFERENCES email_templates(id) ON DELETE SET NULL, group_id VARCHAR, scheduled_at TIMESTAMPTZ, sent_count INTEGER DEFAULT 0, delivered_count INTEGER DEFAULT 0, open_count INTEGER DEFAULT 0, click_count INTEGER DEFAULT 0, bounce_count INTEGER DEFAULT 0, unsubscribe_count INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_email_campaigns_status ON email_campaigns(status)",
        "ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS contact_list_id VARCHAR REFERENCES email_contact_lists(id) ON DELETE SET NULL",
        "CREATE TABLE IF NOT EXISTS email_contact_lists (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_email_contact_lists_active ON email_contact_lists(active)",
        "CREATE TABLE IF NOT EXISTS email_contact_list_items (id VARCHAR PRIMARY KEY, list_id VARCHAR NOT NULL REFERENCES email_contact_lists(id) ON DELETE CASCADE, name VARCHAR(200) NOT NULL, email VARCHAR(300) NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_email_contact_list_items_list_id ON email_contact_list_items(list_id)",
        "CREATE INDEX IF NOT EXISTS ix_email_contact_list_items_email ON email_contact_list_items(email)",
        "CREATE TABLE IF NOT EXISTS email_messages (id VARCHAR PRIMARY KEY, template_id VARCHAR REFERENCES email_templates(id) ON DELETE SET NULL, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, to_email VARCHAR(300) NOT NULL, subject_sent VARCHAR(500), status VARCHAR(20) DEFAULT 'pending', error TEXT, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS campaign_id VARCHAR REFERENCES email_campaigns(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_email_messages_customer_id ON email_messages(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_email_messages_status ON email_messages(status)",
        "CREATE INDEX IF NOT EXISTS ix_email_messages_created_at ON email_messages(created_at DESC)",
        "CREATE TABLE IF NOT EXISTS email_config (id VARCHAR PRIMARY KEY DEFAULT 'default', provider VARCHAR(30) DEFAULT 'smtp', smtp_host VARCHAR(200) DEFAULT '', smtp_port INTEGER DEFAULT 587, smtp_user VARCHAR(300) DEFAULT '', smtp_password VARCHAR(500) DEFAULT '', from_name VARCHAR(200) DEFAULT 'Moschettieri', from_email VARCHAR(300) DEFAULT '', reply_to VARCHAR(300) DEFAULT '', status VARCHAR(20) DEFAULT 'disconnected', daily_limit INTEGER DEFAULT 5000, rate_per_hour INTEGER DEFAULT 500, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO email_config (id) VALUES ('default') ON CONFLICT DO NOTHING",

        # ── Marketing Automations ─────────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS marketing_automations (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, trigger VARCHAR(50) NOT NULL, trigger_value VARCHAR(100), channel VARCHAR(20) NOT NULL, template_id VARCHAR, message_body TEXT, active BOOLEAN DEFAULT TRUE, runs_total INTEGER DEFAULT 0, last_run_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_marketing_automations_trigger ON marketing_automations(trigger)",
        "CREATE INDEX IF NOT EXISTS ix_marketing_automations_active ON marketing_automations(active)",
        "CREATE TABLE IF NOT EXISTS automation_logs (id VARCHAR PRIMARY KEY, automation_id VARCHAR NOT NULL REFERENCES marketing_automations(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, channel VARCHAR(20), status VARCHAR(20), error TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_logs_automation_id ON automation_logs(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_logs_customer_id ON automation_logs(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_logs_created_at ON automation_logs(created_at DESC)",
        # Automation templates + delay column
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS trigger_delay_hours INTEGER DEFAULT 0",
        "CREATE TABLE IF NOT EXISTS automation_templates (id VARCHAR PRIMARY KEY, name VARCHAR(200) NOT NULL, channel VARCHAR(20) NOT NULL DEFAULT 'whatsapp', subject VARCHAR(500), body TEXT NOT NULL, variables VARCHAR(500), category VARCHAR(50) DEFAULT 'marketing', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_templates_channel ON automation_templates(channel)",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS description TEXT",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS conditions_json TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS actions_json TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS frequency VARCHAR(30) NOT NULL DEFAULT 'once'",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS max_sends_per_customer INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS cooldown_hours INTEGER NOT NULL DEFAULT 24",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS daily_limit INTEGER",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS allowed_start_time VARCHAR(5)",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS allowed_end_time VARCHAR(5)",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS allowed_weekdays VARCHAR(30)",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 100",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS coupon_id VARCHAR REFERENCES coupons(id) ON DELETE SET NULL",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS group_id VARCHAR",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS segment_id VARCHAR REFERENCES customer_segments(id) ON DELETE SET NULL",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS next_run_at TIMESTAMPTZ",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS last_evaluated_at TIMESTAMPTZ",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS created_by VARCHAR(200)",
        "ALTER TABLE marketing_automations ADD COLUMN IF NOT EXISTS updated_by VARCHAR(200)",
        "ALTER TABLE coupons ADD COLUMN IF NOT EXISTS trigger_automation_id VARCHAR REFERENCES marketing_automations(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_coupons_trigger_automation_id ON coupons(trigger_automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_coupons_public_profile ON coupons(public_profile)",
        "CREATE INDEX IF NOT EXISTS ix_marketing_automations_next_run_at ON marketing_automations(next_run_at)",
        "CREATE INDEX IF NOT EXISTS ix_marketing_automations_priority ON marketing_automations(priority)",
        "CREATE TABLE IF NOT EXISTS automation_conditions (id VARCHAR PRIMARY KEY, automation_id VARCHAR NOT NULL REFERENCES marketing_automations(id) ON DELETE CASCADE, condition_type VARCHAR(50) NOT NULL, field VARCHAR(100) NOT NULL, operator VARCHAR(40) NOT NULL, value_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_conditions_automation_id ON automation_conditions(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_conditions_type ON automation_conditions(condition_type)",
        "CREATE TABLE IF NOT EXISTS automation_actions (id VARCHAR PRIMARY KEY, automation_id VARCHAR NOT NULL REFERENCES marketing_automations(id) ON DELETE CASCADE, action_type VARCHAR(50) NOT NULL DEFAULT 'send_message', channel VARCHAR(20), template_id VARCHAR, subject TEXT, message_body TEXT, coupon_id VARCHAR REFERENCES coupons(id) ON DELETE SET NULL, product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, config_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_actions_automation_id ON automation_actions(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_actions_type ON automation_actions(action_type)",
        "CREATE TABLE IF NOT EXISTS automation_executions (id VARCHAR PRIMARY KEY, automation_id VARCHAR NOT NULL REFERENCES marketing_automations(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, trigger_event_id VARCHAR REFERENCES customer_events(id) ON DELETE SET NULL, source_event_type VARCHAR(80), channel VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending', scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), started_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, next_attempt_at TIMESTAMPTZ, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3, dedupe_key VARCHAR(300) NOT NULL, subject TEXT, message_body TEXT, provider_message_id VARCHAR(300), error TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), CONSTRAINT uq_automation_executions_dedupe_key UNIQUE (dedupe_key))",
        "CREATE INDEX IF NOT EXISTS ix_automation_executions_automation_id ON automation_executions(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_executions_customer_id ON automation_executions(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_executions_status ON automation_executions(status)",
        "CREATE INDEX IF NOT EXISTS ix_automation_executions_scheduled_at ON automation_executions(scheduled_at)",
        "CREATE INDEX IF NOT EXISTS ix_automation_executions_status_scheduled ON automation_executions(status, scheduled_at)",
        "CREATE TABLE IF NOT EXISTS automation_execution_logs (id VARCHAR PRIMARY KEY, execution_id VARCHAR REFERENCES automation_executions(id) ON DELETE CASCADE, automation_id VARCHAR REFERENCES marketing_automations(id) ON DELETE CASCADE, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, status VARCHAR(20) NOT NULL, event_type VARCHAR(60) NOT NULL, message TEXT, error TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_execution_logs_execution_id ON automation_execution_logs(execution_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_execution_logs_automation_id ON automation_execution_logs(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_execution_logs_customer_id ON automation_execution_logs(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_execution_logs_created_at ON automation_execution_logs(created_at DESC)",
        "CREATE TABLE IF NOT EXISTS automation_audit_logs (id VARCHAR PRIMARY KEY, automation_id VARCHAR REFERENCES marketing_automations(id) ON DELETE CASCADE, action VARCHAR(60) NOT NULL, changed_by VARCHAR(200), before_json TEXT, after_json TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_automation_audit_logs_automation_id ON automation_audit_logs(automation_id)",
        "CREATE INDEX IF NOT EXISTS ix_automation_audit_logs_created_at ON automation_audit_logs(created_at DESC)",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO ADS — OAuth + CAPI + Campaign Sync — Fase 3
        # ══════════════════════════════════════════════════════════════════════
        "CREATE TABLE IF NOT EXISTS ads_oauth_states (id VARCHAR PRIMARY KEY, platform VARCHAR(30) NOT NULL, redirect_uri TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS ads_campaigns (id VARCHAR PRIMARY KEY, platform VARCHAR(30) NOT NULL, external_id VARCHAR(200) NOT NULL, name VARCHAR(300), status VARCHAR(30), objective VARCHAR(100), budget_daily FLOAT, spend FLOAT DEFAULT 0, impressions INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, conversions INTEGER DEFAULT 0, revenue FLOAT DEFAULT 0, ctr FLOAT DEFAULT 0, cpc FLOAT DEFAULT 0, cpa FLOAT DEFAULT 0, roas FLOAT DEFAULT 0, last_synced_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_ads_campaigns_platform ON ads_campaigns(platform)",
        "CREATE INDEX IF NOT EXISTS ix_ads_campaigns_spend ON ads_campaigns(spend DESC)",
        # Ads UTM links + pixels
        "CREATE TABLE IF NOT EXISTS ads_utm_links (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, url TEXT NOT NULL, utm_source VARCHAR(100) DEFAULT '', utm_medium VARCHAR(100) DEFAULT '', utm_campaign VARCHAR(200) DEFAULT '', utm_term VARCHAR(200) DEFAULT '', utm_content VARCHAR(200) DEFAULT '', clicks INTEGER DEFAULT 0, conversions INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS ads_pixels (id VARCHAR PRIMARY KEY, platform VARCHAR(30) NOT NULL, pixel_id VARCHAR(200) NOT NULL, enabled BOOLEAN DEFAULT TRUE, events_tracked VARCHAR(500) DEFAULT 'PageView,ViewContent,AddToCart,InitiateCheckout,Purchase,Lead', conversion_access_token TEXT, base_code TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "ALTER TABLE ads_pixels ADD COLUMN IF NOT EXISTS conversion_access_token TEXT",
        "ALTER TABLE ads_pixels ADD COLUMN IF NOT EXISTS base_code TEXT",
        "CREATE INDEX IF NOT EXISTS ix_ads_pixels_platform ON ads_pixels(platform)",
        # UTM columns on customers (for lead attribution)
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS utm_source VARCHAR(100)",
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS utm_campaign VARCHAR(200)",

        # ══════════════════════════════════════════════════════════════════════
        # WORKFLOW DE APROVAÇÃO — Fase 4
        # ══════════════════════════════════════════════════════════════════════
        "CREATE TABLE IF NOT EXISTS marketing_workflows (id VARCHAR PRIMARY KEY, name VARCHAR(300) NOT NULL, campaign_type VARCHAR(50) NOT NULL DEFAULT 'whatsapp', status VARCHAR(40) NOT NULL DEFAULT 'draft', audience_description TEXT, template_preview TEXT, scheduled_at TIMESTAMPTZ, budget FLOAT, created_by VARCHAR(200) NOT NULL DEFAULT 'Admin', approved_by VARCHAR(200), approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_marketing_workflows_status ON marketing_workflows(status)",
        "CREATE TABLE IF NOT EXISTS marketing_workflow_comments (id VARCHAR PRIMARY KEY, workflow_id VARCHAR NOT NULL REFERENCES marketing_workflows(id) ON DELETE CASCADE, author VARCHAR(200) NOT NULL DEFAULT 'Admin', body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_marketing_workflow_comments_workflow_id ON marketing_workflow_comments(workflow_id)",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO RBAC — Usuários, Perfis e Permissões
        # ══════════════════════════════════════════════════════════════════════
        "CREATE TABLE IF NOT EXISTS roles (id VARCHAR PRIMARY KEY, name VARCHAR(100) NOT NULL UNIQUE, description TEXT, is_system BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS rbac_modules (id VARCHAR PRIMARY KEY, key VARCHAR(50) NOT NULL UNIQUE, name VARCHAR(100) NOT NULL, description TEXT, parent_id VARCHAR REFERENCES rbac_modules(id) ON DELETE SET NULL, order_index INTEGER DEFAULT 0, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS rbac_permissions (id VARCHAR PRIMARY KEY, key VARCHAR(30) NOT NULL UNIQUE, name VARCHAR(100) NOT NULL, description TEXT)",
        "CREATE TABLE IF NOT EXISTS role_permissions (id VARCHAR PRIMARY KEY, role_id VARCHAR NOT NULL REFERENCES roles(id) ON DELETE CASCADE, module_id VARCHAR NOT NULL REFERENCES rbac_modules(id) ON DELETE CASCADE, permission_id VARCHAR NOT NULL REFERENCES rbac_permissions(id) ON DELETE CASCADE, allowed BOOLEAN DEFAULT TRUE, CONSTRAINT uq_role_module_perm UNIQUE (role_id, module_id, permission_id))",
        "CREATE TABLE IF NOT EXISTS user_permissions (id VARCHAR PRIMARY KEY, user_id VARCHAR NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE, module_id VARCHAR NOT NULL REFERENCES rbac_modules(id) ON DELETE CASCADE, permission_id VARCHAR NOT NULL REFERENCES rbac_permissions(id) ON DELETE CASCADE, allowed BOOLEAN DEFAULT TRUE, overrides_role BOOLEAN DEFAULT TRUE, CONSTRAINT uq_user_module_perm UNIQUE (user_id, module_id, permission_id))",
        "CREATE TABLE IF NOT EXISTS admin_audit_logs (id VARCHAR PRIMARY KEY, user_id VARCHAR REFERENCES admin_users(id) ON DELETE SET NULL, user_name VARCHAR(200), action VARCHAR(50) NOT NULL, module_key VARCHAR(50), entity_type VARCHAR(100), entity_id VARCHAR(100), old_value TEXT, new_value TEXT, ip_address VARCHAR(50), user_agent TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_role_permissions_role_id ON role_permissions(role_id)",
        "CREATE INDEX IF NOT EXISTS ix_user_permissions_user_id ON user_permissions(user_id)",
        "CREATE INDEX IF NOT EXISTS ix_admin_audit_logs_user_id ON admin_audit_logs(user_id)",
        "CREATE INDEX IF NOT EXISTS ix_admin_audit_logs_created_at ON admin_audit_logs(created_at DESC)",
        # Extend admin_users with RBAC fields
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS phone VARCHAR(30)",
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS role_id VARCHAR(100)",
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS store_id VARCHAR(100)",
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ",
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS created_by VARCHAR",
        "ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS updated_by VARCHAR",
        # ── Operational timer fields ──────────────────────────────────────────
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS preparation_started_at TIMESTAMPTZ",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS out_for_delivery_at TIMESTAMPTZ",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee_original FLOAT DEFAULT 0",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee_discount FLOAT DEFAULT 0",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee_final FLOAT DEFAULT 0",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS free_shipping_applied BOOLEAN DEFAULT FALSE",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS target_delivery_minutes INTEGER DEFAULT 45",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_time_minutes INTEGER",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS preparation_time_minutes INTEGER",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_time_minutes INTEGER",
        # ── Campaign card background color ────────────────────────────────────
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS card_bg_color VARCHAR(20)",
        # ── Feature: Video banners ────────────────────────────────────────────
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS media_type VARCHAR(10) DEFAULT 'image'",
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS video_url TEXT",
        # ── Feature: Customer Events table ────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS customer_events (id VARCHAR PRIMARY KEY, customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL, session_id VARCHAR(200), event_type VARCHAR(80) NOT NULL, event_name VARCHAR(200), event_description TEXT, entity_type VARCHAR(80), entity_id VARCHAR, product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL, order_id VARCHAR REFERENCES orders(id) ON DELETE SET NULL, campaign_id VARCHAR, coupon_id VARCHAR, metadata_json TEXT, source VARCHAR(100), utm_source VARCHAR(100), utm_medium VARCHAR(100), utm_campaign VARCHAR(200), device_type VARCHAR(30), browser VARCHAR(80), operating_system VARCHAR(80), ip_address VARCHAR(50), page_url TEXT, referrer_url TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_customer_events_customer_id ON customer_events(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_customer_events_session_id ON customer_events(session_id)",
        "CREATE INDEX IF NOT EXISTS ix_customer_events_event_type ON customer_events(event_type)",
        "CREATE INDEX IF NOT EXISTS ix_customer_events_created_at ON customer_events(created_at DESC)",
        "CREATE INDEX IF NOT EXISTS ix_customer_events_order_id ON customer_events(order_id)",
        # ── Chatbot API keys stored in DB (survives restarts, no .env write needed) ──
        "ALTER TABLE chatbot_settings ADD COLUMN IF NOT EXISTS anthropic_api_key TEXT",
        "ALTER TABLE chatbot_settings ADD COLUMN IF NOT EXISTS openai_api_key TEXT",
        # ── Clear AI-fallback error messages incorrectly stored as conversation summary ──
        "UPDATE chatbot_conversations SET resumo_conversa = NULL WHERE resumo_conversa LIKE '%dificuldades técnicas%'",
        # ── Site config (CMS persistence) ─────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS site_config (id VARCHAR PRIMARY KEY DEFAULT 'default', content TEXT NOT NULL DEFAULT '{}', updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO site_config (id, content) VALUES ('default', '{}') ON CONFLICT DO NOTHING",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO LOGÍSTICA — Fase 1
        # ══════════════════════════════════════════════════════════════════════
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS email VARCHAR(200)",
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS password_hash TEXT",
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS cpf VARCHAR(14)",
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS cnh VARCHAR(20)",
        "ALTER TABLE delivery_persons ADD COLUMN IF NOT EXISTS pix_key VARCHAR(200)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_delivery_persons_email ON delivery_persons(email) WHERE email IS NOT NULL",
        "ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS confirmation_code VARCHAR(4)",
        "ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS confirmed_by_code_at TIMESTAMPTZ",
        "CREATE TABLE IF NOT EXISTS delivery_events (id VARCHAR PRIMARY KEY, delivery_id VARCHAR NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE, event_type VARCHAR(80) NOT NULL, description TEXT, metadata_json TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_delivery_events_delivery_id ON delivery_events(delivery_id)",
        "CREATE TABLE IF NOT EXISTS logistics_settings (id VARCHAR PRIMARY KEY DEFAULT 'default', auto_assign BOOLEAN DEFAULT FALSE, max_concurrent_deliveries INTEGER DEFAULT 3, default_estimated_minutes INTEGER DEFAULT 40, confirmation_code_enabled BOOLEAN DEFAULT TRUE, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO logistics_settings (id) VALUES ('default') ON CONFLICT DO NOTHING",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO LOGÍSTICA — Fase 3 (Financeiro, Análises, Alertas)
        # ══════════════════════════════════════════════════════════════════════
        "ALTER TABLE logistics_settings ADD COLUMN IF NOT EXISTS rate_per_delivery FLOAT DEFAULT 0.0",
        "CREATE TABLE IF NOT EXISTS delivery_earnings (id VARCHAR PRIMARY KEY, delivery_id VARCHAR NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE, delivery_person_id VARCHAR NOT NULL REFERENCES delivery_persons(id) ON DELETE CASCADE, amount FLOAT NOT NULL DEFAULT 0.0, status VARCHAR(20) NOT NULL DEFAULT 'pending', period_date DATE NOT NULL, paid_at TIMESTAMPTZ, paid_by VARCHAR(200), notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS ix_delivery_earnings_delivery_person_id ON delivery_earnings(delivery_person_id)",
        "CREATE INDEX IF NOT EXISTS ix_delivery_earnings_status ON delivery_earnings(status)",
        "CREATE INDEX IF NOT EXISTS ix_delivery_earnings_period_date ON delivery_earnings(period_date)",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO LOGÍSTICA — Fase 4 (Auto-atribuição + Geocodificação)
        # ══════════════════════════════════════════════════════════════════════
        # ── Order display code (ORDER-XXXX) ───────────────────────────────────
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_code VARCHAR(10)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_orders_order_code ON orders(order_code) WHERE order_code IS NOT NULL",
        # ── Campaign weekday schedule ─────────────────────────────────────────
        "ALTER TABLE traffic_campaigns ADD COLUMN IF NOT EXISTS active_weekdays VARCHAR(20)",
        # ── Order cancellation tracking (previously only in .sql file) ────────
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(50)",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT",
        "ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
        "CREATE INDEX IF NOT EXISTS idx_orders_cancelled_by ON orders (cancelled_by) WHERE cancelled_by IS NOT NULL",
        # ── Banner direct product link ────────────────────────────────────────
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_campaigns_product_id ON campaigns(product_id)",
        # ── Pixel por campanha de tráfego pago ───────────────────────────────
        "ALTER TABLE traffic_campaigns ADD COLUMN IF NOT EXISTS pixel_id VARCHAR",
        "ALTER TABLE traffic_campaigns ADD COLUMN IF NOT EXISTS pixel_events VARCHAR(500)",
        # ── Criativos por campanha de tráfego pago ───────────────────────────
        """CREATE TABLE IF NOT EXISTS campaign_creatives (
            id VARCHAR PRIMARY KEY,
            campaign_id VARCHAR NOT NULL REFERENCES traffic_campaigns(id) ON DELETE CASCADE,
            name VARCHAR(300),
            media_url TEXT NOT NULL,
            creative_type VARCHAR(20) NOT NULL DEFAULT 'image',
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_campaign_creatives_campaign_id ON campaign_creatives(campaign_id)",

        # ══════════════════════════════════════════════════════════════════════
        # MÓDULO UPSELL NO CHECKOUT — tabelas isoladas
        # ══════════════════════════════════════════════════════════════════════
        """CREATE TABLE IF NOT EXISTS upsells (
            id VARCHAR PRIMARY KEY,
            internal_name VARCHAR(200) NOT NULL,
            product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            image_url TEXT,
            main_text VARCHAR(500) NOT NULL,
            secondary_text VARCHAR(500),
            promotional_price FLOAT,
            trigger_type VARCHAR(50) NOT NULL DEFAULT 'min_value',
            trigger_product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL,
            trigger_category VARCHAR(100),
            trigger_min_value FLOAT DEFAULT 0,
            trigger_min_quantity INTEGER DEFAULT 1,
            allowed_weekdays VARCHAR(20) DEFAULT '0123456',
            start_time VARCHAR(5),
            end_time VARCHAR(5),
            priority INTEGER NOT NULL DEFAULT 0,
            display_limit INTEGER NOT NULL DEFAULT 1,
            active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_upsells_active ON upsells(active)",
        "CREATE INDEX IF NOT EXISTS ix_upsells_priority ON upsells(priority DESC)",
        "CREATE INDEX IF NOT EXISTS ix_upsells_product_id ON upsells(product_id)",
        "ALTER TABLE upsells ADD COLUMN IF NOT EXISTS trigger_category_id VARCHAR REFERENCES product_categories(id) ON DELETE SET NULL",
        "ALTER TABLE upsells ADD COLUMN IF NOT EXISTS trigger_subcategory VARCHAR(100)",
        "ALTER TABLE upsells ADD COLUMN IF NOT EXISTS trigger_subcategory_id VARCHAR REFERENCES product_categories(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_upsells_trigger_category_id ON upsells(trigger_category_id)",
        "CREATE INDEX IF NOT EXISTS ix_upsells_trigger_subcategory_id ON upsells(trigger_subcategory_id)",
        """CREATE TABLE IF NOT EXISTS upsell_metrics (
            id VARCHAR PRIMARY KEY,
            upsell_id VARCHAR NOT NULL UNIQUE REFERENCES upsells(id) ON DELETE CASCADE,
            views INTEGER NOT NULL DEFAULT 0,
            accepts INTEGER NOT NULL DEFAULT 0,
            rejects INTEGER NOT NULL DEFAULT 0,
            revenue FLOAT NOT NULL DEFAULT 0,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_upsell_metrics_upsell_id ON upsell_metrics(upsell_id)",
        """CREATE TABLE IF NOT EXISTS upsell_events (
            id VARCHAR PRIMARY KEY,
            upsell_id VARCHAR NOT NULL REFERENCES upsells(id) ON DELETE CASCADE,
            order_id VARCHAR REFERENCES orders(id) ON DELETE SET NULL,
            session_id VARCHAR(200),
            event_type VARCHAR(30) NOT NULL,
            revenue FLOAT NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_upsell_events_upsell_id ON upsell_events(upsell_id)",
        "CREATE INDEX IF NOT EXISTS ix_upsell_events_event_type ON upsell_events(event_type)",
        "CREATE INDEX IF NOT EXISTS ix_upsell_events_created_at ON upsell_events(created_at DESC)",
        """CREATE TABLE IF NOT EXISTS order_upsells (
            id VARCHAR PRIMARY KEY,
            order_id VARCHAR NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            upsell_id VARCHAR NOT NULL REFERENCES upsells(id) ON DELETE CASCADE,
            product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL,
            unit_price FLOAT NOT NULL,
            quantity INTEGER NOT NULL DEFAULT 1,
            revenue FLOAT NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE INDEX IF NOT EXISTS ix_order_upsells_order_id ON order_upsells(order_id)",
        "CREATE INDEX IF NOT EXISTS ix_order_upsells_upsell_id ON order_upsells(upsell_id)",

        # ══════════════════════════════════════════════════════════════════════
        # SELO "MAIS PEDIDA" — badge de best-seller por produto
        # ══════════════════════════════════════════════════════════════════════
        "ALTER TABLE products ADD COLUMN IF NOT EXISTS best_seller_badge_mode VARCHAR(10) DEFAULT 'off'",
        "CREATE TABLE IF NOT EXISTS best_seller_config (id VARCHAR PRIMARY KEY DEFAULT 'default', period_days INTEGER DEFAULT 30, top_count INTEGER DEFAULT 5, updated_at TIMESTAMPTZ DEFAULT NOW())",
        "INSERT INTO best_seller_config (id, period_days, top_count) VALUES ('default', 30, 5) ON CONFLICT DO NOTHING",
        # ══════════════════════════════════════════════════════════════════════
        # RESOLUÇÃO DE PROBLEMA DE ENTREGA — campos de resolução pelo admin
        # ══════════════════════════════════════════════════════════════════════
        "ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS problem_resolved_at TIMESTAMPTZ",
        "ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS admin_resolution_note TEXT",
        "ALTER TABLE store_notification_settings ADD COLUMN IF NOT EXISTS initial_delay_seconds INTEGER NOT NULL DEFAULT 5",
        "ALTER TABLE store_notifications ADD COLUMN IF NOT EXISTS source_customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL",
        "ALTER TABLE store_notifications ADD COLUMN IF NOT EXISTS purchase_minutes_ago INTEGER NOT NULL DEFAULT 12",
        "ALTER TABLE store_notifications ADD COLUMN IF NOT EXISTS clear_after_view BOOLEAN NOT NULL DEFAULT FALSE",
        """CREATE TABLE IF NOT EXISTS store_notification_captured (
            id VARCHAR PRIMARY KEY,
            order_id VARCHAR REFERENCES orders(id) ON DELETE CASCADE,
            customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL,
            product_id VARCHAR REFERENCES products(id) ON DELETE SET NULL,
            product_name VARCHAR(200),
            product_image VARCHAR(500),
            neighborhood VARCHAR(120),
            buyer_name VARCHAR(120),
            order_time TIMESTAMPTZ,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            created_at TIMESTAMPTZ DEFAULT NOW()
        )""",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_snc_order_id ON store_notification_captured(order_id) WHERE order_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS ix_snc_status ON store_notification_captured(status)",
        "CREATE INDEX IF NOT EXISTS ix_snc_created_at ON store_notification_captured(created_at DESC)",
        "ALTER TABLE store_notification_impressions ADD COLUMN IF NOT EXISTS customer_id VARCHAR REFERENCES customers(id) ON DELETE SET NULL",
        "ALTER TABLE store_notification_impressions ADD COLUMN IF NOT EXISTS anonymous_session_id VARCHAR(120)",
        "ALTER TABLE store_notification_impressions ADD COLUMN IF NOT EXISTS notification_type VARCHAR(20)",
        "CREATE INDEX IF NOT EXISTS ix_store_notification_impressions_customer_id ON store_notification_impressions(customer_id)",
        "CREATE INDEX IF NOT EXISTS ix_store_notification_impressions_anonymous_session_id ON store_notification_impressions(anonymous_session_id)",
        "CREATE INDEX IF NOT EXISTS ix_store_notification_impressions_identity_notification ON store_notification_impressions(notification_id, customer_id, anonymous_session_id)",
        """CREATE TABLE IF NOT EXISTS promotion_landing_pages (
            id VARCHAR PRIMARY KEY,
            product_id VARCHAR NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            promotion_id VARCHAR NOT NULL REFERENCES product_promotions(id) ON DELETE CASCADE,
            title VARCHAR(220) NOT NULL,
            subtitle VARCHAR(500),
            description TEXT,
            cta_text VARCHAR(80) NOT NULL DEFAULT 'Quero essa pizza',
            image_url TEXT,
            image_url_2 TEXT,
            video_url TEXT,
            media_order JSONB NOT NULL DEFAULT '["image_url", "image_url_2", "video_url"]'::jsonb,
            image_position VARCHAR(40) NOT NULL DEFAULT 'center',
            content_alignment VARCHAR(20) NOT NULL DEFAULT 'center',
            overlay_style VARCHAR(40) NOT NULL DEFAULT 'dark-gradient',
            badge_text VARCHAR(80),
            free_shipping_label VARCHAR(160) NOT NULL DEFAULT 'Frete Grátis na Promoção',
            gift_label_prefix VARCHAR(80) NOT NULL DEFAULT 'Brinde',
            gift_fallback_label VARCHAR(160) NOT NULL DEFAULT 'Brinde incluído',
            active_offer_label VARCHAR(160) NOT NULL DEFAULT 'Oferta ativa agora',
            slug VARCHAR(160) NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'draft',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            published_at TIMESTAMPTZ
        )""",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_promotion_landing_pages_slug ON promotion_landing_pages(slug)",
        "CREATE INDEX IF NOT EXISTS ix_promotion_landing_pages_product_id ON promotion_landing_pages(product_id)",
        "CREATE INDEX IF NOT EXISTS ix_promotion_landing_pages_promotion_id ON promotion_landing_pages(promotion_id)",
        "CREATE INDEX IF NOT EXISTS ix_promotion_landing_pages_status ON promotion_landing_pages(status)",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS image_url_2 TEXT",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS video_url TEXT",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS media_order JSONB NOT NULL DEFAULT '[\"image_url\", \"image_url_2\", \"video_url\"]'::jsonb",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS free_shipping_label VARCHAR(160) NOT NULL DEFAULT 'Frete Grátis na Promoção'",
        "ALTER TABLE promotion_landing_pages ALTER COLUMN free_shipping_label SET DEFAULT 'Frete Grátis na Promoção'",
        "UPDATE promotion_landing_pages SET free_shipping_label = 'Frete Grátis na Promoção' WHERE free_shipping_label IN ('Frete grátis na promoção', 'Frete gratis na promocao')",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS gift_label_prefix VARCHAR(80) NOT NULL DEFAULT 'Brinde'",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS gift_fallback_label VARCHAR(160) NOT NULL DEFAULT 'Brinde incluído'",
        "ALTER TABLE promotion_landing_pages ADD COLUMN IF NOT EXISTS active_offer_label VARCHAR(160) NOT NULL DEFAULT 'Oferta ativa agora'",
    ]
    for stmt in stmts:
        try:
            with engine.connect() as conn:
                conn.execute(text(stmt))
                conn.commit()
        except Exception:
            pass  # IF NOT EXISTS / ON CONFLICT guards make every stmt idempotent


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description="Backend completo para sistema de pedidos de pizzaria com multi-sabor, frete dinâmico e pagamentos.",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
)

# ── CORS ──────────────────────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["ETag"],
)


@app.middleware("http")
async def request_context_middleware(request: Request, call_next):
    """Provide bounded request/correlation identifiers to every application layer."""
    request_id = _trusted_request_identifier(request.headers.get("x-request-id"))
    if request_id is None:
        request_id = str(uuid.uuid4())
    correlation_id = _trusted_request_identifier(request.headers.get("x-correlation-id"))
    if correlation_id is None:
        correlation_id = request_id

    request.state.request_id = request_id
    request.state.correlation_id = correlation_id
    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Correlation-ID"] = correlation_id
    return response

# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(products.router)
app.include_router(catalog_global_routes.router)
app.include_router(orders.router)
app.include_router(print_order_routes.router)
app.include_router(orders.admin_orders_router)
app.include_router(payments.router)
app.include_router(shipping.router)
app.include_router(coupons.router)
app.include_router(loyalty.router)
app.include_router(customers.router)
app.include_router(customers.suggestions_router)
app.include_router(customers.admin_router)
app.include_router(promotions.router)
app.include_router(promotion_landings_routes.router)
app.include_router(admin.router)
app.include_router(delivery.router)
app.include_router(auth.router)
app.include_router(admin_auth.router)
app.include_router(campaigns.router)
app.include_router(strategic_campaigns.router)
app.include_router(customer_reviews.router)
app.include_router(chatbot_routes.router)
app.include_router(admin_chatbot_routes.router)
app.include_router(upload_routes.router)
app.include_router(theme_routes.router)
app.include_router(home_config_routes.router)
app.include_router(site_config_routes.router)
app.include_router(webhooks.router)
app.include_router(paid_traffic_routes.router)
app.include_router(paid_traffic_routes.admin_router)
app.include_router(store_operation.router)
app.include_router(lgpd_routes.router)
app.include_router(lgpd_routes.admin_router)
app.include_router(exit_popup_routes.router)
app.include_router(admin_users_routes.router)
app.include_router(crm_routes.router)
app.include_router(marketing_routes.router)
app.include_router(marketing_routes.public_router)
app.include_router(roulette_routes.router)
app.include_router(whatsapp_marketing_routes.router)
app.include_router(whatsapp_marketing_routes.webhook_router)
app.include_router(customer_contact_risk_routes.router)
app.include_router(email_marketing_routes.router)
app.include_router(automations_routes.router)
app.include_router(ads_oauth_routes.router)
app.include_router(marketing_workflow_routes.router)
app.include_router(marketing_intelligence_routes.router)
app.include_router(rbac_routes.router)
app.include_router(customer_events_routes.router)
app.include_router(bi_routes.router)
app.include_router(store_notifications_routes.router)
app.include_router(upsells_routes.router)
app.include_router(agente_whatsapp_routes.router)
app.include_router(agente_whatsapp_routes.webhook_router)
app.include_router(whatsapp_gateway_routes.router)
app.include_router(salao_routes.router)
app.include_router(salao_page_routes.router)
app.include_router(gestao_routes.router)
app.include_router(inventory_routes.router)
app.include_router(cmv_routes.router)
app.include_router(finance_routes.router)
app.include_router(purchase_requisition_routes.router)
app.include_router(purchase_quotation_routes.router)
app.include_router(purchase_receipt_routes.router)
app.include_router(purchase_dashboard_routes.router)
app.include_router(marketplace_settlement_routes.router)
from backend.routes import app_finance as app_finance_routes
app.include_router(app_finance_routes.router)
app.include_router(fiscal_routes.router)
app.include_router(partner_identification_routes.router)
app.include_router(partner_identification_routes.compat_router)
app.include_router(print_center_routes.router)

# Backward-compatible /api aliases expected by deployment/proxy setups.
app.include_router(products.router, prefix="/api")
app.include_router(catalog_global_routes.router, prefix="/api")
app.include_router(orders.router, prefix="/api")
app.include_router(print_order_routes.router, prefix="/api")
app.include_router(orders.admin_orders_router, prefix="/api")
app.include_router(payments.router, prefix="/api")
app.include_router(shipping.router, prefix="/api")
app.include_router(coupons.router, prefix="/api")
app.include_router(loyalty.router, prefix="/api")
app.include_router(customers.router, prefix="/api")
app.include_router(customers.suggestions_router, prefix="/api")
app.include_router(customers.admin_router, prefix="/api")
app.include_router(promotions.router, prefix="/api")
app.include_router(promotion_landings_routes.router, prefix="/api")
app.include_router(admin.router, prefix="/api")
app.include_router(delivery.router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(admin_auth.router, prefix="/api")
app.include_router(campaigns.router, prefix="/api")
app.include_router(strategic_campaigns.router, prefix="/api")
app.include_router(customer_reviews.router, prefix="/api")
app.include_router(chatbot_routes.router, prefix="/api")
app.include_router(admin_chatbot_routes.router, prefix="/api")
app.include_router(upload_routes.router, prefix="/api")
app.include_router(theme_routes.router, prefix="/api")
app.include_router(home_config_routes.router, prefix="/api")
app.include_router(site_config_routes.router, prefix="/api")
app.include_router(webhooks.router, prefix="/api")
app.include_router(paid_traffic_routes.router, prefix="/api")
app.include_router(paid_traffic_routes.admin_router, prefix="/api")
app.include_router(store_operation.router, prefix="/api")
app.include_router(exit_popup_routes.router, prefix="/api")
app.include_router(marketing_routes.router, prefix="/api")
app.include_router(marketing_routes.public_router, prefix="/api")
app.include_router(roulette_routes.router, prefix="/api")
app.include_router(whatsapp_marketing_routes.router, prefix="/api")
app.include_router(whatsapp_marketing_routes.webhook_router, prefix="/api")
app.include_router(customer_contact_risk_routes.router, prefix="/api")
app.include_router(email_marketing_routes.router, prefix="/api")
app.include_router(automations_routes.router, prefix="/api")
app.include_router(ads_oauth_routes.router, prefix="/api")
app.include_router(marketing_workflow_routes.router, prefix="/api")
app.include_router(marketing_intelligence_routes.router, prefix="/api")
app.include_router(admin_users_routes.router, prefix="/api")
app.include_router(crm_routes.router, prefix="/api")
app.include_router(rbac_routes.router, prefix="/api")
app.include_router(kds_routes.router, prefix="/api")
app.include_router(production_effects_routes.router, prefix="/api")
app.include_router(kds_audit_routes.router, prefix="/api")
app.include_router(labels_routes.router, prefix="/api")
app.include_router(order_board_routes.router, prefix="/api")
app.include_router(order_board_routes.admin_router, prefix="/api")
app.include_router(gestor_routes.router, prefix="/api")
app.include_router(ai_credentials_routes.router, prefix="/api")
app.include_router(customer_events_routes.router, prefix="/api")
app.include_router(lgpd_routes.router, prefix="/api")
app.include_router(lgpd_routes.admin_router, prefix="/api")
app.include_router(bi_routes.router, prefix="/api")
app.include_router(store_notifications_routes.router, prefix="/api")
app.include_router(upsells_routes.router, prefix="/api")
app.include_router(agente_whatsapp_routes.router, prefix="/api")
app.include_router(agente_whatsapp_routes.webhook_router, prefix="/api")
app.include_router(whatsapp_gateway_routes.router, prefix="/api")
app.include_router(salao_routes.router, prefix="/api")
app.include_router(salao_page_routes.router, prefix="/api")
app.include_router(gestao_routes.router, prefix="/api")
app.include_router(inventory_routes.router, prefix="/api")
app.include_router(inventory_foundation_routes.router, prefix="/api")
app.include_router(inventory_portions_routes.router, prefix="/api")
app.include_router(inventory_receipts_routes.router, prefix="/api")
app.include_router(inventory_traceability_routes.router, prefix="/api")
app.include_router(preparation_routes.router, prefix="/api")
app.include_router(pcp_routes.router, prefix="/api")
app.include_router(recipe_image_routes.router, prefix="/api")
app.include_router(recipe_composition_routes.router, prefix="/api")
app.include_router(recipe_composition_routes.public_router, prefix="/api")
app.include_router(cmv_routes.router, prefix="/api")
app.include_router(finance_routes.router, prefix="/api")
app.include_router(purchase_requisition_routes.router, prefix="/api")
app.include_router(purchase_quotation_routes.router, prefix="/api")
app.include_router(purchase_receipt_routes.router, prefix="/api")
app.include_router(purchase_dashboard_routes.router, prefix="/api")
app.include_router(marketplace_settlement_routes.router, prefix="/api")
app.include_router(app_finance_routes.router, prefix="/api")
app.include_router(fiscal_routes.router, prefix="/api")
app.include_router(partner_identification_routes.router, prefix="/api")
app.include_router(partner_identification_routes.compat_router, prefix="/api")
app.include_router(print_center_routes.router, prefix="/api")
app.include_router(print_agent_routes.router, prefix="/api")
app.include_router(production_vision_routes.router, prefix="/api")
app.include_router(platform_tenants_routes.router, prefix="/api")
app.include_router(platform_tenants_routes.master_router, prefix="/api")
app.include_router(platform_tenants_routes.host_router, prefix="/api")
app.include_router(company_domains_routes.router, prefix="/api")
app.include_router(platform_users_routes.router, prefix="/api")
app.include_router(platform_settings_routes.router, prefix="/api")
app.include_router(platform_settings_routes.public_router, prefix="/api")
app.include_router(platform_session_routes.router, prefix="/api")
app.include_router(platform_health_routes.router, prefix="/api")
app.include_router(platform_integrations_routes.router, prefix="/api")
app.include_router(platform_jobs_routes.router, prefix="/api")
app.include_router(platform_gateway_routes.router, prefix="/api")
app.include_router(platform_errors_routes.router, prefix="/api")
app.include_router(platform_storage_routes.router, prefix="/api")
app.include_router(platform_backups_routes.router, prefix="/api")
app.include_router(upload_optimized_routes.router)
app.include_router(upload_optimized_routes.router, prefix="/api")

# ── Static files (uploaded images) ───────────────────────────────────────────
# Must be mounted AFTER all route registrations.
os.makedirs("uploads", exist_ok=True)
if not settings.TENANT_UPLOAD_NAMESPACE_ENABLED:
    app.mount("/uploads", CachedStaticFiles(directory="uploads", html=False), name="uploads")
    app.mount("/api/uploads", CachedStaticFiles(directory="uploads", html=False), name="api-uploads")

# ── Health check ──────────────────────────────────────────────────────────────
@app.get("/health", tags=["system"])
def health():
    from backend.core.response import ok
    return ok({"status": "ok", "version": settings.APP_VERSION})


@app.get("/ready", tags=["system"])
def readiness():
    """Readiness probe: the process is ready only when PostgreSQL responds."""
    from sqlalchemy import text
    from backend.core.response import err_msg, ok

    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        return err_msg("Banco de dados indisponivel.", code="DatabaseUnavailable", status_code=503)
    return ok({"status": "ready", "version": settings.APP_VERSION})


# ── Global exception handlers ─────────────────────────────────────────────────

from backend.core.exceptions import DomainError  # noqa: E402
from backend.core.tenant_context import TenantContextError  # noqa: E402

@app.exception_handler(DomainError)
async def domain_error_handler(request, exc: DomainError):
    """Catch any DomainError that escapes a route handler."""
    return JSONResponse(
        status_code=exc.http_status,
        content={
            "success": False,
            "error": {"code": exc.code, "message": exc.message},
        },
    )


@app.exception_handler(TenantContextError)
async def tenant_context_error_handler(request, exc: TenantContextError):
    """Fail closed when a tenant-owned route cannot prove trusted ownership."""
    return JSONResponse(
        status_code=403,
        content={
            "success": False,
            "error": {"code": type(exc).__name__, "message": str(exc)},
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request, exc: Exception):
    """Catch-all for unexpected errors — never expose internals in production."""
    import logging
    from backend.services.platform_operations_common import safe_identifier

    error_logger = logging.getLogger("uvicorn.error")
    request_id = _request_state_identifier(request, "request_id")
    correlation_id = _request_state_identifier(request, "correlation_id")
    exception_type = safe_identifier(
        type(exc).__name__, default="exception", max_length=80
    )
    error_logger.error(
        "Unhandled error type=%s request_id=%s correlation_id=%s",
        exception_type,
        request_id or "unknown",
        correlation_id or "unknown",
    )
    try:
        # Persist with a separate session so a failed request transaction cannot
        # poison error capture. Capture failures are suppressed by both layers.
        with SessionLocal() as error_db:
            from backend.services.platform_errors_service import PlatformErrorService

            PlatformErrorService(error_db).capture_exception(
                exc,
                source="api",
                severity="error",
                error_code="InternalServerError",
                method=request.method,
                path=request.url.path,
                request_id=request_id,
                correlation_id=correlation_id,
                context={"component": "fastapi", "operation": "request"},
            )
    except Exception as capture_exc:
        # Never recurse into this handler or replace the sanitized original 500.
        capture_error_type = safe_identifier(
            type(capture_exc).__name__, default="exception", max_length=80
        )
        error_logger.warning(
            "Unable to persist redacted operational error type=%s "
            "request_id=%s correlation_id=%s",
            capture_error_type,
            request_id or "unknown",
            correlation_id or "unknown",
        )

    response = JSONResponse(
        status_code=500,
        content={
            "success": False,
            "error": {
                "code":    "InternalServerError",
                "message": "Erro interno do servidor. Tente novamente.",
            },
        },
    )
    if request_id:
        response.headers["X-Request-ID"] = request_id
    if correlation_id:
        response.headers["X-Correlation-ID"] = correlation_id
    return response


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.main:app", host="0.0.0.0", port=8000, reload=True)
