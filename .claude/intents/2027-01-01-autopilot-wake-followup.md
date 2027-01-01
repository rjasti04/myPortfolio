# Intent: Wake PR Autopilot Without `pull_request_target`, and Two Stale Rules

**Date**: 2027-01-01
**Status**: Implemented
**Companion spec**: `.claude/specs/2027-01-01-autopilot-wake-followup.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner
- **Problem Statement**: The agent-configuration audit left three defects.
  1. Every PR Autopilot run started by `pull_request_target` has ended in `startup_failure`
     since 2026-12-24 (207 runs), while the same file runs for `push`, `schedule` and
     `workflow_run`. So a label, a push or a close no longer wakes the orchestrator.
  2. The hook that holds read-only agents does not know `apps/hunter` or `apps/portfolio`,
     so the verifier cannot run their gates.
  3. `REVIEW.md` still tells a reviewer to flag React outside Quant as Critical, against
     ADR-039 and ADR-041.

## 2. Goal
Pull request events wake the orchestrator again, the verifier can run every app's gates,
and the review policy matches the decisions in force.

## 3. Scope
- **In scope**: the two Autopilot workflows and the lookup that names a closed pull
  request; the script lists in `readonly-bash.py`; `REVIEW.md` and the check on it; their
  tests and docs.
- **Explicit Non-Goals**: what may merge, who may steer the autopilot, its credentials, its
  mode and its labels; any new command for read-only agents beyond the two apps' scripts.

## 4. Constraints
- **Standing decisions**: ADR-036 (only main's code holds a token, off by default),
  ADR-038, ADR-039 and ADR-041 (where React may be).
- **Other constraints**: agents may not change the repository's Actions settings.

## 5. Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Send pull request events through the Wake relay, which already carries review events | Allow `pull_request_target` in the repository's Actions policy | The relay has no permission, secret or checkout, needs no account setting, and removes the riskier trigger |
| Look a closed pull request up by branch and head commit, for a Wake run only | Leave it to the sweep | The sweep lists open pull requests only, so the ledger of a closed one would never end |

## 6. Assumptions
- The cause is GitHub's default block of `pull_request_target` in public repositories,
  announced for 2026-12-02. The run page with the stated reason could not be read from the
  session. The relay does not depend on it: it uses only events that work here today.
- The owner's "Yes" to fixing these three in a follow-up is the approval of this intent.

## 7. Impacted Layers
- [x] CI/CD (`.github/workflows/`), Autopilot (`scripts/pr_autopilot/`)
- [x] Agent config (`.claude/hooks/`, `REVIEW.md`, the validator)
- [x] Docs

## 8. Risks
- A `pull_request` workflow does not start while the pull request conflicts with `main`.
  The autopilot does nothing with such a pull request except record the conflict, and the
  sweep still does that while it is open. One closed in that state keeps its last ledger
  entry. Nothing acts on it.
- A branch can edit its own copy of the relay. It gains nothing: main's code re-reads every
  fact, as it already does for review events.
