# Intent: rj-mods — Claude Code mods for the rjWebApp workflow

**Status:** Approved ("proceed", 2026-10-13); implemented and security-reviewed

## Goal

Give the owner one user-scope Claude Code mod, `rj-mods`, that makes the
existing `AGENTS.md` workflow cheaper and safer to run. It holds destructive
shell commands for a human decision, keeps secrets out of the model's context,
turns the "never read these files whole" and cache-cost rules from prose into
enforcement, and shows cost, cache, subagent, tier, gate and verifier state in
one band above the prompt. It also runs the quality gates from a slash command
that costs no tokens.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner — personal tooling for the person who develops the site with Claude Code
- **Problem Statement**:
  - Nothing in `.claude/hooks/` stops `rm -rf`, `git push --force`,
    `git reset --hard`, `git clean -f`, `alembic downgrade` or SQL `DROP`;
    `protect-bash-writes.py` guards migrations, templates, secrets, egress and
    `.venv` searches only.
  - Several rules exist only as prose: the five-file "never read end-to-end"
    table in `.claude/rules/navigation.md`, and the "never switch model, it
    re-reads the conversation uncached" reasoning in `AGENTS.md` §2.
  - Gate status, tier and verifier verdict live in the model's memory, which
    is why `.claude/CLAUDE.md` needs a "when compacting" section to keep them.
  - Running the gates through Claude puts their output in context.
  - A stack trace, `env` dump or Hunter log can print a secret into context.
    The `permissions.deny` rules stop reading `.env`, nothing else.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001 / ADR-016 / ADR-023 are untouched: no file under `frontend/`,
    `server/` or `scripts/` changes. The mod lives outside the repo.
  - **No mod hook ever approves a tool call.** Mods can approve calls that a
    `PreToolUse` settings hook blocked (Claude Code mods docs, "What a mod can
    reach"). Every hook here observes, denies, holds-and-asks or rewrites, and
    lets a call through only via `next(e)`, so the settings hooks and the
    permission prompt still run.
  - Safety guards fail closed (Blast Radius, secret scrubber, read guard);
    convenience features fail open (Cache Tax, band, gates).
  - `.claude/settings.json` and `check_agent_config.py` are not changed: the
    mod is user-scope and is not a fourth ECC skill or a project hook. One
    hook does change, by the owner's choice after verification round 1:
    `.claude/hooks/readonly-bash.py` gains `check_claude`. Without it the
    read-only verifier cannot re-run the mod's own gates.
- **Explicit Non-Goals**:
  - Claude Skins, Reflect, Terminal Browser, Filetree, Replay Theater, You
    Should Know (built in; enable separately).
  - Stopping or steering subagents from the panel: this build's `$.agent` has
    no stop method, and a mod-issued `TaskStop` would be a tool call the
    transcript does not show as the user's. The panel is view-only.
  - Dollar cost per subagent: no hard-coded price table (it goes stale).
    Per-agent token counts, plus the engine's own session total in USD.
  - Redacting what the screen or transcript file shows: `session.append`
    rewrites what the model reads; the tool's display record is stored as made.
  - Publishing the mod to a marketplace or GitHub.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: none
- [ ] **Backend**: none
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` (this intent and spec are the only repo files added)
- [x] **Mod** (outside the repo): `claude plugin validate`, `claude plugin test`, type-check

## Scope

In: one plugin, `rj-mods`, at
`~/claude-mods/rj-mods/` (installed at user scope as `rj-mods@rj-mods`), with eight
features in their own files, each switched by a `userConfig` toggle:

| Feature | Runs | Kind |
| :--- | :--- | :--- |
| Blast Radius | everywhere | guard (fail closed) |
| Secret scrubber | everywhere | guard (fail closed) |
| Cache Tax | everywhere | warn, hold and ask (fail open) |
| Savvy Progress | everywhere | band row + `/savvy` pane |
| Read guard | rjWebApp only | guard (fail closed) |
| CSP hash helper | rjWebApp only | toast + pane |
| `/gates` | rjWebApp only | command + pane |
| Gate ledger | rjWebApp only | band row + toasts |

Out: the non-goals above.

## Decisions

| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| One plugin, a file per feature, `userConfig` toggles (owner's choice) | Two or eight plugins | The band above the prompt is a single instance: only one plugin's tree is drawn, so cost, cache, subagent, tier and gate rows must share one module |
| User-scope mod outside the repo | `.claude/plugins/` in the repo | Keeps it out of `check_agent_config.py`'s scope and the workflow gate's diff, and it is personal tooling |
| Cache Tax holds and asks (owner's choice), fails open | Warn only; fail closed | A warning after the send is too late; but it is a cost guard, so `-p` or a dismissed dialog sends the prompt |
| `/gates` appends one line per gate to the conversation (owner's choice) | Pane only | Claude does not re-run gates it can see passed, and the result survives compaction |
| Verifier verdict read through `workflow-gate.py`'s own `fingerprint()` and `state_dir()` | Re-implementing the tree hash in the mod | A second implementation could drift and show a PASS the Stop hook would not honour |
| Read-guard list parsed from `navigation.md` at session start, with a built-in fallback | Hard-coded list only | `navigation.md` is the source of truth and `check_docs.py` keeps it current |
| Blast Radius "Proceed" calls `next(e)` | Returning an allow | `next(e)` keeps the permission prompt and the settings hooks; an allow would skip them |
| Secret scrubber fails closed (withholds the output) | Fail open | A scrubber that leaks on its own error is no guard |
| A raw-text backstop scan beside the Blast Radius parser, asking about the union (owner's choice after R1 failed three verification rounds) | More parser patches; rolling back to the round-5 parser as best-effort | Each parser fix closed one quoting gap and opened another, and the parser's errors went the unsafe way (no question). The scan cannot be desynchronised by quoting, so its errors go the safe way: an extra question about text that only mentions a command |
| Let read-only agents run `claude plugin validate/test <dir>` (owner's choice) | Re-scoping R24 to orchestrator-only; stopping as a blocker | Keeps verification independent for the mod gates. `claude plugin test` runs code without fs, network or process access, the same class as the `npm test` already allowed. `npx` (the type check) stays refused because it downloads packages |
| Harden after the `security-reviewer` pass: recurse into substitutions and `sh -c`, list every match, guard Monitor, bound every redaction regex, scrub every non-model door, pin the repo by git remote, and scope the CSP swap to its meta tag | Shipping the first parser as "best effort" | Each was a realistic shape a model writes by accident (`for … do rm -rf`, `bash -c`, `timeout 60 rm`), or a fail-open path in a guard. Purely adversarial forms (`$'rm'`, globbed command names, git aliases) stay out of scope: the guard never approves, so the permission prompt is still behind it |

ADRs weighed: ADR-001, ADR-016, ADR-023 (not affected, no product code
changes). `docs/ECC.md` (not affected: not an ECC component).

## Assumptions

- Claude Code is 2.1.296 (the build the plugin-authoring skill loaded from) and
  its mods API is the one declared in that build's `claude-code.d.ts`.
  The session's engine is 2.1.296 (the types it lays beside the mod say so),
  while the `claude` CLI on PATH, which runs `plugin validate` and
  `plugin test`, is 2.1.299. The mod type-checks against the 2.1.296
  declarations and passes both gates on 2.1.299.
- The cache TTL is configurable and defaults to 60 minutes, this account's
  current prompt-cache TTL. It drops to 5 under usage overage; the owner can
  change the setting.
- `tsc` is not installed globally. Type-checking uses whatever the engine lays
  in `.claude-plugin/types/` once hot reload is enabled. If no TypeScript
  compiler is available, `claude plugin validate` plus `claude plugin test`
  are the type gate, and the report says so.

## 4. Risks & Mitigations
- **Performance**: hooks run on every tool call and appended row. Mitigation:
  regex checks only on the hot path. Subprocesses run only for a matched
  destructive command, an `index.html` edit, `/gates`, and a fingerprint at
  `turn.complete`.
- **API cost**: none added. No `$.model` calls.
- **Security**: a mod runs unsandboxed with the owner's permissions.
  Mitigation: no approvals, fail-closed guards, and no network calls. The
  only `$.process` argv lists are fixed (git, python3, npm, du, ruff), with
  command text never passed to a shell.
