# Intent: Centralized Log Aggregation via ElastiCache and Admin Logs Dashboard

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [ ] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Operational observability, security audits, personal utility)
- **Problem Statement**:
  Operational logs from EC2 services (FastAPI application logs, Apache HTTPD access/error logs, Alembic database migration outputs, and systemd OS logs) are currently siloed in local log files or journald on the EC2 host. The owner has no centralized way to inspect, search, or filter live or historical service logs from within the web portfolio Admin Panel without SSHing into the EC2 instance.

## 2. Goal
Provide a secure, centralized logging infrastructure and an interactive Admin Panel dashboard tab that enables the site owner to view, live-tail, filter, and search structured logs across FastAPI, HTTPD, Alembic, and OS services. Logs are shipped from the EC2 instance by a Fluent Bit daemon into an Amazon ElastiCache (Redis) stream buffer, exposed via an authenticated admin backend endpoint (`GET /admin/logs`), and displayed in a high-performance console-style log viewer built with vanilla ES modules.

## 3. Scope & Non-Goals
- **In Scope**:
  - EC2 log collection specification & configuration (Fluent Bit daemon collecting systemd journal units for `fastapi.service`, `httpd.service`, `alembic` CLI logs, and system logs, forwarding to Redis Streams).
  - FastAPI logging service (`server/services/log_service.py`) and schemas (`server/schemas/admin_logs.py`) querying ElastiCache Redis Streams (`logs:stream`) with fallback/mock handling when Redis is unconfigured (enabling tests and local dev without Redis).
  - Backend admin route `GET /admin/logs` guarded with `require_admin` dependency and automatic server-side secret/credential masking (Bearer tokens, passwords, cookies).
  - Admin Panel UI tab ("Logs") in `frontend/admin.html` and `frontend/js/admin-logs.js` featuring console styling, auto-refresh / live tail toggle, service filter chips, log level filter chips, free-text search, and expandable log metadata drawer.
  - Design system styling in `frontend/admin.css` using CSS custom properties (tokens) and WCAG 2.2 AA accessible controls.
  - Full test coverage for backend API routes and frontend unit tests for the logs panel.
- **Explicit Non-Goals**:
  - Multi-terabyte long-term cold storage or OLAP log analytics (Redis Streams serves as a sliding-window circular buffer capped at ~50,000 entries; cold storage to S3 is out of scope).
  - OpenSearch / Elasticsearch deployment (ElastiCache Redis chosen for cost efficiency and low complexity).
  - Granting non-admin users or anonymous visitors access to server logs.
  - Using any third-party frontend logging widgets, charting frameworks, or external CSS/JS libraries (ADR-001, ADR-016).

## 4. Decisions
- **D1: Storage Backend**: Amazon ElastiCache Redis / Valkey using Redis Streams (`logs:stream`) capped at `MAXLEN ~ 50000`.
  - *Alternative rejected*: Amazon OpenSearch Service. Rejected due to high baseline hourly cluster cost (~$30–$60+/mo) compared to shared or serverless ElastiCache/Redis and personal portfolio scale.
- **D2: Log Shipper**: Fluent Bit daemon on EC2.
  - *Alternative rejected*: Direct FastAPI Redis logging handler + separate HTTPD tailer. Rejected because direct FastAPI logging couples application request lifecycle to Redis latency and fails to capture HTTPD access crashes or Alembic CLI execution.
- **D3: Admin Panel Live Monitoring UX**: Polling-based auto-refresh (3s/5s) with pause/play toggle.
  - *Alternative rejected*: Full WebSocket or persistent SSE connection for logs. Polling matches existing Admin Panel architecture (`admin-overview.js`, `admin-visitors.js`), handles network interruptions gracefully, and simplifies backend connection management without unbounded connection leaks.
- **D4: Data Sanitization**: Strict server-side redaction of Bearer tokens, passwords, and sensitive headers before serializing log records to JSON.
  - *Alternative rejected*: Client-side sanitization. Sensitive data must never transit the network to the browser.

## 5. Constraints & Compliance
- **ADR-001**: Pure vanilla ES modules. `admin-logs.js` built using `admin-ui.js` DOM helpers and native events.
- **ADR-016**: Zero third-party asset requests. All icons use the vendored Font Awesome subset (`fa-file-lines`, `fa-play`, `fa-pause`, `fa-filter`, `fa-search`, `fa-circle-info`, `fa-triangle-exclamation`).
- **ADR-024 / docs/DESIGN.md**: Strict use of design system tokens (`--admin-mono`, `--border`, `--text`, `--status-*`).
- **CSP Compliance**: No inline scripts; DOM creation strictly through `textContent` and `createElement` (`el(...)`), strictly no `innerHTML`.

## 6. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [x] **Database / Migrations**: No schema change required (Redis Streams is an external cache/stream).
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 7. Risks & Mitigations
- **Redis Outage / Unconfigured Environment**: If ElastiCache is unreachable or unconfigured (such as in CI or local dev), the API returns `"status": "unconfigured"` with graceful error reporting; it never crashes FastAPI startup or requests.
- **Log Flooding / Memory Exhaustion in Redis**: Capped stream with approximate trimming (`XADD logs:stream MAXLEN ~ 50000`) guarantees bounded memory footprint (~25–35MB RAM max).
- **Sensitive Credential Leakage in Logs**: Server-side masking regex scrubs `Authorization`, `Bearer`, `Cookie`, `password`, `secret`, and `token` patterns before transmitting to the client.

