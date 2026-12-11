---
name: review
description: Use for /review, PR review or audit requests: delegates to frontend, backend and security reviewers and consolidates findings per REVIEW.md.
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
  review report.

When `/review` is invoked:

## 1. Context & Scope Determination
1. Read `.claude/REVIEW.md` for team review policy. Severities are the four in `AGENTS.md` §5.
2. Determine impacted layers based on `git diff` or changed files.
3. Select relevant specialist subagents in `.claude/agents/`:
   - `frontend-reviewer` (if `frontend/` files changed)
   - `backend-reviewer` (if `server/` or `tests/backend/` changed)
   - `security-reviewer` (if auth, session tokens, rate limits, the CSP, secrets or
     user-controlled output changed, as `AGENTS.md` §2 lists, or API routes, permissions
     or dependencies)
   - `docs-reviewer` (if `docs/` or `README.md` changed)
   - `performance-reviewer` (if bundle sizes, CSS animations, caching, or database queries changed)

## 2. Review Delegation & Specialist Execution
Invoke selected specialist agents. Specialists perform read-only review with concrete code location citations.

## 3. Findings Consolidation
1. Consolidate findings from specialists.
2. Deduplicate findings across agents.
3. Format output strictly into the finding table defined in `AGENTS.md` §5.

If no issues are identified, report:
`REVIEW PASSED: Zero defects found across inspected layers.`
