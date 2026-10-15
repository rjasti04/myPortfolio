# Technical Specification: rj-mods

**Related Intent**: `.claude/intents/2026-10-13-claude-mods.md`
**Target Audience**: Owner
**Mod root** (`$MOD` below): `~/claude-mods/rj-mods/`. It was developed in this
session's hot-reload folder, then copied here with a `.claude-plugin/marketplace.json`
and installed at user scope as `rj-mods@rj-mods`. The engine-written
`.claude-plugin/types/` and `tsconfig.json` were left out of the copy.

## Requirements & Acceptance Criteria

"Test" means a `*.test.ts` under `$MOD/tests/` run by `claude plugin test $MOD`.

**Blast Radius**
- **R1** A Bash or Monitor call whose command matches a destructive pattern
  is held with `$.ui.ask`, with options "Proceed" and "Cancel". The question
  lists **every** destructive operation in the command (not just the first),
  shows the command up to 600 characters and says how many more are hidden,
  previews up to three operations, and notes when the command changes
  directory first. Matching recurses into `$(…)`, backticks (even inside
  double quotes), `sh`/`bash -c` strings and `eval`. It skips shell keywords
  (`do`, `then`, `{`, `!`, …) and wrappers with their option values (`sudo -u`,
  `nice -n`, `xargs -n`, `env -u`/`-S`, `timeout`, `doas`, `ionice`,
  `stdbuf`), and it joins backslash-newline continuations. Quote tracking
  stays balanced: a substitution body is scanned with its own quotes, whether
  or not it sits inside double quotes; a `#` comment opens no quote; and
  heredoc bodies (`<<EOF`, `<<'EOF'`, `<<-EOF`, but not a `<<<` here-string)
  are dropped as data. An apostrophe or a stray `"` in any of these
  therefore never hides a later command. The parser is not the only line
  of defence. A **backstop scan** (owner's choice after round 6, when R1 had
  failed three rounds) works on the raw text:
  - it joins backslash-newline continuations, then cuts the text on every
    `;`, `&`, `|` and newline, whatever the quoting, with heredoc bodies
    included;
  - it blanks quote and substitution characters;
  - it judges each `rm`, `git`, `alembic` or `find` anywhere in a piece by
    the same rules, reading `git` from each word that names a subcommand,
    so a quoted option value with a space cannot hide it;
  - it checks SQL against the raw text, heredoc bodies included.

  Blast Radius asks about the union: the parser's hits, plus any kind of
  operation only the scan found, marked "(found by text scan)". So a parser
  misreading can add a question but never remove one. Text that only
  mentions a destructive command (an `echo`, a `grep`, a commit message) is
  asked about too. That is the accepted cost. The patterns are:
  - `rm` with `-r`, `-R` or `--recursive`;
  - `git push` with `-f`, `--force`, `--force-with-lease` or a `+refspec`;
  - `git reset --hard`;
  - `git clean` with `-f`;
  - `git checkout -- .` and `git restore .`;
  - `git branch -D`, or `--delete`/`-d` with `--force`;
  - `git stash drop` and `git stash clear`;
  - `alembic downgrade`, including `python -m alembic`;
  - `DROP TABLE`, `DROP SCHEMA` or `DROP DATABASE` and `TRUNCATE`, case-insensitive;
  - `find … -delete`.

  Test: each pattern triggers `ask`. "Cancel" returns `{ deny }`, and "Proceed"
  returns what `next(e)` returned.
- **R2** Fails closed. A rejected `ask` (dismissed, or `-p`) returns
  `{ deny }`, and so does a hook error before `next`, through `.catch`. Test:
  a mocked `ask` that rejects gives `deny`.
- **R3** Commands with no match pass unchanged with no `ask`, including
  `ls -la`, `git push origin main`, `rm file.txt`, `git reset --soft HEAD~1`
  and `grep -r DROP docs/`. Test.
- **R4** Previews are read-only argv runs (`du -sh --`, `git status --short`,
  `git clean -n`, `git log --oneline HEAD..@{u}`), each with a timeout. A
  preview failure reads "preview unavailable" and the call is still asked.
  Test: a failing `$.process.run` still asks.

