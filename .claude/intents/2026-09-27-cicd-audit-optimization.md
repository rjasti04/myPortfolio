# Intent: CI/CD Audit and Optimization

Date: 2026-09-27
Status: Implemented on `claude/cicd-audit-optimization-krcygu`. Technical detail,
the full audit and the failure matrix are in
`.claude/specs/2026-09-27-cicd-audit-optimization.md`.

## 1. Problem & Persona Context

- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: the audit found that every deploy since #260
    (2026-09-24) has deleted the live `.htaccess`, taking the security headers,
    the cache policy, compression and the canonical redirects with it. Restoring
    them is the most visitor-visible outcome of this work.
  - [x] 2. Portfolio as a Work Sample: the pipeline is itself code a reviewer
    reads. It should validate each commit once where that is sound, say plainly
    why it validates twice where it is not, and bind what ships to what passed.
  - [x] 3. Owner: faster PR feedback and a shorter merge-to-live time for the
    person merging.
- **Problem Statement**:
  The owner asked for a complete audit of `.github/workflows/` and the
  improvements that are safe to make. The pipeline must get faster and cleaner by
  removing duplicate work, without weakening validation, security,
  reproducibility or deployment safety. The governing principle: *the exact
  artifact that is deployed must be the artifact that passed the required CI
  validation.*

  The measured state (run 499, the last push to `main`): CI takes about 3 minutes
  and the deploy 24 s. Of those 3 minutes, **2m32s is the serial backend pytest
  run**, on each of two interpreters. Every other job finishes in under 40 s. The
  PR run takes the same ~3 minutes.

## 2. Constraints & Non-Goals

- **Inviolable Constraints**:
  - Production deploys stay serialized: `concurrency: production-deploy`,
    `cancel-in-progress: false`.
  - Keep the snapshot, the automatic rollback (on failure *and* cancellation),
    the migration safety rules (expand/contract, never downgrade on rollback),
    the health probe and the smoke test.
  - Never deploy on the strength of an unrelated successful CI run. Never
    deploy a commit other than the one whose checks passed.
  - ADR-021: dependency locks stay hash-pinned and `uv`-generated. No hand
    edits.
  - Actions stay pinned to commit SHAs, and every workflow's token stays
    `contents: read`.
  - The supported Python range (3.10 floor, 3.12 also proven) is not changed:
    the host's interpreter is not pinned by this repository.
- **Explicit Non-Goals**:
  - Reusing a pull request's CI result or artifact for the `main` commit. A PR
    tests `refs/pull/N/merge`, GitHub's trial merge commit. That commit never
    lands, and a merge queue (the only mechanism that tests the exact commit
    that lands) is not available to user-owned repositories.
  - A `workflow_run`-triggered CD workflow. It adds a cross-run artifact
    download, a dispatch hop and SHA plumbing, where one workflow run already
    binds commit, checks and artifact.
  - Path-filtered job skipping. Backend tests read frontend files, and the jobs
    run in parallel anyway, so skipping would save no wall time.
  - Changing application or test code for speed (for example, cheaper bcrypt
    under test).
  - Repository settings: branch protection, environments, secrets. Anything
    that needs them is a recommendation, not a change.

## 3. Impacted Layer Matrix & Quality Gates

- [x] **CI/CD**: `.github/workflows/*`, validated with `actionlint` (plus
  `shellcheck`) and `yamllint`
- [x] **Backend (test tooling only)**: `server/requirements-dev.{in,txt}` gains
  `pytest-xdist`. Gates: `ruff check server tests`, `PYTHONPATH=. pytest`, both
  serial and `-n auto --dist worksteal`
- [x] **Database**: no schema change. The `migration-check` sequence re-run
  against PostgreSQL 16 locally, including the new `alembic check` after the
  round trip
- [x] **Frontend**: no source change. `npm run lint`, `npm test` (which builds
  `dist/`)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens`,
  `python3 scripts/check_csp_hashes.py`, `python3 scripts/check_agent_config.py`

## 4. Risks & Mitigations

- **Performance / Asset Size Impact**: no change to shipped bytes, except that
  `.htaccess` ships again. That restores the immutable caching of hashed assets
  and compression, a first-paint win for repeat visitors.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**:
  - Restoring `.htaccess` restores `X-Frame-Options`/`frame-ancestors`,
    `nosniff`, `Referrer-Policy` and `Permissions-Policy`.
  - CI jobs move into a reusable workflow that receives no deploy secrets.
  - The deploy refuses a superseded commit, and refuses a release whose
    manifest does not match this commit.
  - Risk: a new CI job downloads the `actionlint` binary. Mitigation: pinned
    version, sha256-checked against the release's published checksum.
- **CI reliability**: parallel pytest could expose order dependence. Mitigation:
  verified with four parallel runs across three distribution modes, all 657
  tests green with identical pass sets. The only coverage difference is the
  rate limiter's `random.random() < 0.01` pruning branch, which is
  nondeterministic in any mode. The weekly audit keeps running the suite
  serially.

## Assumptions

This was a non-interactive session, so the interview was skipped. These were
chosen from the repository and the request:

1. **Branch protection may require the existing check names.** `main` is
   protected, but its required checks cannot be read with the tools available.
   Every existing job `name:` is kept verbatim. Required checks match on job
   name, so moving the jobs to `ci.yml` does not break them.
2. **The repository is user-owned and public** (confirmed via the GitHub API),
   so there is no merge queue and artifact storage is free.
3. **GitHub-hosted `ubuntu-latest` runners give public repositories 4 vCPUs.**
   `-n auto` adapts to whatever the runner reports, so a smaller runner is
   slower but not wrong.
4. **Production cannot be observed from this session.** The egress proxy
   refuses `rjasti.com`. The `.htaccess` finding rests on the pinned action's
   `action.yml` (`include-hidden-files` defaults to `false`), the build copying
   `.htaccess` into `dist/` (`scripts/build.mjs`), and the deploy's
   `rsync --delete`. The Sep 26 vhost patch (#275) for extensionless routes is
   consistent with it. The new smoke-test line reports whether the rules are
   live after the next deploy.
5. **"Faster" means elapsed time** (the request says so), so jobs that already
   run in parallel with the critical path are not restructured for compute
   minutes alone.
