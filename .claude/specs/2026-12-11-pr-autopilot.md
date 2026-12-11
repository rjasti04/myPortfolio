# Technical Specification: PR Autopilot

**Date**: 2026-12-11
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-11-pr-autopilot.md`
**Target Audience**: Owner, Work Sample

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check. Test files are under
`tests/tooling/`; `T:` names the test.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The lifecycle has exactly the 16 requested states. Each state has a closed set of successors. `decide()` never returns a transition outside it | T: `test_pr_autopilot_decide.py::test_states_are_the_requested_set`, `::test_every_scenario_transition_is_allowed` |
| R2 | Only CI runs and check runs whose `head_sha` is the PR's current head count. A green run on an older SHA never makes a newer head mergeable | T: `::test_old_green_run_is_not_proof_for_new_head` |
| R3 | Each failed job is classified into one of the nine categories (or `unclassified`) from its failed step and log, with the matching evidence line recorded | T: `test_pr_autopilot_classify.py` (one case per category plus the precedence cases) |
| R4 | A transient failure reruns the failed jobs after `base*2^(run_attempt-1)` seconds (capped), with no code change, up to `max_transient_retries`. Past that it is BLOCKED. A possibly-flaky test gets one rerun, and if it fails again it is treated as deterministic | T: `::test_transient_failure_reruns_with_backoff`, `::test_transient_budget_exhausted_blocks`, `::test_flaky_gets_one_rerun_then_remediation` |
| R5 | A deterministic, code-fixable failure dispatches one remediation per head SHA. A repeated or duplicated event for the same SHA dispatches nothing new | T: `::test_deterministic_failure_dispatches_remediation_once`, `::test_duplicate_event_is_idempotent` |
| R6 | Remediation attempts are capped by `max_remediation_attempts` (default 3). At the cap the PR is BLOCKED and the ledger lists every attempt's root cause and outcome. Re-applying the `autopilot` label resets the budget | T: `::test_remediation_limit_blocks_with_report`, `::test_relabel_resets_budget` |
| R7 | A security finding (secret scan, dependency audit) is never sent to the remediation agent. The PR is BLOCKED for a human | T: `::test_security_finding_blocks_without_remediation` |
| R8 | The orchestrator merges only when all of these hold: the head's CI is green; every configured required check succeeded on the head; no other check failed; the PR is open, not a draft, mergeable and up to date with `main`; no trusted reviewer's latest review requests changes; no review thread is unresolved; the approval count and the merge label are satisfied, with sensitive paths needing one approval. The merge call carries `sha=<head>` and the configured method. No code path approves a review | T: `::test_merge_gate_*` (one per condition), `::test_merges_with_head_sha_and_method`, `test_pr_autopilot_lifecycle.py::test_never_approves_or_pushes_main` |
| R9 | A PR waiting for approval or for the merge label resumes and merges on the next reconcile after the approval or label arrives | T: `::test_approval_arrival_resumes_merge` |
| R10 | State persists in one ledger comment and round-trips exactly: <ul><li>only a comment by `github-actions[bot]` carrying the marker is trusted, and a forged one is ignored;</li><li>`--` cannot close the JSON block;</li><li>the rendered comment stays under GitHub's 65,536-character limit</li></ul> | T: `test_pr_autopilot_ledger.py` |
| R11 | The guard refuses: <ul><li>forbidden paths, symlinks, submodules, binary patches and oversize patches;</li><li>in remediation, added lines that skip or disable tests or suppress lint and security findings, unless an equal number is removed;</li></ul> In development, suppression lines are flagged and the PR then needs an approval | T: `test_pr_autopilot_guard.py` |
| R12 | Publish applies a patch only when the remote branch tip equals the SHA the fix was made for. It pushes fast-forward only, never with force, and the commit carries the `Autopilot-*` trailers | T: `test_pr_autopilot_lifecycle.py::test_publish_refuses_when_branch_moved`, `::test_publish_commit_has_trailers_agent_text_cannot_forge`, and the trailer assertions on the pushed commit in `::test_failing_check_is_diagnosed_fixed_pushed_rerun_and_merged` |
| R13 | End to end, over a real git remote: a deliberately failing check is diagnosed and fixed; the fix is pushed and the check reruns green on the new SHA; the PR is merged. The ledger then records the task id, PR, branch, every SHA, the CI run ids, the classification, the root cause, the files changed, the attempt count, the final CI status and the merge status | T: `test_pr_autopilot_lifecycle.py::test_failing_check_is_diagnosed_fixed_pushed_rerun_and_merged` |
| R14 | Workflows meet these structural rules: <ul><li>least-privilege `permissions` on every job, with `permissions: {}` at the top;</li><li>no privileged job checks out PR code;</li><li>the agent job has no write scope;</li><li>every `uses:` is pinned to a 40-hex SHA;</li><li>every job is gated on `vars.PR_AUTOPILOT_MODE`;</li><li>the wake relay has `permissions: {}`;</li><li>secrets appear only in the jobs that use them;</li><li>fork PRs are excluded;</li><li>the triggers name the real `CI` workflow</li></ul> | T: `test_pr_autopilot_workflows.py` |
| R15 | The App JWT is RS256 and verifies against the public key. The installation-token request is scoped to this repository and never asks for `workflows` | T: `test_pr_autopilot_apptoken.py` |
| R16 | Observe mode writes the ledger and nothing else (no rerun, dispatch, update or merge). Each would-be action is recorded in the ledger | T: `test_pr_autopilot_lifecycle.py::test_observe_mode_only_writes_ledger` |
| R17 | Development path: <ul><li>an issue labelled `autopilot` by a write-access user dispatches the development agent exactly once, and a labeller without write access is refused;</li><li>the issue ledger moves through TASK_RECEIVED → IMPLEMENTING → LOCAL_VALIDATION → PR_CREATED, or FAILED;</li><li>the PR body has the sections Implementation summary, Files and components modified, Tests executed, Known limitations, Potential risks and Expected behavior</li></ul> | T: `::test_issue_intake_dispatches_once`, `::test_issue_intake_refuses_untrusted_labeller`, `::test_task_states_follow_the_agent_run`, `test_pr_autopilot_lifecycle.py::test_pr_body_has_required_sections` |
| R18 | These outcomes hold: <ul><li>a merge conflict → BLOCKED;</li><li>closed unmerged → FAILED (terminal);</li><li>merged elsewhere → MERGED;</li><li>base retargeted away from `main` → BLOCKED;</li><li>the hold label suppresses every action;</li><li>a head that moved between gate and merge is not merged</li></ul> | T: `::test_conflict_blocks`, `::test_closed_pr_is_terminal`, `::test_retargeted_base_blocks`, `::test_hold_label_suppresses_actions`, `test_pr_autopilot_lifecycle.py::test_head_moved_during_merge_is_not_merged` |
| R19 | The `pr-autopilot` skill exists in `.claude/skills/` and byte-identically in `.agents/skills/`, and is listed in `PROJECT_SKILLS`. The agent-config validator passes | `python3 scripts/check_agent_config.py` |
| R20 | The docs are in place: <ul><li>`docs/AUTOPILOT.md` covers architecture, the state machine, events, security, setup, operation, recovery and the live drill;</li><li>ADR-036 is recorded;</li><li>OPERATIONS, SECURITY, TESTING, the docs index, the reference-docs table (and its mirror) and `README.md` point to it</li></ul> The docs gate passes | `python3 scripts/check_docs.py` and the `grep` checks in §6 |
| R21 | All gates are green: <ul><li>ruff over `server`, `tests` and `scripts/pr_autopilot`;</li><li>the full pytest suite;</li><li>actionlint and shellcheck over every workflow;</li><li>CSP hashes unchanged</li></ul> | §6 layer gates |
| R22 | The security review's findings are closed: <ul><li>the publish job guards git's own record of the staged change (`git diff --cached --raw -z` after `git apply --index`), and the text guard refuses traditional headers, text before the first `diff --git`, and hides nothing behind non-newline line separators;</li><li>the agent job saves no cache and `deploy.yml`'s release build restores none;</li><li>the Anthropic key lives in a `pr-autopilot-agent` environment, the App key in `pr-autopilot`, and no job holds both;</li><li>remediation runs only for pull requests by write-access or trusted-bot authors, development only for such issue authors or dispatchers;</li><li>publish re-sanitises every report field, neutralises issue-closing keywords, and the task block read back is the last one;</li><li>approvals must be of the head commit by default and never come from a bot;</li><li>labels count only while on the item, and `autopilot:hold` on the item holds;</li><li>more than one page of review threads counts as unresolved;</li><li>only the default branch's agent runs are read back;</li><li>`approval_required_paths` and both forbidden lists cover the gates themselves (`.github/`, the package, `scripts/check_*.py`, lint, test and secret-scan config at any depth, manifests, lockfiles, requirements, `conftest.py`, and files tools or agents load by convention: `.npmrc`, `sitecustomize.py`, `usercustomize.py`, `.coveragerc`, `.gitattributes`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`)</li><li>workflow runs are matched by exact path, and closing keywords are neutralised in URL form too</li></ul> | Unit and lifecycle tests named in §6 |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [ ] Backend API (`server/routers/`, `server/services/`, `server/auth/`)
  - [ ] Database Schema (`server/models/`, `server/alembic/versions/`)
  - [ ] Hunter worker (`server/hunter_worker/`) or extension (`extension/hunter/`)
  - [x] CI/CD & Deploy: three new workflows and a config file. `ci.yml` is unchanged; `deploy.yml` changes in one place: its release build no longer restores the npm cache (R22)
  - [x] Docs & README (`docs/`, `README.md`)
  - [x] Agent config (`.claude/skills/pr-autopilot/`, `.agents/skills/pr-autopilot/`, `scripts/check_agent_config.py`, `AGENTS.md` one line)
