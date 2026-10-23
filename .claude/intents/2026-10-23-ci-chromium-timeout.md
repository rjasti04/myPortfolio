# Intent: CI Chromium Install Timeout Resolution

Date: 2026-10-23
Status: Draft

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter: Indirectly benefits from stable CI preventing broken releases from blocking deploys.
  - [x] 2. Portfolio as a Work Sample: Demonstrates resilient CI/CD engineering with robust timeout budgeting under external infrastructure latency.
  - [x] 3. Owner: Prevents false CI failures due to Ubuntu package mirror or network throttling during browser setup.
- **Problem Statement**:
  The CI job `backend-check` in `.github/workflows/ci.yml` failed because the setup step `Install Chromium for the Browser Tests` timed out after 5 minutes (`##[error]The action 'Install Chromium for the Browser Tests' has timed out after 5 minutes.`).
  During this step, `python -m playwright install --with-deps chromium` updates Ubuntu package repositories (`apt-get update`) and installs required OS dependencies for headless Chromium before downloading and extracting the Chromium binary. Under transient network or apt mirror congestion on GitHub-hosted runners, this process exceeds 5 minutes, terminating the job before browser tests can run.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - Keep `HUNTER_REQUIRE_BROWSER=1`: missing or unlaunchable Chromium must remain a failure rather than silently skipping the browser test suite.
  - All GitHub Actions must remain SHA-pinned.
  - Workflow permissions remain `contents: read`.
- **Explicit Non-Goals**:
  - Making browser tests optional or allowing silent skips in CI.
  - Adding complex caching mechanisms that cannot cache root `/usr/lib` Ubuntu system packages anyway.
  - Changing test assertions or application logic.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: N/A
- [ ] **Backend**: N/A
- [ ] **Database**: N/A
- [x] **CI/CD & Docs**:
  - `python3 scripts/check_agent_config.py`
  - `python3 scripts/check_docs.py --fix --show-tokens`
  - `PYTHONPATH=. pytest tests/tooling/test_workflow_gate.py`

## 4. Risks & Mitigations
- **Runner Execution Budget**: Increasing the step timeout from 5 to 10 minutes and the `backend-check` job timeout from 15 to 20 minutes ensures that normal runs finish in 2-3 minutes, while occasional slow mirror runs have sufficient budget to complete without failing the build.
