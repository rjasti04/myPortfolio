---
name: hunter-worker
description: "Use when touching server/hunter_worker/ or Hunter broker: env scrub (exit 78), Unix-socket broker, ATS adapters."
---

# Hunter Browser Worker Protocol

Operating and verification protocol for Hunter Phase 2's headless Chromium browser worker (`server/hunter_worker/`) and Unix-socket broker (`server/services/hunter/broker.py`).

## 1. Zero-Trust Security Boundary (ADR-028)
1. **Environment Secret Scrubbing**:
   - The browser worker MUST exit with status `78` immediately if any AWS credential (`AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`), `JWT_SECRET`, or KMS key ID exists in its environment.
   - Secrets are fetched only on-demand through the host-local Unix-socket broker (`broker.py`).
2. **Least-Privilege Database Role**:
   - The browser worker connects to PostgreSQL using its own restricted `hunter_worker` role (`server/db/worker_grants.py`), with no access to public auth or user tables.
3. **Allowlisted Egress Only**:
   - Outbound HTTP traffic from scrapers is restricted to the allowlisted ATS domains defined in `server/services/hunter/fetch.py` (Greenhouse, Lever, Ashby, Workday).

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
When testing or updating form field parsers for Greenhouse, Lever, Ashby, or Workday:
1. Verify selector definitions in the per-ATS adapters under `server/hunter_worker/adapters/` (`greenhouse.py`, `lever.py`, `ashby.py`, `workday.py`, `form.py`).
2. Run targeted Hunter worker unit tests:
```bash
PYTHONPATH=. pytest tests/backend/integration/test_hunter_worker_adapters.py tests/backend/integration/test_hunter_worker_workday.py tests/backend/unit/test_hunter_worker_unit.py
```

## 3. Worker Checklist
- [ ] Worker exits with status 78 when `AWS_SECRET_ACCESS_KEY` is set.
- [ ] Worker communicates with the host solely over the Unix domain socket.
- [ ] No public schema tables are accessible by the `hunter_worker` role.
- [ ] All Hunter tests pass under `PYTHONPATH=. pytest tests/backend -k hunter`.
