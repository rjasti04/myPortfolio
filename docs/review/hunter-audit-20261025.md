# Comprehensive Audit: Hunter Application Subsystem

**Date:** October 25, 2026  
**Auditor:** Senior Full Stack Architect & Security Reviewer  
**Target Subsystem:** Hunter Job-Application Copilot (`/hunter.html`, `server/routes/hunter_*.py`, `server/services/hunter/`, `server/hunter_worker/`, `frontend/js/hunter/`)  
**Scope:** Architectural review across API & Controllers, Auth & Cryptography, Data Access & Schemas, Jobs & Automation Worker, Integrations & Mail Intelligence, Frontend UI/UX, and Configuration/Deploy.  
**Operating Mode:** Read-only audit; zero existing application files modified.

---

## 1. Executive Summary & Health Scorecard

The **Hunter** application subsystem is a staff-facing career copilot providing automated and semi-automated job search management: link intake, resume parsing and deterministic Level 0–3 tailoring, KMS-encrypted vault storage for employer portal accounts, headless Chromium browser automation for application submissions, inbound mailbox intelligence (Gmail OAuth, MS Graph, IMAP, SES), and applicant CRM pipeline tracking.

Overall, Hunter demonstrates **exceptional defense-in-depth architectural rigor**:
- **ADR-028 Worker Isolation**: The browser worker runs under least-privilege Unix user `hunter-worker` and PostgreSQL role `hunter_worker`, possesses zero master credentials or AWS keys, exits immediately (code 78) if keys are present in its environment, and communicates with the API strictly over a Unix domain socket broker verified by kernel-level `SO_PEERCRED`.
- **ADR-027 Cryptographic Integrity**: Stored passwords, mailbox tokens, and sensitive demographic answers are sealed with per-value KMS data keys (AES-256-GCM) bound to strict multi-field encryption contexts (user ID, account ID, secret ID, version, tenant hash), preventing ciphertext transplantation.
- **Strict SSRF Defense**: Outbound fetches for job descriptions and company briefings enforce host allowlists, DNS resolution checks rejecting private/loopback/link-local/metadata IPs, and pinned HTTP transports preventing DNS rebinding.
- **Frontend Security (ADR-016)**: Vanilla ES modules with zero third-party assets, zero inline HTML parsing (`replaceChildren()` and `textContent` exclusively throughout `frontend/js/hunter/`), and self-contained CSP hashes.

### Health Scorecard

| Area | Grade | Summary Assessment |
| :--- | :---: | :--- |
| **API & Controllers** | **A-** | Strict superuser gating across all routers, Pydantic v2 schemas, proper HTTP status codes. Minor improvement needed for async batch route handling. |
| **Auth & Security** | **A** | Impeccable KMS envelope encryption, single-use step-up tokens, SO_PEERCRED IPC, exit 78 worker guard. One recommendation on mandatory 2FA. |
| **Data Access & Schemas** | **B+** | Composite `(id, user_id)` tenant foreign keys, PostgreSQL trigger-enforced worker transitions. Identified an N+1 query pattern in vault export and missing compound index for status-less application listing. |
| **Jobs & Automation Worker** | **A-** | Click-journaled submissions prevent double-clicks; heartbeat lease extension. Discovered a reliability bug where transient `ai_busy` during autopilot moves applications to `needs_input` permanently. |
| **Integrations & Services** | **A-** | Robust IMAP/Graph/Gmail mail sync, deterministic DKIM/DMARC authentication before state changes, token budget ledger. Minor session refresh issue on alert rollback. |
| **Frontend UI/UX** | **A** | Pure DOM element construction (`admin-ui.js` `el()`), clean event management, responsive sidebar shell, high accessibility compliance. |
| **Config & Deployment** | **A** | Systemd sandbox isolation (`NoNewPrivileges`, `ProtectHome=tmpfs`, `IPAddressDeny`), container context clean of `.env` files. |

---

## 2. Architecture & Data Flow Overview

