# Intent: Trim the Agent Configuration and Cover Every App

**Date**: 2027-01-01
**Status**: Implemented
**Companion spec**: `.claude/specs/2027-01-01-agent-config-trim.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (the tools he works with every day, and what they cost)
- **Problem Statement**: An audit on 2027-01-01 found that the agent configuration
  spends tokens on text nobody needs in that moment (`AGENTS.md` and `CLAUDE.md` are 308
  lines, in every session and in every agent that loads them; two near-identical docs
  agents each rebuild context the main session has), and that it has gaps (the React apps
  other than Quant are missing from the testing skills and agents, `apps/shelf` is not
  installed in a cloud session, and two files treat a web session as one nobody answers).

## 2. Goal
Every session and agent run loads less, no rule is lost, and the testing skills and
frontend agents know every app in `apps/`. The owner approved the audit's repository
changes on 2027-01-01.

## 3. Scope
- **In scope**: `AGENTS.md`, `.claude/`, `.agents/plugins/`, `scripts/check_agent_config.py`,
  a new `scripts/pr_status.py`, their tests, and the docs that describe them.
- **Explicit Non-Goals**:
  - The model pin. The pin is Opus 5.5 and the sampled sessions ran on 5.6; which one to
    settle on is the owner's choice (5.6 needs 30-day data retention).
  - claude.ai connectors, synced skills and the "Weekly Audit" scheduled task: account
    settings, not files here.
  - The `rj-mods` plugin. The audit proposed removing it because a cloud session never
    loads it, but `README.md` describes it at work on the owner's own computer.
  - `readonly-bash.py`'s list of apps. It refuses the Hunter and Portfolio gates to
    read-only agents; widening a guard was not in the audit, so it is reported.
  - `.claude/templates/`, which only the owner edits.
  - Vendored skills, which are never hand-edited.

## 4. Constraints
- **Standing decisions**: none of the `AGENTS.md` non-goals changes, and the table stays
  whole. `docs/ECC.md`: three vendored skills, unedited; their listing changes in
  `settings.json` only.
- **Other constraints**: `AGENTS.md` and the rules also serve Antigravity, so `AGENTS.md`
  names nothing only Claude Code has, and rule frontmatter keeps `trigger` and `globs`.
  Every agent keeps its Antigravity counterpart.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| One `docs-sync` skill holds the change-to-document map; the main session uses it | Keep two docs agents | The main session already holds the diff; an agent starts by rebuilding it |
| Keep `docs-implementer`, widened to `README.md`, for large rewrites; delete `readme-implementer` | Delete both | A rewrite of many docs would still flood the main context |
| The `testing` skill is the one list of gates; `verifier`, `apps-migration.md` and `AGENTS.md` §6 point at it | A copy in each | Three copies had already drifted: two of them knew nothing of Hunter, Admin or the shelf |
| Lower the validator's byte caps to just above the new sizes | Leave them | A cap far above the file lets the text grow back unseen |
| `playwright` set to `false`, `frontend-design` removed | Remove both keys | `false` also wins over a user-level `true`; `frontend-design` was never used and never loaded here |
| `scripts/pr_status.py` in Python | The audit's `.sh` | The other helpers are Python, and a stand-in `gh` can test it without `jq` |

## 6. Assumptions
- "Go ahead" approves the audit's table and top five as far as they are repository files.
- Detail removed from `AGENTS.md` must exist in a rule, a skill or a doc before it goes.

## 7. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend SPA**
- [x] **Backend lint and tooling tests**: `ruff check server tests`, `PYTHONPATH=. pytest tests/tooling`
- [ ] **Database**
- [ ] **Hunter worker / extension**
- [ ] **CI/CD**
- [x] **Agent config**: `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`
- [x] **Formatting** (`.claude/settings.json`): `npm run format:check`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: None; nothing here ships.
- **API Cost / Rate Limits**: Lower token use. `pr_status.py` makes a few GitHub reads a run.
- **Security / Authentication**: `settings.json`, a hook, the agents and the validator are on
  the security-sensitive list, so `security-reviewer` reads the change. No deny rule, hook
  registration or guard is loosened.
- **Data / Rollback**: Revert the commit.
