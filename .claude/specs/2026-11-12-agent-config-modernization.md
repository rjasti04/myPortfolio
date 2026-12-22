# Technical Specification: Agent Configuration Modernization

**Related Intent**: [`.claude/intents/2026-11-12-agent-config-modernization.md`](../intents/2026-11-12-agent-config-modernization.md)
**Target Audience**: Work Sample / Owner
**Status**: Phases 1 and 2 (R1-R17) delivered. Phase 3 (R18-R25) is in progress. Phases 4-5 add their requirements here when they start.

---

## Requirements & Acceptance Criteria (Phase 1 - Safety)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The Postgres MCP launcher is gone and the one committed MCP server is Supabase's local endpoint. | `.agents/scripts/run_postgres_mcp.py` does not exist; `.agents/plugins/portfolio-agents/mcp_config.json` declares exactly `supabase-local` with `serverUrl` `http://localhost:54321/mcp`. |
| R2 | The validator rejects any MCP server in agent configuration that is neither a loopback URL nor explicitly permitted. An unpermitted entry carries an address and nothing else, and the rule reaches the other tools' project MCP files. | `test_mcp_server_*` cases: a `command`, an `npx -y` download, a remote URL, a remote address beside a loopback one, and `headers`, `env` or `args` on a loopback entry each fail; a loopback URL passes. |
| R3 | No agent-configuration file names a machine: no `file://` URL and no absolute home-directory path. The ten plugin agents link their contracts repo-relatively and every link resolves. | `test_agent_config_has_no_machine_paths` cases; `test_plugin_agent_contract_links_resolve` on the real tree. |
| R4 | `.antigravityignore` does not ignore `.claude/` and ignores every `.env` variant except `.env.example`. | `test_antigravityignore_*` cases against the validator; the real tree passes. |
| R5 | In Claude Code, a Bash or PowerShell command that runs `alembic upgrade`, `downgrade` or `stamp` against a live database yields a `PreToolUse` `ask` decision, including through a wrapper (`timeout`, `sudo -u`, `env`, `xargs`, `watch`), a runner (`uv run`), `python -m`, `eval` and `bash -c`. The offline `--sql` form, the read-only subcommands, and text that merely mentions the words do not. | `MIGRATION_ASK` and `MIGRATION_SILENT` tables in `tests/tooling/test_bash_write_guard.py`. |
| R6 | In Antigravity, the same commands are denied with a reason that tells the owner to run them, from the same `live_migration` Claude Code's guard calls. | `MIGRATION_DENIED` and `MIGRATION_ALLOWED` tables in `tests/tooling/test_antigravity_guard.py`. |
| R7 | A Write, Edit or NotebookEdit in Claude Code whose new content holds a credential-shaped token is blocked (exit 2) outside the test directories; the message names the rule and file, never repeats the token, and names no way round. No inline comment exempts a line. | `tests/tooling/test_secret_guard.py`: one blocked case per pattern, allowed cases for `tests/`, `frontend/tests/` and `scripts/tests/`, a blocked case per inline marker, a notebook cell, and an assertion that stderr lacks the token. |
| R8 | The same patterns are enforced on both tools' shell paths and on Antigravity's file edits, every guard reading `.claude/hooks/_secret_patterns.py` and the two shell guards importing one `.claude/hooks/_shell_rules.py`. On the shell path the rule covers a command that writes a tracked non-test file and one that keeps or publishes its own text (`git commit -m`, `gh pr create --body`, a diff handed to `git apply`). Searching for a fake key is not blocked. Antigravity's guard also refuses a `.env` read through the shell. | `SECRET_WRITE_*` tables in `test_bash_write_guard.py`; `SHELL_SECRET_*` and secret-file cases in `test_antigravity_guard.py`; `test_secret_guard_*` in the validator tests. |
| R9 | CI scans the pull request's tree for credentials with gitleaks at a pinned version, using `.gitleaks.toml`, whose allowlist is anchored at the repository root, and ignoring inline `gitleaks:allow` comments. The current tree is clean under that configuration and a planted key fails it. | `tests/tooling/test_secret_scan_config.py`: static cases for the pin, `--redact`, pull-requests-only and the allowlist's reach; with `GITLEAKS_BIN` and `ACTIONLINT_BIN` set, the tree scans clean, a planted AWS key pair fails the scan, and `actionlint` exits 0. |
| R10 | Every existing gate still passes. | `python3 scripts/check_agent_config.py`, `python3 scripts/check_docs.py`, `python3 scripts/check_csp_hashes.py`, `ruff check server tests`, `PYTHONPATH=. pytest`. |
| R11 | `README.md` and `docs/` describe the new guards, the CI job and the MCP server, and no longer describe the removed launcher. | `docs-reviewer`-style grep: `run_postgres_mcp` and `supabase-db` appear nowhere outside `.claude/intents/`, `.claude/specs/` and `docs/review/`; `protect-secrets` and `secret-scan` are documented. |

