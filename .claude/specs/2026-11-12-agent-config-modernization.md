# Technical Specification: Agent Configuration Modernization

**Related Intent**: [`.claude/intents/2026-11-12-agent-config-modernization.md`](../intents/2026-11-12-agent-config-modernization.md)
**Target Audience**: Work Sample / Owner
**Status**: Phases 1 to 5 (R1-R39) delivered. The follow-up (R40-R46) is in progress.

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

## Requirements & Acceptance Criteria (Phase 4 - Hooks and guards, pull request 4)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R26 | One module, `.claude/hooks/_risk_paths.py`, lists the high-risk and the security-sensitive paths. The three hooks that need them import it and none keeps its own list. | `check_risk_paths` in the validator, with a failing case for a missing module, a hook that does not import it and a hook that defines its own list. Tests assert that every listed path exists, and that every `server/` module is listed that imports a library to sign, encrypt, hash a password or make a token (not `hashlib`: most modules use it to name content by its hash), or uses one of the project's own functions that open a stored credential or check a password, a session or a step-up. |
| R27 | A turn that changes security-sensitive code no `security-reviewer` run has read gets one reminder for that state of the code, whether or not a verifier PASS exists. | `test_workflow_gate.py`: reminded with no review; silent after one; reminded again after a sensitive edit; still silent after an unrelated edit; a review is not recorded when the sensitive code changed while it ran; in `quant/index.html` and the `frontend/` pages, only an edit to the policy or to what stands above it counts, so a policy that is commented out, moved or preceded by a script asks again. |
| R28 | Autopilot needs the owner's approval for every security-sensitive path and every page that carries a CSP. | `test_pr_autopilot_guard.py` runs each path, and each page found in the tree, through Autopilot's own matcher. |
| R29 | The first high-risk edit of a session that has written no intent or spec gets one reminder. No edit is ever blocked. | `test_plan_before_edit.py`: exit 0 in every case, `additionalContext` once a session, silence when a plan changed, for an ordinary path and inside a subagent. |
| R30 | The gates in both tools treat TypeScript as code, Quant's tests as tests, and `quant/` with `server/` as a cross-layer change. | `test_workflow_gate.py`; `test_antigravity_hooks.py`. |
| R31 | Read-only agents can run Quant's checks and nothing that writes to Quant's source or packages. The same extra arguments that write (`--fix`, `-u`) are refused on the root scripts. A tool that runs code (`npm`, `node`, `pytest`, `python`, `alembic`) runs only the repository's, from its root, with no variable set that could load something else. The Bash guards split a command line where bash does, so a comment, a quote or a heredoc hides nothing from them. A read-only agent redirects output only to `/dev/null` and `/tmp`, and no word that the shell or `xargs` has yet to fill in can become an option, a script or a second file. | `test_readonly_bash_guard.py`: an allowed and a refused table; a script in `quant/package.json` that is in neither set fails it. `test_bash_lexer.py` runs the same command lines through bash and compares. |
| R32 | Both tools check the same files with the same linters after an edit, from one module, and report formatting without changing the file. | `test_edit_hooks.py` and `test_antigravity_hooks.py`: the linters each path gets, a badly formatted file reported and left as it was; `check_edit_checks` in the validator holds both hooks to the module. |
| R33 | A new cloud session has Quant's packages and a working TypeScript language server. | `test_session_start.py`: the hook installs when the packages are missing, skips when present, and links the server. Where Quant's packages are installed, one test starts the linked server: it answers `initialize` and reports a type error in a file under `quant/src/`. |

---

## Requirements & Acceptance Criteria (Phase 5 - Skills, agents and review policy, pull request 5)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R34 | The skills `quant-worker`, `test-authoring` and `ci-cd` exist, and every command and path they give is real. | `PROJECT_SKILLS` in the validator, which also holds the description and size limits. `check_instruction_paths`: a path in backticks in one of the three that does not exist fails, with a failing case. |
| R35 | `impact-reviewer` exists in both tools and cannot write. | `EXPECTED_AGENTS`, the reviewer rules in `check_agents` and `check_plugin_agent_tools`. Every agent has a counterpart in the other tool, with a failing case for one that is missing on either side. |
| R36 | The agents and skills that were written before Quant and Autopilot name them, and the verifier runs their gates. | `AGENT_SCOPES` in the validator lists what each agent must name; a failing case drops one. `test_verifier_lists_every_gate_ci_runs` compares the verifier's commands with the ones `ci.yml` runs. |
| R37 | The review policy is `REVIEW.md` at the root. It allows React in `quant/` only, and names the four guards, the four ways text reaches a page and Quant's isolation. | `check_review_policy`: `REVIEW.md` exists, `.claude/REVIEW.md` does not, no current file names the old path, and the policy names ADR-037, ADR-038 and `quant/`. Failing cases for each. |
| R38 | Neither of Autopilot's agents may change `REVIEW.md`, and a pull request that does needs the owner's approval. | `test_pr_autopilot_guard.py`: `REVIEW.md` and `.ignore` are approval-required, and forbidden in both modes. |
| R39 | A change to an SPA module that sanitises, escapes or checks outside text before it reaches the page asks for a security review, and Autopilot needs the owner's approval for it. | `test_workflow_gate.py` finds every module under `frontend/js/` whose code names one of the project's sanitisers and requires it on the list, and with them `admin-ui.js`, whose `el()` writes through `textContent`; it fails if one is renamed. The R28 test then requires the approval. |

