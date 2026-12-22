# Intent: Ignore One Pillow Advisory Until a Fix Is Released

**Date**: 2026-12-22
**Status**: Implemented
**Companion spec**: `.claude/specs/2026-12-22-pillow-advisory-exception.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner: merges and deploys work again
- **Problem Statement**: `CVE-2026-137940` was published against Pillow 13.0.0,
  the latest release, with no fixed version. The blocking `pip-audit` step fails
  on it, so every new CI run is red, including the one that gates a deploy from
  `main`.

## 2. Goal
CI and the weekly audit pass on the current lock with this one advisory ignored
by ID, and still fail on every other advisory. The reason, and when to remove
the exception, are written where the next reader will look.

## 3. Scope
- **In scope**: the `pip-audit` command in `ci.yml` and `weekly-audit.yml`, and
  the two docs that describe it.
- **Explicit Non-Goals**: making the audit advisory, ignoring any other ID,
  changing a dependency, or building tooling to expire exceptions.

## 4. Constraints
- **Standing decisions**: none of the `AGENTS.md` Non-Goals is involved. The
  locks stay hash-pinned (ADR-021).
- **Other constraints**: PR Autopilot's guard refuses an agent's patch that adds
  `pip-audit … --ignore-vuln` on one line. This exception is the owner's
  decision, so it keeps that form and the guard is unchanged.

## 5. Decisions
| Decision | Alternative rejected | Reason |
| :--- | :--- | :--- |
| Ignore by ID | `continue-on-error` on the step | That would let every advisory through |
| Ignore by ID | Pin an older Pillow | Older releases have this advisory and many more |
| Ignore by ID | Drop Pillow | `fpdf2` requires it, and the 2FA QR code uses it |
| Ignore by ID | Wait for a release | No date is given, and deploys stay blocked; the owner chose not to wait |

## 6. Assumptions
- The vulnerable code is not reachable: nothing in this repo, `fpdf2` 2.8.9 or
  `qrcode` 8.2 calls `ImageMath`, and nothing under `server/` opens an image file.
- Dependabot proposes the fixed Pillow when it is released. Removing the flag is
  a manual step in that pull request.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **CI/CD** (`.github/workflows/`): always COMPLEX; the orchestrator owns it
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py`
- [x] **Agent config** (this pair): `python3 scripts/check_agent_config.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: None.
- **API Cost / Rate Limits**: None.
- **Security / Authentication**: new code that calls `ImageMath` on untrusted
  images would not be flagged while the exception stands. The comment on the CI
  step states the reason, so a reviewer can see when it stops being true.
- **Data / Rollback**: revert the commit.
