---
name: review
description: "Use for /review, PR review or audit requests: delegates to frontend, backend and security reviewers and consolidates findings per REVIEW.md."
---

# Code Review Protocol (/review)

**Review ≠ verification.** A review finds problems and returns findings. Verification
(the `verify` skill) decides PASS/FAIL against a task's stated requirements. A
`REVIEW PASSED` is not a verification PASS, and findings are not a verdict.

## When a Review Runs

- **On request**: `/review`, a PR review, or an audit the user asks for. Audit reports
  are saved under `docs/review/` only when the user asks for one.
- **Inside a task**: only for COMPLEX work that touches auth, session tokens, rate
  limits, the CSP, secrets or user-controlled output. The orchestrator runs
  `security-reviewer` on the diff after the tests step and before `verify`, then fixes
  Critical and High findings first. Routine SMALL and COMPLEX work does not produce a
  review report. The orchestrator may also run `impact-reviewer` when a task removes,
  renames or moves something that other files use.

When `/review` is invoked:

## 1. Context & Scope Determination
1. Read `REVIEW.md`, at the repository root, for team review policy and severity definitions.
2. Determine impacted layers based on `git diff` or changed files.
3. Select relevant specialist subagents in `.claude/agents/`:
   - `frontend-reviewer` (if `frontend/`, `apps/` or `shared/` files changed)
   - `backend-reviewer` (if `server/`, `tests/backend/` or `scripts/pr_autopilot/` changed)
   - `security-reviewer` (if auth, API routes, permissions, secrets, dependencies, worker grants, workflows, hooks or anything else on the security-sensitive list changed)
   - `impact-reviewer` (if something was removed, renamed or moved, or a contract between two layers changed: a route or field, a column, a setting, a CI job or step, a hook or agent)
   - `docs-reviewer` (if `docs/`, `README.md` or `REVIEW.md` changed)
   - `performance-reviewer` (if bundle sizes, CSS animations, caching, or database queries changed)

## 2. Review Delegation & Specialist Execution
Invoke selected specialist agents. Specialists perform read-only review with concrete code location citations.

## 3. Findings Consolidation
1. Consolidate findings from specialists.
2. Deduplicate findings across agents.
3. Format output strictly into the finding table defined in `AGENTS.md` §5.

If no issues are identified, report:
`REVIEW PASSED: Zero defects found across inspected layers.`
