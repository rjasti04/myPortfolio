# Intent: PR Autopilot - an Event-Driven Pull Request Lifecycle Agent

**Date**: 2026-12-11
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-11-pr-autopilot.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  Every pull request in this repository is driven by hand once it is open. An
  agent session writes the change and opens the PR, then stops; when CI goes red,
  the owner has to notice, start a new session, paste the failure in, wait for a
  fix, and check the rerun against the right commit before merging. Nothing
  connects a CI result to the commit it judged, retries a registry timeout, or
  holds a failing security scan back from a well-meaning "fix". Branch protection
  cannot do the gatekeeping either: the repository is private on a plan without
  protection or rulesets (`GET /branches/main` reports `protected: false`, and the
  rules API returns 403), so GitHub enforces nothing at merge time.

## 2. Goal
A labelled pull request moves through implement → validate → open → monitor CI →
diagnose → fix → push → rerun → verify → merge without the owner asking at each
step. A deterministic orchestrator in GitHub Actions owns the lifecycle state,
persists it on the PR itself, and reacts to GitHub events. It is the only
component that may rerun CI, dispatch an agent or merge. Claude Code runs as two
credential-less agents: a Development Agent that implements a task, and a CI
Remediation Agent that fixes a diagnosed failure. Each returns a patch and a
report that privileged, code-free jobs check before anything is pushed. A human
is needed only at boundaries this repository defines explicitly: opting a PR in,
authorising the merge, approving changes to sensitive paths, and resolving
security findings, merge conflicts and exhausted budgets.

## 3. Scope
- **In scope**:
  - Orchestrator package `scripts/pr_autopilot/`: Python standard library only.
    It holds the state machine, the failure classifier, the PR ledger, the patch
    guard, the git publish step, GitHub App token minting, prompt building and the
    CLI.
  - Four workflows:
    - `pr-autopilot.yml`, the orchestrator;
    - `pr-autopilot-wake.yml`, a permission-less relay for review events;
    - `pr-autopilot-agent.yml`, the development and remediation agents and their
      privileged publish job;
    - `.github/pr-autopilot.json`, the configuration they read.
  - A `pr-autopilot` skill that holds both agents' contracts. It is mirrored to
    `.agents/skills/` and listed in `check_agent_config.py`.
  - Tests in `tests/tooling/` for:
    - the classifier, the state machine, the guard, the ledger and the
      workflows' structure;
    - an end-to-end loop over real git, in which a deliberately failing check is
      diagnosed, fixed, pushed, rerun green and merged.
  - Documentation: `docs/AUTOPILOT.md` (operation and recovery), ADR-036, and
    cross-references in OPERATIONS, SECURITY, TESTING, the docs index, the
    reference-docs table and `README.md`.
- **Explicit Non-Goals**:
  - No change to `ci.yml` or `deploy.yml`. The orchestrator reuses CI as the one
    definition of "the checks" and never re-implements a check.
  - No autonomous edits to workflows, agent guardrails, the autopilot itself,
    lockfiles, migrations or the secret-scan allowlist, and no suppression of a
    test, lint rule or security finding. These are human decisions.
  - No merge that skips the orchestrator's gates, no self-approval, no direct push
    to `main`, no force-push.
  - No automatic resolution of merge conflicts or review comments. Both block the
    merge and are reported for a human to resolve.
  - No external state store, no new runtime service and no change to the
    FastAPI/PostgreSQL application.
  - No live end-to-end run before merge. `workflow_run` triggers only fire for a
    workflow on the default branch, so the live drill is an operator step after
    merge; the automated proof is the end-to-end test.

## 4. Constraints
- **Standing decisions**:
  - ADR-001 (no framework): the orchestrator is a small standard-library package.
    It uses no agent framework, no bot platform and no new dependency.
  - ADR-016 (no third-party asset origin): untouched. The SPA, its CSP and its
    egress are not involved.
  - ADR-021 (hash-pinned locks): the agent job installs dependencies the way
    `ci.yml` does (`npm ci`, `pip install --require-hashes`). Claude Code is
    fetched as one pinned npm tarball whose sha512 is checked before it runs.
    No lockfile or requirements file can change autonomously.
  - ADR-014 (Alembic only): migrations are a forbidden path for remediation and a
    sensitive path for development, so a schema change never merges without a
    human approval.
  - `docs/ECC.md`: the new skill is project-authored. It is added to
    `PROJECT_SKILLS`, not vendored.
- **Other constraints**:
  - The repository is private, so Actions minutes are billed. Every job is gated
    on `PR_AUTOPILOT_MODE` and on the PR's label, so a disabled autopilot, and a
    PR without the label, cost no runner time.
  - Events raised with `GITHUB_TOKEN` start no workflows, so pushes, branch
    updates and merges must use a GitHub App token or a fine-grained PAT. That is
    the only way a fix reruns CI and a merge reaches `deploy.yml`.
  - No branch protection: the orchestrator's merge gate is the gate.
  - CI logs and PR text are untrusted input to the agents.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Deterministic Python orchestrator decides every transition. The LLM only writes patches and reports | An LLM agent that monitors and merges | Retry limits, SHA correlation and merge gates have to be exact and testable. A model choosing whether to merge is the control the request says agents must not hold |
