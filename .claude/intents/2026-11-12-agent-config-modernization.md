# Intent: Agent Configuration Modernization (Claude Code + Antigravity)

**Status**: Active (`2026-11-12`) - all five phases delivered (pull requests 1 to 5 below, merged `2026-12-22`); the follow-up (pull request 6) in progress

## Goal

Make the agent configuration correct and safe for the two tools the owner uses,
Claude Code and Google Antigravity, from one source of truth. The audit of
2026-11-12 found the Claude Code side mature and the cross-tool side partly broken:
an MCP launcher that hands an agent the API's database credentials through an
unpinned, deprecated package; plugin agents that link to one machine's home
directory; an ignore file that hides the directory those agents read; and three
guard gaps (schema migrations, credential-shaped content, formatting) that are
enforced by prose or not at all. This initiative closes them in five phases, each
shippable alone.

## Scope

- **Phase 1 - Safety (this delivery)**
  - Replace the Postgres MCP launcher with Supabase's own local MCP endpoint.
  - Repo-relative contract links in the ten Antigravity plugin agents.
  - `.antigravityignore`: stop hiding `.claude/`; cover every `.env` variant.
  - A confirmation before an agent migrates a live database (`alembic upgrade`,
    `downgrade`, `stamp`).
  - Secret scanning: a pre-write guard in both tools and a pinned gitleaks job in CI.
  - `scripts/check_agent_config.py` and `tests/tooling/` hold each of the above.
- **Phase 2 - Prettier baseline**: `.prettierrc.json` (`printWidth: 120`), a scoped
  `.prettierignore`, one mechanical reformat as its own pull request, `format:check`
  in CI and a check-only step in both tools' post-edit hooks.
- **Phase 3 - Single source of truth**: tool-neutral `AGENTS.md`; Claude-only
  mechanics behind the import in `.claude/CLAUDE.md`; rules carrying both `paths:`
  and Antigravity's `trigger:`/`globs:`; one manifest pointing Antigravity at the
  portable skills; dead stubs removed; a root `.ignore` that keeps finished intents
  and specs out of repo-wide searches.
- **Phase 4 - Hooks and guards**: one list of high-risk and security-sensitive paths
  for every hook; a reminder when security-sensitive code has had no review, and one
  when a high-risk edit has no plan; Quant's checks in the read-only guard, the
  post-edit linters and the cloud setup; `Read` deny rules for generated and vendored
  code.
- **Phase 5 - Skills, agents and review policy**: `quant-worker`, `test-authoring` and
  `ci-cd` skills; a read-only `impact-reviewer`; Quant and Autopilot in the agents and
  skills written before them; `REVIEW.md` at the repository root; the SPA modules that
  render outside text on the security-sensitive list.
- **Follow-up** (asked for `2026-12-22`, after phase 5 merged): the five loose ends the
  phases found and left. Backend tests that fail at random on SQLite; the public routes
  missing from the reviewers' list; this pair, the token reference and the README's Quick
  start brought up to date; the two gaps in Antigravity's guard; and the findings of
  `npm audit` in Quant's development packages.

Phases 2-5 are recorded here so the pair is updated, not replaced, when each
starts. Their requirements are added to the spec at that point.

**Delivery of phases 2-5** (approved `2026-12-22`): five pull requests, merged in
this order. They also cover what the repository gained after the audit: the Quant
worker and API (ADR-035), PR Autopilot (ADR-036), superuser permissions (ADR-037)
and the Quant frontend (ADR-038).

| Pull request | Contents | Requirements |
| :--- | :--- | :--- |
| 1 | Prettier setup, and fixes for the code that formatting would break | R12-R14 |
| 2 | The reformat and its CI check, nothing else | R15-R17 |
| 3 | Instructions, rules, skills manifest, dead stubs, ignore files | R18-R25 |
| 4 | Hooks, guards, settings | R26-R33 |
| 5 | New skills, `impact-reviewer`, agent scopes, `REVIEW.md`, the SPA's output modules | R34-R39 |
| 6 | The follow-up | R40-R46 |

## Decisions

1. **Supabase's MCP endpoint replaces the launcher; it is not pinned and kept.**
   `@modelcontextprotocol/server-postgres` was deprecated and archived in July 2025
   and its read-only transaction can be escaped with a stacked query, with no patch.
   Pinning a version would pin the defect. The local CLI stack already serves MCP at
   `http://localhost:54321/mcp`, so the committed entry needs no credential, no
   `.env` parsing and no package download. *Rejected*: a dedicated read-only role
   plus a third-party Postgres MCP package - more moving parts and a new dependency
   to trust. The hosted, read-only endpoint is documented for the owner's user-level
   config and not committed, so the project ref stays out of a public repository.
