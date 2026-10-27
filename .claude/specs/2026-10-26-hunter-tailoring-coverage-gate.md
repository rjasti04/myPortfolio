# Technical Specification: Hunter Tailoring Coverage Gate & Length Budget

**Related Intent**: `.claude/intents/2026-10-26-hunter-tailoring-coverage-gate.md`
**Target Audience**: Owner
Status: Draft

---

## Requirements & Acceptance Criteria

Constants, all in `server/services/hunter/tailor.py`:

| Constant | Value |
| :--- | :--- |
| `TOTAL_BULLET_BUDGET` | 20 |
| `HERO_ROLE_BULLETS` | 6 |
| `ROLE_BULLETS` | 4 |
| `OLD_ROLE_BULLETS` | 2 |
| `PROJECT_BULLETS` | 3 |
| `OLD_ROLE_YEARS` | 8 |
| `MAX_HERO_ROLES` | 2 |

- **R1 - `STOPWORDS` is public.**
  - `verify.STOPWORDS` exists, and `verify._content_words` and `tailor._IGNORED_WORDS` use it.
  - Check: `grep -rn --exclude-dir=.venv "_STOPWORDS" server tests` returns nothing.

- **R2 - The parse fallback never retries a failed user key.**
  - In `documents.ensure_parsed`'s `call(target)`, a `BedrockKeyError` from the document call is re-raised before the plain-text fallback.
  - Every other exception still falls back to the text as before.
  - Check: a new test in `tests/backend/integration/test_hunter_ai_key_routing.py` uses an active user key and `bedrock["fail"] = "ai_key_throttled"`, then calls `POST /api/hunter/documents/{id}/parse`. It asserts:
    - the response is 429 `ai_key_throttled`;
    - exactly one new `converse_json` call was made, and it carried `documents`.
  - Check: a test proves that a non-key exception on the document call still makes the text call. Use an existing test if one covers it, otherwise add one.

- **R3 - One banned-word list, scanned against its sources.**
  - `BANNED_AI_WORDS` includes `"comprehensive"`.
  - The forbidden-words line in `_COMMON_RULES` is generated from `sorted(BANNED_AI_WORDS)`.
  - `banned_words_in(master, resume) -> list[str]` returns the sorted banned words that some output bullet contains, as whole words, case-insensitive, when its cited source texts do not.
  - Checks, as unit tests:
    - every word in `BANNED_AI_WORDS` appears in `_COMMON_RULES`;
    - a bullet "Leveraged Kafka." citing a source without "leveraged" gives `["leveraged"]`;
    - a master bullet carried over verbatim that itself contains "leveraged" gives `[]`.

- **R4 - Length budget.**
  - `bullet_budget(master, hero_ids=(), now_year=None) -> dict[str, int]` maps every experience and project id to a cap:
    - hero roles get `HERO_ROLE_BULLETS`;
    - other roles whose end year is at most `now_year - OLD_ROLE_YEARS` get `OLD_ROLE_BULLETS`;
    - other roles get `ROLE_BULLETS`;
    - projects get `PROJECT_BULLETS`.
  - `now_year` defaults to the current UTC year.
  - Hero roles are the `hero_ids` that exist in the master, at most `MAX_HERO_ROLES`. When there are none, they are the `MAX_HERO_ROLES` roles with the latest end year, ties broken by master order.
  - A role's end year is the last 4-digit year in `end`.
    - An empty `end`, or one matching `present|current|now`, means `now_year`.
    - An `end` that cannot be parsed also counts as recent.
  - `apply_length_budget(resume, budget) -> ResumeStructure` (a deep copy):
    - cuts each section's bullets to its cap, keeping the first ones;
    - while the total is over `TOTAL_BULLET_BUDGET`, drops the last bullet of the lowest-priority section that has more than one bullet. The order is: projects (last project first), then old roles (oldest end year first), then other non-hero roles (oldest first), then hero roles (oldest first);
    - never takes a section that had a bullet below 1.
  - `select_and_reorder` applies `apply_length_budget(…, bullet_budget(master))`.
  - Checks, as unit tests:
    - With 5 roles of 8 bullets each, ending this year, this year, `now_year-3`, `now_year-9` and `now_year-12`, plus 2 projects of 5 bullets:
      - the budget is `{6, 6, 4, 2, 2, 3, 3}`;
      - `apply_length_budget` leaves 20 bullets in total;
      - the two projects are trimmed first.
    - "Present", "", "2019" and "Jan 2014 – Mar 2016" parse to the expected end years.
    - `select_and_reorder` on the 5-role master returns at most 20 bullets in total.