## Requirements & Acceptance Criteria (Follow-up, pull request 6)

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R40 | No backend test fails because of the id it was given. An id made only of digits, or of digits and one `e`, is stored and read back unchanged on SQLite; PostgreSQL still uses its `UUID` type. | `test_sqlite_uuid_columns.py`: four such ids go through `UserSession`; every UUID column compiles to `CHAR(32)` on SQLite and `UUID` on PostgreSQL. |
| R41 | `docs/SECURITY.md` "Routes without a login" lists every route that takes no guard, `GET /health` and `GET /system/pipeline` among them, with what stands in for one. `REVIEW.md` and the `security-audit` skill name both and point at it. | `test_public_routes.py` walks the application's routes and compares: a route missing from the table fails, and so does a row whose route is guarded or gone, or a kind of route the walk cannot look into. |
| R42 | `GET /system/pipeline`, which takes no login, does not repeat an exception's message. | `test_pipeline_simulation.py`: a broker failure whose message names a host is reported by its type, and logged in full. |
| R43 | What phase 5 left behind is current: this pair's status; `tokens.css` mirrors the live tokens value for value, counts them as they are used today and cites no line number; the README's Quick start installs Quant's packages. | A search of `tokens.css` for `css:` or `js:` followed by a digit finds nothing; the comparison described under "Method" in `docs/design-system.md` finds no difference; `grep -n "npm --prefix quant ci" README.md`. |
| R44 | In both tools a shell command that would change, move or delete a committed migration, a folder that holds one, or a template is refused with the reason, from whichever folder, wrapper, listing or script it is named in, and so is one that cannot be read in time. Reading or copying one, and adding a new revision, are not. | One table in `test_bash_write_guard.py`, run through both guards (`test_antigravity_guard.py` imports it). |
| R45 | In Antigravity a subagent's shell only reads. It may also run `npm run format`, `check_docs.py --fix` and `alembic revision`, each in its plain form, with a message of plain words, and from the repository. The main agent is not restricted, and a call that cannot be judged is refused. | `test_antigravity_guard.py -k "subagent or regenerat"`, on the tables that hold `readonly-bash.py`. The validator fails if the guard stops loading that policy. |
| R46 | `npm audit` reports nothing for `quant/`, and what Quant ships does not change. | `npm --prefix quant audit`; Quant's six gates; `main` and this branch, each built from its own `npm ci`, give the same files (2026-12-22: 128, compared by hash). `npm --prefix quant ls --omit=dev --all` names the versions it named before and one more, `@standard-schema/spec`: an optional peer of `@hookform/resolvers` that `vitest` 4 now brings in. |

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

**Components, phase 4**

