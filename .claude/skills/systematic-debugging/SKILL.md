---
name: systematic-debugging
description: "Use when hitting a bug, test failure, CI failure or unexpected behavior, before proposing a fix: find the root cause first, one change at a time."
---

# Systematic Debugging

Adapted from `systematic-debugging` in obra/superpowers (MIT), trimmed to this repo.

**No fix without a root cause.** Until Phase 1 is done, do not propose or edit anything
except diagnostic output. This applies to simple bugs and to time pressure too.

## Phase 1: Find the root cause
1. **Read the error in full.** Stack trace, file, line, exit code, CI log. Do not skim.
2. **Reproduce it.** Exact command and input, at the exact width or state if it is
   visual. If it is not reproducible, gather more data instead of guessing.
3. **Check what changed.** `git diff`, recent commits, new dependency or env var.
4. **At a layer boundary, instrument it.** For browser → API → service → database,
   log what enters and leaves each layer and run once to see *where* it breaks. Then
   investigate that layer only. Use `structlog` output, `DEBUG` logging, or a throwaway
   `print` removed afterwards.
5. **Trace the bad value backwards** to where it is first wrong. Fix there, not where
   it surfaced.

## Phase 2: Compare with working code
Find similar code that works in this repo, read the reference fully, and list every
difference between it and the broken path, however small.

## Phase 3: One hypothesis at a time
State it: "X is the cause because Y." Change the smallest thing that tests it. Worked →
Phase 4. Did not → form a new hypothesis. Do not stack fixes. If you do not understand
something, say so rather than guess.

## Phase 4: Fix
1. Write the failing test first (`tests/backend` pytest or `frontend/tests` node test,
   per the `testing` skill). A bug fix inside an existing flow is SMALL under `AGENTS.md` §2.
2. One change for the root cause. No "while I'm here" edits, no bundled refactor.
3. Run the `testing` gates for the layer touched; confirm the original symptom is gone.
4. **Three failed fixes → stop.** Each fix revealing a new problem elsewhere points at a
   design problem, not a bad guess. Report what was tried, then discuss before a fourth
   attempt. This matches the three-round stop in the `verify` skill.

## Red flags — go back to Phase 1
- "Quick fix now, investigate later" / "just try changing X"
- Changing several things at once and re-running
- Proposing a fix before tracing the data
- "One more try" after two failures

## When there is truly no root cause
Environmental, timing or external failures are real, but most "no root cause" cases are
unfinished investigations. Record what you ruled out, add handling (retry, timeout,
clear error) and logging for next time.

## Repo notes
- `server/.venv/` pollutes grep; use the recipes in `.claude/rules/navigation.md`.
- A missing-module error on a fresh clone is an install problem, not broken code
  (`AGENTS.md` §6).
- Never "fix" a failing test by weakening it or adding `|| true`.