2. **Migrations are confirmed, not blocked, in Claude Code.** The guard returns a
   `PreToolUse` `ask` decision for `alembic upgrade|downgrade|stamp` unless the
   command is the offline `--sql` form. *Rejected*: a `permissions.ask` rule - its
   glob would also match `grep "alembic upgrade"` and commit messages; and a
   localhost-only check that parses `.env` - it must mirror how alembic resolves
   its URL and fails open when that drifts. Antigravity has no documented `ask`
   decision, so its guard denies with a reason and the owner runs the command.
3. **One set of rules, read by every guard.** `.claude/hooks/_secret_patterns.py`
   holds the credential shapes and `.claude/hooks/_shell_rules.py` holds what a
   shell command is asked (does it migrate, does it keep or publish a credential,
   does it touch a secret file). Claude Code's guards and Antigravity's import
   both, as `spa-egress.json` is already shared. Only prefix-identifiable formats
   are matched, so there is no entropy heuristic to tune. Test directories are the
   one exemption. *Rejected*: an inline `gitleaks:allow` marker - the first draft
   honoured it and named it in the refusal, and the security review showed that
   this teaches an agent to append the comment and pass the guard and the CI scan
   together. *Rejected*: a second implementation in the Antigravity guard - the
   first draft had one, reading the first word of the command, and it passed
   `timeout 60 alembic upgrade head`.
4. **gitleaks is built with `go install` at a pinned version.** Release downloads
   could not be reached from the authoring session, so a checksum for the release
   archive could not be read or verified. `go install module@version` is held to the
   Go checksum database, and the binary validated locally is the one CI builds.
   The job runs on pull requests only: a scan after the merge cannot un-publish a
   credential, and gating the deploy on a third-party module proxy buys nothing.
   It runs with `--ignore-gitleaks-allow`; a reviewed exception is a fingerprint
   in `.gitleaksignore` or a path in `.gitleaks.toml`.
5. **`.antigravityignore` no longer lists `.claude/`**: the rule symlinks, the
   plugin agents' contracts, the skills and the egress allowlist all live there.
   Phase 3 deletes the other tools' stubs, so its entries for them go too.
6. **Prettier formats code and config, not Markdown or data.** Prettier pads table
   cells, `check_docs.py` matches exact table text, and Antigravity truncates
   `AGENTS.md` when it grows. Formatting the backend fixtures and the question
   catalog would be about a third of the diff for no benefit. *Rejected*: ignoring `frontend/sw.js`
   and `frontend/js/terminal/registry.js` because the build and
   `generate_resume.py` depended on their text - both are mostly hand-written, so
   the two scripts stop depending on it instead.
7. **What formatting would break is fixed one pull request before the reformat.**
   `main` squash-merges, so a fix that shared the reformat's pull request would
   share its commit, and `git blame` could not skip one and keep the other.
   *Rejected*: one pull request for phases 2-5, which this intent's "each shippable
   alone" and "its own pull request" both rule out.
8. **Finished intents and specs stay where they are; a root `.ignore` hides them
   from repo-wide searches.** *Rejected*: the archive folder this intent first
   planned. Moving them would leave about 130 path references stale, 26 of them in
   Alembic migrations that must not be edited, and archiving on
   `Status: Implemented` would run before the verifier has passed. They are not in
   `.antigravityignore` either: Antigravity may refuse to open a file listed there,
   the active spec included.
9. **Two size caps, not one.** Claude Code loads `AGENTS.md` and `.claude/CLAUDE.md`
   together, so capping only the first would let text move across and save nothing.
10. **Antigravity reads the skills through a manifest, not through copies.**
   *Rejected*: per-item symlinks, which the first plan had: 15 links to keep in
   step with a folder that one path already names. The tier skills are excluded
   because the effort they set exists only in Claude Code.
11. **The planning and security-review checks remind; they do not block.** Each fires
   once for a state of the code. *Rejected*: refusing the edit or the stop until a
   review exists. A one-line fix in `server/auth/` is common and legitimate, and a hook
   that cannot tell it from a redesign would be switched off.
