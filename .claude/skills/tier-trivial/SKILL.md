---
name: tier-trivial
description: Sets low effort for a task classified TRIVIAL under AGENTS.md §2. Invoke right after the classification line, and again first thing on each turn that continues the task.
effort: low
---

# TRIVIAL Tier

Invoking this skill set this turn's effort to `low`. The model stays Opus 5.5: a tier
changes effort, never the model (`.claude/CLAUDE.md`).

**Next:** the TRIVIAL row of `AGENTS.md` §2. Edit directly, then run §6's lightweight
pass. No intent, no spec, no verifier.

- **The level lasts one turn.** If the next prompt continues this task, invoke this
  skill again before any other tool call; `.claude/hooks/tier-carry.py` reminds you.
- **Raise, never lower.** If the work turns out larger, invoke `tier-small` or
  `tier-complex` and pick up the steps that tier adds.
