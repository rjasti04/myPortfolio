---
paths:
  - server/hunter_worker/**
  - server/services/hunter/**
  - server/db/worker_grants.py
  - extension/hunter/**
---

# Hunter Browser Worker & Unix Broker Invariants

Security protocols, broker constraints, and runtime expectations for Hunter's background worker.

## Architecture & Security Boundary (ADR-028)

1. **Secret Isolation via Unix-Socket Broker**:
   - The browser worker (`server/hunter_worker/`) automates headless Chromium interactions with ATS job portals (Greenhouse, Lever, Ashby, Workday, and from Phase 3 the experimental iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse profiles of `adapters/portal.py`, all listed in `server/services/hunter/portal_vendors.py`).
   - The worker has **zero direct access** to master credentials or encryption keys. It reaches secrets exclusively via the host-local Unix-socket broker (`server/services/hunter/broker.py`).
   - The broker socket is host-local and single-instance.

2. **Environment Sanitization (Exit 78 Guard)**:
   - The browser worker checks its own environment on startup and exits `78` (configuration error) if any variable in `FORBIDDEN_VARIABLES` or `FORBIDDEN_PATTERN` (`server/hunter_worker/config.py`) is set: AWS credentials, `JWT_SECRET`, every `HUNTER_*KMS_KEY_ID`, the JSearch key (`HUNTER_JOB_SEARCH_API_KEY`) and the rest of that tuple. Read the tuple; do not restate it.
   - Egress is `server/hunter_worker/guard.py` (allowlisted ATS hosts) plus the unit's `IPAddressDeny` (`server/hunter_worker/deploy/hunter-worker.service`).

3. **Database Privilege Boundary**:
   - The worker connects to PostgreSQL strictly as the dedicated least-privilege `hunter_worker` role (`server/db/worker_grants.py`), isolated from user authentication credentials and tokens in the `public` schema. CI runs `scripts/check_hunter_worker_grants.py`.
   - Sessions come from its own `db.session_factory(...)` (`server/hunter_worker/db.py`), passed into jobs as `runner.session_factory`, never the API's `AsyncSessionLocal`.

4. **Runtime & Deploy**:
   - Deployed via systemd `hunter-worker.service` or its container fallback (`server/hunter_worker/deploy/hunter-worker.Containerfile`).
   - `.containerignore` and `.dockerignore` strictly prevent `.env` files from entering the build context.

## Hunter's Outside Services (staff-only)

- **Core:** AWS KMS envelope encryption; Gmail and Microsoft Graph read-only OAuth; allowlisted IMAP hosts; SES inbound via SQS/S3; allowlisted ATS hosts; the Playwright/Chromium worker reaching secrets only through the broker.
- **Phase 3:** one registry of portal vendors (`server/services/hunter/portal_vendors.py`: Workday, iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud, MyGreenhouse, all experimental and dark); Wikipedia's REST page summary as the one extra fetch (company briefs, behind `HUNTER_WIKIPEDIA_ENABLED`); public USCIS/DOL H-1B sponsor CSVs loaded by an operator CLI (`python -m server.services.hunter.sponsors import`); and the Manifest V3 extension under `extension/hunter/`, which holds no credential and only opens Hunter's share target (ADR-029).
- **Employer match (ADR-034):** JSearch on RapidAPI (`server/services/hunter/job_search_api.py` -> `jsearch.p.rapidapi.com`), the one paid keyword search, off unless `HUNTER_JOB_SEARCH_API_KEY` and a daily call cap are set. The key is the API's alone.
