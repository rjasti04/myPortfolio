# Technical Specification: Complexity-Routed Task Orchestration

**Related Intent**: `.claude/intents/2026-10-01-task-orchestration.md`
**Target Audience**: Owner / Work Sample

---

## Requirements & Acceptance Criteria

| ID | Requirement | Acceptance check |
| :--- | :--- | :--- |
| R1 | `AGENTS.md` §2 defines TRIVIAL, SMALL and COMPLEX, with examples and one workflow per tier. | §2 has a three-row tier table. Each row names its workflow, and TRIVIAL names no intent, spec or verifier. |
| R2 | Ambiguous tasks that could affect architecture, security, data integrity, an API or more than one subsystem are COMPLEX, and a tier is only ever raised. | §2 states the default rule and "never downward". |
| R3 | The main session owns classification, intent/spec authorship, agent selection, tests, verification and the fix loop. Subagents never write competing plans. | §2 says so. Both implementer contracts forbid writing intents/specs and say to report spec gaps instead. |
| R4 | The classification is stated in one line before work starts. | §2 gives the one-line format with a TRIVIAL and a COMPLEX example. |
| R5 | Agents fall into three roles - implementer (may edit inside its area), reviewer (read-only, findings) and verifier (read-only, verdict) - and each has a contract. | Every `.claude/agents/*.md` has a `## Contract` section covering purpose, invocation, scope, inputs, output, required verification, whether it may modify code, and restrictions. `check_agent_config.py` rejects an agent with an unrecognised role or no contract, and any reviewer or verifier that keeps Write/Edit. |
| R6 | `backend-implementer` and `frontend-implementer` exist, with no worktree isolation and the right skills preloaded. | Both files exist, and the validator lists them as expected agents. An `isolation` key on any implementer or the verifier is a validator error. |
| R7 | The verifier checks the tree against the request, intent/spec or brief, repo rules, tests, security constraints and regression risk. It treats the implementer's claims as unverified. | Covered by the procedure in `verifier.md`. |
| R8 | The verifier report lists requirements checked, satisfied and failed, tests executed and their pass/fail results, outstanding issues, and a final PASS/FAIL line. | `verifier.md` has the report format. `check_agent_config.py` requires both `Final status: PASS` and `Final status: FAIL` in it. |
| R9 | A FAIL leads to fix → re-test → re-verify, until PASS or a reported blocker. The loop is capped and the orchestrator never self-grades. | Covered by the `verify` skill §3 and `AGENTS.md` §2. |
| R10 | Intent/spec are required for COMPLEX, optional for SMALL and never for TRIVIAL. The existing templates are reused by copy. | Covered by §2 and `intent-planner`. The templates are unchanged (`git diff .claude/templates` is empty). |
| R11 | The intent covers problem, goal, scope, constraints, decisions and affected areas. The spec covers requirements, acceptance criteria, components, interfaces, data, security, tests and verification criteria, without restating the intent. | `intent-planner` §3 lists both. This spec and its intent follow it. |
| R12 | Review and verification stay distinct, and review runs only when warranted. | The `review` skill states the distinction and when a task invokes `security-reviewer`. `AGENTS.md` §5 says a clean review is not a PASS. |
| R13 | A hook records verifier verdicts against the working tree. When a turn ends with COMPLEX-signature or non-trivial code changes and no PASS for the current tree, it sends the turn back once, and it is cheap when nothing changed. | Covered by `tests/tooling/test_workflow_gate.py`. |
| R14 | A verifier report with no verdict line is sent back once. The verdict is read from the final text or a handed-back report, never from another tool call. | Covered by `test_workflow_gate.py`. |
| R15 | The gate cannot trap a session. It honours `stop_hook_active`, fires once per tree, and an internal error exits 0. | Covered by `test_workflow_gate.py`. |
| R16 | The hook is registered for SessionStart, SubagentStop (verifier) and Stop, and the validator fails if any registration goes missing. | Covered by the `check_workflow_gate` tests in `test_agent_config_check.py`. |
| R17 | Mirrors, docs rows and counts match the tree. | `check_agent_config.py`, `check_docs.py` and `check_csp_hashes.py` all pass. `docs/TESTING.md` lists the new test file with its real test count. |

