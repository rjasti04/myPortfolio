---
trigger: glob
globs: ".claude/intents/**, .claude/specs/**, .claude/agents/**, .claude/skills/intent-planner/**, .claude/skills/verify/**"
description: "COMPLEX work: the agent roster, the verification fix loop, and intent and spec file rules."
paths:
  - .claude/intents/**
  - .claude/specs/**
  - .claude/agents/**
  - .claude/skills/intent-planner/**
  - .claude/skills/verify/**
---

# Orchestration Detail - COMPLEX Work and the Verification Loop

`AGENTS.md` §2 keeps the tier table and the rules every task needs. This file holds
the detail that matters once a task writes an intent or spec, briefs an agent, or
runs `verify`, so it loads with those files rather than on every session.

## Model and effort

- **Everything runs on Opus 5.5.** `.claude/settings.json` pins the session to
  `claude-opus-5-5` at `medium` effort, the level the classifying turn runs at.
  Every agent pins the same model and its own `effort`. A tier never switches
  model: each model keeps its own prompt cache, so a switch re-reads the whole
  conversation uncached, while an effort change on Opus 5.5 keeps the cache.
- **Ultracode is the owner's opt-in.** Nothing here turns it on. A workflow
  started by typing `ultracode` runs inside the COMPLEX route, and the
  verifier's PASS still decides when the work is done.
- **Limits:** an explicit `/model` or model-picker choice overrides the pin, and
  a `CLAUDE_CODE_EFFORT_LEVEL` environment variable may override the tier. The
  pin is the Anthropic API's model ID; a provider with its own IDs, such as
  Bedrock, needs `PINNED_MODEL` in `scripts/check_agent_config.py` and the pins
  changed together.

## Agents

Subagents work to their brief and never write a competing plan, intent or spec. An
implementer that finds a spec gap reports it back. Roles and contracts are in
`.claude/agents/`:

- `*-implementer` edits inside its area, for a delegated COMPLEX step:
  - `backend-implementer`: models, migrations, and backend Python code, both workers
    included;
  - `frontend-implementer`: SPA components, DOM logic, styles, and accessibility, or
    Quant's React app in `apps/quant/` (ADR-038), one of the two per step;
  - `readme-implementer`: must be dispatched whenever implementation steps touch
    repository structure, styling line counts, migrations, npm scripts, or tooling,
    so `README.md` stays synchronized before verification;
  - `docs-implementer`: must be dispatched whenever changes alter API contracts,
    models, schemas, configuration, architecture, or test suites (`docs/*.md`).
- `*-reviewer` is read-only and returns findings:
  - `backend-reviewer`: routes, async correctness, SQLAlchemy ORM patterns, rate limiting, Pydantic schemas, and the two workers;
  - `frontend-reviewer`: the SPA and `apps/quant/`: CSP compliance, DOM sanitization, design tokens, accessibility, and performance;
  - `security-reviewer`: authentication, API endpoints, secret handling, CSP, DOM sanitization, egress policies, worker isolation, and merge automation;
  - `impact-reviewer`: what a change breaks outside its own diff: callers, API clients, migrations and grants, settings, and names that other files repeat (dispatched when something is removed, renamed or moved, or a contract between layers changes);
  - `docs-reviewer`: documentation drift, dead links, formatting, and token budget invariants;
  - `performance-reviewer`: bundle sizes, CSS paint bottlenecks, memory use and leaks, and query latency (dispatched on bundle size changes, heavy queries, caching, or latency optimizations);
- `verifier` is read-only and returns the verdict.

There is no database or devops agent. Models and migrations belong to
`backend-implementer`, and CI/deploy changes, which are always COMPLEX, are the
orchestrator's own.

## The verification loop

- **On FAIL:** fix exactly what the report names, re-run that gate, and verify
  again. Any edit after a PASS voids it, `check_docs.py --fix` included, so
  repairs belong to the tests step.
- **When to stop looping:** stop and report the blocker after three FAIL rounds
  on one requirement. Do the same for a failure the repo cannot fix, such as a
  gate that needs a service this environment lacks, or a requirement that
  contradicts an ADR.
- **Enforcement:** `.claude/hooks/workflow-gate.py` sends a turn back once, for
  each state of the tree, when the current tree has no PASS and the session's
  changes do any of these:
  - touch a high-risk area (`HIGH_RISK` in `.claude/hooks/_risk_paths.py`);
  - add an intent or spec;
  - change a frontend, the SPA or Quant's, and backend code together;
  - change more than a trivial amount of non-test code.

  It also sends a turn back once when no `security-reviewer` run has read the
  current state of the security-sensitive code (`SECURITY_SENSITIVE` in the same
  file). A PASS does not answer that, and an unrelated edit does not ask again.
- **Planning reminder:** `.claude/hooks/plan-before-edit.py` speaks up once a session, at
  the first edit in a high-risk area when no intent or spec was written or updated. It
  never blocks. If the work is COMPLEX, stop and write the pair; if it is not, carry on.

## Gatekeeping and documents (COMPLEX)

- **Gatekeeping:** in an interactive session, wait for an explicit "Proceed" or
  "Go" after the intent and spec. In a non-interactive one — Claude Code on the
  web, a scheduled run, CI — nobody is there to answer: state the plan and the
  assumptions you chose in your summary, then implement it. Never end such a
  session having produced nothing but a question. SMALL and TRIVIAL work proceeds
  without waiting.
- **Intent & Spec Documents:** never overwrite `.claude/templates/intent.md` or
  `spec.md`. Always save to a distinct file:
  `.claude/intents/YYYY-MM-DD-<feature-slug>.md` and
  `.claude/specs/YYYY-MM-DD-<feature-slug>.md`. A task that continues earlier work
  updates that pair rather than starting a second one.