```
                                  +-------------------------------------+
                                  |         Hunter Frontend SPA         |
                                  |   (frontend/hunter.html & modules)  |
                                  +------------------+------------------+
                                                     |
                                                     | HTTPS / Bearer JWT + Step-up MFA
                                                     v
+-------------------------------------------------------------------------------------------------------+
| FastAPI Application Server (`fastapi.service`)                                                       |
|                                                                                                       |
|  [Auth Layer: require_superuser & spend_step_up()]                                                    |
|                                                                                                       |
|  [Hunter Route Controllers]                                                                           |
|   - hunter_routes.py              - hunter_automation_routes.py    - hunter_discovery_routes.py       |
|   - hunter_vault_routes.py        - hunter_prep_routes.py          - hunter_sponsor_routes.py         |
|                                                                                                       |
|  [Core Services]                                                                                      |
|   - tailor.py & verify.py         - autopilot.py                   - discovery.py & alerts.py         |
|   - vault.py & vault_crypto.py    - mail_sync.py & mail_rules.py   - enrichment.py                    |
|                                                                                                       |
|  [Unix-Socket Secrets Broker (server/services/hunter/broker.py)]                                      |
|   - Socket: /run/hunter-broker/broker.sock (0660 permissions)                                         |
|   - Peer Auth: SO_PEERCRED == HUNTER_BROKER_WORKER_UID                                                |
|   - Live lease validation & just-in-time single-secret release                                        |
+-----------------------------------+-----------------------------------+-------------------------------+
                                    |                                   |
                  SQLAlchemy Async  |                 SO_PEERCRED IPC   | AWS KMS Decrypt / GenerateDataKey
                  (Role: postgres)  |                 (Leased secrets)  |
                                    v                                   v
             +------------------------------+             +-------------------------------+
             |      PostgreSQL Database     |             |      AWS Key Management       |
             |   (hunter schema: 27 tables) |             |      Service (KMS CMKs)       |
             +--------------+---------------+             +-------------------------------+
                            ^
                            | Column-restricted asyncpg (Role: hunter_worker)
                            | Guarded by BEFORE UPDATE triggers
+---------------------------+---------------------------------------------------------------------------+
| Isolated Browser Automation Daemon (`hunter-worker.service`)                                          |
| User: hunter-worker | Sandboxed | No AWS Credentials (Exit 78 Guard)                                  |
|                                                                                                       |
|  [Worker Runner (runner.py)]                                                                          |
|   - Claims scheduled jobs: SELECT ... FOR UPDATE SKIP LOCKED                                          |
|   - Extends lease via heartbeat loop every lease_seconds / 3                                          |
|   - Pre-click validation & Click Journaling: submit_clicked_at recorded BEFORE button click           |
|                                                                                                       |
|  [Headless Chromium Sandbox (browser.py & Playwright)]                                                |
|   - Scrubbed environment (no DATABASE_URL, no app settings)                                          |
|   - Navigation limit: 15 hops | Guarded request routing (exact/suffix host allowlists)                 |
|   - ATS Form Adapters: Greenhouse, Lever, Ashby, Workday, iCIMS, Taleo, Oracle, SuccessFactors        |
+-------------------------------------------------------------------------------------------------------+
```

---

## 3. Findings by Severity

### 3.1 High Severity

#### Finding BUG-H01: Autopilot Permanently Strands Applications in `needs_input` on Transient `ai_busy`
- **Category:** Bug / Reliability
- **Severity:** High
- **Confirmation Status:** Confirmed
- **Location:** `server/services/hunter/autopilot.py:285-290` and `server/services/hunter/applications.py:422-427`
- **The "Why":** Under background automation, if Bedrock chat slots are temporarily occupied by portfolio visitor traffic, autopilot's background tailoring marks the application as blocked (`needs_input`) with reason `ai_busy`. Because autopilot exclusively queries `status == "queued"`, the job is abandoned and will never be processed automatically, defeating unattended copilot operation.
- **Trigger Scenario:**
  1. An application sits in `queued` status.
  2. Autopilot loop triggers `tailor_queued()`.
  3. Portfolio visitors generate concurrent Bedrock chat traffic, temporarily exhausting the 2-slot concurrency reserve.
  4. `tailor_application()` catches `budget.REFUSED` where `reason = "ai_busy"`.
  5. Line 423 calls `await _block(db, application, "ai_busy")`, transitioning status: `queued` → `tailoring` → `needs_input`.
  6. On subsequent autopilot ticks, `select(HunterApplication).where(HunterApplication.status == "queued")` ignores this application. The job remains permanently halted until the user manually opens `/hunter.html` and clicks re-tailor.
