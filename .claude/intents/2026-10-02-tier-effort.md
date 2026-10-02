# Intent: Tier-Driven Effort on a Pinned Opus 5.5

Date: 2026-10-02
Status: Implemented - see `.claude/specs/2026-10-02-tier-effort.md`.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample - the agent setup is part of the repo a reviewer reads
  - [x] 3. Owner - the owner drives every change through Claude Code and pays for its tokens
- **Problem Statement**:
  `AGENTS.md` §2 (from `.claude/intents/2026-10-01-task-orchestration.md`) classifies
  every task as TRIVIAL, SMALL or COMPLEX, but the classification changes only the
  workflow. Every tier runs at whatever effort the session happened to start with, so a
  typo fix pays for deep reasoning it does not need, and a schema change gets no more
  than a one-line rename. The agents are no better: four of six run on Sonnet and two
  inherit the session model, so which model audits a change depends on the session.

## Goal
The tier the orchestrator states also sets how hard it thinks. TRIVIAL work runs at
`low` effort, SMALL at `medium` and COMPLEX at `xhigh` - the level ultracode itself runs
at - and the switch happens automatically, straight after classification. Everything,
main session and agents alike, runs on Opus 5.5 and never switches model, so changing
tiers never costs a cold re-read of the conversation.

## Scope
- **In**: three tier skills (plus their `.agents/` mirrors); one `UserPromptSubmit` hook
  and its registration; the session `model` and `effortLevel` in `.claude/settings.json`;
  `model` and `effort` in every agent's frontmatter; `AGENTS.md` §2; the validator and its
  tests; the docs rows the change makes wrong.
- **Out**: see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001, ADR-016 and ADR-023 are untouched: nothing under `frontend/` or `server/`
    changes.
  - `.claude/templates/` stays as it is.
  - The `AGENTS.md` §2 workflow per tier is unchanged. Only the effort it runs at is new.
- **Explicit Non-Goals**:
  - No model switching between tiers, in the session or in a skill.
  - No automatic ultracode. Claude Code offers no way to turn it on from a skill or a
    hook, and the `ultracode` keyword counts only when a person types it. It stays the
    owner's opt-in.
  - No `.claude/commands/` - a prohibited path. Skills are already user-invocable.
  - No edit to `docs/review/claude-setup.md`, which is a dated review record.

## Decisions
- **Effort only, no model switch.** Each model has its own prompt cache, so a mid-turn
  model switch reprocesses the whole conversation uncached, and a skill's model reverts
  at the next prompt, so a continued task pays it again every turn. On Opus 5.5 with a
  subscription or API key, an effort change keeps the cache. Rejected: Sonnet for
  TRIVIAL/SMALL and `best` (Fable) for COMPLEX - the owner chose this first and reversed
  it once the cache cost was clear.
- **Opus 5.5 everywhere, pinned by ID.** The owner asked for Opus 5.5 specifically, so
  `claude-opus-5-5` rather than the `opus` alias, which moves with each release.
  Agents pin it themselves rather than `inherit`, which keeps the reasoning in
  `docs/review/claude-setup.md:531` - an audit should not run on whatever the session
  happens to be on. The verifier and reviewers moving off Sonnet roughly doubles their
  per-token price; the owner accepted that.
- **Three skills, not one.** A skill's `effort` is static frontmatter; one skill cannot
  choose a level by argument. Rejected: putting `effort` on `intent-planner` and
  `verify`, which would leave TRIVIAL and SMALL unset and lose the level on the next
  prompt anyway. This reverses the 2026-10-01 non-goal "no new skill" on purpose: the
  frontmatter is the only lever Claude Code offers.
- **A hook carries the tier across turns.** Skill effort lasts the current turn. A
  COMPLEX task that pauses for "Proceed" would otherwise run its implementation turn
  at the baseline. `tier-carry.py` reads the last `Task classification:` line from the
  transcript and reminds the orchestrator to re-invoke the skill. It informs and never
  blocks. Rejected: prose alone, which is what the 2026-10-01 work replaced with
  `workflow-gate.py` for the same reason.
- **A baseline of `medium`.** The turn that classifies runs before any tier skill, at
  the session level. `medium` is Opus 5.5's own default; pinning it in project settings
  makes classification behave the same whatever a user-level setting says.

## Affected Areas
`.claude/skills/tier-{trivial,small,complex}/`, `.agents/skills/` (mirrors),
`.claude/hooks/tier-carry.py`, `.claude/settings.json`, `.claude/agents/*.md`,
`AGENTS.md`, `scripts/check_agent_config.py`, `tests/tooling/`, `docs/ECC.md`,
`docs/TESTING.md`.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: not touched.
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest` (the tooling tests
  live in the pytest tree).
- [ ] **Database**: not touched.
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`,
  plus `python3 scripts/check_agent_config.py`.

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: None. Three skill descriptions add about a line
  each to the always-loaded skill list.
- **API Cost / Rate Limits**: Agents on Opus 5.5 instead of Sonnet 5.5 cost about twice
  per token. TRIVIAL turns at `low` offset part of it. Effort changes keep the cache.
- **Security / Authentication**: The new hook reads the session transcript and prints at
  most one fixed sentence naming a tier from a closed set. It never echoes transcript
  text, never writes, and exits 0 on any error, so it cannot block a prompt.

## Assumptions
- An explicit model pick - `/model`, `--model`, the web model picker - wins over the
  settings pin. The pin is the default, not a lock.
- Skill `effort` may not beat a `CLAUDE_CODE_EFFORT_LEVEL` environment variable, which
  ranks first in Claude Code's effort resolution. While that variable is set, the tiers
  are inert.
- Effort switches keep the cache only on Opus 5.5 with a subscription or API key. On
  Bedrock, Vertex or a gateway each one costs an uncached read.
- Claude Code's automatic safety fallback (`switchModelsOnFlag`) can still move a flagged
  request to another model. It stays on; turning it off makes those requests refusals.
