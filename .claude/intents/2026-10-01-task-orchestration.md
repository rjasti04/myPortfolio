# Intent: Complexity-Routed Task Orchestration

Date: 2026-10-01
Status: Implemented - see `.claude/specs/2026-10-01-task-orchestration.md`.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample - the agent setup is part of the repo a reviewer reads
  - [x] 3. Owner - he drives every change through Claude Code and pays for its process
- **Problem Statement**:
  `AGENTS.md` §2 splits work into "major" and "minor" only, and nothing connects the
  pieces that already exist - `intent-planner`, the templates, `testing`, `verify`, the
  `verifier` agent and three reviewers - into one route. The result is that process is
  chosen by mood. A typo can pick up an intent, and a schema change can ship on the main
  session's own say-so. `verify` reruns the gates the main session just ran and ends in a
  free-text "VERIFICATION PASSED" that nothing checks. Nothing stops a turn from ending
  on unverified auth or schema work, and nothing records whether a verifier ever ran.

## Goal
Every task is classified once, by the main session, into TRIVIAL, SMALL or COMPLEX, and
that tier alone decides the workflow. TRIVIAL work goes straight to an edit. SMALL work
gets a brief plan and independent verification. COMPLEX work gets intent, spec,
implementation, tests and independent verification, with a fix → verify loop.
Verification is a requirement-by-requirement PASS/FAIL from a read-only agent. A hook
backs it, so skipping it is visible instead of silent.

## Scope
- **In**: the tier policy in `AGENTS.md`; agent roles and contracts in `.claude/agents/`;
  the `verify`, `intent-planner` and `review` skills (plus their `.agents/` mirrors); one
  hook script and its `settings.json` registration; the validator and its tests; the docs
  rows those changes make wrong.
- **Out (Non-Goals)**:
  - No `.claude/commands/` or `.claude/memory/` - both are prohibited paths in
    `check_agent_config.py`, and skills are already user-invocable.
  - No edit to `.claude/templates/` - they are locked by `permissions.deny` and
    `protect-bash-writes.py`. Orchestration-specific sections are added in each copy, as
    `intent-planner` describes.
  - No new skill, no orchestration framework, no per-layer verifier zoo. There is one
    verifier, and no database or devops agent.
  - No hook that runs a test suite. The gate reads git state only.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001 / ADR-016 / ADR-023 are untouched - this is agent configuration only.
  - The `docs/ECC.md` boundary: hooks stay project-owned under `.claude/hooks/`, and the
    skill set stays closed.
  - The four read-only agents stay read-only, and `readonly-bash.py` still applies to
    them.
  - The `verifier` keeps `omitClaudeMd: true` and its seven gate commands verbatim, because
    `test_readonly_bash_guard.py` pins them.
  - `AGENTS.md` is always loaded, so the policy stays compact and the mechanics live in
    skills that load on demand.
- **Explicit Non-Goals**: see Scope → Out.

## Decisions
- **Policy lives in `AGENTS.md` §2.** `CLAUDE.md` imports it and says not to duplicate
  it. Skills carry the procedure.
- **TRIVIAL keeps §6's existing minor-edit pass.** That pass already covers CSS and markup
  fixes that leave JS, the API and the schema alone. Folding it in keeps the recorded "no
  browser subagents, no sweeps" preference.
- **Two implementers, not five.** `backend-implementer` owns models and migrations, since
  a model and its migration are one change in this repo. `frontend-implementer` owns the
  SPA. CI/deploy changes are rare and always COMPLEX, so the orchestrator makes them
  itself.
- **The verifier is briefed by the orchestrator and re-runs the gates itself.** The
  implementer's claims are never passed as evidence.
- **The verdict is keyed to the working tree's git tree hash.** Committing a verified tree
  keeps its PASS, and any later edit, `check_docs.py --fix` included, voids it.
- **The hook warns once per tree and fails open.** It blocks a stop once per (tree,
  verdict) and honours `stop_hook_active`. An internal error exits 0. Any session can
  still end after reporting a blocker.

## Affected Areas
`AGENTS.md`, `.claude/CLAUDE.md`, `.claude/agents/*`, `.claude/skills/{verify,intent-planner,review}`
and their `.agents/skills/` mirrors, `.claude/hooks/workflow-gate.py`,
`.claude/settings.json`, `scripts/check_agent_config.py`, `tests/tooling/`,
`docs/TESTING.md`, `docs/ECC.md`, `README.md`.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: untouched; `npm run lint` && `npm test` still run because the tree is shared
- [x] **Backend / tooling**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` && `python3 scripts/check_csp_hashes.py`
- [x] **Agent config**: `python3 scripts/check_agent_config.py`

## 4. Risks & Mitigations
- **Process cost**: an over-eager Stop gate would tax every turn. It runs only `git` and
  returns as soon as the session has no changes. The tree hash is computed only when a
  COMPLEX signal or more than 20 changed lines of non-test code exist.
- **Trapped sessions**: a gate that always blocks would make a session unable to end. Each
  warning fires once per tree, `stop_hook_active` is honoured, and errors fail open.
- **Drift between the verdict text and its parser**: `check_agent_config.py` requires the
  verdict lines to appear in `verifier.md`, and a test parses them with the hook's own
  function.

## Assumptions
- Non-interactive web session: per `AGENTS.md` §2, the plan is stated and implemented
  without waiting for "Proceed".
- Hook input fields (`hook_event_name`, `stop_hook_active`, `last_assistant_message`,
  `agent_type`, `agent_transcript_path`) and SubagentStop's agent-type matcher were
  checked against `code.claude.com/docs/en/hooks` on 2026-10-01.
- ~~Settings hooks are snapshotted at session start, so the new gate takes effect in
  the next session.~~ Wrong: Claude Code picked up the new `Stop` and `SubagentStop`
  registrations mid-session. The gate sent this session's own unverified turn back,
  and it ran when the verifier stopped. That live run found a bug: a background
  verifier hands its report back through a `SubagentHandback` tool call, so the
  verdict was not in the final text and went unrecorded. The hook now also reads
  handback messages (R14).
