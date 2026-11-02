# Technical Specification: Hunter Tailoring Quality Overhaul (Prompts, Surgical Retry, Relevance Budgeting)

**Related Intent**: `.claude/intents/2026-11-01-hunter-tailoring-quality.md`
**Target Audience**: Owner
Status: Draft

---

## Requirements & Acceptance Criteria

**Strategic Prompts (R1)**
- **R1** `_COMMON_RULES` in `server/services/hunter/tailor.py` is refactored from mechanical word-count formulas into 5 Strategic Narrative Goals:
  1. *Domain & Tech Alignment*: Emphasize target stack and domain context from the job description.
  2. *Impact-First Framing*: Use the Google XYZ formula (Accomplished [X] measured by [Y] by doing [Z]).
  3. *Front-Loaded Hierarchy*: Place primary capabilities and critical achievements in the first two bullets of each role.
  4. *Factual Grounding*: Every bullet must strictly cite and derive from master bullet IDs without fabricating tools, metrics, or scope.
  5. *Executive Cadence*: Concise, active professional voice free of AI clichés and banned words.
  Removes arbitrary syllable/word count constraints ("8-14 words", "18-28 words", "first 8-10 words") while retaining forbidden word guards (`BANNED_AI_WORDS`).

**Context-Aware Surgical Retry (R2, R3)**
- **R2** `synthesize_bullets()` accepts an optional `previous_draft: Optional[dict[str, Any]] = None` and `temperature: float = 0.65`.
  - On the initial pass, `previous_draft` is `None` and `temperature=0.65`.
  - On the retry pass (`not reviews[0].clean`), `previous_draft` is passed the initial `draft_data` and runs with `temperature=0.2`.
  - The retry user prompt includes the previous draft JSON and explicit surgical instructions:
    *"You are repairing an existing draft. Keep all compliant, unflagged bullets unchanged. Rewrite only the specific bullets flagged in the feedback below."*
- **R3** `_Review.feedback()` formats targeted, actionable feedback:
  - Identifies specific violations (verification claims, banned words, dropped requirement terms).
  - Explicitly references the role or project ref and bullet index when applicable.

**Relevance-Scored Bullet Budgeting (R4)**
- **R4** `apply_length_budget(resume: ResumeStructure, budget: dict[str, int], requirements: Sequence[str] = ())` uses requirement-relevance scoring:
  - If `requirements` are provided, each bullet receives a relevance score based on the count of matching requirement terms (using word boundary matching).
  - When trimming a section down to its cap `budget[section.id]`, bullets with the lowest relevance score are trimmed first, preserving relative original order among the kept bullets. Every section retains at least 1 bullet.
  - When total bullets across all sections exceed `TOTAL_BULLET_BUDGET` (20), trimming traverses sections by priority tier (reversed projects, oldest old roles, other roles, hero roles). Within a tier, the bullet with the lowest relevance score across candidate sections is trimmed first, keeping at least 1 bullet per section.
  - If `requirements` is empty or not provided, falls back cleanly to the existing position-based pruning.

**Documentation & Quality Gates (R5)**
- **R5** All CI quality gates pass:
  - `npm run lint` and `npm test`
  - `server/.venv/bin/ruff check server tests`
  - `PYTHONPATH=. server/.venv/bin/pytest`
  - `python3 scripts/check_csp_hashes.py`
  - `python3 scripts/check_docs.py --fix --show-tokens`

---

## 1. Architectural Impact & Flow

```
+-------------------------------------------------------------+
| Pass 1: Decomposition & Blueprint (temp=0.1 / 0.3)         |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Pass 2: Initial Synthesis (5 Strategic Goals, temp=0.65)    |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Deterministic Verification & Relevance Budgeting             |
+------------------------------+------------------------------+
                               |
                  +------------+------------+
                  |                         |
               [Clean]                  [Issues]
                  |                         |
                  |                         v
                  |          +---------------------------------------------+
                  |          | Pass 3: Surgical Repair (temp=0.2)          |
                  |          | - Previous Draft JSON                       |
                  |          | - Targeted Bullet Feedback                  |
                  |          | - Keep clean bullets, fix flagged only      |
                  |          +----------------------+----------------------+
                  |                                 |
                  v                                 v
+-------------------------------------------------------------+
| Pick Best Accepted Draft (or L1 fallback if floor unmet)   |
+-------------------------------------------------------------+
```

---

## 2. Component Details

### `server/services/hunter/tailor.py`
1. **Prompt definitions**: Update `_COMMON_RULES`, `LEVEL_PROMPTS[2]`, `LEVEL_PROMPTS[3]`.
2. **`synthesize_bullets` signature & logic**:
   Add `previous_draft: Optional[dict[str, Any]] = None` and `temperature: float = 0.65`.
   If `previous_draft` is provided, include `PREVIOUS DRAFT TO REPAIR (JSON)` and surgical repair instructions.
3. **`_bullet_relevance(text: str, requirements: Sequence[str]) -> int`**:
   Helper calculating how many requirement keywords are covered in `text`.
4. **`apply_length_budget`**:
   Accept `requirements: Sequence[str] = ()`. Sort and prune lowest-relevance bullets while maintaining order of retained items.
5. **`run_agentic_tailoring`**:
   Pass `draft_data` as `previous_draft` to retry call with `temperature=0.2`.
   Pass `requirements` to `apply_length_budget()`.