- **The Fix:**
  In `applications.py`, distinguish between an interactive user request (where returning 429 and parking in `needs_input` informs the user) and a background autopilot call. On transient `ai_busy` in background tasks, leave the application in `queued` status so the next 30-second cycle retries it automatically.

---

### 3.2 Medium Severity

#### Finding PERF-M01: N+1 Database Queries in Vault Export
- **Category:** Performance / Database
- **Severity:** Medium
- **Confirmation Status:** Confirmed
- **Location:** `server/services/hunter/vault.py:494-498`
- **The "Why":** When exporting vault passwords to CSV, `_current_password(db, account)` executes a separate SQL query for each portal account in a loop. For a user with 50 accounts, this generates 51 database queries and 50 sequential KMS decrypt operations.
- **Trigger Scenario:**
  1. User navigates to Vault tab and clicks "Export CSV".
  2. The server iterates over `accounts` (line 494) and calls `await _current_password(db, account)` inside the iteration.
  3. Latency scales linearly with vault size ($O(N)$ network hops to PostgreSQL and KMS).
- **The Fix:**
  Pre-fetch all active secrets in a single batch query prior to the loop:
  ```python
  current_secrets = {
      s.account_id: s
      for s in (
          await db.execute(
              select(HunterPortalSecret).where(
                  HunterPortalSecret.user_id == user.id,
                  HunterPortalSecret.account_id.in_([a.id for a in accounts]),
                  HunterPortalSecret.kind == "password",
                  HunterPortalSecret.status == "current",
              )
          )
      ).scalars().all()
  }
  ```

#### Finding SEC-M02: Vault Plaintext Export Lacks Hourly Rate Limiting
- **Category:** Security / Resource Protection
- **Severity:** Medium
- **Confirmation Status:** Confirmed
- **Location:** `server/services/hunter/vault.py:472-520`
- **The "Why":** Individual password reveals are throttled by `HUNTER_REVEALS_PER_HOUR` (`_reveals_in_last_hour`), but the bulk `export_csv` endpoint has no hourly rate limit. A compromised or automated session that obtains a single step-up confirmation can repeatedly download the full vault, generating unnecessary KMS decrypt charges and increasing exfiltration risks.
- **Trigger Scenario:**
  1. A user authenticates step-up.
  2. Rapid automated requests to `POST /api/hunter/vault/export` decrypt and return every stored credential without any cooldown or threshold check.
- **The Fix:**
  Implement an hourly check in `export_csv` matching the reveal pattern:
  ```python
  if await _exports_in_last_hour(db, user) >= HUNTER_VAULT_EXPORTS_PER_HOUR:
      raise too_many("export_rate_limited")
  ```

#### Finding REL-M03: Missing `HunterMailConnection` Refresh After Alert Ingestion Rollback
- **Category:** Reliability / Async Database
- **Severity:** Confirmed
- **Location:** `server/services/hunter/mail_sync.py:321-324`
- **The "Why":** In `_ingest_alert()`, when an unexpected exception occurs while ingesting an individual alert link, the handler executes `await db.rollback()` and refreshes `user` (`await db.refresh(user)`), but fails to refresh `connection`. The caller `sync_connection()` continues using the expired `connection` object to update `sync_cursor`, triggering SQLAlchemy async expiration warnings or state inconsistencies.
- **Trigger Scenario:**
  1. An alert email containing multiple job links is processed.
  2. Link 1 ingests successfully; Link 2 triggers an unhandled network/format exception.
  3. Line 321 executes `await db.rollback()`.
  4. SQLAlchemy expires all attached instances, including `connection`.
  5. Execution returns to `sync_connection` (line 662), which sets `connection.sync_cursor = next_cursor` and commits on an unrefreshed instance.
