import asyncio
import os
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from server.routes import (
    admin_contact_routes,
    admin_log_routes,
    admin_routes,
    analytics_routes,
    chat_routes,
    contact_routes,
    session_routes,
    event_routes,
    auth_routes,
    hunter_ai_routes,
    hunter_automation_routes,
    hunter_discovery_routes,
    hunter_export_routes,
    hunter_insights_routes,
    hunter_language_routes,
    hunter_network_routes,
    hunter_prep_routes,
    hunter_routes,
    hunter_sponsor_routes,
    quant_routes,
    system_routes,
    theme_routes,
    dev_routes,
)
from server.config import settings
from server.config.settings import origins, CORS_ORIGIN_REGEX
from server.db.database import engine
from server.middlewares.body_size import BodySizeLimitMiddleware
from server.middlewares.rate_limit import RateLimitMiddleware
from server.middlewares.request_id import RequestIDMiddleware
from server.middlewares.server_timing import ServerTimingMiddleware
from server.services import kafka_stream, log_service
from server.services.auth_service import run_account_purger
from server.services.contact_service import run_contact_retention
from server.services.hunter import autopilot as hunter_autopilot
from server.services.hunter import broker as hunter_broker
from server.services.hunter import discovery as hunter_discovery
from server.services.hunter import mail_sync as hunter_mail_sync
from server.services.hunter import retention as hunter_retention
from server.services.quant import alerts as quant_alerts
from server.services.quant import limits as quant_limits
from server.utils.logging_config import setup_logging

# Every module logs through structlog, but nothing ever called this, so the
# library ran on its defaults and LOG_LEVEL did nothing. Configuring it here
# turns the application's logs into the JSON the aggregator expects.
setup_logging()
logger = logging.getLogger("server.main")


async def _cancel_all(tasks: list[asyncio.Task]) -> None:
    """Cancels background tasks and waits for them to unwind."""
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting up rjWebApp FastAPI service...")

    # The ingest pipeline runs as two long-lived tasks: a consumer that pulls
    # from Kafka (falling back to the simulator when unconfigured) and a flusher
    # that drains the write buffer on a timer. Both were previously defined but
    # never scheduled, which left the Kafka stage of the pipeline inert and any
    # sub-BATCH_SIZE buffer unwritten.
    background: list[asyncio.Task] = []
    if os.getenv("TESTING", "").lower() != "true":
        background.append(asyncio.create_task(kafka_stream.run_kafka_consumer(), name="kafka-consumer"))
        background.append(asyncio.create_task(kafka_stream.periodic_flusher(), name="batch-flusher"))
        background.append(asyncio.create_task(kafka_stream.run_pg_fanout(), name="pg-fanout"))
        # Soft-deleted accounts past their reactivation window. Nothing ran this
        # before, so "scheduled for deletion" deleted nothing.
        background.append(asyncio.create_task(run_account_purger(), name="account-purger"))
        # Stored contact messages are deleted 365 days after they arrived.
        background.append(asyncio.create_task(run_contact_retention(), name="contact-retention"))
        # Hunter (ADR-027): mailbox polling for connected staff users, and the
        # retention sweeps that null mail excerpts and delete spent codes.
        background.append(asyncio.create_task(hunter_mail_sync.run_mail_sync(), name="hunter-mail-sync"))
        background.append(asyncio.create_task(hunter_retention.run_retention(), name="hunter-retention"))
        # Hunter Phase 2, delivered dark: the scheduler runs only with the
        # worker switched on, and the secrets broker only with a socket to
        # serve (R51, R62). Board polling has no switch of its own (R77).
        if settings.HUNTER_WORKER_ENABLED:
            background.append(asyncio.create_task(hunter_autopilot.run_autopilot(), name="hunter-autopilot"))
        if settings.HUNTER_BROKER_SOCKET:
            background.append(asyncio.create_task(hunter_broker.serve(), name="hunter-broker"))
        background.append(asyncio.create_task(hunter_discovery.run_discovery(), name="hunter-discovery"))
        # Quant (ADR-035, R95, R111): keep the API's half of the paper-trading gate
        # fresh for the worker (a lease, refreshed each minute), dark or not - going
        # dark, or stopping the API, disarms it.
        background.append(asyncio.create_task(quant_limits.run_arming_publisher(), name="quant-arming"))
        # Quant (ADR-035, R72), dark until its flag is set: the watcher that
        # emails the owner the worker's alerts and raises its own when the
        # worker's heartbeat stops during market hours.
        if settings.QUANT_ENABLED:
            background.append(asyncio.create_task(quant_alerts.run_alert_watcher(), name="quant-alert-watcher"))
        # Vector's redis sink cannot trim, so the Logs tab's buffer is bounded
        # here (D6). LOGS_REDIS_URL=off means there is no buffer to trim.
        if log_service.logs_configured():
            background.append(asyncio.create_task(log_service.run_log_trimmer(), name="log-trimmer"))
        logger.info("Pipeline workers started: %s", [t.get_name() for t in background])

    try:
        yield
    finally:
        logger.info("Shutting down rjWebApp FastAPI service...")
        await _cancel_all(background)
        # Drain whatever the flusher had not yet written.
        await kafka_stream.save_batch()
        await kafka_stream.drain_background_tasks()
        await engine.dispose()

