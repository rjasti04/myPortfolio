# Intent: Hunter Tailoring Quality Overhaul (Prompts, Surgical Retry, Relevance Budgeting)

Status: Draft
Spec: `.claude/specs/2026-11-01-hunter-tailoring-quality.md`
Follows: `.claude/intents/2026-11-01-hunter-jd-provenance-and-fetch.md` (shipped), `.claude/intents/2026-10-30-hunter-tailoring-truthfulness.md` (shipped)

## Goal
Maximize the quality and hit rate of Hunter's agentic resume tailoring (Level 2 and 3) by:
1. Replacing restrictive, mechanical micro-rules with 5 strategic narrative goals.
2. Replacing full-draft regeneration retries with context-aware, low-temperature (`0.2`) surgical bullet repairs that preserve already-compliant bullets.
3. Replacing blind tail-popping in the length budget with JD-requirement relevance scoring so the most impactful achievements are kept.

## Scope
**In**:
1. **Strategic Prompt Architecture**: Refactor `_COMMON_RULES` and level prompts in `server/services/hunter/tailor.py` around 5 strategic goals:
   - Employer Domain & Stack Alignment (framing achievements in the hiring team's vocabulary).
   - Impact-First Structure (Google XYZ formula: Accomplished [X] measured by [Y] by doing [Z]).
   - Front-Loaded Priority (core competencies and high-impact proof points in the first 2 bullets).
   - Strict Factual Grounding (unshakeable anchor to cited master bullet IDs).
   - Executive Voice (natural, crisp professional phrasing without AI clichés or banned filler).
2. **Context-Aware Surgical Retry**:
   - In `run_agentic_tailoring()`, when the initial draft fails the deterministic gate or has banned words/requirement gaps, pass the full existing draft JSON and targeted surgical feedback into the retry call.
   - Run the surgical retry at `temperature=0.2` (vs initial synthesis at `0.65`) with explicit instructions to fix only the flagged bullets while leaving compliant sections unchanged.
3. **Relevance-Scored Bullet Budgeting**:
   - In `apply_length_budget()`, calculate a deterministic relevance score for each candidate bullet against the target JD requirements.
   - When trimming down to `TOTAL_BULLET_BUDGET` (20 bullets) or section caps, drop the lowest-relevance bullets rather than always popping the last bullet in each section.
   - Guarantee that every role and project retains at least 1 bullet.

**Out**:
- Introducing an LLM-as-a-judge / critic pass (the gate remains strictly deterministic per ADR-023).
- Altering the 20-bullet total budget ceiling or the hero-role cap allocations.
- Changes to database schemas or client-side prompt overrides.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner - Hunter is the owner's staff-only job-application tool
- **Problem Statement**:
  - Existing prompts contain rigid micro-rules (e.g. "8-14 words mixed with 18-28 words", "appear in the first 8-10 words") that constrain model expressiveness and cause awkward phrasing rather than compelling executive narratives.
  - When a draft is rejected or flagged for a single bullet (e.g., a banned word or ungrounded technology), the current retry logic regenerates all roles from scratch at high temperature (`0.65`). This frequently breaks previously valid bullets and increases the rate of total tailoring fallback to L1.
  - In `apply_length_budget()`, trimming excess bullets operates via `section.bullets.pop()`. If an older role's most relevant bullet happens to be at the end, it is discarded regardless of relevance to the target job description.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Vanilla ES modules, no framework.
  - ADR-016: No third-party asset origin.
  - ADR-021: No new Python dependency.
  - ADR-023: Prompts, sampling and ceilings stay server-owned; client sends messages only.
  - Verifier determinism: Verification and truthfulness checks remain 100% deterministic code without LLM judges.
  - Cost & Latency budget: At most 1 retry pass per run, maintaining existing max Bedrock call limits.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Surgical retry at temp 0.2 with existing draft JSON | Re-generate entire resume at default temperature (0.65) | Re-generating from scratch often introduces new errors into previously clean roles. Surgical patching at low temp preserves good work and converges reliably. |
| Deterministic keyword-relevance scoring for bullet budget trimming | Trimming strictly by chronological order (`.pop()`) | The last bullet in a resume section may contain the exact tool or scale required by the JD. Trimming the least-relevant bullet preserves maximum JD alignment. |
| 5 Strategic Goals over mechanical word-count formulas | Strict word-count windows (8-14 words / 18-28 words) | Rigid syllable/word counters produce robotic text. Strategic guidelines guide the LLM toward clarity, impact, and natural cadence. |