| Component | Change |
| :--- | :--- |
| `.claude/hooks/_risk_paths.py` | New. `HIGH_RISK`, `SECURITY_SENSITIVE`, `CODE_SUFFIXES`, `PLAN_DIRS`, `is_test`, `is_code`, `risky_areas(paths)`, `cross_layer(paths)`, `is_security_sensitive(path)`, `may_carry_policy(path)`, `csp_policy(text)`. Stdlib only, no subprocess. |
| `.claude/hooks/_workflow_state.py` | New. The Git and state helpers `workflow-gate.py` had, so the other two hooks share them: `git`, `state_dir`, `fingerprint`, `changed_paths`, `code_churn`, `session_base`, `first_time`, `prune`. |
| `.claude/hooks/workflow-gate.py` | Records `security-reviewer` runs against a fingerprint of the sensitive code alone. The review check runs before the PASS shortcut. |
| `.claude/hooks/plan-before-edit.py` | New `PreToolUse` hook on `Write\|Edit`. Adds context once; never blocks. |
| `.claude/hooks/_edit_checks.py` | New. `linters(rel, root)`, `CSP_COVERED`, `DOCS_COVERED`. Both tools' post-edit hooks and `verify-bash-edits.py` read it. |
| `.claude/hooks/auto-lint.py`, `.agents/hooks/post_tool_lint.py` | Run what `_edit_checks.py` returns: Ruff, the root ESLint, Quant's own ESLint, Stylelint, and `prettier --check`. Antigravity's also runs the CSP and docs checks, which Claude Code has in separate hooks. |
| `.agents/hooks/stop_gate.py` | The shared lists; exact paths instead of `git status` lines, which collapse a new folder to its parent; notes under the Git directory instead of `/tmp`; no second reminder during a continuation and none after a cancellation, an error or a limit. |
| `.agents/hooks/pre_invocation.py` | `systemMessage` in place of the undocumented `ephemeralMessage`. The branch and file names in it are quoted, cut short and introduced as data. |
| `.claude/hooks/readonly-bash.py` | `npm --prefix quant` for seven scripts; `scripts/check_ui_standards.py`; `quant/node_modules/.bin/`. After the security reviews: a `Shell` that knows where a command may run and which variables hold a plain operand, `check_own_code`, `check_repository`, `check_variable`, `scratch`, scanners for `sed` scripts and `awk` programs, and exact option lists for `npm`, `node`, `awk` and `ruff`. |
| `.claude/hooks/_bash_targets.py` | `lex` replaces `shlex` and the heredoc pattern: words, operators and the commands inside substitutions, with quoted characters marked. `tokenize` drops the marks for the other guards, and still splits at every blank what `lex` cannot follow. `parse` counts the paths in a script that an interpreter reads from a heredoc. |
| `.claude/hooks/_shell_rules.py`, `.claude/hooks/protect-bash-writes.py` | Call the lexer on the command itself instead of on text with its heredocs cut out. |
| `.claude/hooks/session-start.sh` | Installs Quant's packages when they are missing and links the TypeScript language server into `~/.local/bin`. |
| `quant/package.json` and its lock file | One exact dev dependency, `typescript-language-server`. |
| `.claude/settings.json` | Five more `Read` denials, the new hook, the wider subagent matchers, `typescript-lsp` on. |
| `.claude/rules/navigation.md` | Loads for `quant/**`; five more files with a recipe or "never read". |
| `.github/pr-autopilot.json` | The missing security-sensitive paths and CSP pages. |
| `scripts/check_agent_config.py`, `scripts/check_docs.py` | The checks named above; the new recipes' hit counts. |

**Components, phase 5**

| Component | Change |
| :--- | :--- |
| `.claude/skills/{quant-worker,test-authoring,ci-cd}/SKILL.md` | New. Antigravity reads them through `.agents/skills.json`, which needs no change. |
| `.claude/agents/impact-reviewer.md`, `.agents/plugins/portfolio-agents/agents/impact-reviewer.md` | New. Read-only. Looks for what a change breaks elsewhere: callers, client contracts, migrations and grants, settings and their documentation, CI names other files repeat. |
| `.claude/agents/*.md` and the plugin agents | Quant and Autopilot in the scopes, commands and descriptions that lacked them. The two frontend agents drop the sentence that allows only `DOMPurify.sanitize()`; the rule has named four ways since phase 3. |
| `.claude/skills/{testing,security-audit,review}/SKILL.md` | Rows for Quant, agent configuration, UI standards and formatting; Quant's browser and worker checks; the new policy path and when to use `impact-reviewer`. |
| `.claude/rules/orchestration.md` | `impact-reviewer` in the roster; the planning reminder beside the review one. |
| `REVIEW.md` | Moved from `.claude/`, where only Claude Code looked for it. |
| `.claude/hooks/_risk_paths.py`, `.github/pr-autopilot.json` | The SPA's output modules and `REVIEW.md` on both lists; `REVIEW.md` forbidden to both agents. |
| `scripts/check_agent_config.py` | The checks named above. |

**Components, follow-up**

| Component | Change |
| :--- | :--- |
| `tests/backend/conftest.py` | A compile rule: a UUID column is `CHAR(32)` on SQLite. |
| `.claude/hooks/_shell_rules.py` | `immutable_write()`: the rule for migrations and templates, moved from Claude Code's guard and widened to a file that is moved away, removed through git, or lost with its folder, and followed through `cd`, `~`, wrappers, `find`, `xargs`, a script's own calls and PowerShell's cmdlets. |
| `.claude/hooks/protect-bash-writes.py` | Calls it in place of its own two loops. Refuses a command it has not read in ten seconds, before the hook's own limit. |
| `.agents/hooks/pre_tool_guard.py` | The same. For a subagent's command, loads `readonly-bash.py` and applies its policy. |
| `server/services/kafka_stream.py` | The pipeline snapshot keeps the type of a broker error, not its message. |
| `docs/SECURITY.md`, `REVIEW.md`, `AGENTS.md`, the `security-audit` skill | The table of public routes, and pointers to it. |
| `frontend/styles/tokens.css`, `docs/design-system.md` | Names in place of line numbers, today's counts, and proposals whose reason has gone removed. No page loads the first. |
| `quant/package.json` and its lock file | `vitest` 4 and `jsdom` 27, development only. |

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