**Secret scrubber**
- **R5** `session.append` rows arriving by the `tool-result`, `tool-message`,
  `attachment`, `hook-context` or `delivery` door have every match replaced
  with `[redacted:<kind>]`, in both tool_result text and top-level text
  blocks. Every pattern's repeats are bounded, so hostile text cannot cause
  unbounded backtracking: each hostile-input test runs in under 1.5 s. It
  matches:
  - AWS access key ids (`AKIA…`/`ASIA…`);
  - API tokens: `ghp_`/`gh[osru]_`, `github_pat_`, `sk-ant-`, `sk-`, `xox[abpr]-`,
    `sk_live_` and `rk_live_`;
  - `aws_secret_access_key` values;
  - PEM private-key blocks, including one cut off before its END line;
  - env-style assignments to `*SECRET*`, `*TOKEN*`, `*PASSWORD*`,
    `*API_KEY*` and `*PRIVATE_KEY*` in any case (value ≥ 8 chars). Dotted
    identifiers, `$` placeholders and plain URLs are skipped as code. A
    lower-case name also needs letters and digits mixed (≥ 12 chars);
  - URL credentials (`scheme://user:PASS@`, password only);
  - Google OAuth `ya29.` access tokens and `1//` refresh tokens;
  - JWTs (`eyJ….eyJ….sig`);
  - KMS key ARNs.

  Test: `redact()` unit cases per kind, plus negatives (a 40-hex git SHA, a
  UUID and a `sha256-` CSP hash are untouched).
- **R6** A row with no match goes through as `next(e)` unchanged. Malformed
  blocks are skipped, not dereferenced. On a scrubber error, `.catch`
  replaces every tool_result and text block of the row with
  `[secret-scrubber failed; output withheld]`, without re-running the
  scrubber. Test.

**Cache Tax**
- **R7** It records each main-loop `turn.step`: time, model and
  `usage.input_tokens + cache_read + cache_creation` as the context size. Band
  row: `cache warm · expires in ~Nm` / `cache likely cold`, plus the last
  observed reload: a step whose `cache_creation` is more than 50% of its input
  and at least 10,000 tokens, so small sessions never show one. Test.
- **R8** `prompt.submit` (text not starting with `/`): if idle exceeds
  `cacheTtlMinutes` (default 60) and the last context size is at least
  `cacheWarnTokens` (default 50,000), it asks "Send anyway / Cancel" and names
  the token count. "Cancel" drops the prompt and restores its text with
  `$.prompt.fill`. A rejected `ask` lets the prompt through (fail open). Test.
- **R9** When a main-loop step's model differs from the previous main-loop
  step's, it shows a toast naming both. Test.

**Savvy Progress**
- **R10** Band row: a working indicator with elapsed seconds, steps, tool
  calls this turn, running subagents, the session's cost in USD (from
  `$.session.usage().cost`) and a context-fill bar (`context.percent`). Test:
  render on `terminal` and `desktop` shows the figures.
- **R11** `/savvy` opens a pane listing `$.agent.list()` agents. Per agent it
  shows type, description, status, the model of its last step, and summed
  in/out/cache-read/cache-write tokens from `turn.step` usage keyed by
  `agentId`. View-only. Test.

**Read guard (rjWebApp only)**
- **R12** A `Read` of a file in `navigation.md`'s "Never read these files
  end-to-end" table is denied when `limit` is absent or greater than 400. The
  deny text carries that file's "How to navigate instead" cell. Matching uses
  `$.fs.stat(…, { resolve: true }).realPath` against the repo root. Test.
- **R13** The table is parsed at `session.start`. If no rows parse, the
  fallback is `frontend/styles.css`, `frontend/index.html`,
  `frontend/js/chat.js` and `frontend/js/auth-ui.js`. A read with
  `limit ≤ 400` passes. Test.