- **R5 - Requirement terms and coverage.**
  - `requirement_terms(jd_profile: dict | None, jd_text: str) -> list[str]` returns a sorted, de-duplicated, lower-cased list of at most 60 terms. It is made up of:
    - `technologies_in(jd_text)`;
    - `technologies_in` of each `hard_requirements` and `primary_stack` entry;
    - each such entry of 1-3 words and at most 40 characters, whitespace-collapsed with trailing punctuation stripped.
    - Terms of length 1 and terms in `_IGNORED_WORDS` are dropped.
  - `coverage(master, resume, requirements, skills_inventory=()) -> Coverage` is a dataclass with these fields:
    - `supported`: the requirements whose term or `TECH_ALIASES` alias, in either direction, appears as a whole word in the master's text (summary, bullets, skills, role titles, project names) or in an inventory skill;
    - `covered`: the `supported` terms that appear in the output's text (summary, bullets, skills, `target_title`);
    - `in_bullets`: the `supported` terms that appear in the output's summary and bullets;
    - `missing`: `supported` minus `covered`;
    - `score`: `len(covered)/len(supported)`, or 1.0 when nothing is supported;
    - `bullet_score`: the same ratio for `in_bullets`.
  - `Coverage.to_json()` returns those six keys, with each list sorted and each score rounded to 3 decimal places.
  - Checks, as unit tests:
    - a term only in the inventory is supported;
    - a JD term the candidate lacks is neither supported nor missing;
    - JD "Kubernetes" against a resume with "k8s" is covered;
    - with nothing supported, `score == 1.0`.

- **R6 - The LLM critic is gone.**
  - `CRITIC_PROMPT` and `critic_and_polish` are removed.
  - The happy path of `run_agentic_tailoring` makes exactly 3 model calls: decompose, blueprint and synthesis. That is when the first draft has `verify` status not rejected, no banned words, and an empty evidence gap.
  - The **evidence gap** is the `supported` terms that appear in the master's bullets or summary but not in the draft's summary or bullets.
  - Check: a unit test counts the calls and asserts that no system prompt contains "auditor".

- **R7 - One retry, then keep the best draft.**
  - A retry happens when the first draft is rejected by `verify`, has banned words, or has an evidence gap.
    - Exactly one more synthesis call is made.
    - Its prompt contains `FEEDBACK FROM PREVIOUS DRAFT`, which lists the `verify` violations, the banned words, and the gap terms.
  - Among the drafts `verify` did not reject, the one with the highest key `(no banned words, score, bullet_score, -len(claims))` is kept.
  - The model's call function raises `BedrockKeyError`, `AIKeyFailed`, `BudgetExhausted` or `SlotUnavailable` (matched by type name, as today). These propagate from every pass, including the retry, and are never swallowed.
  - Checks, as unit tests:
    - a first draft that drops "kafka" leads to exactly 4 calls; the 4th prompt contains "kafka" under the feedback heading; the retry draft is returned;
    - `BudgetExhausted` raised on the retry propagates.

- **R8 - The L1 floor.**
  - `run_agentic_tailoring` returns the L1 baseline, with `target_title` set, in either case:
    - no draft is accepted;
    - the best draft's `(score, bullet_score)` is strictly below the baseline's.
  - The baseline is `select_and_reorder(master, jd_text, skills_inventory)`.
  - Check: a unit test where both drafts verify but leave out a supported term the baseline keeps returns bullets identical to the baseline's.

- **R9 - The budget reaches the prompt and the output.**
  - The synthesis prompt includes `BULLET BUDGET` followed by the JSON of `bullet_budget(master, hero_ids)`, where `hero_ids` are the blueprint's `hero_roles`.
  - `_COMMON_RULES` asks for at most the budget's bullets per ref, and never more than 8.
  - Every draft is passed through `apply_length_budget` before it is scored.
  - Check: a unit test asserts `BULLET BUDGET` is in the synthesis prompt, and that a draft of 10 bullets for a hero role comes back with 6.

- **R10 - Outcome type.**
  - `run_agentic_tailoring` returns `TailoringOutcome(resume: ResumeStructure, target_title: str | None, requirements: list[str])`.
  - `applications._model_tailoring` returns it.
  - Check: unit tests unpack it; `ruff check` passes.

- **R11 - Coverage is persisted.**
  - In `tailor_application`, for level ≥ 1, `verification_json["coverage"] = tailor.coverage(master_struct, output_struct, requirements, inventory).to_json()`, computed on the final `output_struct`, which may be the L1 fallback.
  - `requirements` is the outcome's at L2/L3, and `tailor.requirement_terms(None, posting.jd_text)` at L1 or on any L1 fallback.
  - Level 0 stores no `coverage` key.
  - Check: an integration test tailors at L2 with the `bedrock` fixture, then reads the tailored `HunterDocument.verification`, by API or DB. It asserts:
    - the six keys exist;
    - `0.0 <= score <= 1.0`.

- **R12 - Docs.**
  - `docs/BACKEND.md` (the `verify.py`, `tailor.py` row) and `docs/API.md` (the `POST /hunter/applications/{id}/tailor` row) describe the deterministic coverage gate, the length budget and `verification.coverage`.
  - `.claude/specs/2026-10-26-hunter-elite-ai-tailoring.md` gets a note that its R1 Pass 4 critic is superseded by this spec.
  - Check: `python3 scripts/check_docs.py` passes.

- **R13 - Gates.**
  - `ruff check server tests` is clean.
  - `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55` has 0 failures.

---

### Readings fixed during implementation
These are not new requirements. They settle points R4-R10 left open.

