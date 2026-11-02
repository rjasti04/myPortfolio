# Technical Specification: Centralized Log Aggregation via ElastiCache and Admin Logs Dashboard

**Related Intent**: [.claude/intents/2026-11-01-admin-logs-elasticache.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-11-01-admin-logs-elasticache.md)  
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

- **R1: Admin-Only Route Protection**  
  `GET /admin/logs` returns `401 Unauthorized` without a valid token, `403 Forbidden` for standard users, and `200 OK` for admin users (`require_admin`).
- **R2: Query & Filtering Contract**  
  `GET /admin/logs` accepts optional query parameters: `service` (enum: `fastapi`, `httpd`, `alembic`, `system`), `level` (enum: `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`), `query` (case-insensitive substring filter), `limit` (int, default 50, max 200), and `cursor` (string stream ID for backward pagination). Returns filtered log items matching criteria.
- **R3: Server-Side Secret Sanitization**  
  Any log message or metadata payload returned by `GET /admin/logs` containing Bearer tokens, passwords, cookies, or AWS secret keys has those values redacted with `[redacted]` before leaving the server.
- **R4: Graceful Degradation / Mock in Development & CI**  
  When `REDIS_URL` is empty, unconfigured, or unreachable, `log_service.py` does not crash or block the application; it returns `{ "status": "unconfigured", "logs": [...] }` with simulated or empty log sets in test/dev mode, allowing tests to run without a live Redis instance.
- **R5: Fluent Bit Configuration Specification**  
  A deployment configuration template (`deploy/fluent-bit/fluent-bit.conf`) is provided that captures systemd units for `fastapi.service` and `httpd.service`, tails `/var/log/httpd/*` and `/var/log/alembic.log`, extracts structured fields (timestamp, service, level, message, metadata), and outputs to Redis Streams (`logs:stream`) with `MAXLEN 50000`.
- **R6: Admin Panel UI Tab & Navigation**  
  In `frontend/admin.html`, an admin-only "Logs" tab button (`#admin-tab-logs`) and panel container (`#admin-panel-logs`) appear only for users with the admin role. Hidden from superusers and normal visitors.
- **R7: Console-Style Log Viewer & Live Tail**  
  `frontend/js/admin-logs.js` implements a monospace console viewer with color-coded severity badges, filter chips for service and level, real-time search filtering, expandable JSON metadata drawer, and a live-tail toggle button (3s/5s auto-polling).
- **R8: Zero XSS / DOMPurify & textContent Compliance**  
  All log lines, timestamps, service names, and metadata rendered in `admin-logs.js` are assigned via `textContent` or built via DOM helper functions (`el(...)`), strictly avoiding `innerHTML`.
- **R9: Design System & Contrast Compliance**  
  Monospace styling, status colors, and dark/light themes use CSS tokens defined in `frontend/styles.css` and `frontend/admin.css` (`--admin-mono`, `--border`, `--text`, `--status-*`).
- **R10: Automated Test Coverage**  
  Unit tests in `tests/backend/test_admin_logs.py` verify R1, R2, R3, and R4. Frontend tests in `frontend/tests/admin-logs.test.js` verify R6, R7, and R8.

---

## 1. Architectural Impact & Component Overview

- **Impacted Layers**:
  - [x] Frontend Admin SPA (`frontend/admin.html`, `frontend/admin.css`, `frontend/js/admin.js`, `frontend/js/admin-logs.js`)
  - [x] Backend API (`server/routes/admin_log_routes.py`, `server/services/log_service.py`, `server/schemas/admin_logs.py`)
  - [x] Server Configuration & Dependencies (`server/config/settings.py`, `server/requirements.in`, `server/requirements.txt`)
  - [x] Host / Deployment Assets (`deploy/fluent-bit/fluent-bit.conf`, `.github/workflows/deploy.yml`)
  - [ ] Database Schema (No PostgreSQL schema migration needed; ElastiCache Redis Streams is an in-memory sliding window).

---

## 2. API Contract & Schemas