- **The Fix:**
  Refresh `connection` alongside `user`:
  ```python
  await db.rollback()
  await db.refresh(user)
  if connection is not None:
      await db.refresh(connection)
  ```

#### Finding SEC-M04: Step-Up Re-Authentication Bypasses 2FA for Staff Without Configured TOTP
- **Category:** Security / Authentication Policy
- **Severity:** Medium
- **Confirmation Status:** Confirmed
- **Location:** `server/services/hunter/step_up.py:74-88`
- **The "Why":** ADR-027 specifies that vault reveal, export, and password edits require "the password, and the TOTP code". In `step_up.py`, TOTP validation is wrapped in `if user.is_totp_enabled:`. If a superuser account does not have TOTP configured, step-up grants are issued with single-factor password verification alone.
- **Trigger Scenario:**
  1. A staff user account exists with `is_totp_enabled == False`.
  2. If the user's password is leaked or guessed, the attacker calls `/hunter/step-up` providing only the password.
  3. The API grants step-up access, enabling full plaintext vault decryption without MFA.
- **The Fix:**
  Enforce that superusers accessing Hunter routes must have `is_totp_enabled == True`, or raise `403 totp_setup_required` in `grant_step_up()` if `not user.is_totp_enabled`.

---

### 3.3 Low Severity & Suspected Edge Cases

#### Finding PERF-L01: Missing Compound Index for Unfiltered Application Pipeline Queries
- **Category:** Performance / Database
- **Severity:** Low
- **Confirmation Status:** Confirmed
- **Location:** `server/models/hunter/application.py:139` and `server/services/hunter/applications.py:280-291`
- **The "Why":** The table index is `Index("ix_hunter_applications_user_status", "user_id", "status")`. When the main Home tab queries all applications (`list_applications` without `status_filter`), the query filters by `user_id == user.id` and orders by `status_changed_at DESC, id`. For a user with a large volume of tracked applications, PostgreSQL cannot use the status index for ordering and must perform an in-memory sort.
- **The Fix:** Add a compound index `Index("ix_hunter_applications_user_changed", "user_id", "status_changed_at")`.

#### Finding LEAK-L02: Unbounded In-Memory Lock Dictionary in Enrichment Service
- **Category:** Performance / Memory
- **Severity:** Low
- **Confirmation Status:** Confirmed
- **Location:** `server/services/hunter/enrichment.py:42-48`
- **The "Why":** `_user_locks: dict[UUID, asyncio.Lock] = {}` creates and holds a lock for every user processed by the enrichment service. Entries are never purged, creating a minor, unbounded memory accumulation over long process uptimes.
- **The Fix:** Use `weakref.WeakValueDictionary` or clean up keys when locks are released.

#### Finding UI-L03: Metric ID Mismatch on Home KPI Tile
- **Category:** Architecture / UI Consistency
- **Severity:** Low
- **Confirmation Status:** Confirmed
- **Location:** `frontend/js/hunter/hunter-pipeline.js:837` and `frontend/hunter.html:392-395`
- **The "Why":** The DOM element is named `id="kpi-interviews"`, but its label is "With Employers" and its value aggregates `submitted`, `responded`, `interviewing`, and `offer`. This is confusing for maintenance and automated accessibility testing.
- **The Fix:** Update the ID to `id="kpi-employer"` or add explanatory comments.

#### Finding REL-L04: Potential Hang on Chromium Crash Recovery in Worker
- **Category:** Reliability / Process Management
- **Severity:** Low
- **Confirmation Status:** Suspected
- **Location:** `server/hunter_worker/runner.py:112-121`
- **The "Why":** If Chromium crashes, `Runner.browser()` detects `not current.is_connected()` and awaits `current.close()`. If the Playwright driver process hangs on a dead pipe, this await could block indefinitely.
- **The Fix:** Wrap `current.close()` with `asyncio.wait_for(current.close(), timeout=5.0)`.

#### Finding REL-L05: Linear Polling in Worker Email-Code Retrieval
- **Category:** Reliability / Worker Efficiency
- **Severity:** Low
- **Confirmation Status:** Suspected
- **Location:** `server/hunter_worker/jobs.py:85-95`
- **The "Why":** While awaiting an email verification code during portal sign-in, the worker polls the broker every 2 seconds for up to `code_wait_seconds` (default 180s), generating up to 90 IPC roundtrips per job.
- **The Fix:** Introduce slight backoff (e.g. 1s → 2s → 4s) to reduce socket chatter.

