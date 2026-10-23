# Technical Specification: CI Chromium Install Timeout Resolution

**Related Intent**: [.claude/intents/2026-10-23-ci-chromium-timeout.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-23-ci-chromium-timeout.md)
**Target Audience**: Portfolio as a Work Sample / Owner

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA
  - [ ] Backend API
  - [ ] Database Schema
  - [x] CI/CD (`.github/workflows/ci.yml`)
  - [x] Documentation (`docs/OPERATIONS.md`)

---

## 2. CI/CD & Configuration Changes
1. **`.github/workflows/ci.yml`**:
   - `backend-check` job:
     - Increase `timeout-minutes` from `15` to `20` to accommodate slower runner network/package installation alongside the full pytest matrix and checks.
   - `Install Chromium for the Browser Tests` step:
     - Increase `timeout-minutes` from `5` to `10`.
     - Retain `python -m playwright install --with-deps chromium` and strict executable verification.
     - Retain export of `HUNTER_BROWSER_EXECUTABLE` and `HUNTER_REQUIRE_BROWSER=1`.

2. **`docs/OPERATIONS.md`**:
   - Update line 235: change `(5 min)` to `(10 min)` to keep documentation in lockstep with CI workflow timeout configuration.

---

## 3. Verification Plan
- **Verification Gates**:
  - Verify syntax and linting with `python3 scripts/check_agent_config.py`.
  - Validate docs and line counts with `python3 scripts/check_docs.py --fix --show-tokens`.
  - Validate workflow gate test with `PYTHONPATH=. pytest tests/tooling/test_workflow_gate.py`.
- **Independent Verification**:
  - Run `verify` subagent to check requirements compliance and gate integrity.