| State is a ledger comment on the PR: a JSON block plus a human-readable audit table, authored by `github-actions[bot]` | An Actions cache or artifact, a state branch, an external database | Caches and artifacts expire. A state branch adds commits and a write path. A database is a new service. The comment survives job ends, carries the audit trail where the reviewer looks, and is trusted only from the bot author |
| Level-triggered reconciliation: every run re-reads GitHub and reconciles every managed PR, under one queued concurrency group | Edge-triggered handlers keyed on the event payload | Lost, duplicated and out-of-order events are harmless, and concurrency drops at most a redundant pending run. The payload is a hint, never a fact |
| Review events reach the orchestrator through a relay workflow with `permissions: {}` and `workflow_run` | Running the orchestrator on `pull_request_review` directly | `pull_request_review` runs the PR's own copy of the workflow. `workflow_run` always runs the default branch's |
| Agents run with a read-only token. A separate publish job, which runs no repository code, guards the patch and pushes with a short-lived App token | One job that runs the agent and pushes | The job that runs PR code and package installs never holds a credential that can write to the repository |
| Merge authorisation is an explicit `autopilot:merge` label from a write-access actor. Sensitive paths need a human approval on top; `required_approvals` is configurable | Merging on green alone | No branch protection exists, so the boundary has to be stated in config and enforced in code |
| Transient failures rerun via `rerun-failed-jobs` with exponential backoff. The retry count is GitHub's own `run_attempt` | A retry counter kept in the ledger | `run_attempt` is persisted by GitHub, so a crash between a retry and a ledger write cannot double-count |
| Security findings, an exhausted remediation budget, conflicts and forbidden-path fixes go to BLOCKED with a report | Letting the agent try | The request forbids suppressing security findings, and these need a human decision |
| Off by default (`PR_AUTOPILOT_MODE` unset → every job skipped) | On at merge | A merge here deploys to production. The owner turns it on after installing the App and the secrets |

## 6. Assumptions
Non-interactive run (Claude Code on the web), so the interview was skipped. The
following were inferred from the request and the repository:
- **Model credential.** Claude Code in Actions uses an `ANTHROPIC_API_KEY` secret
  in a `pr-autopilot` environment restricted to `main`. Bedrock would also work,
  but it is not wired; ADR-036 records this.
- **Write credential.** A GitHub App (`AUTOPILOT_APP_ID` variable,
  `AUTOPILOT_APP_PRIVATE_KEY` secret) is the recommended one. A fine-grained PAT
  (`AUTOPILOT_TOKEN`) is the documented fallback.
- **Merge method.** The repository allows all three methods, and its history is
  squash-merged (`(#380)` subjects), so the default is `squash`. It is
  configurable, and `auto` picks the first allowed method.
- **Approvals.** `required_approvals: 0`, because the owner authors most PRs and
  GitHub does not let an author approve their own PR. The `autopilot:merge` label
  is the human authorisation instead. Sensitive paths still need one approval;
  for owner-authored PRs that means merging those by hand, which the docs say.
- **"Required checks".** No branch protection exists, so the required checks are
  the six `ci.yml` job names listed in `.github/pr-autopilot.json`. Any other
  failing check on the head SHA also blocks the merge.
- **Remediation budget.** Three attempts per PR, counted from the latest
  application of the `autopilot` label. Re-applying the label is the documented
  reset.
- **Development tasks.** A task arrives either from an issue labelled `autopilot`
  by a write-access user, or from a manual `workflow_dispatch` of the agent
  workflow with a task text.
- **Live drill.** It is not run in this session. It needs this PR merged, the App
  installed and the secrets set; `docs/AUTOPILOT.md` gives the procedure.

## 7. Impacted Layer Matrix & Quality Gates
Tick the impacted layers; each one's gates run once, after the last edit:

- [ ] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test` (builds `dist/` and enforces the size budget)
- [x] **Backend API** (`server/`): not changed, but the new tests run under `PYTHONPATH=. pytest`, and `ruff check server tests` lints them
- [ ] **Database** (`server/models/`, `server/alembic/`): `PYTHONPATH=. alembic check` (from `server/`)
- [ ] **Hunter worker / extension** (`server/hunter_worker/`, `extension/hunter/`): backend gates above
- [x] **CI/CD** (`.github/workflows/`): always COMPLEX; the orchestrator owns it. actionlint plus shellcheck over the new workflows
- [x] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes** (`docs/`, `README.md`, `frontend/index.html`): `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: None. Nothing ships to visitors.
- **API Cost / Rate Limits**:
  - *Model spend.* Every agent run is capped by `--max-budget-usd` from config,
    and remediations by the attempt budget.
  - *Actions minutes.* Jobs are skipped unless the mode is on and the PR is
    labelled. The fallback sweep runs every six hours, not every few minutes.
  - *GitHub API.* About a dozen REST calls per managed PR per run, well inside the
    `GITHUB_TOKEN` limit.
- **Security / Authentication**:
  - *Credential exposure.* The agent job runs PR code and package installs while
    holding the model key. Mitigations: same-repository PRs only, label opt-in by
    a write-access actor, a spend-capped dedicated key, environment secrets
    restricted to `main`, and no repository write credential in that job.
  - *Privileged jobs.* They never check out or run PR code. The guard refuses
    forbidden paths, symlinks, submodules, binaries and suppression patterns, and
    the App token is minted down-scoped and without the `workflows` permission.
  - *Prompt injection.* Untrusted text (CI logs, issue bodies, review text) is
    fenced and labelled as data in the prompt, and reviews count only from
    write-access users.
  - *Merge safety.* The merge call carries `sha=<verified head>`, so it fails
    if the head moved after the gate was evaluated.
- **Data / Rollback**: No schema or data change. Rollback paths:
  - set `PR_AUTOPILOT_MODE=off` and every job skips;
  - delete the four files, and nothing else depends on them;
  - a bad autopilot merge is reverted like any other commit.