- **Components**:
  - **`scripts/pr_autopilot/` (stdlib-only, Python 3.11)**
    - `model.py`: the `State` enum, the `TRANSITIONS` table, the snapshot
      dataclasses, the `Ledger` dataclass and its comment codec.
    - `config.py`: loads `.github/pr-autopilot.json` over defaults and validates
      it.
    - `classify.py`: categories, step and log signals, `classify_job()`.
    - `decide.py`: two pure functions.
      - `decide_pr(snapshot, ledger, cfg, now) -> Decision`
      - `decide_task(task_snapshot, ledger, cfg, now) -> Decision`
    - `github.py`: a REST and GraphQL client over `urllib`. It pages with
      numbered pages, reads logs and artifacts, builds snapshots and stores the
      ledger.
    - `execute.py`: applies a `Decision` under the mode (off, observe, on) and
      the available credentials.
    - `guard.py`: parses and checks the patch.
    - `gitops.py`: creates the patch and runs local validation, then applies,
      commits and pushes. Credentials reach git through `GIT_CONFIG_*`
      environment variables, never argv.
    - `apptoken.py`: the App JWT (signed with `openssl`), the down-scoped
      installation token and the PAT fallback.
    - `prompts.py`: builds the agent prompts.
    - `cli.py` / `__main__.py`: the subcommands `reconcile`, `agent-prepare`,
      `agent-run`, `agent-finish` and `publish`.
  - **`.github/pr-autopilot.json`**: required checks, a policy per check
    (category override, `remediate` flag, local validation commands), budgets,
    backoff, merge policy, forbidden and sensitive paths, and agent settings
    (allowed tools, spend caps).
  - **`.github/workflows/pr-autopilot.yml`** (orchestrator)
    - *Triggers*:
      - `workflow_run` (CI, PR Autopilot Wake);
      - `pull_request_target` (labelled, unlabelled, synchronize, reopened,
        ready_for_review, closed);
      - `issues` (labelled);
      - `push` to main;
      - a six-hourly `schedule`;
      - `workflow_dispatch`.
    - *Concurrency*: one global group, queued.
    - *Jobs*:
      - `reconcile`, with `GITHUB_TOKEN` scoped to `actions: write`,
        `issues: write`, `pull-requests: write`, `checks: read` and
        `contents: read`;
      - `privileged` (environment `pr-autopilot`, App token), which re-decides
        with fresh data and runs only branch updates and merges. The agent
        job uses a separate `pr-autopilot-agent` environment holding only
        `ANTHROPIC_API_KEY` (R22).
  - **`.github/workflows/pr-autopilot-wake.yml`**: a relay on
    `pull_request_review` and `pull_request_review_comment` (Actions has no
    trigger for a thread being resolved), with `permissions: {}` and one echo step.
  - **`.github/workflows/pr-autopilot-agent.yml`**: started by
    `workflow_dispatch`. Its `run-name` encodes mode, PR, issue, attempt and SHA
    so the orchestrator can correlate runs.
    - `agent`: read-only token and the model key. Validates the target, installs
      dependencies like CI, runs the pinned Claude Code headless with
      `--permission-mode dontAsk`, then runs the deterministic validation,
      builds the patch and report, and uploads them.
    - `publish`: App token. Runs no repository code: it guards, applies,
      commits and pushes; in development mode it also opens the PR and labels
      it.
    - `wake`: dispatches the orchestrator.
  - **`.claude/skills/pr-autopilot/SKILL.md`**: the Development Agent and CI
    Remediation Agent contracts, the report schema, the hard rules and the
    operator runbook pointers.

