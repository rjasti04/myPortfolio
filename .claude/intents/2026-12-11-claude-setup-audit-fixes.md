# Intent: Fix the Claude Code setup audit's findings (High, Medium and Low)

**Date**: 2026-12-11
**Status**: Implemented (R1-R44; the Low findings and the flaky test approved by the owner's "Go ahead" on 2026-12-11, R44 from the step 24 security review)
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

  The 16 Low findings (numbered L1-L16 in the spec's §9) were left for later. The owner
  then asked for them too ("fix the low issues remaining from audit"), and for one
  pre-existing test flake: `test_deleting_a_document_clears_phase3_references` sometimes
  fails when the backend suite runs in parallel. Three Lows are already closed: L3 and L5
  by R12 and R24, and L15 does not reproduce (the verifier ran `server/.venv/bin/pytest`
  in every round). The rest are config drift (plugins, the orchestration rule, skills,
  agents, the design-system rule, `docs/ECC.md`), hook defects (`auto-lint.py`'s scope,
  two hooks that skip silently without `jq`, wrong advice in `protect-lockfiles.py`, a
  dead `MultiEdit` branch, duplicated shell-parsing tables, a misleading refusal for a
  lockfile named inside `python -c`), no `permissions.allow` list, Antigravity agent
  stubs that restate gate lists which drifted, and CI never running
  `test_hunter_broker_pg.py`.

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
- (R27-R43) The project settings enable only plugins whose marketplace resolves, gate
  commands run without a prompt, every hook says what it did and why, the Antigravity
  agent stubs cannot drift, CI runs both optional PostgreSQL tests, and the flaky test
  either has its root cause fixed or names that cause the next time it fails.

## 3. Scope
- **In scope**:
  - H1, H2 and Medium findings 1-30 from the audit, mapped to R1-R24 in the spec.
  - New tooling tests for each hook change.
  - A gate-parity test.
  - A new `quant-worker` rule and a new `weekly-audit` skill, each with its `.agents/` mirror.
  - The one-line CSS fix the egress-allowlist correction depends on.
  - Doc and README updates that these changes make necessary.
  - Low findings L1, L2, L4, L6-L14 and L16 (R27-R41, spec §9 maps each), with tests
    for every hook and validator change.
  - `test_deleting_a_document_clears_phase3_references`'s parallel-run failure (R42):
    its root cause if it reproduces, and otherwise a test that names its own cause next
    time.
- **Explicit Non-Goals**:
  - **L3, L5 and L15**, closed with evidence in spec §9 (R12, R24; L15 does not reproduce).
  - **Any `.github/workflows/` change but R41's**: one more test file in the existing
    "Prove the hunter_worker Guards Refuse" step. None is needed for
    `check_ui_standards.py`: CI's pytest step collects `tests/tooling/test_ui_standards.py`,
    whose `test_real_repo_passes_ui_standards` runs the checker on the tree, so
    `.claude/rules/design-system.md`'s "fails CI" is accurate and stays as it is.
  - Wildcard or `PYTHONPATH=`-prefixed allow rules (D9).
  - Fixing the 56 ruff findings in `scripts/optimize_images.py`, `verify_images.py` and
    `generate_app_tiles.py`; CI does not lint `scripts/` (D11).
  - Making `check_docs.py` assert that the reference tables are complete.
  - Editing the vendored ECC skills.
  - Re-enabling the Weekly Audit scheduled task.
  - Any change to application behaviour beyond the CSS fix (R42 changed only the test harness and its test, D16).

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
| **D3.** The Weekly Audit prompt moves into a `weekly-audit` project skill. The scheduled task's prompt is shortened to "invoke the `weekly-audit` skill" **only if the owner approves that outward change**, and it stays disabled. The owner approved; the platform then refused the edit (agents may change only tasks they created), so the spec's §8 holds the prompt, which the owner pasted on 2026-12-11 | Leaving the prompt outside the repo; re-enabling the task | A prompt in the repo is versioned, reviewed and checked by `check_agent_config.py`. A fresh-clone run only finds the skill once it is on `main`, so re-enabling is the owner's call after merge |
| **D4.** The `styles.css:6291,6295` fix ships on this branch | A separate frontend PR | After R9, `protect-spa-egress.sh` refuses the next edit to a file that still holds `http://w3.org/`, so the two have to land together |
| **D5.** `check_docs.py --fix` belongs to the tests step, before `verify`, and the final response quotes the verifier's `--show-tokens` table | Keeping AGENTS.md's "after completing any task" timing | `orchestration.md:61`: any edit after a PASS voids it, `--fix` included |
| **D6.** One gate-parity test (`tests/tooling/test_gate_parity.py`) ties CI's script gates, `verifier.md` and the `readonly-bash.py` allowlist together | Fixing the three lists by hand only | H1 and the CI drift are the same failure: three lists with nothing checking them against each other |
| **D7.** The orchestrator implements the agent-config, hook and CSS steps. `docs-implementer` and `readme-implementer` take docs and README; `security-reviewer` reviews | Sending the hooks to `backend-implementer` | `orchestration.md` gives no implementer `.claude/` or `.agents/`. Earlier agent-config work (2026-11-12) was the orchestrator's own |
| **D8.** `frontend-design` is enabled from `claude-plugins-official`, where it exists; `rj-mods@rj-mods` leaves the project settings for the owner's user settings; the 15 `false` entries stay; `check_agent_config.py` fails a `true` plugin whose marketplace is neither `claude-plugins-official` nor declared in `extraKnownMarketplaces` | Deleting the `false` entries; declaring the owner's local `rj-mods` marketplace | A project `false` overrides a user-scope `true`, so those entries do work. Neither `anthropic-plugin-directory` nor `rj-mods` is a known marketplace in a cloud session (`known_marketplaces.json` lists only the official one), so both `true` entries load nothing there, and `rj-mods` has no source a clone could fetch |
| **D9.** `permissions.allow` lists the gate commands exactly (spec §9): no `*`, no `PYTHONPATH=` prefix | Wildcard rules (`Bash(pytest *)`); `allowed-tools` per skill | A rule with no `*` matches one exact command. `pytest` takes `--basetemp`, which deletes a directory, and an env-var prefix is matched only for known-safe variables, which `PYTHONPATH` is not documented to be. Hooks still run first, so nothing a guard refuses becomes allowed |
| **D10.** Audit row #11 (`allowed-tools` on `testing`/`verify`) closes as superseded by D9 | Adding `allowed-tools` | It pre-approves only for the turn that invokes the skill, the harness declined it once (2026-11), and D9 covers the same commands for every turn |
| **D11.** `auto-lint.py` lints what CI lints: ruff on `server/` and `tests/`; ESLint on the files `package.json`'s `lint:js` globs name; Stylelint on `frontend/**/*.css` | Keeping `scripts/` | Three `scripts/*.py` files carry 56 findings CI never sees, so an edit there was refused for errors it did not add; the JS scope missed `extension/hunter/`, `scripts/*.mjs` and `scripts/tests/`, and CSS had no post-edit lint at all |
| **D12.** `protect-secrets.py` drops its `MultiEdit` `edits` handling | Keeping it | No hook matcher routes `MultiEdit`, and the session's tools have no such tool; the docstring claimed coverage nothing exercises |
| **D13.** The ten Antigravity agent files stay pointer stubs, rebuilt from one template: frontmatter `name`/`description` equal the `.claude/agents/` original, the body links the contract and maps tool names, and restates no gate or scope. `check_agent_config.py` checks the set, the template and that read-only agents carry no write tool | Copying each full contract into the stub | The contracts name Claude Code tools and preloaded skills Antigravity lacks; the drift was in gate lists the stubs restated, so the fix is to stop restating them |
| **D14.** `protect-lockfiles.py` still refuses a lockfile named inside opaque code (`python3 -c`), but says it cannot tell whether the command writes it and points to `Read`/grep | Allowing opaque reads | An opaque segment can write as easily as read; only the message was wrong |
| **D15.** CI's existing Postgres step also runs `tests/backend/integration/test_hunter_broker_pg.py` | A new job | The step already has the migrated database and `HUNTER_TEST_PG_URL`; the broker test needs nothing else |
| **D16.** R42 is fixed where the root cause is, after it is found (systematic-debugging Phase 1). *Outcome:* the cause reproduced in a loaded parallel run (spec §9): a query cancelled in flight makes SQLAlchemy invalidate the test engine's one `StaticPool` connection, SQLite drops the in-memory database with it, and every later test on that xdist worker, this one included, fails with "no such table". The fix is in `tests/backend/conftest.py`: a named shared-cache database held open by an anchor connection, proven by a test that fails on the old URL. The test's step-by-step assertions stay | Marking the test flaky or retrying it; changing the delete path on a guess; finding and changing every test that cancels a query | A retry hides a real race; the delete path was never at fault; cancelling a query is ordinary behaviour for a worker's timeout or a dropped stream, so the harness must survive it rather than each test avoid it |
| **D17.** The step 24 security review's findings in code this work wrote or rewrote are fixed here (R44): `-m` inside a Python option cluster, wrapper long options that take a value, the word after a non-`env` wrapper, the read-only line the stub rewrite dropped, a displaced comment. The out-of-diff Medium (the read-only guard lets an agent run code it placed outside the repository) and pinning the allow list go to the owner | Fixing every finding now; reporting all of them and fixing none | The first group sits in `_shell_rules.py`, which R38 made the one copy every guard reads, and in R40's stubs, so shipping R38 and R40 without them ships the gaps with a claim of closure. The out-of-diff Medium changes what every read-only agent may run (redirect targets, `cd`, test paths) and needs its own design |

## 6. Assumptions
- The finding list and line numbers are the ones verified in this session on HEAD
  `32c70fc`. Implementation re-reads each cited line before editing it.
- Hook input carries `agent_type` for subagent calls. This was confirmed live.
- The owner's approval message may override D1-D4. Without an override, the defaults above apply, and
  the scheduled task is **not** touched.
- `POST /contact` and the public `/analytics/app/*` twins are anonymous by design, each with
  its own guard (`docs/SECURITY.md:754`, `:1800`). The AGENTS.md fix names them and leaves
  them unchanged.
- (R27-R43) The owner's "Go ahead" on 2026-12-11 approves D8-D16, including the allow list
  and the CI step, which were held for explicit approval. The harness may still refuse the
  `permissions.allow` edit, as it declined `allowed-tools` in 2026-11; that is reported,
  not worked around. A push touching `.github/workflows/` may be refused for lack of
  workflow permission; that is reported too.
- The owner moves `rj-mods@rj-mods` into `~/.claude/settings.json` on their own machine
  after merge (D8).

## 7. Impacted Layer Matrix & Quality Gates
Tick the impacted layers; each one's gates run once, after the last edit:

- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test` (builds `dist/` and enforces the size budget). The only change is two `styles.css` lines
- [x] **Backend API** (`server/`): `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`. No `server/` code changes; the new tests under `tests/tooling` run in this suite
- [ ] **Database** (`server/models/`, `server/alembic/`): untouched
- [ ] **Hunter worker / extension**: untouched (rules and skills only)
- [x] **CI/CD** (`.github/workflows/`): R41 only, one test file in an existing step; `.gitleaks.toml` is config read by CI
- [x] **Backend tests** (`tests/backend/`): R42; `PYTHONPATH=. pytest -n auto` three consecutive times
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
