# Intent: Fix the Claude Code setup audit's High and Medium findings

**Date**: 2026-12-11
**Status**: Implemented, except D3's task edit (spec R23(b)): blocked until the owner pastes spec §8 into the Weekly Audit task
**Companion spec**: `.claude/specs/2026-12-11-claude-setup-audit-fixes.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  The 2026-12-11 audit of the Claude Code setup (this session; findings in the
  conversation, not yet in a file) found 2 High and 30 Medium problems. The two High ones break
  the verification loop or its gates today:
  - **H1.** `readonly-bash.py` refuses `check_ui_standards.py` to every subagent, so the
    `verifier` cannot run a gate its own brief lists (`verifier.md:105`). This was
    reproduced live with a subagent.
  - **H2.** `auto-lint.py` runs the global ESLint 10 before the project's pinned ESLint 8,
    so post-edit lint results do not match `npm run lint`.

  The Medium findings fall into four groups:
  - **Secret and write guards** with holes:
    - key files and worker environment files are not denied;
    - the Alpaca, RapidAPI and Nasdaq key shapes are not scanned;
    - `server/requirements*.txt` can be hand-edited;
    - `cd server/alembic/versions && sed -i` bypasses the migration guard;
    - any grep whose pattern contains `=` is refused;
    - `workflow-gate.py`'s high-risk list misses the deploy units, the Containerfile and agent definitions;
    - `spa-egress.json` allows `w3.org` instead of `www.w3.org`. That masked a real
      visitor-facing bug: the dark-theme valid-input check mark at `styles.css:6291,6295`
      never decodes.
  - **Instruction drift.**
    - AGENTS.md loads about 6,300 tokens every session and holds wrong facts (the "Four
      endpoints" line, the Quant exit-78 list, the missing S3 host).
    - The `check_docs.py --fix` rule contradicts `orchestration.md`.
    - The verifier and testing gate lists have drifted from CI.
  - **Stale skills, agents and rules.**
    - Quant has no path-scoped rule.
    - These cite paths, classes and backoff behaviour that no longer exist: the
      `security-audit`, `hunter-worker`, `kafka-stream` and `bedrock-eval` skills, five
      agent definitions, `database.md`, `python-async.md`, `reference-docs.md`,
      `navigation.md`, REVIEW.md and both templates.
  - **The weekly audit routine.** Its prompt lives only in a disabled scheduled task, outside
    the repo, and cites `server/controllers/` for routes and other stale paths. Separately,
    `pre-compact.py` labels whatever intent file is newest on disk as the "Active Intent" in
    every compaction summary.

## 2. Goal
Every guard, gate and instruction in `AGENTS.md`, `.claude/` and `.agents/` matches the code
at HEAD:
- The verifier can run every gate it names.
- Post-edit lint gives the same answer as CI.
- The secret, lockfile and migration guards cover the files and key shapes the Hunter and
  Quant workers added.
- AGENTS.md is shorter, and the domain detail it sheds lives in path-scoped rules and the
  `testing` skill.
- New parity tests fail CI the next time a gate list or allowlist drifts.

## 3. Scope
- **In scope**:
  - H1, H2 and Medium findings 1-30 from the audit, mapped to R1-R24 in the spec.
  - New tooling tests for each hook change.
  - A gate-parity test.
  - A new `quant-worker` rule and a new `weekly-audit` skill, each with its `.agents/` mirror.
  - The one-line CSS fix the egress-allowlist correction depends on.
  - Doc and README updates that these changes make necessary.
- **Explicit Non-Goals**:
  - **The 15 Low findings**, among them:
    - the `enabledPlugins` cleanup;
    - a `permissions.allow` list;
    - the duplicated hook parsing;
    - the `.agents/plugins/portfolio-agents/agents/*.md` divergence;
    - CI's missing `test_hunter_broker_pg.py` run;
    - the `protect-lockfiles` false positive on reads inside `python -c`.
  - **Any `.github/workflows/` change.** None is needed for `check_ui_standards.py`: CI's
    pytest step collects `tests/tooling/test_ui_standards.py`, whose
    `test_real_repo_passes_ui_standards` runs the checker on the tree, so
    `.claude/rules/design-system.md`'s "fails CI" is accurate and stays as it is.
  - Making `check_docs.py` assert that the reference tables are complete.
  - Editing the vendored ECC skills.
  - Re-enabling the Weekly Audit scheduled task.
  - Any change to application behaviour beyond the CSS fix.

## 4. Constraints
- **Standing decisions**:
  - **ADR-016 (no third-party asset origin):** the egress allowlist gets narrower
    (`w3.org` becomes `www.w3.org`, which is an XML namespace, not a fetched origin).
    Nothing new is allowed.
  - **ADR-014 (Alembic only):** the migration guard gets stricter. No migration is written.
  - **ADR-021 (hash-pinned locks):** `server/requirements*.txt` stay generated by
    `uv pip compile`. The new Edit deny matches the one on `package-lock.json`.
  - **ADR-028 / ADR-035 (worker secret isolation):** the new deny rules and secret
    patterns cover the worker environment files and the worker-only keys. No worker code
    changes.
  - **Vendored ECC (`docs/ECC.md`):** the three vendored skills are not edited. The
    repo-convention note goes in `backend-implementer.md`, and the digest check goes in
    `check_agent_config.py`.
  - **The four deliberately anonymous endpoints:** the AGENTS.md wording is corrected, and
    no endpoint or guard changes.
- **Other constraints**:
  - `.claude/templates/**` is Edit-denied (`settings.json:11`) and shell-write-protected,
    so template fixes can only go out as a patch file (decision D1).
  - `.agents/skills` and `.agents/rules` must stay byte-identical to `.claude/`
    (`check_agent_config.py:578-615`).
  - Never work around a hook or permission refusal; report it instead.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| **D1.** Template fixes ship as `.claude/specs/2026-12-11-claude-setup-audit-fixes.templates.patch`; the owner applies it with `git apply` | Lifting the deny rule for one session, or deferring | The deny rule and `protect-bash-writes.py` protect the templates on purpose. A patch keeps that protection, and `git apply --check` proves it applies |
| **D2.** AGENTS.md sheds domain detail to `.claude/rules/hunter-worker.md`, the new `quant-worker.md`, `navigation.md` and the `testing` skill, leaving a one-line pointer to each destination | Keeping AGENTS.md as is; splitting it per tool | Claude and Antigravity get the moved text from `.claude/` and `.agents/rules`. Codex reads only AGENTS.md (`.codex/AGENTS.md` is a stub), so it follows the pointers. That costs one extra read per topic, and in return every session loads about 25% less |
| **D3.** The Weekly Audit prompt moves into a `weekly-audit` project skill. The scheduled task's prompt is shortened to "invoke the `weekly-audit` skill" **only if the owner approves that outward change**, and it stays disabled. The owner approved; the platform then refused the edit (agents may change only tasks they created), so the spec's §8 holds the prompt for the owner to paste | Leaving the prompt outside the repo; re-enabling the task | A prompt in the repo is versioned, reviewed and checked by `check_agent_config.py`. A fresh-clone run only finds the skill once it is on `main`, so re-enabling is the owner's call after merge |
| **D4.** The `styles.css:6291,6295` fix ships on this branch | A separate frontend PR | After R9, `protect-spa-egress.sh` refuses the next edit to a file that still holds `http://w3.org/`, so the two have to land together |
| **D5.** `check_docs.py --fix` belongs to the tests step, before `verify`, and the final response quotes the verifier's `--show-tokens` table | Keeping AGENTS.md's "after completing any task" timing | `orchestration.md:61`: any edit after a PASS voids it, `--fix` included |
| **D6.** One gate-parity test (`tests/tooling/test_gate_parity.py`) ties CI's script gates, `verifier.md` and the `readonly-bash.py` allowlist together | Fixing the three lists by hand only | H1 and the CI drift are the same failure: three lists with nothing checking them against each other |
| **D7.** The orchestrator implements the agent-config, hook and CSS steps. `docs-implementer` and `readme-implementer` take docs and README; `security-reviewer` reviews | Sending the hooks to `backend-implementer` | `orchestration.md` gives no implementer `.claude/` or `.agents/`. Earlier agent-config work (2026-11-12) was the orchestrator's own |

## 6. Assumptions
- The finding list and line numbers are the ones verified in this session on HEAD
  `32c70fc`. Implementation re-reads each cited line before editing it.
- Hook input carries `agent_type` for subagent calls. This was confirmed live.
- The owner's approval message may override D1-D4. Without an override, the defaults above apply, and
  the scheduled task is **not** touched.
- `POST /contact` and the public `/analytics/app/*` twins are anonymous by design, each with
  its own guard (`docs/SECURITY.md:754`, `:1800`). The AGENTS.md fix names them and leaves
  them unchanged.

## 7. Impacted Layer Matrix & Quality Gates
Tick the impacted layers; each one's gates run once, after the last edit:

- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test` (builds `dist/` and enforces the size budget). The only change is two `styles.css` lines
- [x] **Backend API** (`server/`): `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`. No `server/` code changes; the new tests under `tests/tooling` run in this suite
- [ ] **Database** (`server/models/`, `server/alembic/`): untouched
- [ ] **Hunter worker / extension**: untouched (rules and skills only)
- [ ] **CI/CD** (`.github/workflows/`): untouched (`.gitleaks.toml` is config read by CI, not a workflow)
- [x] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): `python3 scripts/check_agent_config.py` && `PYTHONPATH=. pytest tests/tooling`
- [x] **Docs / Hashes** (`docs/`, `README.md`): `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: two CSS lines change, so bundle size does not.
  Session context shrinks (AGENTS.md about −25%). The new rule loads only for Quant paths.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: guards only get stricter. The risk is a new false
  positive that blocks normal work, so every guard change ships with tests for both
  refusal and allowance: grep with `=` allowed, `cd` into migrations refused, and an
  ordinary `cd server` allowed. `security-reviewer` reviews the hooks, the deny rules,
  the secret patterns and `.gitleaks.toml`.
- **Data / Rollback**: no data or schema change. Each step is its own commit and can be
  reverted on its own. The scheduled-task change (D3) is reversible by restoring the
  saved prompt, which this branch keeps verbatim in the skill.