**CSP hash helper (rjWebApp only)**
- **R14** After a successful `Edit`/`Write`/`MultiEdit` on
  `frontend/index.html`, it runs `python3 scripts/check_csp_hashes.py`. On a
  non-zero exit it parses the `needs : 'sha256-…'` and
  `declares 'sha256-…' but no inline script` lines into state, shows a toast,
  and opens the `csp` pane. The pane offers "Apply" when there is exactly one
  stale and one needed hash. Apply re-runs the checker first, then swaps the
  stale hash via `$.fs`, but only inside the `Content-Security-Policy` meta
  tag and only when that tag holds it exactly once. It then re-runs the
  checker and toasts the result. It offers "Copy" for
  each needed hash. Test: parser cases, and Apply swaps exactly one string.

**`/gates` (rjWebApp only)**
- **R15** `/gates [all|fast]` selects gates from the changed paths: `git diff
  --name-only $(git merge-base HEAD origin/main)` plus `git status --porcelain`.
  - **Always:** `check_docs.py` and `check_csp_hashes.py`.
  - **`server/`, `tests/backend/`, `pytest.ini`, `server/requirements*`:**
    `ruff check server tests` and `pytest`.
  - **`frontend/`, `scripts/*.js`, `tests/frontend/`, `package.json`, lint
    configs:** `npm run lint` and `npm test`.

  `all` forces every gate; `fast` skips `pytest` and `npm test`. Test:
  path → gate selection table.
- **R16** The command answers at once and runs the gates in sequence from a
  `$.clock` timer, outside the dispatch. The `gates` pane shows each gate as
  pending, running, pass or fail with its duration, and the last 20 output
  lines of a failure. Toolchain: `server/.venv/bin/python -m pytest` and
  `server/.venv/bin/ruff` when present, else `python3 -m pytest` and `ruff`,
  with `PYTHONPATH=.`. Test.
- **R17** When the run finishes it appends one meta user row:
  `Gate results via /gates (tree <12-char fingerprint>): <gate> PASS|FAIL, …`.
  No output is included. Test via `mock.session`.

**Gate ledger (rjWebApp only)**
- **R18** Gate commands Claude runs through Bash (`check_docs.py`,
  `check_csp_hashes.py`, `pytest`, `ruff check`, `npm test`, `npm run lint`),
  and `/gates` runs, are recorded as pass or fail against the fingerprint
  current at the time. A result is recorded only when it can be attributed:
  - a single segment: its exit status is the gate's;
  - a chain joined only by `&&` that exited 0: every gate in it passed.

  A pipe, `;`, `||` or `&` (redirections such as `2>&1` excepted), a failed
  `&&` chain, a command substitution, or a command sent to the background
  records nothing. Nor does a run that is no gate: a pytest subset (paths,
  node ids, `-k`, `-m`, `--lf`…) or a mode that runs no tests
  (`--collect-only`, `--fixtures`, `--version`, `--help`), `npm test -- <files>`,
  or a `ruff check` other than `ruff check server tests`. A run that was
  interrupted, or has no output record (refused at the permission prompt),
  records nothing either. The band row shows every gate in order as ✓ (green),
  ✗ (red) or – for the current fingerprint, with stale results in their own
  dim segment marked "(stale)". Test: `ruff check server tests && PYTHONPATH=. pytest`
  records both; `… | tail` records nothing.
- **R19** The band shows:
  - the tier from the last `Task classification: <TIER>` in an appended
    response row (same regex as `tier-carry.py`, case-insensitive like its
    `re.IGNORECASE`);
  - the verifier verdict for the current tree, read at `turn.complete` via
    `python3 -I -c` loading `.claude/hooks/workflow-gate.py` and calling its
    `fingerprint()` and `state_dir()`, then reading `verdicts/<tree>`.

  Test with a mocked `$.process.run`.
- **R20** If the previous fingerprint had a PASS and the new one differs, it
  shows the toast "Verifier PASS voided: the tree changed". Test.

**Cross-cutting**
- **R21** `userConfig` has a boolean toggle per feature, default `true`. A
  feature that is off passes every event with `next(e)`. Test: with
  `blastRadius: false`, `rm -rf x` is not asked.