12. **A review is tied to the sensitive code only, a verdict to the whole tree.** A
   documentation edit after a security review does not make the review stale, so it
   does not ask for another one. An edit after a PASS still voids the PASS.
13. **Only a page's policy and what stands above it count as security-sensitive for the
   reminder, and the whole page for Autopilot.** Two of the last eleven commits to
   `index.html` touched the policy, so a reminder on every edit would mostly be noise.
   Autopilot merges without a person, and its matcher sees paths, not text. *Rejected*:
   the policy tag alone, which the first draft read: commenting the tag out or moving it
   to the body switches it off and leaves its text as it was.
14. **A read-only agent's tools run the repository's code from the repository's root, and
   nothing else.** *Rejected*: listing the paths and variables that must not be used. The
   security review found a way round each list the first draft had.
15. **The Bash guards share one lexer that splits a command where bash does.** *Rejected*:
   a rule for each way round the old parser, which was `shlex` plus a pattern for
   heredocs. The second review's list had one cause, and a patch for each would have
   left the next one. *Also rejected*: a shell-parsing package. A hook has to run on a
   bare Python before anything is installed.
16. **`impact-reviewer` runs on request or when the orchestrator asks, not on every
   COMPLEX task.** The verifier already checks callers and contracts in the diff it is
   given. This agent is for a change whose effects lie outside the diff: a removed export,
   a renamed setting or CI step, a changed response shape.
17. **An SPA module is security-sensitive if its code names one of the project's
   sanitisers.** A review of pull request 4 found that `chat.js` could be changed without
   the reminder. *Rejected*: every module that sets `innerHTML`. Twenty-odd set fixed
   markup or restore a button's label, and a reminder on each would be ignored. A new
   sink that calls no sanitiser is still the reviewer's to find; no list of paths can.
   `admin-ui.js` is listed by name: its `el()` writes through `textContent`, and some thirty
   modules rely on that.
18. **The scope checks look for a name, not for wording.** They catch an agent that has
   never heard of Quant. Whether what it says is right is for a person or a reviewer.

19. **In Antigravity the read-only shell covers every subagent, not only the reviewers.** A
   hook there learns that a subagent is calling (`rootConversationId` differs from
   `conversationId`) and not which one. Three commands that regenerate files stay open,
   because the implementers' contracts name them; they edit through their file tools.
   *Rejected*: working out the caller from its prompt or transcript, which an agent can
   write. *Rejected*: restricting the main agent too, which commits and installs.
20. **The list of public routes is worked out from the application.** `docs/SECURITY.md` has
   the table and a test compares it with the routes that take no guard, both ways.
   *Rejected*: adding the two missing rows by hand, which is how they came to be missing:
   the check turned up more of them.
21. **SQLite stores an id as text; the models do not change.** The cause is SQLite's: it reads
   a column declared `UUID` as numeric, and turns an id that looks like a number into one.
   Production is PostgreSQL and is not affected, so the fix is one compile rule in
   `tests/backend/conftest.py`. *Rejected*: retrying the tests, and choosing ids that
   cannot look like a number, which leaves every new test to remember it.

## Assumptions

- Antigravity accepts `serverUrl` for a remote MCP server in a plugin's
  `mcp_config.json`. This comes from migration guides, not from the official page,
  which was unreachable; the owner confirms it in the smoke check below.
