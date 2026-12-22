# Technical Specification: Ignore One Pillow Advisory Until a Fix Is Released

**Date**: 2026-12-22
**Status**: Implemented
**Related Intent**: `.claude/intents/2026-12-22-pillow-advisory-exception.md`
**Target Audience**: Owner

---

## Requirements & Acceptance Criteria

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The audit passes on the current production lock | `ci.yml`'s command exits 0; the same command without `--ignore-vuln` exits 1 and names only `CVE-2026-137940` |
| R2 | Every other advisory still fails the audit | `ci.yml`'s flags against a lock pinning Pillow 12.3.0 exit 1 |
| R3 | Both workflows run the same command, on one line, with one ignored ID, and the step is still blocking | The two `pip-audit` lines are identical, and the step has no `continue-on-error` |
| R4 | The reason and the removal condition are recorded | `ci.yml`'s comment and `docs/SECURITY.md` "Supply chain" state both; `docs/OPERATIONS.md` shows the command and links there |
| R5 | The stated reason is true | No `ImageMath` call in the repo, `fpdf2` 2.8.9 or `qrcode` 8.2; no Pillow import or image open under `server/` |
| R6 | Nothing else changes | The diff touches only the files in §7; no dependency file, hook or autopilot policy |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] CI/CD & Deploy (`.github/workflows/ci.yml`, `.github/workflows/weekly-audit.yml`)
  - [x] Docs & README (`docs/SECURITY.md`, `docs/OPERATIONS.md`)
- **Components**: the "Audit Python Dependencies" step in `ci.yml`, and the
  backend audit step in `weekly-audit.yml`. `deploy.yml` calls `ci.yml`, so it
  needs no change.

## 2. API Contract & Schemas
None.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- [x] The audit stays blocking for every other advisory (R2, R3).
- [x] The reason for the exception is checked independently (R5).
- [x] `security-reviewer` is not triggered: no auth, session token, rate limit,
      CSP, secret or user-controlled output changes.

---

## 6. Verification Map

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | `pip-audit`, with and without the flag | the `run:` line of "Audit Python Dependencies" |
| R2 | `pip-audit` against a scratch lock pinning Pillow 12.3.0 | same flags, scratch file in place of `server/requirements.txt` |
| R3 | Comparison of the two workflow lines | `grep -hoE 'pip-audit -r .*' .github/workflows/ci.yml .github/workflows/weekly-audit.yml \| sort \| uniq -c` prints one line, counted twice |
| R4 | Read the three places | `grep -n 'CVE-2026-137940' .github/workflows/ci.yml docs/SECURITY.md docs/OPERATIONS.md` |
| R5 | Search of the repo and the published packages | `git grep -n ImageMath -- server scripts tests`; `git grep -nE 'from PIL\|import PIL\|Image\.open' -- server` |
| R6 | Changed files | `git diff --stat origin/main` |

Layer gates (run once, after the last edit):

```bash
python3 scripts/check_agent_config.py
python3 scripts/check_docs.py
PYTHONPATH=. pytest tests/tooling tests/backend/unit/test_deploy_workflow.py tests/backend/unit/test_dependency_locks.py
```

---

## 7. Delivery Plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.github/workflows/ci.yml`, `.github/workflows/weekly-audit.yml` | orchestrator | R1, R2, R3 |
| 2 | `docs/SECURITY.md`, `docs/OPERATIONS.md`, `.claude/rules/reference-docs.md` (counts) | orchestrator | R4 |
| 3 | this spec and its intent | orchestrator | — |
| 4 | — | `verifier` | R1-R6 |