---

## 2. API Contract & Schemas
No HTTP API change. The contracts the new code fixes:

- **Ledger comment**: `<!-- pr-autopilot:ledger v1 -->`, a human-readable
  status and audit table, then
  `<!-- pr-autopilot:state {json} -->`. In the JSON, `--` is written
  `--`. Keys:
  - `version`, `kind` (`pr` or `task`), `number`, `task_id`, `branch`;
  - `state`, `reason`, `human`, `epoch`, `created_at`, `updated_at`;
  - `shas[]`, `diagnoses[]`, `remediations[]`, `retries[]`,
    `branch_updates[]`, `merge`, `planned[]`, `history[]` (the last 60);
  - `summaries_posted[]`.
- **Agent run name**:
  `autopilot <mode> pr-<n|> issue-<n|> attempt-<k> sha-<sha|>`.
- **Agent report** (`report.json`, written by the agent, then completed by
  `agent-finish`):
  - `outcome` ∈ {`fixed`, `implemented`, `not_code_fixable`, `gave_up`,
    `no_change`, `validation_failed`, `guard_rejected`, `superseded`,
    `agent_error`};
  - `classification`, `root_cause`, `summary`, `title`, `commit_subject`;
  - `changes[]` (`path`, `why`), `tests_added[]`, `validation[]` (`command`,
    `exit_code`, `passed`);
  - `known_limitations[]`, `risks[]`, `expected_behavior`;
  - `files[]`, `guard` (`violations`, `flags`), and `published`
    (`sha`, `branch`, `pr`).
