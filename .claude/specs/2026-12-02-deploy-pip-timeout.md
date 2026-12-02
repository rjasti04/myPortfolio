# Spec: deploy survives a slow or stuck `pip install`

Intent: `.claude/intents/2026-12-02-deploy-pip-timeout.md`. Files: `.github/workflows/deploy.yml`,
`tests/backend/unit/test_deploy_workflow.py`, `docs/OPERATIONS.md`.

## Requirements
- **R1** Every `pip install` in `deploy.yml` passes `--require-hashes` and `--only-binary=:all:`.
- **R2** Every `pip install` in `deploy.yml` runs under the remote `timeout` command with a
  limit shorter than its step's `timeout-minutes`, so the host kills it first.
- **R3** The rollback kills any pip left running for this venv before it reinstalls.
- **R4** In the rollback, a failed or timed-out reinstall emits a `::warning::` and the step still
  restarts `fastapi.service` and `httpd`; the failure is not swallowed silently.
- **R5** In the deploy step, a timed-out install fails the step with an `::error::` that names the
  timeout, so the existing rollback runs.
- **R6** `tests/backend/unit/test_deploy_workflow.py` holds R1, R2 and R4.
- **R7** `docs/OPERATIONS.md` describes the flags and the manual recovery for a timed-out install.

## Gates
`PYTHONPATH=. pytest tests/backend/unit/test_deploy_workflow.py`, `ruff check tests`,
`python3 scripts/check_docs.py --fix --show-tokens`, then the verifier.
