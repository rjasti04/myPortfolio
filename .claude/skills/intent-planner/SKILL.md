---
name: intent-planner
description: The COMPLEX-tier route from AGENTS.md §2. Captures requirements, writes one intent and one spec from the repo templates (never overwriting them), and reviews the plan before implementation. Also used whenever the user asks to plan, design or draft an intent or spec.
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
a scheduled run, CI - nobody is there to answer, and `AGENTS.md` §2 is explicit
that such a session must never end having produced nothing but a question. There,
skip the interview: infer the answers below from the request and the repo, write
the intent file with an **Assumptions** section stating what you chose and why,
and say so in your summary.

1. **Never ask the user to fill out the intent template manually.**
2. Conduct a brief, targeted interview (2–4 concise questions):
   - **Target Persona**: Is this for Visitors/Recruiters, the portfolio as a Work Sample, or the Owner?
   - **Core Need**: What problem does this solve?
   - **Non-Goals**: What should this explicitly NOT do? (Cross-reference ADR-001, ADR-016, ADR-023).
   - **Acceptance Criteria**: What deterministic checks verify completion?

## 2. File Destination Rule (Never Overwrite the Template)
- **Strictly do NOT edit or overwrite** `.claude/templates/intent.md` or `.claude/templates/spec.md`.
  Both are locked by `permissions.deny` and `protect-bash-writes.py`.
- Always generate and save to a new, distinct file:
  - Intent: `.claude/intents/YYYY-MM-DD-<feature-slug>.md`
  - Technical Spec: `.claude/specs/YYYY-MM-DD-<feature-slug>.md` (same slug)
  *(Example: `.claude/intents/2026-09-10-login-alerts.md`)*

## 3. What Each Document Carries

Start each document from its template and fill every section that applies. Write
"None" for a section that does not apply; do not leave a placeholder. Verification
relies on a few sections the templates do not prompt for. Add them in the copy.

**Intent: why and what.**
- From the template: persona and problem; constraints and non-goals; the impacted-layer
  matrix (the affected areas); risks.
- Added in the copy:
  - `## Goal`: one paragraph on the outcome.
  - `## Scope`: what is in, with the template's Non-Goals as what is out.
  - `## Decisions`: each choice made, the alternative rejected, and any ADR weighed.
  - `## Assumptions`: always present in a non-interactive run.
- Acceptance criteria do **not** go here; they belong to the spec.

**Spec: how, and how it will be proven.**
- Link the intent, and do not restate its problem, goal or constraints.
- `## Requirements & Acceptance Criteria`, before the template's §1. Number them
  `R1…Rn`. Each one is a single observable outcome with a deterministic check, such as
  "`GET /x` as a non-owner → 403" or "`test_y` asserts …". The interview's acceptance
  criteria land here.
- From the template:
  - components (§1);
  - API contract (§2);
  - data and migration (§3);
  - frontend/DOM (§4);
  - security (§5).
- Template §6 maps every R-ID to the test or gate that proves it. That mapping is the
  verification criteria the `verifier` checks against.
- `## Delivery plan`: ordered steps. Each step names its files, its owner (orchestrator,
  `backend-implementer` or `frontend-implementer`) and the R-IDs it closes. Steps that
  run in parallel need disjoint files and an interface the spec has already fixed.

## 4. Plan Review (before the first code edit)

Check the spec against this list and fix every gap in the spec itself:

- [ ] Every intent goal maps to at least one R-ID, and no R-ID contradicts a non-goal or an ADR.
- [ ] Every R-ID has a deterministic check and a §6 mapping to a test or gate.
- [ ] Every file the work touches appears in a delivery-plan step, and parallel steps do not share a file.
- [ ] Every new or changed endpoint names its guard tier (`security-audit`).
- [ ] Every model change has a migration step and a `docs/DATABASE.md` update (`alembic-guard`).
- [ ] An inline-script edit in `index.html` has a CSP-hash step.

## 5. Post-Creation Confirmation
Present the paths of the intent and spec to the user. In an interactive
session, wait for confirmation before moving to implementation. In a
non-interactive one, state the paths and the assumptions you made and continue -
do not stop and wait for an answer that cannot arrive.
