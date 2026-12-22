---
name: tier-complex
description: Sets xhigh effort for a task classified COMPLEX under AGENTS.md §2. Invoke right after the classification line, and again first thing on each turn that continues the task.
effort: xhigh
---

# COMPLEX Tier

Invoking this skill set this turn's effort to `xhigh`, the level ultracode itself runs
at. The model stays Opus 5.5: a tier changes effort, never the model (`.claude/CLAUDE.md`).

**Next:** the COMPLEX row of `AGENTS.md` §2. `intent-planner` for the one intent and
spec, then implement, run the `testing` gates, `security-reviewer` when auth, session
tokens, rate limits, the CSP, secrets or user-controlled output changed, and `verify`
until PASS.

- **The level lasts one turn.** A COMPLEX task usually spans several - the intent and
  spec, a "Proceed", the fix loop. Invoke this skill again before any other tool call on
  each one; `.claude/hooks/tier-carry.py` reminds you.
- **Agents keep their own level.** Each one in `.claude/agents/` pins its model and
  effort in frontmatter, so delegating does not depend on this turn's setting.
- **Ultracode is the owner's opt-in, never yours.** Claude Code starts a workflow only
  when a person types `ultracode` or asks for one. When one runs, it sits inside this
  route: you still write the one intent and spec, and the verifier's
  `Final status: PASS` on the current tree still decides when the work is done.