app = FastAPI(
    title="rjWebApp API",
    description="Backend API for Rajeev Jasti's portfolio website featuring Bedrock AI, Analytics, and Auth.",
    version="2.0.0",
    lifespan=lifespan,
)

# Middleware stack. `add_middleware` prepends, so the LAST registration here is
# the OUTERMOST layer at request time; these calls read innermost-first.
#
# The rate limiter, the body-size cap and the request-ID tagger were all
# implemented but never registered, which left the API with no request
# throttling, no body ceiling (`MAX_BODY_BYTES` was dead config) and
# `request_id=unknown` on every structured log line.

# Innermost: measures handler work only, not time spent in the layers above.
app.add_middleware(ServerTimingMiddleware)
app.add_middleware(BodySizeLimitMiddleware)
app.add_middleware(RateLimitMiddleware)

# Above the limiter, so 413/429 replies still carry CORS headers and the
# browser can read the status instead of reporting an opaque network error.
# `origins` comes from settings, which honours CORS_ORIGINS and always appends
# the production domains; main.py used to hardcode a divergent list.
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=CORS_ORIGIN_REGEX or None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Server-Timing is not a CORS-safelisted response header, so the browser
    # cannot read it cross-origin unless it is explicitly exposed. The two
    # Hunter ones are the export's filename and its "cut at 5,000 rows" flag.
    expose_headers=["Server-Timing", "X-Request-ID", "Content-Disposition", "X-Hunter-Truncated"],
)

# Outermost, so every response - including one rejected by the limiter - is
# tagged and correlatable in the logs.
app.add_middleware(RequestIDMiddleware)

# Register Routers under both /api and root / for dual-prefix resilience
routers = [
    admin_routes.router,
    admin_log_routes.router,
    # The owner's contact inbox; admin-only on every route.
    admin_contact_routes.router,
    analytics_routes.router,
    analytics_routes.app_router,
    chat_routes.router,
    contact_routes.router,
    session_routes.router,
    event_routes.router,
    auth_routes.router,
    # Before `hunter_routes`: its `GET /applications/{application_id}` would
    # otherwise take `GET /applications/export`.
    hunter_export_routes.router,
    hunter_routes.router,
    hunter_routes.callback_router,
    hunter_automation_routes.router,
    hunter_discovery_routes.router,
    # Phase 3 (spec §2.1b): each staff-only on the router, like the four above.
    hunter_insights_routes.router,
    hunter_network_routes.router,
    hunter_prep_routes.router,
    hunter_sponsor_routes.router,
    hunter_language_routes.router,
    # A user's own Bedrock API keys (ADR-030); staff-only on the router.
    hunter_ai_routes.router,
    # Quant (ADR-035): admin-only on the router; every route 404s unless QUANT_ENABLED.
    quant_routes.router,
    # The site default theme (ADR-033): an anonymous GET and the admin's writes.
    theme_routes.router,
    theme_routes.admin_router,
    system_routes.router,
]

if os.getenv("TESTING", "").lower() == "true" or os.getenv("ALLOW_DEV_SEED", "").lower() == "true":
    routers.append(dev_routes.router)

for router in routers:
    app.include_router(router, prefix="/api")
    # The same routers are mounted again at the root. Whether Apache strips the
    # /api prefix before proxying decides which of the two actually serves
    # production, and dropping either without knowing would be an outage, so
    # both stay. The root copy is kept out of the schema: it made /openapi.json
    # advertise 66 paths for 33 endpoints and made FastAPI warn about duplicate
    # operation ids on every start. Routing is unchanged.
    app.include_router(router, include_in_schema=False)

# NOTE: /health and /api/health are served by system_routes -> system_controller
# .health_check, which also verifies the database connection. An app-level
# handler for the same paths used to sit here; it was shadowed by the router
# (registered first, so it matched first) and never executed.
