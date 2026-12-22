---
name: ci-cd
description: Use when changing .github/, deploy/, the release build or a dependency lock: pinned actions, least privilege, hash-pinned installs, the ci/deploy contract.
---

# CI and Deploy Changes

A change here is always COMPLEX (`AGENTS.md` §2), is made by the main session and not by
an implementer, and gets a `security-reviewer` run: these files hold what may merge and
what reaches the host. `docs/OPERATIONS.md` ("CI/CD pipeline", "Quality gates",
"Deployment") explains each job; `docs/AUTOPILOT.md` covers the three `pr-autopilot*`
workflows.

## 1. The Contract Between the Two Workflows

- `.github/workflows/ci.yml` is the one definition of the checks. Pull requests run it.
  `.github/workflows/deploy.yml` calls it on a push to `main`, unless the pull request's
  run already proved the same tree.
- So a check added to `ci.yml` guards the deploy as well, and must pass on `main`, where
  there is no pull request to read. `secret-scan` is the one job for pull requests only.
- The release is built once, in `deploy.yml`'s `build` job, and carries its commit's id.
  `ci.yml` never makes what ships. The build job restores no cache, because a branch's
  code could have written it.
- A deploy refuses a superseded commit, snapshots before it copies, checks health, and
  rolls back on failure. Database migrations are **not** rolled back, so the previous
  release has to run on the new schema (`alembic-guard`).

## 2. Rules for Any Workflow Edit

| Rule | How |
| :--- | :--- |
| Actions are pinned | `uses: owner/action@<40-character commit> # v1.2.3`. A tag can be moved after review |
| Least privilege | `permissions:` at the top is `contents: read`, or `{}` in the autopilot workflows. A job that needs more says so on the job |
| No `${{ }}` in a `run:` script | Pass it through `env:` and quote the variable. A title or branch name is someone else's text |
| Secrets | Only in the job that uses them, never where branch or third-party package code runs. `ci.yml` gets none |
| Downloaded binaries | Exact version and a checksum, checked before use, as `Install actionlint` does |
| Python packages | `pip install --require-hashes` from the lock. Regenerate both locks with the commands in `docs/OPERATIONS.md`, "Add or upgrade a Python dependency" |
| npm packages | `npm ci`, never `npm install`, in CI |
| Every job | `timeout-minutes`, and a `concurrency` group where a newer run makes the older one pointless |
| `continue-on-error`, or a command whose failure is swallowed | Only with a comment that says why that is acceptable |

## 3. What Else Repeats a Name

A job's or step's `name` is an interface. Renaming one without the rest breaks something
quietly:

1. **Job name**: branch protection matches it, and only the owner can change that, so say
   so in the summary. Also `required_checks` and `checks` in `.github/pr-autopilot.json`.
2. **Step name**: `step_categories` in the same file tells Autopilot what kind of failure
   it is. A renamed step fails `tests/tooling/test_pr_autopilot_workflows.py`. A **new**
   step without an entry passes that test and is then classified from its log alone, so
   add the entry yourself.
3. **Command**: the job's `validate` list there, the gates in the `testing` skill and in
   `.claude/agents/verifier.md`, and `AGENTS.md` §6.
4. **Docs**: `docs/OPERATIONS.md`, "Quality gates", and `docs/TESTING.md`.

A new environment variable or secret is documented in `docs/CONFIGURATION.md`. The host's
own files (systemd units, Apache, Vector) are templates an operator installs. A deploy
never installs one.

## 4. Proving It

```bash
# Needs the actionlint binary; without it, CI's workflow-lint job is the check
actionlint

npm run format:check          # YAML and JSON are covered
PYTHONPATH=. pytest tests/tooling/test_pr_autopilot_workflows.py tests/tooling/test_secret_scan_config.py
PYTHONPATH=. pytest tests/backend/unit/test_deploy_workflow.py tests/backend/unit/test_dependency_locks.py
```

- Run the command a new step runs, on a clean checkout, and time it. Then make it fail
  once, on purpose: a check that cannot fail is worse than none.
- `deploy.yml` never runs on a pull request. Read its `run:` blocks as `bash -e` on the
  runner and as a remote shell on the host, and say in the summary that it was not run.

## 5. Checklist

- [ ] Every `uses:` is a commit, and every `run:` is free of `${{ }}`.
- [ ] No job gained a permission or a secret it does not need.
- [ ] Autopilot's policy, the `testing` skill, the verifier and the docs name the same
      jobs, steps and commands as the workflow.
- [ ] No check was made optional, narrowed or removed to get green.