- `plan-before-edit.py` (Claude, `PreToolUse`, `Write|Edit`): always exit 0. When it
  has something to say, stdout is
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": "..."}}`,
  which Claude Code adds beside the tool's result. It carries no permission decision.
- `readonly-bash.py` (Claude, `PreToolUse`, `Bash`): judges only the read-only agents.
  Exit 2 refuses, with the reason on stderr. It reads the payload's `cwd`, because a
  command that runs code must start at the repository root (a worktree's root counts).
- `workflow-gate.py` (Claude): `SubagentStart` and `SubagentStop` also match
  `security-reviewer`. A review needs no `Final status:` line. Notes are kept under
  `<git-common-dir>/claude-workflow`: `reviews/<fingerprint>` beside `verdicts/<tree>`.
- `stop_gate.py` (Antigravity): `{"decision": "continue", "reason": "..."}` once for
  each state, else `{"decision": "allow"}`. Reads camelCase and snake_case names.
- The three report-only Antigravity hooks work on the checkout they are in and ignore
  the payload's `workspacePaths`, whose first entry can be another repository.
- `pre_invocation.py` (Antigravity):
  `{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}`.
- `post_tool_lint.py` (Antigravity): stdout is always `{}`. Findings go to stderr,
  which Antigravity logs and does not document as reaching the agent.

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

**Phase 4**

- [x] The planning and review reminders fail open, like the gate they extend: an error
  inside either exits 0. The guards that refuse (`readonly-bash.py`) still fail closed.
- [x] `readonly-bash.py` gains commands, so each addition is an exact list: one prefix,
  seven scripts, and for `test` and `test:e2e` a short list of extra arguments.
- [x] The two worker-grants scripts are not added. They need a superuser
  `DATABASE_URL`, and the Quant one inserts rows before it rolls back. CI runs both.
- [x] The new package is a development dependency at an exact version, locked with its
  integrity hash, and reaches no shipped bundle.
- [x] `security-reviewer` ran on the diff before verification, three times. It found one
  High this phase introduced and five that were there before; tracing them turned up
  one more. All seven are fixed (see "Security review, phase 4" below).

**Phase 5**

- [x] `security-reviewer` ran on the diff before verification: it changes what the
  reviewers look for, what the gate asks about and what Autopilot may merge. No
  Critical or High finding (see "Security review, phase 5" below).
- [x] No agent gains a tool. `impact-reviewer` is read-only by the same two rules as the
  others, and `readonly-bash.py` finds it from its frontmatter.
- [x] The lists only grow. Nothing leaves `SECURITY_SENSITIVE` or
  `approval_required_paths`.

**Follow-up**

- [x] `security-reviewer` ran on the diff before verification: it changes both tools'
  guards, the review policy and what an anonymous route returns.
- [x] No guard is loosened. The shared rule refuses everything Claude Code's own did, on
  the same table, and Antigravity's main agent loses nothing but the ability to change a
  committed migration or a template.
- [x] No route gains or loses a guard.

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
| R26 | `pytest tests/tooling/test_agent_config_check.py -k risk_paths`; `pytest tests/tooling/test_workflow_gate.py -k listed_path` |
| R27 | `pytest tests/tooling/test_workflow_gate.py -k review` |
| R28 | `pytest tests/tooling/test_pr_autopilot_guard.py -k security_sensitive` |
| R29 | `pytest tests/tooling/test_plan_before_edit.py` |
| R30 | `pytest tests/tooling/test_workflow_gate.py -k "typescript or quant"`; `pytest tests/tooling/test_antigravity_hooks.py -k stop` |
| R31 | `pytest tests/tooling/test_readonly_bash_guard.py tests/tooling/test_bash_lexer.py`; `pytest tests/tooling/test_bash_write_guard.py -k immutable` |
| R32 | `pytest tests/tooling/test_edit_hooks.py -k lint`; `pytest tests/tooling/test_antigravity_hooks.py -k lint`; `pytest tests/tooling/test_agent_config_check.py -k edit_checks` |
| R33 | `pytest tests/tooling/test_session_start.py -rs` (nothing skipped where `quant/node_modules` exists); `npm --prefix quant ls typescript-language-server` |
| R34 | `python3 scripts/check_agent_config.py`; `pytest tests/tooling/test_agent_config_check.py -k instruction_paths` |
| R35 | `python3 scripts/check_agent_config.py`; `pytest tests/tooling/test_agent_config_check.py -k "counterpart or plugin_agent"` |
| R36 | `pytest tests/tooling/test_agent_config_check.py -k "agent_scope or verifier_lists"` |
| R37 | `pytest tests/tooling/test_agent_config_check.py -k review_policy` |
| R38 | `pytest tests/tooling/test_pr_autopilot_guard.py -k "review_policy or security_sensitive"` |
| R39 | `pytest tests/tooling/test_workflow_gate.py -k sanitises`; `pytest tests/tooling/test_pr_autopilot_guard.py -k security_sensitive` |
| R40 | `pytest tests/backend/unit/test_sqlite_uuid_columns.py` |
| R41 | `pytest tests/backend/unit/test_public_routes.py` |
| R42 | `pytest tests/backend/unit/test_pipeline_simulation.py -k broker` |
| R43 | The three checks in the requirement; `npm run lint`; `npm run format:check` |
| R44 | `pytest tests/tooling/test_bash_write_guard.py tests/tooling/test_antigravity_guard.py -k "immutable or migration or template"` |
| R45 | `pytest tests/tooling/test_antigravity_guard.py -k "subagent or regenerat or main_agent"`; `pytest tests/tooling/test_agent_config_check.py -k guard` |
| R46 | `npm --prefix quant audit`; the six Quant gates below; the comparison of the two builds in the requirement |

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

**Phase 4, pull request 4**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | This spec and its intent | orchestrator | - |
| 2 | `.claude/hooks/_risk_paths.py`, `_workflow_state.py`, `workflow-gate.py`, `plan-before-edit.py`; `.agents/hooks/stop_gate.py`, `pre_invocation.py`; `test_workflow_gate.py`, `test_plan_before_edit.py`, `test_antigravity_hooks.py` | orchestrator | R26, R27, R29, R30 |
| 3 | `.claude/hooks/_edit_checks.py`, `auto-lint.py`, `verify-bash-edits.py`, `verify-docs.sh`; `.agents/hooks/post_tool_lint.py`; `test_edit_hooks.py` | orchestrator | R32 |
| 4 | `.claude/hooks/_bash_targets.py`, `_shell_rules.py`, `protect-bash-writes.py`, `readonly-bash.py`; `test_bash_lexer.py`, `test_bash_write_guard.py`, `test_readonly_bash_guard.py`, `test_antigravity_guard.py` | orchestrator | R31 |
| 5 | `.github/pr-autopilot.json`, `test_pr_autopilot_guard.py` | orchestrator | R28 |
| 6 | `quant/package.json`, `quant/package-lock.json` (through `npm install`), `.claude/hooks/session-start.sh`, `test_session_start.py` | orchestrator | R33 |
| 7 | `.claude/settings.json`, `.claude/rules/navigation.md`, `.claude/rules/orchestration.md`, `.claude/CLAUDE.md`, `.claude/skills/security-audit/SKILL.md`, `scripts/check_docs.py`, `scripts/check_agent_config.py`, `test_agent_config_check.py` | orchestrator | R26, R32, R33 |
| 8 | `docs/*.md` | `docs-implementer` | R11 |
| 9 | `README.md` | `readme-implementer` | R11 |
| 10 | Gates, Quant's own among them because `quant/package.json` changes; `security-reviewer`; `verify` | orchestrator | R10, R26-R33 |

Steps 8 and 9 touch disjoint files and run in parallel. The hooks run in the session
that edits them, so steps 2 to 4 are built and tested in a clone and copied in whole.
No `performance-reviewer` step: nothing that ships changes.

**The owner's check before merging phase 4.** Only a live session can show these:

1. In Antigravity, the session context message appears, and cancelling a turn is not
   held up by the stop hook.
2. In a fresh Claude Code session, editing a file in `server/auth/` with no intent
   gives one planning reminder and the edit goes through.
3. TypeScript diagnostics appear for a file in `quant/src/`. If they do not, set
   `typescript-lsp@claude-plugins-official` back to `false` and merge the rest.

**Phase 5, pull request 5**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | This spec and its intent | orchestrator | - |
| 2 | `.claude/skills/{quant-worker,test-authoring,ci-cd}/SKILL.md` | orchestrator | R34 |
| 3 | `.claude/agents/*.md`, `.agents/plugins/portfolio-agents/agents/*.md` | orchestrator | R35, R36 |
| 4 | `.claude/skills/{testing,security-audit,review}/SKILL.md`, `.claude/rules/orchestration.md` | orchestrator | R36, R37 |
| 5 | `REVIEW.md` (moved), `ai_prompts/code_review.txt`, `.github/pr-autopilot.json` | orchestrator | R37, R38 |
| 6 | `.claude/hooks/_risk_paths.py`, `.github/pr-autopilot.json`, `test_workflow_gate.py`, `test_pr_autopilot_guard.py` | orchestrator | R38, R39 |
| 7 | `scripts/check_agent_config.py`, `test_agent_config_check.py` | orchestrator | R34-R37 |
| 8 | `docs/*.md` | `docs-implementer` | R11 |
| 9 | `README.md` | `readme-implementer` | R11, R37 |
| 10 | Gates, `security-reviewer`, `verify` | orchestrator | R10, R34-R39 |

Steps 8 and 9 touch disjoint files and run in parallel. No `performance-reviewer` step:
nothing that ships changes. Quant's own gates run once although nothing under `quant/`
changes, because the verifier's new list names them.

**Follow-up, pull request 6**

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `tests/backend/conftest.py`, `test_sqlite_uuid_columns.py` | orchestrator | R40 |
| 2 | `quant/package.json`, `quant/package-lock.json` (written by npm) | orchestrator | R46 |
| 3 | `.claude/hooks/{_shell_rules,protect-bash-writes}.py`, `.agents/hooks/pre_tool_guard.py`, `scripts/check_agent_config.py` and their tests | orchestrator | R44, R45 |
| 4 | `server/services/kafka_stream.py`, `test_pipeline_simulation.py`, `test_public_routes.py`, `REVIEW.md`, `AGENTS.md`, the `security-audit` skill, the table in `docs/SECURITY.md` | orchestrator | R41, R42 |
| 5 | `frontend/styles/tokens.css`, `docs/design-system.md`, this spec and its intent | orchestrator | R43 |
| 6 | The rest of `docs/*.md` | `docs-implementer` | R41, R44, R45 |
| 7 | `README.md` | `readme-implementer` | R43 |
| 8 | Gates, `security-reviewer`, `verify` | orchestrator | R40-R46 |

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

## Security review, follow-up (2026-12-22)

`security-reviewer` found one High and one that would be High in a version of Antigravity
whose `run_command` names a folder. Both were new in this delivery. Fixed in it:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| A subagent could put code in a new migration: `alembic revision -m '"""; …'` ends the docstring that `script.py.mako` copies the message into | High | The message is letters, digits, spaces and `. , : ( ) - _` only |
| The folder a command runs in was read from the hook's `cwd` alone, not from the call's own arguments | Medium | Antigravity documents no such argument. One named `cwd` in any case is checked as well, and one that is not text is refused |
| `find … -delete`, `… \| xargs rm`, `shutil.rmtree()` and PowerShell's `Remove-Item` took a folder of migrations away | Low | Each is read for the folder it names |
| A path named from another folder was missed: `cd server/alembic && rm -rf versions`, `git -C server rm`, `rm -rf ..` | Low | Paths are read from where a `cd` or `-C` goes, and a folder above the repository holds all of it |
| The public-route test passed over a kind of route it could not read, such as a mounted app | Low | It fails on one |
| The table's rows for `POST /dev/seed` and `POST /auth/logout` said less than the code does | Low | Corrected |

A second round read those fixes. It found nothing that the old guard refused and the new
one allows, and these:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| Thousands of `cd`s made the check outlast the hook's `timeout`, after which the command runs unchecked (measured: 300 took 2.7 seconds, and the time grew with the square) | Medium | A line is parsed once, and both guards refuse a command they have not read in ten seconds |
| `~` was not written out, and neither `cd` alone nor `cd -` was followed | Low | `~` and known variables are; after a `cd` that cannot be followed, the start counts again |
| In PowerShell a folder was not followed, and a commit message with "move" in it was refused beside a folder's name | Low | Its cmdlets are read as `cd`, `rm` and `mv`, in command position |
| `find` with `-prune`, `-maxdepth` or `-type` was refused although it came to no migration | Low | The expression is read alternative by alternative |

A third round found nothing above Low:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| A `find` that prunes only under a test the rule does not know, two `!` in a row, and `-O3` or `-D` before the folder were read wrongly | Low | A prune counts only where it is sure to happen. The reading is now compared with the real `find`: 36,000 random expressions, no miss. The first runs also showed that tests behind an action do not limit it (`-delete -name x`), which the rule had missed |
| `Path('server/alembic').rename(…)`, or a rename of a variable set in the same script, passed | Low | Both are read. A rename still counts for its own words only, since `os.replace(tmp, path)` is how a file is saved whole |
| In Antigravity the deadline and the rules could both print a decision | Low | A lock: the first one answers |

The fourth confirmed those and found three more, again Low:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| A negated test the rule does not know (`! -readable -prune`) counted as a sure prune | Low | Such a test says nothing either way, negated or not |
| Python's glob reads `[^v]` as the characters `^` and `v`, the shell as "not v" | Low | Patterns are translated first (`shell_glob`), character classes and a `**` inside a name included. This was wider than reported: on `main`, `sed -i … server/alembic/versions/[^_]*.py` passed, and so did a pattern of that form that reaches `.env`. 30,000 random patterns compared with bash: no miss |
| `os.rename(src='server/alembic', …)` and a literal with a prefix (`r'…'`) passed | Low | Both are read |

Not fixed, and older than this work: `POST /dev/seed` takes a password of the caller's
choice and has no guard beyond its two flags. Without either flag it is not mounted.

---

## Security review, phase 5 (2026-12-22)

`security-reviewer` found nothing Critical or High. Nothing that protected the review
policy under `.claude/` was lost at the root. Fixed in this delivery:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| `admin-ui.js`, whose `el()` is how the admin and Hunter pages write every string, and `admin-inbox.js`, which links to an address an anonymous visitor typed, were on neither list | Medium | Both listed. `replyHref` joins the sanitisers the test looks for, and the module that holds `el()` is required by name |
| The test missed a renamed import, `DOMPurify?.`, `DOMPurify[…]`, a sanitiser in an array, and a file git does not track yet | Low | Each has a case |
| `REVIEW.md` needed an approval, but Autopilot's agents could edit it, unlike `AGENTS.md`. The gate asked for no review of it | Low | Forbidden in both modes, and on `SECURITY_SENSITIVE` |
| `REVIEW.md` named some of the secrets a worker's guard refuses, gave a trading route without its own `require_admin` no severity, and left out the two OAuth callbacks | Low | It points at the guards' lists, calls the missing guard Critical, and names the callbacks |
| `test-authoring` said to spell a fake credential in pieces, which also hides a real one | Low | It says which folders the scan skips, and never to split a value |
| `frontend-implementer` could edit `quant/scripts/`, whose checks judge its work | Low | Out of its scope, in both tools |

Older than this phase, and not fixed: in Antigravity a read-only agent has no tool that
writes, but nothing except its instructions limits the commands it runs, because
`pre_tool_guard.py` does not tell subagents apart. `docs/SECURITY.md` now says so.

A second run over the fixes found nothing new. What stays open: if a module exports a
sanitiser under a new name, the test finds that module and not the ones that use the new
name. None does today.

---

## Security review, phase 4 (2026-12-22)

`security-reviewer` found three High, all in `readonly-bash.py`, which holds the
verifier and the reviewers to reading. Fixed in this delivery:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| `npm -- install x` and `npm run -- format` passed: the check stopped reading at `--`, npm does not. Introduced by this phase | High | Words after `--` count as words; npm's options are an exact list |
| `node --test /tmp/x`, `pytest /tmp/x` and `cd /tmp && npm test` ran code the agent had just written. Older than this phase | High | A tool that runs code starts at the repository root and names nothing outside it |
| `NODE_OPTIONS=…`, `HOME=…` and `npm_config_*` in front of a command were never read. Older than this phase | High | Only a short list of variables may be set, in every form the shell has |
| Commenting a CSP out, moving it to the body or adding a script above it left its text unchanged, so no review was asked for | Medium | The fingerprint covers the page down to the end of its last CSP tag |
| `SECURITY_SENSITIVE` missed the admin, chat, Hunter and Quant routes, the vault, step-up and recovery code modules, both workers' boundaries and others | Medium | Added, and to Autopilot's approval list; two tests find a `server/` module that should be listed and is not (the R26 row) |
| `cd quant && npm test -- -u` avoided the argument check | Medium | The same start-at-the-root rule |
| `npm help` can start a browser of the caller's choice | Medium | Not a permitted command |
| A file named like an option reached a linter as one | Low | `--` before every path |
| Antigravity's hooks imported modules from the folder the payload names | Low | They use their own checkout |
| Branch and file names went into a system message as they were | Low | Quoted, cut to 80 characters, introduced as data |
| The setup script replaced a link it had not made | Low | It links only where nothing works already |
| Attached and shortened options (`-c/tmp/x`, `sed --in-pl`), a `sed` `s\|a\|b\|w file`, `awk @include`, `sort --compress-program`, report pages from Quant's test runners | Low | Each refused, each with a case |

A second run over the fixes found three more High, all older than this phase. Looking
for their cause turned up a wider one, the first row here:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| The parser all Bash guards share knew neither comments nor heredocs. Two comments with an apostrophe each hid every command between them, so any session could edit a committed migration unrefused | High | One lexer that splits where bash does, compared with bash in `test_bash_lexer.py` |
| A redirect to a path with a variable or a glob in it was taken for one outside the repository | High | The target is written out in full |
| A redirect could write any file outside the repository: `/root/.npmrc`, `~/.bashrc`, a program on `PATH` | High | Only `/dev/null` and `/tmp` |
| `… \| xargs git` and `… \| xargs sed` took their options from standard input, which nothing reads | High | `xargs` feeds only tools that cannot write |
| `sed '/x/ w file'`, `sed '/x/ e'` and an `awk` `print` spread over two lines passed the patterns meant to catch them | Medium | The scripts are scanned command by command |
| `find -execdir` ran a tool in a directory the check had not seen | Medium | Refused; `-exec` does the same work |
| `X=-i; sed $X …` edited in place, also with the value set later in a loop | Medium | A word that the shell still expands is refused where it could become an option |
| git run in another repository runs the programs that one's configuration names | Medium | git reads this repository only |
| `NODE_OPTIONS=…; npm test` was judged by the hook's own environment, not the shell's | Low | Names that steer a tool are refused either way |
| `GITLEAKS_BIN` and `ACTIONLINT_BIN` accepted any program | Low | Only a program of that name |

A third run found all of these closed, nothing Critical or High, and these:

| Finding | Severity | Fix |
| :--- | :--- | :--- |
| A script that `python3` or `bash` reads from a heredoc could rewrite a committed migration unrefused. Older than this phase | Medium | A shell's script is read as commands; another interpreter's, and a patch, for the paths it names |
| `$'\x24(…)'` spells a substitution that arithmetic then runs, and `${x@P}` runs one held in a variable | Low | Both refused to read-only agents |
| `docs/SECURITY.md` said the guards read whatever bash runs, and that a read-only agent writes only to `/tmp` | Low | Both sentences now say what the code does |
| `date -s` sets the clock | Low | Refused to read-only agents |

Then `verify` noted that the test for unlisted `server/` modules left out `hashlib` and
`secrets`, and a fourth review that it cannot see a module that reaches a credential
through the project's own functions (Medium: `event_controller.py`, `portal_accounts.py`
and `mail_sync.py`). The first search now covers `secrets`, and a second one reads the
code for those functions. Together they added these, here and to Autopilot's list:

