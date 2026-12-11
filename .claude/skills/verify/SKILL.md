---
name: verify
description: Independent verification loop for SMALL and COMPLEX tasks. Briefs the read-only verifier subagent, acts on its PASS/FAIL verdict, and drives fix → re-verify until PASS or a reported blocker. Use after implementation and tests, or when /verify is invoked.
---

# Independent Verification Protocol (/verify)

Verification answers one question with PASS or FAIL: does the current tree satisfy
these requirements? It is not a review, which finds problems (the `review` skill). The
orchestrator never answers it about its own work: the `verifier` subagent does.

## 1. Preconditions

- **Tier.** TRIVIAL tasks skip this skill and stop at `AGENTS.md` §6's lightweight pass.
- **Finished tree.** Implementation is finished, and the `testing` gates for the
  impacted layers have run green in the tests step, including the repair
  `python3 scripts/check_docs.py --fix`. Verification judges a finished tree. Any edit
  after a PASS voids it, because the verdict is recorded against the tree.
- **Security review first.** A COMPLEX change to auth, session tokens, rate limits, the
  CSP, secrets or user-controlled output has had `security-reviewer` run on it. Its
  Critical and High findings are fixed first (`review` skill).

## 2. Brief the Verifier

Invoke the `verifier` subagent with exactly these four things:

1. The user's request, verbatim.
2. The tier, and what to verify against:
   - COMPLEX: the spec and intent paths;
   - SMALL: the brief plan's numbered checks.
3. The changed files, and the base commit if work was committed.
4. The gate commands run in the tests step. Send commands only, not results: the
   verifier re-runs them.

Do not pass claims such as "all tests pass" or "R3 is done". The verifier treats
nothing from the implementation side as evidence, and a brief that argues for a
verdict weakens the check.

## 3. Act on the Verdict

- **`Final status: PASS`**: done. Relay the report.
- **`Final status: FAIL`**: work through each failed requirement:
  1. Take the exact failure the report names.
  2. Fix it, yourself or through the implementer that owns the area.
  3. Re-run that gate.
  4. Verify again (Round 2+) with a delta brief naming what changed since the last
     round, the previously failed or newly touched requirements (`R`-IDs), and the
     targeted test commands covering those files, so the verifier checks the delta
     rather than re-auditing unaffected requirements from scratch.

  Never re-word, narrow or drop a requirement to turn it green. A requirement that is
  genuinely wrong is changed in the spec, and the user is told why.
- **Blocker**: stop the loop and report to the user. Give the exact failure, what was
  tried, and what is needed. That applies when:
  - the same requirement fails three rounds;
  - the failure is outside what the repo can fix, such as a gate that needs a service
    this environment lacks, or a requirement that contradicts an ADR.

`.claude/hooks/workflow-gate.py` records every verdict against the working tree the
verifier started on, and drops it if the tree changed while the verifier ran. A turn
that ends with unverified high-risk or non-trivial code changes is sent back once.

## 4. Reporting

Relay the verifier's report. It covers:
- requirements checked, satisfied and failed;
- tests executed and their results;
- gates not run;
- outstanding issues;
- the final status.

During verification `check_docs.py` runs as `--show-tokens`, never `--fix`, and the
final response quotes that table (`AGENTS.md` §6).