- Antigravity's `.antigravityignore` uses gitignore syntax, including `!` negation.
- Antigravity 2.0 reads `.agents/skills.json` with `entries`, `path` and `exclude`,
  names its file tools `read_file`, `write_file` and `edit_file`, and loads a rule
  on `trigger: glob` with a comma-separated `globs`. Its documentation describes
  the manifest (https://antigravity.google/docs/customization-discovery/): `path`
  starts at the folder that holds `.agents/`, and `exclude` takes folder names. Only
  a live session can confirm these; the owner checks them before pull request 3
  merges.
- Antigravity sends `rootConversationId` to a hook from App 2.38.0 and CLI 1.5.22, as its
  documentation says (https://antigravity.google/docs/hooks/). It could not be tried from
  a cloud session. An older version does not send it, and there the subagent rule does
  nothing: the shell stays as open as it was.
- Antigravity's `Stop` hook sends `continuationActive` and `terminationReason`. Sources
  disagree on the reason's values, so the gate matches on the words in them (cancel,
  error, a limit) and accepts both spellings of each name.
- `PostToolUse` has no documented way to give an Antigravity agent text. The lint hook
  writes to stderr, as it did, and the agent may not see it. CI runs the same checks.
- Claude Code starts the `typescript-lsp` plugin's server from `PATH`, as it already
  does for Python. This container runs the server; only a fresh session shows that
  Claude Code does.
- Codex reads `AGENTS.md` without its stub. Amazon Q's published defaults do not
  list `AGENTS.md`, so without its stub it may load nothing from this repository.
  Nobody is known to use it here.
- The owner's local database is the Supabase CLI stack described in
  `docs/COMMANDS.md`.
- Owner smoke check after merge (cannot be run from a cloud session): the
  `supabase-local` server lists in Antigravity with `supabase start` running; a
  plugin agent opens its contract; writing a line containing an AWS-style key id
  into `server/` is refused; `alembic upgrade head` is refused with the reason text; a
  reviewer subagent asked to run `touch x` is refused, and `git status` runs.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  1. `.agents/scripts/run_postgres_mcp.py` reads `DATABASE_URL` from `.env` and runs
     `npx -y @modelcontextprotocol/server-postgres <url>`: an unpinned download of a
     deprecated server whose read-only guarantee is broken, with the credential on
     the process command line. Nothing documents or validates it.
  2. All ten `.agents/plugins/portfolio-agents/agents/*.md` link their contract as
     `file:///Users/<account>/myPortfolio/...`, which resolves on one machine.
  3. `.antigravityignore` ignores `.claude/`, which `.agents/` depends on, and only
     the exact name `.env`.
  4. `alembic upgrade` and `downgrade` are refused to read-only agents only. The
     main session and `backend-implementer` migrate whichever database `.env` names.
  5. Nothing checks written content or commits for credentials. The hooks block
     reading `.env`; CI audits dependencies and lints workflows.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frameworks (React, Vue, etc.) or component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - ADR-021: dependency pins stay hash-verified; no new unpinned executable in CI.
  - `docs/ECC.md`: no fourth vendored skill and no third-party hook.
- **Explicit Non-Goals**:
  - Codex, Gemini CLI or Amazon Q support beyond what exists (owner decision).
  - Any change to what the application code under `frontend/`, `quant/` or `server/`
    does. Phase 2 reformats the first two and changes no behaviour. The follow-up makes
    one exception: `GET /system/pipeline` names the kind of a broker error, not its text.
  - Python formatting (`ruff format`).
  - Giving Claude Code the database MCP server (`.mcp.json`).
  - Scanning git history for credentials; the CI job scans the tree.

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [x] **Frontend** (phase 2; phase 1 left `frontend/` untouched): `npm run lint` && `npm test`, plus `npm run format:check` and the Quant gates from pull request 2 on
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest` (tooling tests under `tests/tooling/`)
- [ ] **Database**: None (`server/models/` and `server/alembic/` untouched)
- [x] **Docs / Hashes**: `python3 scripts/check_agent_config.py` && `python3 scripts/check_docs.py`
- [x] **CI**: `actionlint` over `.github/workflows/`; `gitleaks dir` over a clean export of the tree

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: None on the shipped bundle. One more
  `PreToolUse` process per Write/Edit (a stdlib Python script, no subprocess).
- **API Cost / Rate Limits**: None.
- **Security / Authentication**: This is the subject. A guard that is too eager is
  switched off by the first person it annoys, so every new refusal has an "allowed"
  counterpart in the tests (searching for a fake key, the `--sql` migration form,
  test fixtures). The secret guard never echoes the value it matched.
- **Reformat (phase 2)**: the build rewrites two constants in `sw.js` by matching
  its text. A formatted `sw.js` no longer matched, nothing failed, and the worker
  would have shipped without a new cache name, leaving returning visitors on the
  previous deploy's caches. Pull request 1 makes the match independent of quotes
  and makes each miss fail the build.
- **Reminders (phase 4)**: a reminder that fires too often is ignored. Each one fires
  once for a state, the planning one once a session, and neither inside a subagent
  that only follows its brief.
- **Hooks that are live while being edited (phase 4)**: a broken guard would block the
  session that broke it. They are built and tested in a clone and copied in whole.
- **CI**: a false positive in the new job would redden pull requests. The baseline
  scan's 18 findings are all fixtures or catalog identifiers and are allowlisted by
  path in `.gitleaks.toml`; the job does not run on the deploy path.