### Route: `GET /admin/logs`
- **Guard Tier**: Tier 1 (Admin Only) via `require_admin` dependency.
- **Query Parameters**:
  - `service`: `Optional[Literal["fastapi", "httpd", "alembic", "system"]]` = None
  - `level`: `Optional[Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]]` = None
  - `query`: `Optional[str]` = Query(None, max_length=200)
  - `limit`: `int` = Query(default=50, ge=1, le=200)
  - `cursor`: `Optional[str]` = Query(default=None)
  - `direction`: `Literal["prev", "next"]` = "prev"

### Schemas (`server/schemas/admin_logs.py`)
```python
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogService = Literal["fastapi", "httpd", "alembic", "system"]

class LogItem(BaseModel):
    id: str = Field(..., description="Redis stream entry ID (timestamp-seq)")
    timestamp: datetime = Field(..., description="ISO 8601 UTC timestamp")
    service: LogService = Field(..., description="Originating service")
    level: LogLevel = Field(..., description="Standardized severity level")
    message: str = Field(..., description="Sanitized log message")
    host: Optional[str] = Field(default=None, description="Host or EC2 instance ID")
    raw: Optional[Dict[str, Any]] = Field(default=None, description="Additional structured metadata")

class AdminLogsResponse(BaseModel):
    status: Literal["connected", "unconfigured", "empty", "error"]
    stream: str = "logs:stream"
    total_buffered: int = 0
    next_cursor: Optional[str] = None
    has_more: bool = False
    logs: List[LogItem] = []
```

### Error Responses
- `401 Unauthorized`: Missing or invalid Bearer JWT.
- `403 Forbidden`: Authenticated user lacks `admin` role.
- `422 Unprocessable Entity`: Invalid query parameters or limit out of bounds.

---

## 3. Database Schema & Migration Plan
- **Database Model**: None. Redis Streams is external to PostgreSQL and requires no Alembic migration.
- **Redis Schema**:
  - Key: `logs:stream`
  - Data Type: Stream (`XADD`)
  - Retention: `MAXLEN ~ 50000` (~25–35MB RAM).
  - Field Structure:
    - `timestamp`: string (ISO 8601 UTC)
    - `service`: string (`fastapi` | `httpd` | `alembic` | `system`)
    - `level`: string (`DEBUG` | `INFO` | `WARNING` | `ERROR` | `CRITICAL`)
    - `message`: string (log line)
    - `host`: string (hostname)
    - `raw`: string (JSON-encoded extra fields / context)

---

## 4. Frontend Implementation & DOM Contract

- **Module**: `frontend/js/admin-logs.js` exporting `createLogs(panelNode, options)`.
- **Integration**:
  - Registered in `frontend/js/admin.js` in `TABS` array and `ADMIN_ONLY_TABS` set.
  - Tab button `#admin-tab-logs` and tabpanel `#admin-panel-logs` added in `frontend/admin.html`.
- **UI Components**:
  - **Toolbar**:
    - Service selector chip group: `All`, `fastapi`, `httpd`, `alembic`, `system`.
    - Level selector chip group: `All`, `INFO+`, `WARN+`, `ERROR`.
    - Live tail toggle button with play/pause icons (`fa-play`, `fa-pause`).
    - Search field input with debounced filtering.
    - Clear / Reset filters button.
  - **Console Viewport**:
    - Monospace scrolling container (`--admin-mono`).
    - Virtualized or paginated log lines.
    - Clickable log row expanding to a collapsible JSON metadata drawer.
  - **Empty & Error States**:
    - Informative empty state when no logs match filters.
    - Notice card when ElastiCache is unconfigured (`status === "unconfigured"`).

---

## 5. Security & Rate Limiting Review

- [x] **Authentication Guard**: `require_admin` dependency on all `/admin/logs` routes.
- [x] **Sanitization Engine**: Server-side redactor replaces API keys, passwords, authorization tokens, and cookie strings with `[redacted]`.
- [x] **Rate Limiting**: Standard in-memory rate limiting applied to `/admin/logs` (e.g. 60 requests/minute per admin IP) to avoid polling abuse.
- [x] **CSP Invariants**: `admin.html` uses `script-src 'self'`. No inline script changes; `scripts/check_csp_hashes.py` remains intact.

