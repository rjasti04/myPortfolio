---
trigger: glob
globs: "server/hunter_worker/**, server/services/hunter/**"
description: "Hunter's browser worker: the Unix-socket broker, secret isolation and exit 78."
paths:
  - server/hunter_worker/**
  - server/services/hunter/**
---

# Hunter Browser Worker & Unix Broker Invariants

Security protocols, broker constraints, and runtime expectations for Hunter's background worker.

## Architecture & Security Boundary (ADR-028)

1. **Secret Isolation via Unix-Socket Broker**:
   - The browser worker (`server/hunter_worker/`) automates headless Chromium interactions with ATS job portals (Greenhouse, Lever, Ashby, Workday, and from Phase 3 the experimental iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse profiles of `adapters/portal.py`, all listed in `server/services/hunter/portal_vendors.py`).
   - The worker has **zero direct access** to master credentials or encryption keys. It reaches secrets exclusively via the host-local Unix-socket broker (`server/services/hunter/broker.py`).
   - The broker socket is host-local and single-instance.

2. **Environment Sanitization (Exit 78 Guard)**:
   - The browser worker checks its own environment on startup and immediately exits with status code `78` (configuration error) if an AWS credential, `JWT_SECRET`, a KMS key ID, or the JSearch key (`HUNTER_JOB_SEARCH_API_KEY`) is detected in its process environment.

3. **Database Privilege Boundary**:
   - The worker connects to PostgreSQL strictly as the dedicated least-privilege `hunter_worker` role (`server/db/worker_grants.py`), isolated from user authentication credentials and tokens in the `public` schema.

4. **Runtime & Deploy**:
   - Deployed via systemd `hunter-worker.service` or its container fallback (`server/hunter_worker/deploy/hunter-worker.Containerfile`).
   - `.containerignore` and `.dockerignore` strictly prevent `.env` files from entering the build context.
