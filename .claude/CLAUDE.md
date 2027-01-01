@../AGENTS.md

# Claude Code Project Configuration

`AGENTS.md` above is the source of truth, imported in full: do not repeat its rules here.
This file holds only what Claude Code has and other tools do not.

## Tier Skills and the Model

- **Effort follows the tier (`AGENTS.md` §2); the model never changes.** Straight after the
  classification line, before any other tool call, invoke the tier's skill: `tier-trivial`
  (`low` effort), `tier-small` (`medium`) or `tier-complex` (`xhigh`). It lasts one turn, so
  invoke it again first on each later turn that continues the task.
- Raising a tier means invoking the higher tier's skill. Everything runs on Opus 5.5
  (detail in `.claude/rules/orchestration.md`).

## Hooks

- `workflow-gate.py` sends a turn back once when it ends with high-risk or non-trivial code
  changes and no verifier PASS on the current tree, or with security-sensitive changes no
  `security-reviewer` run has read.
- The `PostToolUse` checks (`check_docs.py`, `check_csp_hashes.py`, lint) only report, after
  the write has landed. The repair is yours.
- On Claude Code web, `session-start.sh` installs every package set before your first turn.
  A missing-module error there is a real failure: read the hook's stderr.

`fastapi-patterns`, `accessibility` and `context-budget` are vendored from ECC and never
hand-edited (`docs/ECC.md`).

## When Compacting This Conversation

Carry forward, in this order:

1. The task, its tier, the intent and spec paths, the gates it has to pass and which have
   been run and passed, and the verifier's latest verdict with any requirement it failed.
2. Decisions and their reasons, above all anything weighed against an ADR or `AGENTS.md`.
3. Paths and line ranges already located, so a large file is not searched twice.
4. What is still unverified.

Drop file contents already read, full tool output, superseded drafts and dead ends.
