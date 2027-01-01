# Technical Specification: Wake PR Autopilot Without `pull_request_target`, and Two Stale Rules

**Date**: 2027-01-01
**Status**: Implemented
**Related Intent**: `.claude/intents/2027-01-01-autopilot-wake-followup.md`
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | No workflow listens for `pull_request_target` | `test_no_workflow_uses_pull_request_target` |
| R2 | The Wake relay runs on the six pull request events the orchestrator listened for, for pull requests into `main` from this repository that carry the `autopilot` label or just lost it. It still has no permission, secret, token or checkout | `test_wake_relay_has_no_power`, `test_wake_relay_covers_pull_request_events` |
| R3 | The orchestrator reconciles after a successful Wake run of a `pull_request` event, and not after a skipped one | `test_orchestrator_follows_only_a_wake_that_ran` |
| R4 | A Wake run for a closed or merged pull request names it, and its ledger ends as `FAILED` or `MERGED`. It is found beside an open one on the same commit. A closed pull request with another head commit is not named, and a CI or review run names no closed one | `test_a_closed_pull_request_is_found_from_its_wake_run`, `test_a_closed_pull_request_is_found_beside_an_open_one_on_the_same_commit`, `test_only_a_wake_run_names_a_closed_pull_request` |
| R5 | A read-only agent can run every script of `apps/hunter` and `apps/portfolio` that checks, and none that installs, serves, watches or takes a writing option | the allowed and refused tables in `test_readonly_bash_guard.py` |
| R6 | Every app under `apps/` is known to the guard, and a new script in any of them fails a test until it is classified | `test_every_app_script_is_classified` |
| R7 | `REVIEW.md` allows React in `apps/` and nowhere else, and keeps Quant's isolation. Its statements about the apps' CSP and HTML sinks are true. The validator requires it to name ADR-039, ADR-041 and the apps | `test_review_policy_must_name_what_it_allows`; `check_agent_config.py` |
| R8 | The docs match | `check_docs.py`; `grep -rn pull_request_target docs` finds only why it is not used |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**: CI/CD, Autopilot, agent config, docs.
- **Components**: `pr-autopilot-wake.yml` relays two kinds of event instead of one;
  `event_targets` in `scripts/pr_autopilot/github.py` finds a closed pull request.

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- [x] The relay keeps `permissions: {}` and the orchestrator its job permissions.
- [x] What may merge does not change: a target number is a hint, and every fact is re-read.
- [x] `security-reviewer` runs: workflows, a hook, the autopilot and the review policy.

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R2, R3 | `tests/tooling/test_pr_autopilot_workflows.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_workflows.py` |
| R4 | `tests/tooling/test_pr_autopilot_lifecycle.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_lifecycle.py` |
| R5, R6 | `tests/tooling/test_readonly_bash_guard.py` | `PYTHONPATH=. pytest tests/tooling/test_readonly_bash_guard.py` |
| R7 | Validator and its tests | `python3 scripts/check_agent_config.py`; `PYTHONPATH=. pytest tests/tooling/test_agent_config_check.py` |
| R8 | `check_docs.py` | `python3 scripts/check_docs.py` |

Layer gates (run once, after the last edit):

```bash
ruff check server tests
PYTHONPATH=. pytest tests/tooling
npm run format:check
python3 scripts/check_agent_config.py
python3 scripts/check_docs.py
```

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.github/workflows/pr-autopilot.yml`, `.github/workflows/pr-autopilot-wake.yml`, `scripts/pr_autopilot/github.py`, their tests | orchestrator | R1, R2, R3, R4 |
| 2 | `.claude/hooks/readonly-bash.py`, its tests | orchestrator | R5, R6 |
| 3 | `REVIEW.md`, `scripts/check_agent_config.py`, its tests | orchestrator | R7 |
| 4 | `docs/AUTOPILOT.md`, `docs/OPERATIONS.md`, `docs/SECURITY.md`, `docs/TESTING.md` | orchestrator | R8 |
| 5 | — | `security-reviewer`, then `verifier` | — |