- **Commit trailers**: `Autopilot-Task`, `Autopilot-Attempt`,
  `Autopilot-Fixes-Run`, `Autopilot-Fixes-Sha`, `Autopilot-Agent-Run`.
- **GitHub credentials**:

  | Credential | Used by | Scopes |
  | :--- | :--- | :--- |
  | `GITHUB_TOKEN` | Ledger comments, reruns, dispatch | Per job, as listed in §1 |
  | App installation token | Branch updates, merges, publish | `contents: write`, `pull_requests: write` and, for development only, `issues: write`. One repository, never `workflows` |
  | `ANTHROPIC_API_KEY` | The `agent` job only | — |

  The App token is minted per job.
- **Guard tier**: not an endpoint; no FastAPI route is added.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
None.

---

## 5. Security & Rate Limiting Review
- [ ] Rate limits configured on endpoints - N/A (no endpoint).
- [x] No secrets logged or returned in payload. Tokens are masked with
      `::add-mask::`, reach git through environment variables, and the key file
      is written 0600 and removed afterwards. The transcript is not uploaded.
- [ ] Inline script modifications - N/A.
- [x] `security-reviewer` is scheduled (secrets, token scopes, privileged
      workflows, untrusted input to agents).

---

## 6. Verification Map
Every R-ID maps to the test or gate that proves it. The `verifier` checks against this table.

| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1 | `tests/tooling/test_pr_autopilot_decide.py::test_states_are_the_requested_set`, `::test_every_scenario_transition_is_allowed` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_decide.py -q` |
| R2 | `test_pr_autopilot_decide.py::test_old_green_run_is_not_proof_for_new_head` | same file |
| R3 | `tests/tooling/test_pr_autopilot_classify.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_classify.py -q` |
| R4 | `test_pr_autopilot_decide.py::test_transient_*`, `::test_flaky_gets_one_rerun_then_remediation` | decide file |
| R5 | `test_pr_autopilot_decide.py::test_deterministic_failure_dispatches_remediation_once`, `::test_duplicate_event_is_idempotent` | decide file |
| R6 | `test_pr_autopilot_decide.py::test_remediation_limit_blocks_with_report`, `::test_relabel_resets_budget` | decide file |
| R7 | `test_pr_autopilot_decide.py::test_security_finding_blocks_without_remediation` | decide file |
| R8 | `test_pr_autopilot_decide.py::test_merge_gate_*`, `::test_merges_with_head_sha_and_method`; `test_pr_autopilot_lifecycle.py::test_never_approves_or_pushes_main` | decide and lifecycle files |
| R9 | `test_pr_autopilot_decide.py::test_approval_arrival_resumes_merge` | decide file |
| R10 | `tests/tooling/test_pr_autopilot_ledger.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_ledger.py -q` |
| R11 | `tests/tooling/test_pr_autopilot_guard.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_guard.py -q` |
| R12 | `test_pr_autopilot_lifecycle.py::test_publish_refuses_when_branch_moved`, `::test_publish_commit_has_trailers_agent_text_cannot_forge`, and the trailer assertions on the pushed commit in `::test_failing_check_is_diagnosed_fixed_pushed_rerun_and_merged` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_lifecycle.py -q` |
| R13 | `test_pr_autopilot_lifecycle.py::test_failing_check_is_diagnosed_fixed_pushed_rerun_and_merged` | lifecycle file |
| R14 | `tests/tooling/test_pr_autopilot_workflows.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_workflows.py -q` |
| R15 | `tests/tooling/test_pr_autopilot_apptoken.py` | `PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_apptoken.py -q` |
| R16 | `test_pr_autopilot_lifecycle.py::test_observe_mode_only_writes_ledger` | lifecycle file |
| R17 | `test_pr_autopilot_decide.py::test_issue_intake_*`, `::test_task_states_follow_the_agent_run`; `test_pr_autopilot_lifecycle.py::test_pr_body_has_required_sections` | decide and lifecycle files |
| R18 | `test_pr_autopilot_decide.py::test_conflict_blocks`, `::test_closed_pr_is_terminal`, `::test_retargeted_base_blocks`, `::test_hold_label_suppresses_actions`; `test_pr_autopilot_lifecycle.py::test_head_moved_during_merge_is_not_merged` | decide and lifecycle files |
| R19 | Agent-config validator | `python3 scripts/check_agent_config.py` |
| R20 | Docs gate, plus `grep -n 'ADR-036' docs/ADR.md`, and `grep -ln 'AUTOPILOT.md'` across `docs/OPERATIONS.md`, `docs/SECURITY.md`, `docs/TESTING.md`, `docs/README.md`, `README.md` and `.claude/rules/reference-docs.md` | `python3 scripts/check_docs.py` |
| R21 | Layer gates below | below |
| R22 | `test_pr_autopilot_guard.py::test_a_patch_with_only_traditional_headers_is_refused`, `::test_a_traditional_header_after_a_git_hunk_is_refused`, `::test_hunks_are_read_for_their_counted_lines`, `::test_a_line_separator_does_not_hide_a_suppression`, `::test_a_quoted_rename_target_is_unquoted_before_matching`, `::test_the_authoritative_check_reads_gits_staged_view`, `::test_the_staged_view_reports_modes_and_binaries`, `::test_files_tools_load_by_convention_are_gated`; `test_pr_autopilot_workflows.py::test_secrets_only_reach_environment_jobs`, `::test_branch_code_cannot_seed_a_cache_a_release_restores`; `test_pr_autopilot_decide.py::test_an_untrusted_authors_pull_request_is_never_remediated`, `::test_a_task_from_an_untrusted_author_is_not_started`, `::test_a_label_the_item_no_longer_carries_does_not_count`, `::test_a_hold_label_on_the_item_holds_whoever_applied_it`, `::test_an_approval_of_an_older_commit_does_not_count_by_default`; `test_pr_autopilot_lifecycle.py::test_publish_resanitises_a_report_the_agent_job_wrote_directly`, `::test_an_outsiders_issue_is_not_taken_even_when_dispatched_by_hand`, `::test_agent_runs_of_a_branch_copy_of_the_workflow_are_ignored`, `::test_no_bot_review_counts_as_an_approval` | tooling suite |