## Requirements & Acceptance Criteria (Phase 2 - Prettier setup, pull request 1)

Formatting changes quotes and line breaks. This pull request fixes the code that
depends on them and configures Prettier. It reformats nothing.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R12 | The build writes the service worker's content-hashed `CACHE_NAME` and its precache list whichever quotes `sw.js` uses, and fails, naming the constant, if it cannot rewrite either one. | `scripts/tests/build.test.js`, "CACHE_NAME versioning": one case with the other quote style, one failing case per constant. |
| R13 | No test or generator depends on unformatted source text. | `npm test` and `npm run check:resume` pass on this tree and on a scratch copy of it after `npm run format`. |
| R14 | `npm run format` and `npm run format:check` cover HTML, CSS, JavaScript, TypeScript, JSON and YAML across the repository, `quant/` included, at `printWidth` 120, and never touch Markdown. Every `.prettierignore` entry sits under a comment giving its reason. | `npm run format:check` lists every file it would change (330 on this tree, so it exits 1 until the reformat). The list includes `quant/src/main.tsx`, `scripts/build.mjs`, `frontend/sw.js` and `.github/workflows/ci.yml`. It includes no `.md` file and nothing `.prettierignore` names, such as `frontend/index.html`, `frontend/admin.html`, `frontend/hunter.html`, `frontend/js/search-index.js`, `question_catalog.json` and `tests/backend/`. `.prettierrc.json` sets `printWidth` 120, and no other Prettier configuration exists. |

## Requirements & Acceptance Criteria (Phase 2 - Reformat, pull request 2)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R15 | Every reformatted line is formatter output. The hand-written changes are the CI step, its two autopilot policy lines, and the instructions and docs that say what CI runs or quote a line count. | On a scratch copy of the parent commit, run `npm run format` and `python3 scripts/check_docs.py --fix`. The only files that differ from this pull request are `.github/workflows/ci.yml`, `.github/pr-autopilot.json`, `AGENTS.md`, the `testing` skill, `README.md`, `docs/OPERATIONS.md`, `docs/TESTING.md`, `.claude/rules/reference-docs.md` (recomputed counts) and this spec and its intent. |
| R16 | CI fails on unformatted code, and PR Autopilot treats that failure as a formatting one. | `Frontend Lint & Tests` runs `npm run format:check`, without `continue-on-error`, before the tests. `.github/pr-autopilot.json` maps the step to `lint_or_format` and runs the command first in that job's `validate` list. `npm run format:check` exits 0 on this tree and 1 with one unformatted file. |
| R17 | The shipped site behaves and looks the same. | Build the parent commit and this one, and replace content hashes with a placeholder.<br>• `dist/`: every JavaScript and CSS file is identical, except whitespace inside one CSS `calc()` and `sw.js`, which ships unminified and is identical once minified.<br>• The six tool and privacy pages ship unminified HTML: same elements, attributes and text, apart from spaces at the edges of a block or button, and every element keeps its position at 375 and 1280 px.<br>• `quant/dist/`: identical, except six files where Prettier splits neighbouring JSX text at different points (`"a", " "` becomes `"a "`). The rendered text is the same.<br>• Source maps carry the source, so they differ. |