- **R22** The repo-only features (R12–R20) are active only when the session
  root holds `AGENTS.md`, `.claude/hooks/workflow-gate.py` and
  `scripts/check_csp_hashes.py` **and** `git remote get-url origin` equals
  `repoRemote` (`userConfig`, default `github.com/rjasti04/myPortfolio`) once
  both are normalised to `host/owner/repo`. Normalising drops scheme, user,
  port and `.git`, and lower-cases, so https, ssh and scp spellings agree. A
  repo that copies the markers therefore never has its `workflow-gate.py`
  run. Test.
- **R23** No hook approves. The module registers no `tool.check` hook, and no
  hook answers `tool.call` with anything but `{ deny }` or what `next`
  returned. Check: the `claude plugin validate` hook list, plus
  `grep -nE "tool\.check|decision|allow" $MOD/hooks` → no match.
- **R24** `claude plugin validate $MOD` reports no errors, and
  `claude plugin test $MOD` passes, both re-run by the verifier. The
  type-check passes. It runs in the orchestrator's tests step only, because
  `npx` fetches a package and stays refused to read-only agents.
- **R25** Repo changes are only this spec and its intent, plus the R26 hook
  change and its tests. `python3 scripts/check_docs.py` passes.
- **R26** (added after verification round 1, owner's choice)
  `.claude/hooks/readonly-bash.py` lets read-only agents run exactly
  `claude plugin validate <dir>`, `claude plugin test <dir>` and
  `claude --version`. Other `claude` invocations are refused: `-p`, `-v`,
  `plugin install`, any other flag, or a second operand. Test:
  `tests/tooling/test_readonly_bash_guard.py` allowed and refused cases;
  `ruff check server tests`, `python3 scripts/check_agent_config.py`, and
  `PYTHONPATH=. pytest`. The full suite must have **no failures beyond a
  macOS baseline of 30** (owner's choice after verification round 2). These
  30 fail identically on a clean checkout of base `a3524b1` on this machine
  and touch nothing this task changes:
  - `tests/backend/integration/test_hunter_broker.py` (15): the broker
    checks the peer with Linux-only `SO_PEERCRED`;
  - `tests/backend/integration/test_hunter_portal_accounts.py` (7) and
    `tests/backend/integration/test_hunter_worker_runner.py` (7): same cause;
  - `tests/backend/unit/test_hunter_worker_browser_unit.py::test_chromium_gets_a_scrubbed_environment`
    (1): `playwright` is not installed in `server/.venv`.

  CI on Linux stays the full-suite gate once this is pushed.

## 1. Architectural Impact & Component Overview
- **Impacted Layers**: none of the four. One user-scope plugin outside the
  repo, plus this intent and spec in the repo.
- **Files** (`$MOD/`):
  - `.claude-plugin/plugin.json`: name, version, description, author, `types`,
    `userConfig` (8 booleans, `cacheTtlMinutes`, `cacheWarnTokens`,
    `repoRemote`).
  - `hooks/hooks.json`: `{ "modules": ["./register.tsx"] }`.
  - `hooks/register.tsx`: reads options, detects the repo, and calls each
    feature's `install(on, ctx)`. It owns the one `AbovePrompt` hook, which
    composes rows from the features. It also owns the single hook for each
    event several features watch (`turn.start`, `turn.step`, unmatched
    `tool.call`, `turn.complete`) and dispatches to plain feature functions,
    because the engine allows one unmatched hook per event, and `$` may be
    passed only to module-level functions.
  - `hooks/{blast-radius,secret-scrubber,cache-tax,savvy,read-guard,csp-helper,gates,ledger}.ts(x)`
  - `hooks/lib.ts`: repo detection, `run()` wrapper, shared atoms.
  - `types/index.d.ts`: `PluginState['rj-mods']` contract.
  - `tests/logic.test.ts` (pure functions), `tests/guards.test.ts` (Blast
    Radius, scrubber, read guard hooks), `tests/workflow.test.ts` (Cache Tax,
    Savvy, ledger, `/gates`, CSP helper hooks).
  - `tsconfig.json`, written by the engine on hot reload (it extends
    `.claude-plugin/types/tsconfig.json`); not authored here.

## 2. API Contract & Schemas
None (no HTTP API). Mod-API surface used: `tool.call`, `session.append`,
`prompt.submit`, `turn.start`, `turn.step`, `turn.complete`, `session.start`,
`command.run`, `ui.render` (`AbovePrompt`, `Pane`); `$.ui.ask/toast/open/copy`,
`$.process.run`, `$.fs`, `$.clock`, `$.state`, `$.agent.list`,
`$.session.usage/append`, `$.prompt.fill`.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
None (no SPA change).

## 5. Security & Rate Limiting Review
- [x] No approvals (R23); guards fail closed (R2, R6, R12 `.catch` denies).
- [x] No secrets logged: the scrubber never logs what it matched, only the kind.
- [x] No network: no `$.net`/fetch use.
- [x] Subprocesses: fixed argv only. Command text is never passed to `sh -c`.
  `rm` targets go to `du` as argv after `--`.
- [x] CSP: the helper edits `frontend/index.html` only on the owner's button
  press, and only by swapping one `sha256-` token the checker named.

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1–R4 | `tests/logic.test.ts` (matchDestructive, matchAllDestructive, previewArgv); `tests/guards.test.ts` (Blast Radius hooks) |
| R5–R6 | `tests/logic.test.ts` (redact, hostile-text timing); `tests/guards.test.ts` (scrubber hooks, withheldBlocks) |
| R7–R9 | `tests/workflow.test.ts` (Cache Tax) |
| R10–R11 | `tests/workflow.test.ts` (Savvy) |
| R12–R13 | `tests/logic.test.ts` (parseNavTable); `tests/guards.test.ts` (read guard hooks) |
| R14 | `tests/logic.test.ts` (CSP output, swapHash); `tests/workflow.test.ts` (CSP helper) |
| R15–R17 | `tests/logic.test.ts` (selectGates); `tests/workflow.test.ts` (/gates) |
| R18–R20 | `tests/logic.test.ts` (gateOutcomes, operators, tierOf); `tests/workflow.test.ts` (Ledger) |
| R21–R22 | `tests/guards.test.ts` (Blast Radius off, copied markers, outside rjWebApp); `tests/logic.test.ts` (normalizeRemote); `tests/workflow.test.ts` (repo-only quiet) |
| R23 | `claude plugin validate $MOD` hook list + grep |
| R24 | `claude plugin validate $MOD`, `claude plugin test $MOD`, type-check: `npx -p typescript@5.6.3 tsc -p <scratchpad>/tsc/tsconfig.json` (tsconfig outside the mod, including the build's `claude-code.d.ts`) |
| R25 | `git status --short` + `python3 scripts/check_docs.py` |
| R26 | `tests/tooling/test_readonly_bash_guard.py`; `PYTHONPATH=. pytest`; `ruff check server tests`; `python3 scripts/check_agent_config.py` |

```bash
claude plugin validate "$MOD"
claude plugin test "$MOD"
python3 scripts/check_docs.py
```

## Delivery plan

Every step is the orchestrator's: no implementer agent owns files outside the
repo.

1. Scaffold: manifest, `hooks.json`, `types/index.d.ts`, `lib.ts`,
   `register.tsx` with the band compositor. Closes R21, R22.
2. Guards: `blast-radius.ts`, `secret-scrubber.ts`, `read-guard.ts` and their
   tests. Closes R1–R6, R12, R13, R23.
3. Telemetry: `cache-tax.ts`, `savvy.tsx` and their tests. Closes R7–R11.
4. Repo workflow: `gates.tsx`, `ledger.ts`, `csp-helper.tsx` and their tests.
   Closes R14–R20.
5. Gates: `claude plugin validate`, `claude plugin test`, type-check,
   `check_docs.py`. Then the `security-reviewer` (tool-call guards and
   secrets), then `verify`. Closes R24, R25.
6. After verification round 1: `.claude/hooks/readonly-bash.py`
   (`check_claude`) and `tests/tooling/test_readonly_bash_guard.py`, so the
   verifier can re-run R24's mod gates. Then the repo gates and `verify`.
   Owner: orchestrator (hooks are its own, per `AGENTS.md` §2). Closes R26.