- **How `apply_length_budget` reads tiers:** it reads each section's tier from its cap.
  - `HERO_ROLE_BULLETS` means hero, `OLD_ROLE_BULLETS` means old, any other cap means a regular role.
  - So these constants must stay distinct.
  - An id missing from the budget is capped at 8; a cap below 1 counts as 1.
- **Ties in trimming:** within a tier, equal end years drop the later role first.
- **Ties between drafts:** the first draft is kept.
- **`TOTAL_BULLET_BUDGET`:** counts experience and project bullets only, not the summary.
- **Drafts that fail the schema:** one whose `assemble` fails the schema returns the L1 baseline without a retry.
- **Requirements on the floor path:** the R8 floor's outcome carries the decomposition's `requirements`.
- **`TailoringOutcome`:** is a `NamedTuple`.
- **The baseline's headline:** it keeps the master's `target_title` when the model gives none.

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA
  - [x] Backend API (`server/services/hunter/{tailor,verify,applications,documents}.py`)
  - [ ] Database Schema
  - [ ] CI/CD & Deploy
- New flow in `run_agentic_tailoring`:
  1. decompose
  2. blueprint (gives `target_title`, `hero_ids`, the budget and `requirements`)
  3. baseline = L1
  4. draft = budget(assemble(synthesis))
  5. review the draft: `verify`, coverage, banned words, evidence gap
  6. retry once if needed
  7. pick the best draft, apply the L1 floor, and return a `TailoringOutcome`
- A synthesis failure keeps today's fallback: the single-turn `build_prompt` call, then the baseline.

## 2. API Contract & Schemas
- **Route**: `POST /api/hunter/applications/{id}/tailor`. Unchanged request. Guard tier unchanged: staff (`require_superuser`).
- **Response Model**: unchanged.
  - `verification` is already `dict[str, Any]` (`server/schemas/hunter.py:523`).
  - The tailored document's `verification` gains `coverage: {supported, covered, in_bullets, missing: list[str], score, bullet_score: float}`.
  - This is additive, and no client reads it yet.
- **Error Responses**: unchanged. R2 keeps the existing mapping (`budget.as_http`: 429 for a throttled key, 502 for other key codes).

## 3. Database Schema & Migration Plan
- None. `verification` is an existing JSON column, and no model changes.

## 4. Frontend Implementation & DOM Contract
- None in this task. When a later UI renders `coverage` terms, they are JD-derived text and must be set via `textContent` or `DOMPurify.sanitize()`.

## 5. Security & Rate Limiting Review
- [x] No rate-limit, auth, token, CSP or secret change. `security-reviewer` is not required (intent §4).
- [x] No secrets logged or returned. Stored coverage terms are only those found in the candidate's own resume text.
- [x] No inline-script change.
- [x] The user-key isolation of ADR-030 is preserved. R2 removes a same-key retry; R7 propagates key errors.

## 6. Verification & Test Plan
| R-ID | Proven by |
| :--- | :--- |
| R1 | the grep in R1; `tests/backend/unit/test_hunter_verify.py` still passes |
| R2 | new integration test in `test_hunter_ai_key_routing.py` + the existing or new text-fallback test |
| R3 | unit tests in `tests/backend/unit/test_hunter_tailor.py` |
| R4 | unit tests in `test_hunter_tailor.py` |
| R5 | unit tests in `test_hunter_tailor.py` |
| R6 | unit test in `test_hunter_tailor.py` (replaces `test_run_agentic_tailoring_full_loop` / `test_critic_flags_banned_ai_words`) |
| R7 | unit tests in `test_hunter_tailor.py` (replaces `test_run_agentic_tailoring_retry_on_critic_failure`) |
| R8 | unit test in `test_hunter_tailor.py` |
| R9 | unit test in `test_hunter_tailor.py` |
| R10 | unit tests + ruff |
| R11 | integration test (in `test_hunter_ai_key_routing.py` or the existing tailoring integration file) |
| R12 | `python3 scripts/check_docs.py` |
| R13 | `ruff check server tests`; `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55` |

```bash
server/.venv/bin/ruff check server tests
PYTHONPATH=. server/.venv/bin/pytest -q -n auto --dist worksteal --cov=server --cov-fail-under=55
python3 scripts/check_docs.py
```

## Delivery plan
1. **`backend-implementer`**: R1-R11.
   - Files: `server/services/hunter/verify.py`, `tailor.py`, `applications.py`, `documents.py`, `tests/backend/unit/test_hunter_tailor.py`, `tests/backend/integration/test_hunter_ai_key_routing.py`.
   - Also any integration test whose Bedrock stub only needs its critic branch removed (optional; dead branches may stay).
   - Existing tests that assert the critic or the old call counts are rewritten to the new rules, not deleted.
2. **Orchestrator**: R12, the superseded note in `.claude/specs/2026-10-26-hunter-elite-ai-tailoring.md`. Disjoint from step 1.
3. **`docs-implementer`**: R12, `docs/BACKEND.md` and `docs/API.md`. Runs after step 1, against the final names.
4. **Orchestrator**: R13 and `python3 scripts/check_docs.py --fix --show-tokens`, then `verify`.
