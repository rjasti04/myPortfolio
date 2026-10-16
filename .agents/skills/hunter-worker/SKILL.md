---
name: hunter-worker
description: Operational protocols, Unix-socket broker verification, and Playwright scraping procedures for Hunter in rjWebApp.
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
AWS_SECRET_ACCESS_KEY="dummy" python3 -m server.hunter_worker.main
# Expected exit code: 78
```

### B. Testing the Unix-Socket Broker
1. Ensure the broker process is started or mocked.
2. Verify communication across the Unix domain socket path:
```bash
python3 -c "from server.services.hunter.broker import test_broker_connection; test_broker_connection()"
```

### C. Validating ATS Scraper Playwright Selectors
When testing or updating form field parsers for Greenhouse, Lever, Ashby, or Workday:
1. Verify selector definitions in `server/services/hunter/fetch.py`.
2. Run targeted Hunter worker unit tests:
```bash
pytest tests/backend/hunter/test_worker.py tests/backend/hunter/test_broker.py
```

## 3. Worker Checklist
- [ ] Worker exits with status 78 when `AWS_SECRET_ACCESS_KEY` is set.
- [ ] Worker communicates with the host solely over the Unix domain socket.
- [ ] No public schema tables are accessible by the `hunter_worker` role.
- [ ] All Hunter unit tests pass under `pytest tests/backend/hunter/`.
