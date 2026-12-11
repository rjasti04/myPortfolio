---
name: intent-planner
description: Use for COMPLEX-tier work or when asked to plan, design or draft an intent or spec: interviews, writes one intent and one spec (never overwriting templates), reviews the plan.
---

# Feature Planning, Intent & Spec Protocol

Use this when the orchestrator classifies a task COMPLEX (`AGENTS.md` §2), or when the
user asks for an intent, spec or plan. TRIVIAL work never gets one. SMALL work gets a
brief plan in the reply, and an intent/spec only on request.

**One author.** The orchestrator alone writes these. A task produces one intent and one
spec. Work that continues an earlier pair updates it (and its `Status:` line) rather
than starting a competing one. Subagents never write them; an implementer reports a gap
and the orchestrator amends the spec.

## 1. Interview Workflow

**Interactive sessions only.** In a non-interactive run - Claude Code on the web,
a scheduled run, CI - nobody is there to answer, and `.claude/rules/orchestration.md`
is explicit that such a session must never end having produced nothing but a question. There,
skip the interview: infer the answers below from the request and the repo, write
the intent file with an **Assumptions** section stating what you chose and why,
and say so in your summary.

1. **Never ask the user to fill out the intent template manually.**
2. Conduct a brief, targeted interview (2–4 concise questions):
   - **Target Persona**: Is this for Visitors/Recruiters, the portfolio as a Work Sample, or the Owner?
   - **Core Need**: What problem does this solve?
   - **Non-Goals**: What should this explicitly NOT do? (Cross-reference the `AGENTS.md` Non-Goals table.)
   - **Acceptance Criteria**: What deterministic checks verify completion?

## 2. File Destination Rule (Never Overwrite the Template)
- **Strictly do NOT edit or overwrite** `.claude/templates/intent.md` or `.claude/templates/spec.md`.
  Both are locked by `permissions.deny` and `protect-bash-writes.py`.
- **Look for an earlier pair first.** `grep -il '<feature keyword>' .claude/intents/*.md .claude/specs/*.md`.
  If the work continues one, update that pair and its `Status:` line instead of starting another.
- Otherwise save to a new, distinct file:
  - Intent: `.claude/intents/YYYY-MM-DD-<feature-slug>.md`
  - Technical Spec: `.claude/specs/YYYY-MM-DD-<feature-slug>.md` (same slug)
  *(Example: `.claude/intents/2026-09-10-login-alerts.md`)*
- **Exception:** `.claude/specs/routine/<YYYYMMDD>/phase-*.md` are phase specs the `weekly-audit`
  skill generates (`Status: Proposed`), each with its intent under `.claude/intents/routine/<YYYYMMDD>/`.
  Neither is a model for feature work.

## 3. What Each Document Carries

Copy the template and fill every section; write "None" where one does not apply, and
leave no placeholder. Set `Status:` (`Draft` → `Approved` → `Implemented`, or
`Superseded by <path>`) and keep it current.

- **Intent - why and what.** Persona, problem, goal, scope and non-goals, constraints
  (the ADRs from the `AGENTS.md` Non-Goals table this work comes near), decisions with
  the rejected alternative, assumptions (always filled in a non-interactive run), the
  impacted-layer matrix and risks. No acceptance criteria.
- **Spec - how, and how it will be proven.** Link the intent; do not restate its
  problem, goal or constraints. The interview's acceptance criteria become numbered
  `R1…Rn` requirements, each one observable outcome with a deterministic check. §6
  maps every R-ID to its test or gate; that table is what the `verifier` checks. §7
  is the delivery plan: ordered steps, each naming its files, its owner and the R-IDs
  it closes.

## 4. Plan Review (before the first code edit)

Check the spec against this list and fix every gap in the spec itself:

- [ ] Every intent goal maps to at least one R-ID, and no R-ID contradicts a non-goal or an ADR.
- [ ] Every R-ID has a deterministic check and a §6 row naming a test or gate.
- [ ] Every file the work touches appears in a delivery-plan step, and parallel steps do not share a file.
- [ ] Every reviewer or implementer `.claude/rules/orchestration.md` requires for the touched
      layers has a step: `security-reviewer` (auth, session tokens, rate limits, the CSP,
      secrets or user-controlled output), `docs-implementer`, `readme-implementer`,
      `performance-reviewer`.
- [ ] Every new or changed endpoint names its guard tier (`security-audit`).
- [ ] Every model change has a migration step that keeps a single Alembic head, uses
      nullable or defaulted new columns, and updates `docs/DATABASE.md` (`alembic-guard`).
- [ ] An inline-script edit in `index.html` has a CSP-hash step.

## 5. Post-Creation Confirmation
Present the paths of the intent and spec to the user. In an interactive
session, wait for confirmation before moving to implementation. In a
non-interactive one, state the paths and the assumptions you made and continue -
do not stop and wait for an answer that cannot arrive.
