---
name: tier-small
description: Sets medium effort for a task classified SMALL under AGENTS.md §2. Invoke right after the classification line, and again first thing on each turn that continues the task.
effort: medium
---

# SMALL Tier

Invoking this skill set this turn's effort to `medium`. The model stays Opus 5.5: a tier
changes effort, never the model (`.claude/CLAUDE.md`).

**Next:** the SMALL row of `AGENTS.md` §2. A brief plan - scope plus 1-5 numbered checks
the result must meet - then implement, run the `testing` gates, and `verify`. An intent
and spec only if asked.

- **The level lasts one turn.** If the next prompt continues this task, invoke this
  skill again before any other tool call; `.claude/hooks/tier-carry.py` reminds you.
- **Raise, never lower.** If the work turns out larger, invoke `tier-complex` and pick
  up the steps it adds.