## 1. Architectural Impact & Component Overview
- **Impacted Layers**: agent configuration and repo tooling only. No SPA, API, schema
  or deploy change.
- **Components**:
  - `AGENTS.md` §2 (routing policy), §5 (review ≠ verification) and §6 (TRIVIAL = the
    minor pass).
  - `.claude/CLAUDE.md` compaction list (tier + latest verdict).
  - `.claude/agents/`:
    - three reviewers + verifier get contracts;
    - `verifier.md` gets the requirement procedure and report;
    - new `backend-implementer.md` and `frontend-implementer.md`.
  - Skills: `verify` (brief → verdict → loop), `intent-planner` (COMPLEX route, section
    additions, plan review) and `review` (distinction, in-task use). Each is mirrored to
    `.agents/skills/`.
  - `.claude/hooks/workflow-gate.py` + `.claude/settings.json`.
  - `scripts/check_agent_config.py`, extended in two places:
    - `check_agents`: roles, contracts, isolation;
    - new `check_workflow_gate`: registration + verdict lines.

## 2. API Contract & Schemas
None (no HTTP surface). The hook's contract is with Claude Code. On each event it reads
the stdin JSON and acts on `hook_event_name`.

| Event | Fields read | Effect |
| :--- | :--- | :--- |
| `SessionStart` | `session_id` | Records `HEAD` as the session base, once per session id. |
| `SubagentStop` (`verifier`) | `last_assistant_message`, falling back to `agent_transcript_path`, plus `stop_hook_active` | No verdict line: exit 2 once. Otherwise stores PASS/FAIL under the working-tree hash. |
| `Stop` | `session_id`, `stop_hook_active` | Diffs base → working tree (plus untracked files). If there is a COMPLEX signal or more than 20 lines of non-test code churn, and no PASS for the tree hash, it exits 2 once per (tree, verdict). |

State lives in `$(git rev-parse --git-common-dir)/claude-workflow/`, outside the working
tree.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None.

## 5. Security & Rate Limiting Review
- The hook writes only under the git directory and never into the working tree.
- The hook never blocks a tool call, only the end of a turn.
- Read-only guarantees are unchanged:
  - the reviewers and the verifier keep `disallowedTools: Write, Edit`;
  - `readonly-bash.py` still covers them;
  - the implementers are not read-only and are not judged by it.
- The `protect-*` guards still apply to implementers, because settings hooks run inside
  subagents.

## 6. Verification & Test Plan

| Requirement | Proven by |
| :--- | :--- |
| R1-R4, R9-R12 | Verifier reads `AGENTS.md` §2/§5/§6, the skills and the agent contracts against the acceptance checks above |
| R5, R6, R8, R16 | `python3 scripts/check_agent_config.py` + `tests/tooling/test_agent_config_check.py` |
| R7 | Verifier reads `verifier.md` |
| R13-R15 | `tests/tooling/test_workflow_gate.py` |
| R17 | `python3 scripts/check_agent_config.py`, `python3 scripts/check_docs.py --show-tokens`, `python3 scripts/check_csp_hashes.py` |

```bash
# Tooling / backend
ruff check server tests
PYTHONPATH=. pytest

# Frontend (unchanged, shared tree)
npm run lint
npm test

# Docs / Hashes / Agent config (non-mutating)
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

## Delivery plan

| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | orchestrator | this intent and spec | - |
| 2 | orchestrator | `AGENTS.md`, `.claude/CLAUDE.md` | R1-R4, R9, R10, R12 |
| 3 | orchestrator | `.claude/agents/*` | R3, R5-R8 |
| 4 | orchestrator | the three skills + mirrors | R9-R12 |
| 5 | orchestrator | `workflow-gate.py`, `settings.json`, validator, tests | R13-R16 |
| 6 | orchestrator | `docs/TESTING.md`, `docs/ECC.md`, `README.md`, `check_docs.py --fix` | R17 |
| 7 | verifier | read-only | all |

All steps go through the orchestrator. The change is agent configuration, which is the
orchestrator's own area. Implementers are not used to build themselves.