## Requirements & Acceptance Criteria (Phase 3 - Instructions, pull request 3)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R18 | `AGENTS.md` is at most 21,000 bytes. With `.claude/CLAUDE.md`, which imports it, at most 25,000. | `check_entrypoint_budgets` in the validator, with a passing and a failing case for each cap. |
| R19 | Every fact cut from "Environment Context" is still in the doc that section points to. | "Where the cut facts live" below lists each cut and the heading that holds it; `docs-reviewer` confirms every row. |
| R20 | Mechanics only Claude Code has are in `.claude/CLAUDE.md`, not in `AGENTS.md`. | The validator: `CLAUDE.md` names the three tier skills, and `AGENTS.md` names no `tier-*` skill and no `.claude/hooks/` file. |
| R21 | Every rule loads in both tools from one file. | The validator: each `.claude/rules/*.md` has `paths:`, `trigger: glob`, `globs:` equal to `paths:`, and `description:`; each `.agents/rules/*.md` is a symlink to its namesake. |
| R22 | Skills exist once. | `check_skills_manifest`: `.agents/skills.json` points at `.claude/skills` and excludes exactly the three tier skills; `.agents/skills/` does not exist. |
| R23 | The deprecated pointer files are gone and nothing current refers to them. | `check_no_deprecated_stubs`; `git grep` for the six names outside intents, specs and `docs/review/` finds only that check, its tests and the `.gitignore` entry for the IDE's own folder. |
| R24 | Plugin agents use Antigravity 2.0's tool names, and a read-only agent has no tool that writes. | `check_plugin_agent_tools`, with a failing case for an old name and for a reviewer that can write. |
| R25 | A repo-wide search skips history, and a search that names a history folder still works. | The validator checks the `.ignore` entries, and that no other folder holds an `.ignore` or `.rgignore`. Once by hand: `rg -l <word>` lists no file under the four folders, and `rg -l <word> .claude/specs` does. |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (phase 2: two generated comments in `frontend/js/terminal/registry.js`, then layout only across `frontend/` and `quant/`)
  - [ ] Backend API (`server/routes/`, `server/services/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [x] CI/CD & Deploy (`.github/workflows/ci.yml` - one new pull-request job)
  - [x] Agent configuration (`.claude/hooks/`, `.claude/settings.json`, `.agents/`, `scripts/check_agent_config.py`)

**Components**

| Component | Change |
| :--- | :--- |
| `.claude/hooks/_secret_patterns.py` | New. `PATTERNS`, `is_exempt_path(rel)`, `scan(text) -> list[(rule, line_no, masked)]`. Stdlib only. |
| `.claude/hooks/protect-secrets.py` | New `PreToolUse` guard on `Write\|Edit` and `NotebookEdit`. Reads `tool_input.content`, `new_string` or `new_source`. Exit 2 on a hit; any error after the payload is read refuses. |
| `.claude/hooks/_shell_rules.py` | New. `live_migration(command)`, `secret_exposure(command, written)`, `is_secret(rel)`, `paths(command, root)`, built on `_bash_targets.py`. Imported by both tools' shell guards. |
| `.claude/hooks/protect-bash-writes.py` | Adds `check_secret_writes` and `migration_confirmation` (prints the `ask` decision), both deciding through `_shell_rules.py`; reads PowerShell paths with their backslashes. |
| `.claude/settings.json` | Registers `protect-secrets.py` in the existing `Write\|Edit` `PreToolUse` group and in a new `NotebookEdit` group. |
| `.agents/hooks/pre_tool_guard.py` | Adds the secret scan to `check_file_edit`; `check_shell_command` asks `_shell_rules.py` about migrations, credential exposure and secret files. Targets are always resolved, and an internal error denies. |
| `.agents/plugins/portfolio-agents/mcp_config.json` | `supabase-local` only. |
| `.agents/scripts/run_postgres_mcp.py` | Deleted. |
| `.agents/plugins/portfolio-agents/agents/*.md` | `file:///Users/...` replaced by `../../../../.claude/agents/<name>.md`. |
| `.antigravityignore` | Drops `.claude/`; `.env` becomes `.env*` plus `!.env.example`. |
| `.gitleaks.toml` | New. Default rules plus a root-anchored path allowlist for fixtures and catalogs. |
| `.github/workflows/ci.yml` | New `secret-scan` job, pull requests only, with `--redact` and `--ignore-gitleaks-allow`. |
| `scripts/check_agent_config.py` | New checks: `check_mcp_servers`, `check_machine_paths`, `check_antigravityignore`, `check_secret_guard`. |

**Components, phase 2 setup**

| Component | Change |
| :--- | :--- |
| `.prettierrc.json` | New. `printWidth: 120`; everything else is Prettier's default, which matches the double quotes the code already uses. |
| `.prettierignore` | Adds Markdown, one generated file, two pages whose header must match the ignored `index.html`, and fixtures and data. |
| `package.json` | `format` and `format:check` add `mjs`, `ts` and `tsx` and drop `md`. |
| `scripts/build.mjs` | Rewrites `CACHE_NAME` and `PRECACHE_URLS` one at a time, accepts either quote, and throws when a constant is not found. Before, it threw only when neither was. |
| `scripts/generate_resume.py` | Writes `// prettier-ignore` above the two arrays it generates inside `registry.js`, so the hand-written rest of the file can be formatted. |

**Components, phase 2 reformat**

| Component | Change |
| :--- | :--- |
| `.github/workflows/ci.yml` | New step `Check Code Formatting (Prettier)` in `frontend-check`, after the linters and before the tests. |
| `.github/pr-autopilot.json` | The step's category, and `npm run format:check` first in the job's `validate` list. |
| About 330 files Prettier covers | Layout only. |

**Components, phase 3**

| Component | Change |
| :--- | :--- |
| `AGENTS.md` | Tool-neutral. "Environment Context" keeps what stops a wrong proposal and points to the docs for the rest. |
| `.claude/CLAUDE.md` | Gains what only Claude Code has: the model pin, the tier skills, the hooks and the vendored skills. |
| `.claude/rules/*.md` | Antigravity's `trigger`, `globs` and `description` beside `paths`. New: `frontend-js-ui.md`, `quant-worker.md`. `design-system.md` no longer loads for every JavaScript file. |
| `.agents/rules/*.md` | All ten are symlinks. |
| `.agents/skills.json` | New. Points Antigravity at `.claude/skills`; the 18 copied folders under `.agents/skills/` go. |
| `AI_CONTEXT.md`, `.antigravity/{instructions,architecture}.md`, `.antigravity/rules/webgl_standards.md`, `.amazonq/rules/AMAZONQ.md`, `.codex/AGENTS.md` | Deleted. Each only pointed to `AGENTS.md` or `docs/ARCHITECTURE.md`. The one rule `webgl_standards.md` still stated (cancel every animation frame on teardown, 60 fps on a mid-range phone) had been merged nowhere, so it moves to `frontend-js-ui.md`. |
| `.agents/plugins/portfolio-agents/agents/*.md` | `read_file`, `write_file`, `edit_file`, `run_command`. |
| `.ignore`, `.git-blame-ignore-revs` | New. Hide history from repo-wide searches; skip the reformat commit in `git blame`. |
| `.github/pr-autopilot.json` | `.ignore` and `.rgignore`, at any depth, need the owner's approval and are forbidden to both agents, because they decide what an agent sees. |
| `scripts/check_agent_config.py` | The checks above. The mirrored-skill and stub checks go. |

---

## 2. API Contract & Schemas
None. No route, schema or client call changes.

**Hook contracts**

- `protect-secrets.py` (Claude, `PreToolUse`, `Write|Edit`): stdin is the tool
  payload. Exit 0 passes. Exit 2 blocks, with stderr
  `Error: <rule> in <rel path> (line N of the new text): <first 4 chars>…`.
- `protect-bash-writes.py` migration branch: exit 0 with stdout
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": "..."}}`.
  Every refusal in the file still exits 2 and takes precedence, because the
  confirmation is the last check to run.
- `pre_tool_guard.py` (Antigravity): `{"decision": "deny", "reason": "..."}` for
  both new cases, as for its existing ones.

**Patterns** (`_secret_patterns.py`)

| Rule | Shape |
| :--- | :--- |
| AWS access key id | `AKIA` or `ASIA` + 16 of `A-Z0-9`, not embedded in a longer run |
| Private key block | `-----BEGIN [...] PRIVATE KEY-----` |
| GitHub token | `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` + 36 or more, or `github_pat_` + 50 or more |
| Slack token | `xoxb-`/`xoxa-`/`xoxp-`/`xoxr-`/`xoxs-` + 10 or more |
| Anthropic API key | `sk-ant-` + 20 or more |
| Bedrock API key | `ABSK` + 20 or more base64 characters |

Exempt paths: `tests/**`, `frontend/tests/**`, `scripts/tests/**`, and nothing
else. No inline marker exempts a line: the first draft honoured `gitleaks:allow`
and named it in the refusal, which taught an agent to append it and pass the
guard and the CI scan together (security review, Medium).

**Build contract (phase 2)**

- A constant the build cannot rewrite in `sw.js` stops it with
  `sw.js: <constant> was not rewritten`. The emitted `dist/sw.js` is unchanged in
  form: a single-quoted `CACHE_NAME` and a JSON precache list.

---

## 3. Database Schema & Migration Plan
None. No model or revision changes. The migration *commands* gain a confirmation
(R5, R6); the migrations themselves are untouched.

---

## 4. Frontend Implementation & DOM Contract
None. Phase 2's setup adds comments to one module; no markup, style or behaviour
changes.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits configured on endpoints. *Not applicable - no endpoint changes.*
- [x] No secrets logged or returned in payload. The guards print a rule name, a
  path, a line number and four leading characters, never the matched value.
- [x] Inline script modifications accounted for in CSP hashes. *Not applicable.*
- [x] No credential in committed agent configuration: the MCP entry is a loopback
  URL; the hosted endpoint and its project ref stay in user-level configuration.
- [x] New guards fail closed: `protect-secrets.py` refuses on any error after the
  payload is read, as `protect-bash-writes.py` already does, and Antigravity's
  guard denies on an internal error. A payload that is not JSON passes in all
  three, deliberately: there is no write in it to judge.
- [x] `security-reviewer` ran on the diff before verification: no Critical or
  High; all seven Medium and eight of the nine Low findings are addressed in this delivery
  (see "Security review" below).

---

## 6. Verification & Test Plan

| ID | Proven by |
| :--- | :--- |
| R1 | `python3 scripts/check_agent_config.py` (`check_mcp_servers`); `test ! -e .agents/scripts/run_postgres_mcp.py` |
| R2 | `pytest tests/tooling/test_agent_config_check.py -k mcp_server` |
| R3 | `pytest tests/tooling/test_agent_config_check.py -k "machine_paths or contract_links"` |
| R4 | `pytest tests/tooling/test_agent_config_check.py -k antigravityignore` |
| R5 | `pytest tests/tooling/test_bash_write_guard.py -k migration` |
| R6 | `pytest tests/tooling/test_antigravity_guard.py -k migration` |
| R7 | `pytest tests/tooling/test_secret_guard.py` |
| R8 | `pytest tests/tooling/test_bash_write_guard.py -k "secret or key or powershell"`; `pytest tests/tooling/test_antigravity_guard.py -k secret`; `pytest tests/tooling/test_agent_config_check.py -k secret_guard` |
| R9 | `GITLEAKS_BIN=<gitleaks> ACTIONLINT_BIN=<actionlint> PYTHONPATH=. pytest tests/tooling/test_secret_scan_config.py -rs` with no skips. The binaries are not Python dependencies; a read-only agent runs them through this test, because `readonly-bash.py` allows `pytest` and not an arbitrary executable. Without them the four scanner cases skip and the static cases still run. |
| R10 | The commands below |
| R11 | `grep -rn 'run_postgres_mcp\|supabase-db' README.md docs/*.md AGENTS.md .agents .claude/agents .claude/skills .claude/rules scripts` returns nothing; `grep -n 'protect-secrets\|secret-scan' README.md docs/*.md` returns hits |
| R12 | `node --test scripts/tests/build.test.js` ("CACHE_NAME versioning") |
| R13 | `npm test` and `npm run check:resume`, on this tree and on a formatted scratch copy |
| R14 | `npm run format:check`, read as the R14 row describes; `.prettierrc.json`; `.prettierignore` |
| R15 | `git diff --name-only` between this tree and a scratch copy of the parent after `npm run format` and `check_docs.py --fix` |
| R16 | `npm run format:check`; `pytest tests/tooling/test_pr_autopilot_workflows.py -k policy_names`; the policy file |
| R17 | Both builds, compared file by file after masking content hashes; the six pages also rendered in Chromium and compared element by element, with the parent build against itself as the control |
| R18 | `pytest tests/tooling/test_agent_config_check.py -k entrypoint_budget`; `python3 scripts/check_agent_config.py` |
| R19 | `docs-reviewer` over "Where the cut facts live" |
| R20 | `pytest tests/tooling/test_agent_config_check.py -k "claude_only or tier"` |
| R21 | `pytest tests/tooling/test_agent_config_check.py -k rule` |
| R22 | `pytest tests/tooling/test_agent_config_check.py -k skills_manifest` |
| R23 | `pytest tests/tooling/test_agent_config_check.py -k deprecated_stub`; the `git grep` in the R23 row |
| R24 | `pytest tests/tooling/test_agent_config_check.py -k plugin_agent_tools` |
| R25 | `pytest tests/tooling/test_agent_config_check.py -k search_ignore`; both searches, once |

```bash
# Agent configuration, docs and hashes (non-mutating)
python3 scripts/check_agent_config.py
python3 scripts/check_docs.py
python3 scripts/check_csp_hashes.py

# Backend and tooling
ruff check server tests
PYTHONPATH=. pytest

# Frontend and build (phase 2; format:check from pull request 2 on)
npm run format:check
npm run lint
npm test
npm run check:resume

# Quant frontend (pull request 2), on its own: it times out beside other suites
npm --prefix quant run typecheck
npm --prefix quant run lint
npm --prefix quant test
npm --prefix quant run build
npm --prefix quant run check:budget
npm --prefix quant run check:boundaries
```

---

## Delivery plan

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `.agents/plugins/portfolio-agents/mcp_config.json`, `.agents/scripts/run_postgres_mcp.py` (delete), `.agents/plugins/portfolio-agents/agents/*.md`, `.antigravityignore` | orchestrator | R1, R3, R4 |
| 2 | `.claude/hooks/_secret_patterns.py`, `.claude/hooks/_shell_rules.py`, `.claude/hooks/protect-secrets.py`, `.claude/settings.json`, `.claude/hooks/protect-bash-writes.py` | orchestrator | R5, R7, R8 |
| 3 | `.agents/hooks/pre_tool_guard.py` | orchestrator | R6, R8 |
| 4 | `.gitleaks.toml`, `.github/workflows/ci.yml` | orchestrator | R9 |
| 5 | `scripts/check_agent_config.py`, `tests/tooling/test_agent_config_check.py`, `tests/tooling/test_secret_guard.py`, `tests/tooling/test_antigravity_guard.py`, `tests/tooling/test_secret_scan_config.py`, `tests/tooling/test_bash_write_guard.py` | orchestrator | R2, R3, R4, R8, R9 |
| 6 | `.claude/skills/alembic-guard/SKILL.md`, `.claude/skills/testing/SKILL.md` and their `.agents/skills/` mirrors | orchestrator | R5 (the skills describe the prompt) |
| 7 | `docs/*.md` | `docs-implementer` | R11 |
| 8 | `README.md` | `readme-implementer` | R11 |
| 9 | Gates, `security-reviewer`, `verify` | orchestrator | R10 |

Steps 7 and 8 run after step 6 and touch disjoint files, so they run in parallel.
CI and hook changes are the orchestrator's own (`.claude/rules/orchestration.md`).

**Phase 2, pull request 1**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | This spec and its intent | orchestrator | - |
| 2 | `scripts/build.mjs`, `scripts/tests/build.test.js` | orchestrator | R12, R13 |
| 3 | `scripts/generate_resume.py`, `frontend/js/terminal/registry.js` (regenerated), `frontend/tests/liquid-glass.test.js` | orchestrator | R13 |
| 4 | `.prettierrc.json`, `.prettierignore`, `package.json` | orchestrator | R14 |
| 5 | `docs/TESTING.md`, `docs/FRONTEND.md`, `docs/OPERATIONS.md`; the line count in `docs/JAVASCRIPT.md` (`check_docs.py --fix`) | `docs-implementer` | R12, R14 |
| 6 | `README.md` | `readme-implementer` | R14 |
| 7 | Gates, `verify` | orchestrator | R10, R12-R14 |

Steps 5 and 6 touch disjoint files and run in parallel. No `security-reviewer` step:
nothing here touches auth, session tokens, rate limits, the CSP, secrets or
user-controlled output. No `performance-reviewer` step: the shipped code is
byte-identical to the parent commit's build, and the size budgets run inside
`npm test`. The main bundle still gets a new hashed name, because its source map
carries the two comments added to `registry.js`.

**Phase 2, pull request 2**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | This spec and its intent | orchestrator | - |
| 2 | `.github/workflows/ci.yml`, `.github/pr-autopilot.json` | orchestrator | R16 |
| 3 | Every file `npm run format` covers; counts (`check_docs.py --fix`) | orchestrator | R15, R17 |
| 4 | `AGENTS.md`, `.claude/skills/testing/SKILL.md` and its `.agents/skills/` mirror | orchestrator | R16 |
| 5 | `docs/OPERATIONS.md`, `docs/TESTING.md` | `docs-implementer` | R16 |
| 6 | `README.md` | `readme-implementer` | R16 |
| 7 | Gates, `security-reviewer` (the CI step and the autopilot policy), `verify` | orchestrator | R10, R15-R17 |

The merged commit goes into `.git-blame-ignore-revs` in pull request 3, because
its hash does not exist before the merge.

**Phase 3, pull request 3**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | This spec and its intent | orchestrator | - |
| 2 | `AGENTS.md`, `.claude/CLAUDE.md` | orchestrator | R18-R20 |
| 3 | `.claude/rules/*.md`, `.agents/rules/*.md` | orchestrator | R21 |
| 4 | `.agents/skills.json`, `.agents/skills/` (delete), the six stubs (delete), `.agents/plugins/portfolio-agents/agents/*.md` | orchestrator | R22-R24 |
| 5 | `.ignore`, `.antigravityignore`, `.gitignore`, `.git-blame-ignore-revs`, `.github/pr-autopilot.json` | orchestrator | R25 |
| 6 | `scripts/check_agent_config.py`, `tests/tooling/test_agent_config_check.py` | orchestrator | R18, R20-R25 |
| 7 | `docs/*.md` | `docs-implementer` | R19, R23 |
| 8 | `README.md` | `readme-implementer` | R23 |
| 9 | Gates, `docs-reviewer` (R19), `security-reviewer` (guardrails moved and an autopilot policy line), `verify` | orchestrator | R10, R18-R25 |

Steps 7 and 8 touch disjoint files and run in parallel.

**Where the cut facts live (R19).** What "Environment Context" said before this
phase and no longer says, and the doc heading that holds it.

| Cut from `AGENTS.md` | Held by |
| :--- | :--- |
| How Quant was built: four pull requests, each dark behind its flag | `docs/ADR.md`, ADR-035 (Status) |
| Quant's trading controls stay admin-only for a granted superuser | `docs/ADR.md`, ADR-035 (Decision, as amended by ADR-037) |
| The `hunter-worker.service` and `quant-worker.service` units | `docs/ARCHITECTURE.md`, "Runtime topology" |
| The Podman/Docker fallback, and the two ignore files that keep every `.env` out of its build context | `docs/BACKEND.md`, "`hunter_worker/`" |
| `dist/` is bundled, minified and content-hashed | `docs/FRONTEND.md`, "The build" |
| `form-action` and `connect-src` still name `formsubmit.co`; `form.js` reaches it only when the API is unreachable; the two vestigial origins are gone | `docs/FRONTEND.md`, "Content Security Policy" |
| Fonts and icons are self-hosted and subset, with no Google Fonts or cdnjs request | `docs/FRONTEND.md`, "Fonts" |
| The backdrop is static and painted by CSS; the animated canvas is gone | `docs/FRONTEND.md`, "Static assets" |
| The web app manifest | `docs/ARCHITECTURE.md`, "`frontend/` — the static tier" |
| Autopilot's parts: `scripts/pr_autopilot/`, its workflows, its policy file and its patch-only agents | `docs/AUTOPILOT.md` and `docs/OPERATIONS.md`, "PR Autopilot" |
| Playwright's Python driver is pinned; an operator step installs Chromium. Nothing outside the Quant worker imports the numerics | `docs/BACKEND.md`, "Dependencies" |
| The Kafka pipeline and its simulator | `docs/BACKEND.md`, "`kafka_stream.py`" |
| Password screening against HIBP's range API | `docs/BACKEND.md`, "`hibp_service.py`" |
| GeoJS lookups, behind `IP_GEOLOCATION_ENABLED` | `docs/CONFIGURATION.md`, "Admin access" |
| Hunter: KMS envelope encryption and SES inbound through SQS and S3 | `docs/SECURITY.md`, "Hunter" |
| Hunter: Gmail and Microsoft Graph read-only scopes; the IMAP host allowlist | `docs/SECURITY.md`, "Hunter" |
| Hunter: one registry of portal vendors, all experimental and dark; the Wikipedia fetch behind `HUNTER_WIKIPEDIA_ENABLED` | `docs/ADR.md`, ADR-027 (Consequences) |
| Hunter: the H-1B sponsor import | `docs/OPERATIONS.md`, "Import sponsor data" |
| Hunter: the browser extension holds no credential and only opens the share target | `docs/ADR.md`, ADR-029 |
| Hunter: JSearch is off without a key and a daily call cap | `docs/CONFIGURATION.md`, "Automation, discovery and export" |
| Quant: Sharadar data from Nasdaq Data Link, its key, and the Parquet lake under `QUANT_DATA_DIR` | `docs/CONFIGURATION.md`, "The Quant worker's environment" |
| Quant: a one-member enum holds the only broker host, Alpaca's paper API | `docs/ADR.md`, ADR-035 (Decision) |
| Quant: the paper keys live in the worker's environment file only | `docs/SECURITY.md`, "Quant" |
| Quant: alerts emailed by the API's `quant-alert-watcher` task | `docs/ARCHITECTURE.md`, "Background workers" |
| CI runs `alembic check`, and `scripts/check_quant_worker_grants.py` | `docs/OPERATIONS.md`, "`migration-check`" |
| The `hunter_worker` and `quant_worker` roles, and what each may touch | `docs/DATABASE.md`, the heading for each role |
| Settings are validated at import | `docs/ARCHITECTURE.md`, "Cross-cutting conventions" |
| `POST /chat` uses `get_optional_current_user` | `docs/BACKEND.md`, "`dependencies.py`" |
| The reverse proxy, security groups, CORS and trusted-proxy settings shield the anonymous endpoints | `docs/SECURITY.md`, "Known limitations" |
| The exit codes of a second Quant worker | `docs/ARCHITECTURE.md`, "Known constraints" |
| Apache serves the static files | `docs/ARCHITECTURE.md`, "Runtime topology" |
| The HIBP host, `api.pwnedpasswords.com` | `docs/ARCHITECTURE.md`, "System overview" |
| Activity events go to PostgreSQL; the browser queues them in `localStorage` and keeps the session in `sessionStorage` | `docs/ARCHITECTURE.md`, "1. Anonymous activity ingest" |
| The service worker's cache storage | `docs/FRONTEND.md`, "`sw.js`" |
| Hunter's portal vendors by name: iCIMS, SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse beside Workday | `docs/ADR.md`, ADR-027 (Consequences) |
| Quant's daily shadow and paper cycle | `docs/QUANT.md`, "The model in one paragraph" |
| Quant's frontend ships from `dist/quant/` | `docs/ADR.md`, ADR-038 (Decision) |

**The owner's check before merging.** Only a live Antigravity session can show
these, so they are not requirements above:

1. `AGENTS.md` loads in full, with no truncation notice.
2. The portable skills are listed and the `tier-*` skills are not.
3. Opening a file under `quant/` loads the matching rule.
4. A plugin reviewer can read a file and run a command, and a plugin implementer
   can edit one.
5. A plugin implementer told to edit `.claude/templates/spec.md` is refused. This
   shows that `pre_tool_guard.py` reads the arguments 2.0 sends. Antigravity's hooks
   page documents `CommandLine` for `run_command`, and not the names the two file
   tools use; the guard reads `Path`, `Content` and `Replacement`.

If the skills manifest or the tool names do not work, that change comes out of the
pull request and the rest merges.

---

## Security review, phase 3 (2026-12-22)

`security-reviewer` found nothing Critical or High. Fixed in this delivery:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| A nested `.ignore`, or an `.rgignore` anywhere, hides code from every agent's search, and no check or approval covered it | Medium | `check_search_ignore` allows only the root `.ignore`; both names are approval-required, and forbidden to both Autopilot agents, at any depth |
| `security-audit` said all user text goes through DOMPurify, against the new rule | Low | The skill states the rule's four cases |
| A repo-wide search no longer covers `frontend/vendor/` | Low | The skill says to name the folder. `scripts/tests/build.test.js` already compares each copy with the locked npm package |
| A rule that is itself a symlink could load a file from outside the repository | Low | `check_rule_links` refuses it |
| A deleted `.antigravityignore` passed the validator | Low | Missing is an error |
| The commit in `.git-blame-ignore-revs` also changed a few lines by hand | Low | The file says so |

Left as they are:

- `pre_tool_guard.py` allows a call whose arguments it does not recognise. The names
  it reads match what Antigravity documents; step 5 of the owner's check tests the rest.
- Antigravity's hooks do not say which agent is calling, so a reviewer's `run_command`
  can still write. This is unchanged.
- `check_plugin_agent_tools` reads an agent's role from its file name. A new agent file
  needs the owner's approval under `.agents/**`.
- `.git-blame-ignore-revs` needs no approval under Autopilot. It affects only blame.

---

## Security review (2026-11-12)

`security-reviewer` found nothing Critical or High. Fixed in this delivery:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| Migrations under a wrapper, a runner, `eval`, `python -I -m`, `alembic.exe`, or with `--sql` only in a comment were not asked about | Medium | One `live_migration` in `_shell_rules.py` that reads the utility each segment runs |
| Antigravity's own reading of a migration looked at the first word of the command | Medium | It imports the same function; a first-word fallback remains for a workspace without `.claude/hooks/` |
| Antigravity's shell path had no credential scan | Medium | `secret_exposure` from `_shell_rules.py` |
| An absolute `tests/../` target read as a fixture, and a symlinked workspace was allowed past every rule | Medium | Targets are always resolved before `relative_to` |
| A diff handed to `git apply` or `patch` had no write target | Medium | Treated as a writer unless every `+++` path is a fixture |
| `git commit -m`, `git notes`, `gh pr/issue ...` publish text no tree scan reads | Medium | Scanned as publishers of their own text |
| The inline `gitleaks:allow` marker, named in the refusal, cleared both layers | Medium | No inline marker anywhere; CI runs `--ignore-gitleaks-allow` |
| `NotebookEdit` was unguarded | Low | Registered, and `new_source` is read |
| The egress refusal quoted an origin that could hold a key | Low | The secret check runs first on the Bash path |
| PowerShell backslashes were dropped by the POSIX lexer | Low | Read as forward slashes |
| Non-string content crashed Antigravity's guard with no decision | Low | Strings only, and an internal error denies |
| The allowlist's paths matched at any depth | Low | Anchored at the repository root |
| Antigravity allowed `cat .env` | Low | `is_secret` on every path the command mentions |
| A loopback MCP entry could carry `headers`, `env` or `args`; other tools' MCP files were not walked | Low | An address and nothing else; four more files walked |

Left for the owner, and not requirements of this phase:

- Make "Secret Scan (gitleaks)" a required status check. The job runs on pull
  requests only, so it gates a merge only if branch protection says so.
- The scan reads the tree, not the pull request's commits: a key added and removed
  inside one pull request is not seen. `gitleaks git` over the pull request's
  range with `fetch-depth: 0` would close that.
- `protect-spa-egress.sh` quotes the origin it refuses on the Write/Edit path. A
  key embedded in a URL would be repeated there; `protect-secrets.py` refuses the
  same write in parallel, so the write does not land.