Layer gates (run once, after the last edit):

```bash
ruff check server tests scripts/pr_autopilot
PYTHONPATH=. pytest
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
actionlint -color   # with shellcheck on PATH, as ci.yml's workflow-lint job runs it
```

---

## 7. Delivery Plan
Ordered steps. Parallel steps need disjoint files and an interface this spec already fixes.

| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `scripts/pr_autopilot/*.py`, `.github/pr-autopilot.json` | orchestrator (CI/CD is the orchestrator's own) | R1-R12, R15-R18 |
| 2 | `.github/workflows/pr-autopilot.yml`, `pr-autopilot-wake.yml`, `pr-autopilot-agent.yml` | orchestrator | R14 |
| 3 | `tests/tooling/test_pr_autopilot_{classify,decide,ledger,guard,apptoken,workflows,lifecycle}.py` | orchestrator | R1-R18 |
| 4 | `.claude/skills/pr-autopilot/SKILL.md`, `.agents/skills/pr-autopilot/SKILL.md`, `scripts/check_agent_config.py` (`PROJECT_SKILLS`), `AGENTS.md` (one line) | orchestrator | R19 |
| 5 | `docs/AUTOPILOT.md`, `docs/ADR.md` (ADR-036) | orchestrator | R20 |
| 6 | Cross-references in `docs/OPERATIONS.md`, `docs/SECURITY.md`, `docs/TESTING.md`, `docs/README.md`, `.claude/rules/reference-docs.md` and its `.agents/rules/` mirror | `docs-implementer` | R20 |
| 7 | `README.md` (layout, workflows, tooling) | `readme-implementer` | R20 |
| 8 | Gates, then `check_docs.py --fix --show-tokens` | orchestrator | R21 |
| 9 | — | `security-reviewer` (secrets, token scopes, privileged workflows, untrusted input) | — |
| 10 | — | `verifier`, until PASS | all |
| 11 | Fixes for the security review's findings: `scripts/pr_autopilot/{guard,gitops,cli,decide,github,model,config}.py`, `.github/pr-autopilot.json`, `.github/workflows/pr-autopilot-agent.yml`, `.github/workflows/deploy.yml` (release build restores no cache), their tests, and `docs/{AUTOPILOT,SECURITY,OPERATIONS,ADR,TESTING}.md` | orchestrator | R22 |
