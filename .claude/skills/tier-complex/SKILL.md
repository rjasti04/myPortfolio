---
name: tier-complex
description: Sets xhigh effort for a task classified COMPLEX under AGENTS.md §2. Invoke right after the classification line, and again first thing on each turn that continues the task.
effort: xhigh
---

# COMPLEX Tier

This turn now runs at `xhigh` effort; the model does not change. Follow the COMPLEX row of
`AGENTS.md` §2. Write the one intent and spec with `intent-planner`, implement, run the `testing`
gates, then `security-reviewer` if the change calls for it, and `verify` until PASS.

The level lasts one turn: invoke this skill again first on each turn that continues the
task.