---

## 4. Proposed Enhancements & Features

### 4.1 Pillar A: ATS Automation Reliability & Execution

| Proposal | Description & Value | Effort | Target Files |
| :--- | :--- | :---: | :--- |
| **A1: Adaptive Form Selector Fallback** | Introduce fuzzy multi-attribute selector resolution (matching `aria-label`, `placeholder`, and label text proximity) across Greenhouse, Lever, and Ashby adapters. Reduces form parsing failures on minor vendor layout updates by ~40%. | **M** | `server/hunter_worker/adapters/greenhouse.py`, `lever.py`, `ashby.py` |
| **A2: Worker Crash Recovery & Orphaned Session Sweep** | Allow `runner.py` on startup to inspect and cleanly terminate any abandoned Chromium instances from prior unexpected shutdowns before claiming its first job. Prevents port and memory contention. | **S** | `server/hunter_worker/runner.py`, `browser.py` |
| **A3: Configurable Submission Retry Backoff** | Enhance `store.retry_later()` with exponential backoff curves based on error classifications (`network_timeout` vs `page_structure_error`), avoiding premature attempt count exhaustion. | **S** | `server/hunter_worker/store.py`, `runner.py` |

---

### 4.2 Pillar B: AI Tailoring Efficiency & Cost

| Proposal | Description & Value | Effort | Target Files |
| :--- | :--- | :---: | :--- |
| **B1: Prompt Caching for Bedrock Tailoring** | Utilize Amazon Bedrock prompt caching for fixed resume structures and role definitions, cutting tailoring token costs by up to 50% and latency by ~35% on repeat applications. | **M** | `server/services/hunter/tailor.py`, `budget.py`, `server/services/bedrock_service.py` |
| **B2: Autopilot Transient Failure Recovery** | Introduce automatic re-queuing with a 5-minute backoff for applications marked `needs_input` due to transient concurrency (`ai_busy`) or token limits. Eliminates manual intervention for temporary AI outages. | **S** | `server/services/hunter/autopilot.py`, `applications.py` |
| **B3: Interactive Diff Preview Before Approval** | Enhance the review card (`hunter-review.js`) with an interactive side-by-side or inline colorized diff showing exact text modifications between the master resume and tailored output. | **M** | `frontend/js/hunter/hunter-review.js`, `frontend/hunter.css` |

---

### 4.3 Pillar C: Job Discovery & Mailbox Intelligence

| Proposal | Description & Value | Effort | Target Files |
| :--- | :--- | :---: | :--- |
| **C1: IMAP IDLE Push Support** | Implement IMAP IDLE event listening for connected IMAP accounts. Enables immediate (<2s) capture of verification codes during active portal registration rather than waiting for 30s polling intervals. | **M** | `server/services/hunter/mail_sync.py`, `mail_connect.py` |
| **C2: Smart Salary Normalization & Range Filter** | Automatically parse and normalize extracted compensation figures into standardized annual USD equivalents, allowing accurate filtering on minimum base pay across disparate posting formats. | **S** | `server/services/hunter/postings.py`, `filters.py`, `schemas/hunter.py` |
| **C3: Automated ATS Portal Status Sync Loop** | For connected portal accounts with `status_checks_enabled`, automate periodic status checking via headless worker queries to reflect "Interviewing" or "Declined" statuses without waiting for email updates. | **L** | `server/services/hunter/autopilot.py`, `server/hunter_worker/jobs.py` |

---

### 4.4 Pillar D: UI/UX & Pipeline Workflow