---

## 6. Verification & Test Plan

| Requirement | Test / Gate | Check Command |
| :--- | :--- | :--- |
| **R1** (Auth Protection) | `tests/backend/test_admin_logs.py::test_admin_logs_auth_guards` | `PYTHONPATH=. pytest tests/backend/test_admin_logs.py` |
| **R2** (Query & Filtering) | `tests/backend/test_admin_logs.py::test_admin_logs_filtering` | `PYTHONPATH=. pytest tests/backend/test_admin_logs.py` |
| **R3** (Secret Sanitization)| `tests/backend/test_admin_logs.py::test_admin_logs_redaction` | `PYTHONPATH=. pytest tests/backend/test_admin_logs.py` |
| **R4** (Unconfigured Handling) | `tests/backend/test_admin_logs.py::test_admin_logs_unconfigured_redis` | `PYTHONPATH=. pytest tests/backend/test_admin_logs.py` |
| **R5** (Fluent Bit Spec) | Configuration file syntax validation | `grep -E "logs:stream|systemd|tail" deploy/fluent-bit/fluent-bit.conf` |
| **R6** (Admin Tab Visibility) | `frontend/tests/admin-logs.test.js::test_admin_logs_tab_visibility` | `npm test` |
| **R7** (Log Viewer & Live Tail)| `frontend/tests/admin-logs.test.js::test_admin_logs_console_rendering` | `npm test` |
| **R8** (DOM textContent / No XSS)| `frontend/tests/admin-logs.test.js::test_admin_logs_xss_safety` | `npm test` |
| **R9** (Lint & Style) | ESLint & Stylelint | `npm run lint` |
| **R10** (All Gates) | Full CI quality gates | `npm test && PYTHONPATH=. pytest` |

---

## 7. Delivery Plan

1. **Step 1: Configuration & Schemas (Backend)**  
   - Files: `server/config/settings.py`, `server/schemas/admin_logs.py`  
   - Actions: Define `REDIS_URL` setting with fallback; create Pydantic schemas for `LogItem` and `AdminLogsResponse`.  
   - Closes: R2.

2. **Step 2: Log Service & Redaction Engine (Backend)**  
   - Files: `server/services/log_service.py`  
   - Actions: Implement Redis connection pooling with `redis.asyncio`, stream reader (`XREVRANGE`), in-memory filter fallbacks, and regex credential scrubber.  
   - Closes: R2, R3, R4.

3. **Step 3: Admin Log API Route (Backend)**  
   - Files: `server/routes/admin_log_routes.py`, `server/main.py`  
   - Actions: Register `/admin/logs` with `require_admin` guard and rate limiting.  
   - Closes: R1.

4. **Step 4: Fluent Bit Host Configuration (Deploy / Infrastructure)**  
   - Files: `deploy/fluent-bit/fluent-bit.conf`, `deploy/fluent-bit/parsers.conf`  
   - Actions: Add production-ready Fluent Bit configuration for Amazon Linux EC2.  
   - Closes: R5.

5. **Step 5: Admin Panel Markup & Navigation (Frontend)**  
   - Files: `frontend/admin.html`, `frontend/js/admin.js`  
   - Actions: Add "Logs" tab button and panel container; update tab routing and role permissions.  
   - Closes: R6.

6. **Step 6: Admin Logs UI Component (Frontend)**  
   - Files: `frontend/js/admin-logs.js`, `frontend/admin.css`  
   - Actions: Implement console viewport, filtering controls, search box, live tailing toggle, and expandable metadata drawer using design tokens.  
   - Closes: R7, R8, R9.

7. **Step 7: Automated Tests & Verification**  
   - Files: `tests/backend/test_admin_logs.py`, `frontend/tests/admin-logs.test.js`  
   - Actions: Implement comprehensive unit tests and run all repository quality gates.  
   - Closes: R10.

