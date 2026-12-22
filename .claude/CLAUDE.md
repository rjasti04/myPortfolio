@../AGENTS.md

# Claude Code Project Configuration

`AGENTS.md` above is the project-wide source of truth and is imported, not linked.
Do not duplicate its rules here.

Use this project's Skills and Subagents when their descriptions match the task.
This file holds only what Claude Code has and other tools do not.

## Tier Skills and the Model

- **Effort follows the tier (`AGENTS.md` §2); the model never changes.** Straight
  after the classification line, before any other tool call, invoke the tier's
  skill. Its `effort` lasts one turn, so invoke it again first on each later turn
  that continues the task; `.claude/hooks/tier-carry.py` reminds you.

  | Tier | Skill | Effort |
  | :--- | :--- | :--- |
  | TRIVIAL | `tier-trivial` | `low` |
  | SMALL | `tier-small` | `medium` |
  | COMPLEX | `tier-complex` | `xhigh` |

- Raising a tier means invoking the higher tier's skill. Everything runs on Opus
  5.5 (detail in `.claude/rules/orchestration.md`).

## Hooks

- `workflow-gate.py` holds §2's verification loop to recorded state: a turn that
  ends with high-risk or non-trivial code changes, and no verifier PASS on the
  current tree, is sent back once. So is one that changed security-sensitive code no
  `security-reviewer` run has read.
- `plan-before-edit.py` adds one reminder a session, at the first high-risk edit with no
  intent or spec written. It never blocks. `_risk_paths.py` holds both path lists.
- `PostToolUse` hooks run `check_docs.py` and `check_csp_hashes.py` after every
  `Write`, `Edit` or `Bash` that touches a covered file. They only report, after
  the write has landed. The repair is yours.
- On Claude Code web, `session-start.sh` installs all three dependency sets before your
  first turn. A missing-module error there is a real failure: read the hook's
  stderr before re-running anything.

## Vendored Skills

`fastapi-patterns`, `accessibility` and `context-budget` come from ECC and are
never hand-edited. `docs/ECC.md` says why each is here and how to upgrade one.

## When Compacting This Conversation

Carry forward, in this order:

1. **The task, its tier and its acceptance gates** — the `AGENTS.md` §2 tier and
   the intent/spec paths if any; which of `check_docs.py`, `check_csp_hashes.py`,
   `PYTHONPATH=. pytest`, `npm test` and `npm run lint` this change has to pass,
   and which have actually been run and passed; the verifier's latest verdict and
   any requirement it failed.
2. **Decisions and their reasons** — especially anything weighed against an ADR
   or `AGENTS.md`, so a settled question is not reopened.
3. **Paths already located** — the `grep -n` results and line ranges that
   replaced a whole-file read. Losing these is what makes a compacted session
   re-read `styles.css`, the costliest file in `.claude/rules/navigation.md`,
   twice.
4. **What is still unverified** — assumptions stated but not checked, and gates
   not yet run.

Drop: file contents already read, full tool output, superseded drafts, and any
exploration that led nowhere. Keep the conclusion, not the transcript.
