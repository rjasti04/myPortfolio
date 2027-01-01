# PR Autopilot

PR Autopilot takes a pull request from "opened" to "merged" without a person in
the loop, except where this document says one is required. It watches CI,
classifies each failure, reruns the transient ones, has Claude Code fix the rest
on the same branch, waits for green on the exact commit it is about to merge,
and merges. It can also start one step earlier, from a labelled issue, and open
the pull request itself.

The decision record is [ADR-036](ADR.md#adr-036-pr-autopilot-a-deterministic-orchestrator-drives-pull-requests-from-task-to-merge-with-agents-that-only-write-patches).
The code is `scripts/pr_autopilot/`. The policy is `.github/pr-autopilot.json`.
The agents' contract is the `pr-autopilot` skill.

```text
issue + label ─▶ Development Agent ─▶ PR ─▶ CI ─┬─ green on head ─▶ merge gate ─▶ merge ─▶ MERGED
                                               ├─ transient ─▶ rerun (backoff) ─▶ CI
                                               ├─ deterministic ─▶ Remediation Agent ─▶ push fix ─▶ CI
                                               └─ security / not fixable / budget spent ─▶ BLOCKED (human)
```

## Contents

- [Architecture](#architecture)
- [State machine](#state-machine)
- [One-time setup](#one-time-setup)
- [Using it](#using-it)
- [Failure handling](#failure-handling)
- [The merge gate](#the-merge-gate)
- [Security model](#security-model)
- [Audit trail](#audit-trail)
- [Recovery](#recovery)
- [Policy reference](#policy-reference)
- [Cost](#cost)
- [Testing](#testing)

## Architecture

Three roles. Only the orchestrator holds state or credentials.

| Role | Implementation | Does | Never does |
| :--- | :--- | :--- | :--- |
| PR Lifecycle Orchestrator | `scripts/pr_autopilot/decide.py` (pure decisions) and `execute.py`, run by `pr-autopilot.yml` | reads facts, keeps the ledger, reruns CI, dispatches agents, updates branches, merges | calls a model, runs branch code |
| CI Remediation Agent | Claude Code in `pr-autopilot-agent.yml`, `mode=remediate` | edits the working tree to fix one failed CI run | commits, pushes, holds a write token |
| Development Agent | Claude Code in `pr-autopilot-agent.yml`, `mode=develop` | edits a checkout of `main` to implement one task | commits, pushes, holds a write token |

Three workflows:

| Workflow | Triggers | Jobs |
| :--- | :--- | :--- |
| `pr-autopilot.yml` | CI or Wake completing (`workflow_run`); `issues: labeled`; `push` to `main`; every six hours; `workflow_dispatch` | `Autopilot: Reconcile` (GITHUB_TOKEN); `Autopilot: Merge` (App token, only when a merge or branch update is due) |
| `pr-autopilot-wake.yml` | pull request into `main` labeled, unlabeled, synchronized, reopened, ready for review or closed; review submitted, edited or dismissed; review comments created, edited or deleted. Resolving a thread fires no workflow, so a resolution alone waits for the next event or the six-hourly sweep | `Autopilot: Wake`, an echo with no permissions. Its completion wakes the orchestrator through `workflow_run`, so main's code handles pull request and review events. It relays them because `pull_request_target`, which would start main's code directly, is blocked by GitHub in public repositories |
| `pr-autopilot-agent.yml` | `workflow_dispatch` from the orchestrator only | `Autopilot: Agent` (read-only token, runs Claude Code and the validation commands); `Autopilot: Publish` (App token, runs no branch code); `Autopilot: Wake Orchestrator` |

Each reconcile is **level-triggered**: it re-reads the pull request from GitHub
and decides from the facts, so an event only says *when* to look. A lost,
repeated or out-of-order event changes nothing, and a cancelled job loses
nothing. The six-hourly sweep catches whatever no event announced.

**CI is reused, not duplicated.** `ci.yml` is unchanged. The orchestrator reads
its runs and check runs, and the agent job runs the same commands locally from
the policy file's `validate` lists.

## State machine

States are stored in the ledger. `scripts/pr_autopilot/model.py` holds the
transition table; an illegal transition raises, and the tests walk every
scenario through it.

| State | Meaning |
| :--- | :--- |
| `TASK_RECEIVED` | A labelled issue is queued for the Development Agent |
| `IMPLEMENTING` | The Development Agent is running |
| `LOCAL_VALIDATION` | Its change is being validated locally, or published |
| `PR_CREATED` | The pull request exists and is managed (a task issue stops here) |
| `CI_RUNNING` | Waiting for CI on the current head |
| `CI_FAILED` | CI on the head concluded with a failure |
| `DIAGNOSING` | Failed jobs are being classified |
| `CI_RETRYING` | A transient failure's jobs are being rerun after backoff |
| `REMEDIATING` | The Remediation Agent is running for this head |
| `PUSHING_FIX` | Its fix is being published |
| `CI_PASSED` | CI is green on the head; the merge gate is being checked |
| `WAITING_FOR_REVIEW` | Green, but waiting for a human: an approval, the merge label, a draft |
| `MERGING` | The gate passed; the privileged job is merging |
| `MERGED` | Terminal |
| `BLOCKED` | Needs a human. The ledger says what and why |
| `FAILED` | Terminal for this opt-in: closed unmerged, or the task produced no pull request |

`CI_RUNNING`, `CI_FAILED`, `CI_PASSED`, `MERGED`, `FAILED` and `BLOCKED` can be
reached from any open state, because they report facts that can change at any
time: a human pushes, merges, closes. The orchestrator's own steps cannot skip
a gate. Diagnosis always comes before a rerun or a remediation, and `CI_PASSED`
always comes before `MERGING`.

## One-time setup

Nothing runs until all of this is done and `PR_AUTOPILOT_MODE` is set.

1. **Create a GitHub App** owned by the repository's owner. It needs no webhook.
   Grant these repository permissions and nothing else:
   - Contents: Read and write
   - Pull requests: Read and write
   - Metadata: Read

   Install it on this repository only. Do not grant *Workflows*: without it,
   GitHub refuses any push that touches `.github/workflows/`. The autopilot
   also refuses to request it.
2. **Create two environments** (Settings → Environments). Under *Deployment
   branches and tags*, allow `main` only on both. They are separate so that the
   job which runs a branch's code never shares an environment with the key
   that can push:
   - `pr-autopilot-agent`: secret `ANTHROPIC_API_KEY`, nothing else.
   - `pr-autopilot`: secret `AUTOPILOT_APP_PRIVATE_KEY` (the App's private key,
     PEM text) and variable `AUTOPILOT_APP_ID` (the App's numeric id).

   Fallback, if you do not create an App: secret `AUTOPILOT_TOKEN`, a
   fine-grained PAT for this repository with Contents and Pull requests write.
   A PAT acts as you, so the autopilot's pull requests are authored by you, and
   you cannot approve them yourself.
3. **Create the labels** `autopilot`, `autopilot:merge` and `autopilot:hold`.
4. **Set the repository variable** `PR_AUTOPILOT_MODE` (Settings → Variables →
   Actions). Use `observe` first: it writes the ledger with what it *would* do
   and takes no action. Switch to `on` when the plans look right.
5. **Add the App's bot login** (`<app-slug>[bot]`) to `trusted_bots` in
   `.github/pr-autopilot.json`. The Development Agent's pull requests are
   authored by the App, and the autopilot only remediates pull requests whose
   author has write access or is a trusted bot. Skip this with a PAT.
6. **Leave "Allow GitHub Actions to create and approve pull requests" off**
   (Settings → Actions → General). No bot's review counts toward the merge
   gate anyway, but the setting would let any branch's workflow approve.
7. **Optional, recommended:** if the plan allows rulesets, block direct pushes
   to `main`. Without one, the App key can push to `main` (see
   [Residual risks](#security-model)).

## Using it

| To | Do |
| :--- | :--- |
| Hand a pull request to the autopilot | Add `autopilot` (you need write access). Same-repository branches into `main` only |
| Let it merge when everything is green | Add `autopilot:merge` as well |
| Pause it | Add `autopilot:hold`. A due action turns into `BLOCKED: On hold` instead |
| Stop managing a pull request | Remove `autopilot` |
| Retry after `BLOCKED`, with a fresh budget | Remove and re-add `autopilot`, or push a commit |
| Retry a refused merge | Fix the cause, then re-add `autopilot:merge` |
| Have it implement a task | Open an issue describing the task and add `autopilot` (plus `autopilot:merge` to merge the result). Or run *PR Autopilot Agent* by hand with `mode=develop` and a `task` |
| Reconcile right now | Run *PR Autopilot* by hand (Actions → PR Autopilot → Run workflow), optionally with a PR number |
| Turn it off everywhere | Set `PR_AUTOPILOT_MODE` to `off` |

Only the **latest** application of a label counts, and only if it was applied by
a user with write access or a bot listed in `trusted_bots` and is still on the
item. A label applied by anyone else is ignored, and the ledger says so.
`autopilot:hold` is the exception: on the item, it pauses whoever applied it.

Two more trust rules decide whether an agent runs at all. The Remediation Agent
runs only on a pull request opened by a user with write access or a trusted bot
(a Dependabot pull request still merges through the gate once CI passes, but a
failure there is for a human). The Development Agent takes a task only from an
issue opened by such a user, or from a dispatch by one.

## Failure handling

Each failed job is classified by rule (`classify.py`) from its failed step and
its log, using the step categories in the policy file first. The category is
policy, and an agent cannot change it.

| Category | What the autopilot does |
| :--- | :--- |
| `infrastructure_transient` (runner lost, DNS, registry 5xx, rate limit) | Rerun the failed jobs after `base × factor^(attempt-1)` seconds (60, 120, 240; at most 300), up to `max_transient_retries` (3). Never edits code |
| `flaky_test` (timeouts, "database is locked") | One rerun. If it fails again it is treated as deterministic |
| `security_finding` (gitleaks, pip-audit, npm audit, CSP hashes) | `BLOCKED`. Never handed to an agent, never suppressed |
| A job whose policy says `"remediate": false` (actionlint, gitleaks, migrations) | `BLOCKED` |
| `application_code_defect`, `test_failure`, `lint_or_format`, `type_check`, `dependency_or_build`, `configuration_or_environment`, `unclassified` | Dispatch the Remediation Agent, once per commit, at most `max_remediation_attempts` (3) times per opt-in |

**A remediation attempt** prepares by re-checking the dispatch against GitHub
and the ledger. The agent then edits the tree. Next the guard checks the patch,
and main's `validate` commands for the failed jobs re-run on the agent's tree.
Only if all of them pass does the publish job push one fast-forward commit.
`agent_error` and `validation_failed` may be retried on the same commit within
the budget. `not_code_fixable`, `gave_up`, `no_change` and `guard_rejected` end
the attempts for that commit. When the budget is spent, the pull request is
`BLOCKED`, and the ledger lists every attempt's root cause.

**The guard** (`guard.py`) refuses any patch that:

- touches a forbidden path (workflows, the autopilot and its policy, agent
  configuration, lint and test configuration, lockfiles, migrations, deploy
  files);
- escapes the tree, or adds a symlink, a submodule or a binary;
- deletes a test file;
- adds a line that skips a test or suppresses a lint, type or security finding.

In development, the suppression rules flag the change instead. A flag then
requires a human approval before merge.

## The merge gate

The orchestrator merges only when every one of these holds **for the current
head commit**:

1. The latest CI run *for that SHA* succeeded. An older green run is never
   evidence.
2. Every check in `required_checks` reported success, and no other check failed
   or is still running. The autopilot's own `Autopilot:` jobs are ignored.
3. The pull request is open, not a draft, targets `main`, comes from this
   repository, and has no conflict.
4. It is not behind `main`. If it is, the branch is updated (at most five times
   per opt-in) and CI runs again.
5. No trusted reviewer's standing review requests changes, and no review thread
   is unresolved.
6. Enough approvals **of the head commit** (`require_approval_on_head`) from
   users with write access other than the author, never from a bot:
   `required_approvals` (0), or 1 if any file matches `approval_required_paths`
   or the Development Agent's guard flagged the change. An approval of an
   earlier commit does not carry over to the autopilot's fix on top of it.
   `approval_required_paths` covers the gates themselves: `.github/`, this
   package, `scripts/check_*.py`, lint, test and secret-scan configuration,
   `conftest.py`, manifests, lockfiles and requirements, files tools load by
   convention (`.npmrc`, `sitecustomize.py`, `.coveragerc`, `.gitattributes`),
   files that hide code from a search (`.ignore`, `.rgignore`, at any depth),
   and agent instructions (`CLAUDE.md`, `AGENTS.md` at any depth,
   `.mcp.json`) and the review policy (`REVIEW.md`). Both agents are forbidden all of these, except that the
   Development Agent may add a `conftest.py`, which then needs an approval.
   It also covers every security-sensitive path in
   `.claude/hooks/_risk_paths.py`, the SPA modules that sanitise, escape or
   check outside text included, and every page that declares a CSP. An agent
   may change these but not merge them unapproved; `test_pr_autopilot_guard.py`
   fails if the review policy, `.ignore` or either list drifts out of it.
7. `autopilot:merge` is applied by a trusted user and is on the pull request,
   and `autopilot:hold` is not.

The privileged job then decides again from fresh facts. It merges with
`PUT /pulls/{n}/merge` carrying that SHA and the configured method (squash), so
GitHub itself refuses the merge if the head moved in between.

The autopilot **never** approves a pull request, dismisses a review, resolves a
thread, resolves a conflict, disables a check or branch protection, pushes to
`main`, force-pushes, or merges with a failing check.

## Security model

| Boundary | Control |
| :--- | :--- |
| Untrusted triggers | `workflow_run` and `issues` run main's workflow file. Pull request and review events run the branch's copy of the Wake relay, which has no token permission, secret or checkout, and only tell main's code when to look. The orchestrator checks out only `scripts/pr_autopilot` and the policy file from `main`. Forks are refused in the job condition and again in the decisions |
| Who may steer it | Labels count only from write-access users (checked through the collaborator API) or `trusted_bots`, and only while still on the item. Review verdicts count only from write-access people, never the author and never a bot |
| Whose text and code an agent touches | Remediation only for pull requests whose author has write access or is a trusted bot; development only from issues opened, or dispatches run, by such a user. Checked when deciding and again in the agent and publish jobs |
| Branch code | Runs only in the agent job, whose token is read-only and whose checkouts keep no credentials. `GITHUB_TOKEN` reaches only the *Prepare* step. The job saves no cache, and the release build in `deploy.yml` restores none |
| The Anthropic key | Only in the *Run the Agent* step, in the `pr-autopilot-agent` environment, which holds nothing else. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips it from the agent's tool subprocesses |
| Write credentials | Only in `Autopilot: Merge` and `Autopilot: Publish`, in the `pr-autopilot` environment restricted to `main`, which no job running branch code uses. Minted per job with `contents` (and `pull_requests`) write only. `workflows`, `actions`, `administration` and `secrets` are refused in code |
| The patch | Guarded twice. The publish job's run is authoritative because it runs nothing the agent produced, and it guards **git's own record of the staged change** (`git diff --cached --raw -z`, after `git apply --index`), not the patch text, so a patch git reads differently cannot smuggle a path past it. It verifies the branch tip equals the commit the agent started from, and pushes without force |
| Prompt injection | CI logs, issue text and titles are fenced as `<untrusted-data>`. A successful injection is code execution in the agent job: the agent may edit files and run the test commands. What leaves the job is a patch, which the guard, the validation step and CI each judge, and a report, which publish re-sanitises |
| Agent text | Report fields are sanitised in the agent job and **again in the publish job**, because branch code can write the report artifact directly: no HTML comments, no `Autopilot-*` trailers, no @mentions, no issue-closing keywords. The pull request's task block is the last one in its body, written by publish |
| Dispatch | The agent refuses any dispatch the ledger does not record. A rerun of the agent workflow cannot bypass the budget. Only runs of the default branch's copy of the agent workflow are read back |

**Residual risks.** Code that runs as the runner user can still read the
Anthropic key from the agent process. Anyone who can push a branch that a
maintainer labels can therefore reach it, and this is why forks are refused
and only trusted authors' pull requests are remediated. The spend per run is
capped by `--max-budget-usd`.

The agent job runs on `main`, so its runtime token can write caches in main's
scope. With no `cache:` steps it saves none on its own, but code it runs could
use the runner's cache token directly. Every branch's CI may restore main's
caches, so such code could skew another pull request's CI. It cannot reach a
release: `deploy.yml` builds without restoring any cache. Only branch code from
a write-access author (who could push to `main` anyway, see below) or a
dependency it pulls in runs there.

The App key can write to `main`. Branch protection would stop that, but the
plan has none, so the key's blast radius is "a push to `main`, and so a
deploy". It lives only in the `pr-autopilot` environment, used by two jobs that
run nothing from a branch.

The ledger is bookkeeping, not a gate. A write-access user could forge one
through a branch workflow, but every merge condition is re-read from GitHub.

`main` has no branch protection (the plan has no rulesets), so the merge gate
above is the only gate on an automatic merge, and a human applies its label.

## Audit trail

| Where | What |
| :--- | :--- |
| Ledger comment (one per pull request or task issue, by `github-actions[bot]`) | State, reason, what a human must do, task id, branch, head, attempts, latest CI, merge status. Under *Audit trail*: every commit SHA with its CI runs and attempts, every diagnosis with category and evidence, every remediation with agent run, outcome, fix SHA, root cause and files, every transient rerun with its backoff, and every transition with time and note. A JSON copy sits in a hidden block |
| Summary comment | One short comment when a pull request is merged, blocked or failed, or when a task opens its pull request |
| Fix commits | Trailers `Autopilot-Task`, `Autopilot-Attempt`, `Autopilot-Fixes-Run`, `Autopilot-Fixes-Sha`, `Autopilot-Agent-Run` |
| Agent run artifacts | `autopilot-agent`: the context, the patch and the report. `autopilot-report`: the final report, including validation results and what was published |
| Job summaries | Each reconcile lists every pull request it looked at and the state it left it in |

## Recovery

Every state can be recovered by fixing the cause and letting a reconcile run.
None of the steps below edit the ledger by hand.

| Symptom (ledger reason) | Cause | Fix |
| :--- | :--- | :--- |
| `Security finding: …` | gitleaks, an audit or a CSP-hash failure | Fix it by hand and push |
| `Remediation limit reached (3/3) …` | Three attempts did not fix CI | Fix by hand and push, or re-apply `autopilot` for a fresh budget |
| `Remediation attempt N could not fix … (not_code_fixable)` | The agent judged the failure out of scope | Read the root cause in the ledger, fix by hand |
| `Transient failure persisted after 3 rerun(s)` | A registry or GitHub outage | Check githubstatus.com, then rerun CI by hand |
| `The remediation agent never started after N dispatches` | Agent workflow disabled, or environment secrets missing | Check *PR Autopilot Agent* runs and the `pr-autopilot-agent` and `pr-autopilot` environments, then re-apply `autopilot` |
| `… the autopilot only remediates pull requests opened by a user with write access …` | A bot or outside author opened the pull request | Fix CI by hand; or, for the App's own pull requests, add its bot login to `trusted_bots` |
| `CI never started for … after 20 minutes` | The head was pushed with `GITHUB_TOKEN`, or CI is disabled | Push again with a normal credential, or check the CI workflow |
| `… but no write credential is configured` | App secrets missing | Complete [setup](#one-time-setup), then re-apply `autopilot:merge` |
| `GitHub refused the merge (405/422): …` | Mergeability or a setting GitHub enforces | Resolve what it reports, then re-apply `autopilot:merge` |
| `Merge conflict with main` | A conflict. GitHub starts no `pull_request` workflow while there is one, so this can take until the next sweep to appear, and a pull request closed in that state keeps its last ledger entry | Resolve and push. The autopilot never resolves conflicts |
| `The autopilot label was not applied by a user with write access` | Labelled by a non-collaborator | A maintainer re-applies the label |
| `On hold (autopilot:hold) …` | Paused | Remove `autopilot:hold` |
| Nothing happens at all | Mode is `off`, or the event was filtered | Check `PR_AUTOPILOT_MODE`, then run *PR Autopilot* by hand with the PR number |

**Emergency stop:** set `PR_AUTOPILOT_MODE=off`. Every job's condition reads it,
so the next run does nothing. Runs already in progress finish their current
step. Disable the three workflows to stop those too.

**A damaged ledger:** delete the ledger comment. The next reconcile rebuilds the
state from GitHub's facts. Attempt counts restart, so the budget resets.

## Policy reference

`.github/pr-autopilot.json`, merged over the defaults in
`scripts/pr_autopilot/config.py` and validated on load:

| Key | Meaning |
| :--- | :--- |
| `required_checks` | Check names that must succeed on the head. Today the seven CI job names |
| `checks.<job>.validate` | Commands that prove a fix to that job locally. They run in the agent job, from main's copy of this file |
| `checks.<job>.remediate` | `false` means that a failure of this job blocks and is never handed to an agent |
| `step_categories` | Exact CI step name → category, so classification does not depend on log wording |
| `app_paths` | Path prefixes that make a traceback an `application_code_defect` |
| `max_remediation_attempts`, `max_transient_retries`, `max_dispatch_retries` | Budgets per opt-in |
| `backoff` | `base_seconds`, `factor`, `max_seconds`, `max_inline_wait_seconds` (`max_seconds` may not exceed it) |
| `ci_start_timeout_minutes`, `dispatch_timeout_minutes` | When missing CI, or a missing agent run, counts as lost |
| `merge.*` | `enabled`, `method`, `required_approvals`, `require_merge_label`, `require_approval_on_head`, `block_on_unresolved_threads`, `require_up_to_date`, `max_branch_updates`, `approval_required_paths` |
| `guard.*` | `max_patch_bytes`, `max_files`, `forbidden_paths.remediate`, `forbidden_paths.develop` |
| `agent.*` | `allowed_tools`, `disallowed_tools` (unrestricted `Bash` and `git push` are rejected), `max_budget_usd` per mode, `model`, `timeout_minutes`, `validation_timeout_minutes`, `develop_validation`, `commit_author` |

The labels are constants in `config.py`, not policy. The workflows' conditions
name them too.

## Cost

- **Off:** nothing.
- **Observe or on, pull request not labelled:** a CI completion starts a
  reconcile that reads one endpoint and exits, about 15 seconds of runner time.
- **Labelled:** one reconcile of roughly 30 seconds per CI completion, label
  change, push or review, plus the six-hourly sweep. A transient rerun waits
  inside the reconcile for its backoff (up to five minutes).
- **Each agent run:** a full dependency install as in CI, the agent itself
  (capped by `max_budget_usd`: $5 per remediation, $15 per task) and the
  validation commands. That is typically 10 to 30 runner minutes. The repository
  is public, so its minutes on standard runners are free.

## Testing

`PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_*.py` covers:

- the state machine and every decision rule (`_decide`);
- classification (`_classify`), the ledger (`_ledger`), the guard (`_guard`)
  and the App token (`_apptoken`);
- the workflows' security properties (`_workflows`);
- the whole lifecycle (`_lifecycle`). A deliberately failing `unittest` check
  is diagnosed, a scripted agent fixes it, the fix is pushed to a real git
  remote and hits a transient CI failure that is rerun with backoff, and the
  pull request is merged at exactly the fixed commit. The develop path, from
  issue to pull request, is tested the same way.

**Live drill**, after the workflows are on `main` and setup is done:

1. Set the mode to `observe`.
2. Open a branch that breaks one assertion in a backend test, open a pull
   request, and add `autopilot`.
3. The ledger should plan a remediation. Switch to `on` and add
   `autopilot:merge`.
4. Watch the agent push a fix, CI pass, and the merge.
