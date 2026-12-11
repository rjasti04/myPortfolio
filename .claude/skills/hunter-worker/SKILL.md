---
name: hunter-worker
description: Use when touching server/hunter_worker/ or Hunter broker: env scrub (exit 78), Unix-socket broker, ATS adapters.
---

# Hunter Browser Worker Protocol

Operating and verification protocol for Hunter's headless Chromium browser worker (`server/hunter_worker/`) and Unix-socket broker (`server/services/hunter/broker.py`).

## 1. Zero-Trust Security Boundary (ADR-028)
1. **Environment Secret Scrubbing**:
   - The browser worker MUST exit with status `78` immediately if any name in `FORBIDDEN_VARIABLES` (`server/hunter_worker/config.py:26-47`: the AWS credential and profile variables, the Bedrock API key, `JWT_SECRET`, `HUNTER_JOB_SEARCH_API_KEY`), or any name matching `FORBIDDEN_PATTERN` (`HUNTER_*KMS_KEY_ID`), is in its environment. That tuple is the list; extend it there, never here.
   - Secrets are fetched only on-demand through the host-local Unix-socket broker (`broker.py`).
2. **Least-Privilege Database Role**:
   - The browser worker connects to PostgreSQL using its own restricted `hunter_worker` role (`server/db/worker_grants.py`), with no access to public auth or user tables.
3. **Allowlisted Egress Only**:
   - Every request a job's browser makes goes through `guard.allowed` (`server/hunter_worker/guard.py`, called from `browser.py`): `https` only, never an IP-literal host, and only the hosts the job's adapter declared.
   - The unit's `IPAddressDeny` (`server/hunter_worker/deploy/hunter-worker.service:60`) is the control that holds even if that rule is wrong: it refuses the private, loopback and link-local ranges, the metadata address among them.
   - `server/services/hunter/fetch.py` is the API's job-description fetch, not the worker's: its `EXACT_HOSTS`/`SUFFIX_HOSTS` allowlist and SSRF checks govern the API process.

## 2. Standard Verification Workflow

### A. Testing the Environment Sanitizer
Verify that the worker fails fast when secrets are present in its execution environment:
```bash
AWS_SECRET_ACCESS_KEY="dummy" python3 -m server.hunter_worker
# Expected exit code: 78
```

### B. Testing the Unix-Socket Broker
The broker protocol and its socket handling are covered by tests; run them rather than a one-off script:
```bash
PYTHONPATH=. pytest tests/backend/unit/test_hunter_broker_protocol.py tests/backend/integration/test_hunter_broker.py
```

### C. Validating ATS Scraper Playwright Selectors
When testing or updating form field parsers for an ATS:
1. Verify selector definitions in the adapters under `server/hunter_worker/adapters/`: `base.py` and `form.py` (shared), `greenhouse.py`, `lever.py`, `ashby.py`, `workday.py`, and the experimental portal profiles `portal.py`, `icims.py`, `successfactors.py`, `taleo.py`, `oracle.py` and `mygreenhouse.py` (registered in `server/services/hunter/portal_vendors.py`).
2. Run targeted Hunter worker unit tests:
```bash
PYTHONPATH=. pytest tests/backend/integration/test_hunter_worker_adapters.py tests/backend/integration/test_hunter_worker_workday.py tests/backend/unit/test_hunter_worker_unit.py
```

## 3. Worker Checklist
- [ ] Worker exits with status 78 when any `FORBIDDEN_VARIABLES` name, or a `FORBIDDEN_PATTERN` match, is set.
- [ ] Worker communicates with the host solely over the Unix domain socket.
- [ ] No public schema tables are accessible by the `hunter_worker` role.
- [ ] All Hunter tests pass under `PYTHONPATH=. pytest tests/backend -k hunter`.