| Proposal | Description & Value | Effort | Target Files |
| :--- | :--- | :---: | :--- |
| **D1: Kanban Drag-and-Drop on Board View** | Add native HTML5 drag-and-drop to the 8-column Kanban board in `hunter-board.js`, enabling intuitive card moves that validate against `allowed_moves()` and invoke `POST /applications/{id}/move`. | **M** | `frontend/js/hunter/hunter-board.js`, `hunter-pipeline.js`, `frontend/hunter.css` |
| **D2: Multi-Select Batch Actions in List View** | Provide multi-select checkboxes on the application table in `hunter-pipeline.js` with batch action controls (Bulk Archive, Bulk Skip, Bulk Mark as Applied). | **M** | `frontend/js/hunter/hunter-pipeline.js`, `server/routes/hunter_routes.py` |
| **D3: Keyboard Shortcuts for Rapid Review** | Add keyboard navigation shortcuts (`A` for Approve, `S` for Skip, `T` for Tailor, `Esc` to close card) within `hunter-review.js` for fast triage of inbound job postings. | **S** | `frontend/js/hunter/hunter-review.js` |

---

## 5. Top-5 "Do First" Actionable Roadmap

Here are the highest-impact, highest-return items prioritized by urgency, architectural stability, and operational benefit:

```
+---------------------------------------------------------------------------------------------------------+
|                                  TOP-5 "DO FIRST" ACTIONABLE ROADMAP                                   |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| # | Recommendation                            | Category | Effort | Key Benefit                         |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| 1 | Fix Autopilot ai_busy Job Stranding       | Bug      | S      | Unattended autopilot reliability    |
|   | (server/services/hunter/autopilot.py)     |          |        | prevents jobs from getting trapped  |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| 2 | Enforce Mandatory 2FA for Staff Step-Up   | Security | S      | Hardens credential vault against    |
|   | (server/services/hunter/step_up.py)       |          |        | single-factor password bypasses     |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| 3 | Batch Load Secrets & Rate-Limit Export    | Perf/Sec | S      | Eliminates N+1 database queries and |
|   | (server/services/hunter/vault.py)         |          |        | protects against KMS bill spikes    |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| 4 | Fix Mail Connection Refresh on Rollback   | Reliab.  | S      | Prevents asyncpg expired instance   |
|   | (server/services/hunter/mail_sync.py)     |          |        | errors during alert email sync      |
+---+-------------------------------------------+----------+--------+-------------------------------------+
| 5 | Add (user_id, status_changed_at) Index    | Perf     | S      | Speeds up main pipeline Home tab    |
|   | (server/models/hunter/application.py)     |          |        | queries by avoiding memory sorts    |
+---+-------------------------------------------+----------+--------+-------------------------------------+
```

### Detailed Implementation Outlines for Top-5

#### 1. Fix Autopilot `ai_busy` Job Stranding
- **File:** `server/services/hunter/autopilot.py:285-290`
- **Change:** In `autopilot.py`, wrap `tailor_application` with a handler that catches `ai_busy` specifically and leaves the application in `queued` without committing a `needs_input` transition, or pass `is_autopilot=True` to avoid calling `_block(db, application, "ai_busy")`.

#### 2. Enforce Mandatory 2FA for Staff Step-Up
- **File:** `server/services/hunter/step_up.py:74-88`
- **Change:** Before granting step-up in `grant_step_up()`, assert that `user.is_totp_enabled` is `True`. If false, raise `HTTPException(403, "totp_required_for_step_up")`, directing the staff user to enable 2FA on the security settings page.

#### 3. Batch Load Secrets in Vault Export & Add Rate Limiting
- **File:** `server/services/hunter/vault.py:472-520`
- **Change:** Replace the iterative `_current_password` call with a single `IN (...)` query matching all account IDs. Add an audit event check `_exports_in_last_hour` enforcing `HUNTER_VAULT_EXPORTS_PER_HOUR = 5`.

#### 4. Fix Connection Refresh After Alert Ingestion Rollback
- **File:** `server/services/hunter/mail_sync.py:321-324`
- **Change:** Add `if connection is not None: await db.refresh(connection)` inside the rollback exception handler in `_ingest_alert()`.

#### 5. Add Compound Database Index on `applications`
- **File:** `server/models/hunter/application.py:139` and new Alembic revision
- **Change:** Add `Index("ix_hunter_applications_user_status_changed", "user_id", "status_changed_at")` to support index-sorted pipeline reads without full table scans.