- `event_controller.py`, `dev_routes.py`, `seeder.py`, `hibp_service.py` and
  `notification_service.py`, which mails the sign-in and reset links;
- Hunter's AI-key and automation routes, `answers.py`, `applications.py`, `budget.py`,
  `mail_sync.py`, `portal_accounts.py`, `profile.py` and `searches.py`;
- the whole Hunter worker, whose browser types the passwords in (Autopilot had it);
- Quant's `deployments.py` and `limits.py`, which ask for a step-up.

A fifth look found those complete and named one kind no search finds, a module that holds
an outgoing key (Low: Quant's `data/fetch.py`). Reading the rest for that kind added
Hunter's `fetch.py`, the guard on where the server may send a request, and
`job_search_api.py`; `bedrock_service.py`; and `log_service.py` and Quant's `child.py`,
which keep secrets out of logs. A new module of that kind has to be added by hand.

Left as they are:

- A review or verdict is still recorded when the agent's start was not. A resumed agent
  can stop with no start event, and dropping its verdict would trap the turn.
- The read-only guard is not a sandbox. An allowed `npm test` runs project code, and bash
  evaluates more than its command line shows. What bounds a hostile agent is the session
  it runs in. `docs/SECURITY.md` and the hook say so.
- A last run found every fix in place and left two Low. `printf` can still build a
  substitution that a later `[[ x -eq 0 ]]` runs. A Python script in a heredoc that puts
  a protected path together from parts names no file the guard can see. Both take a
  deliberate detour.
- Antigravity's shell guard refuses a redirect into `server/alembic/versions/`, and never
  did refuse `sed -i` on a committed migration. Not part of this phase.
- The TypeScript server downloads type declarations from the npm registry for plain
  `.js` files. They go to a user cache with install scripts off, and never run.
- Not listed as security-sensitive: `frontend/js/form.js` (the CSP bounds where it can
  post), `quant/public/quant-prepaint.js` (sets a theme) and
  `server/quant_worker/broker_check.py` (reads, through the listed `broker/`).
- The hooks' own list cannot see a policy set by the reverse proxy.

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
