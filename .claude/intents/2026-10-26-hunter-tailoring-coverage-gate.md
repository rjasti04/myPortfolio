# Intent: Hunter Tailoring Coverage Gate & Length Budget

Status: Draft
Spec: `.claude/specs/2026-10-26-hunter-tailoring-coverage-gate.md`

## Goal
A tailored resume is accepted only when deterministic checks show it is at least as
well matched to the job as the candidate's own bullets reordered (L1), and when it
fits about two pages. The AI rewrite is measured, not trusted: the coverage of the
JD requirements the candidate truthfully has is computed, gaps are fed back once,
and the best passing draft wins. Two remaining review findings are closed alongside
it: the resume parser's plain-text fallback must not make a second billed call on a
user key that just failed, and `verify._STOPWORDS` becomes public.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner - Hunter is a staff-only tool he uses to apply for jobs
- **Problem Statement**:
  - The 4-pass pipeline (`tailor.run_agentic_tailoring`) never measures whether the
    output covers the job's requirements. Its only gate is an LLM critic whose
    pass/fail verdict varies between runs. A draft can pass while dropping half of
    the required stack the candidate actually has.
  - There is no total length limit (8 bullets for every role), so a long career runs
    to 3+ pages, which recruiters do not read.
  - `documents.ensure_parsed` catches every exception from the document call,
    including `BedrockKeyError`, and retries with the plain text on the same failing
    user key: a second billed attempt that cannot succeed.
  - `tailor.py` imports the private `verify._STOPWORDS`.

## Scope
**In:**
- A deterministic coverage measure and a recency-weighted length budget in `tailor.py`.
- Together with `verify()` and a banned-word scan, they replace the LLM critic as
  `run_agentic_tailoring`'s acceptance gate.
- At most one retry, with the gaps as feedback; then the best draft is kept. The L1
  reorder is the floor.
- The coverage report is stored in the tailored document's `verification` JSON.
- The parse-fallback fix and the `STOPWORDS` rename.

**Out:** see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-023: prompts, budgets and ceilings stay server-owned; the client sends
    nothing new.
  - The immutable-fact rules (`verify.py`) are unchanged.
  - Coverage only counts a requirement that the master resume or skills inventory
    already evidences. It never adds a keyword the candidate did not list.
  - ADR-030: a user's own key is never retried on the System key. The parse fix makes
    this stricter: it is not retried on the same key either.
- **Explicit Non-Goals**:
  - No UI for the coverage report (backend only; the review card is a later task).
  - No schema or migration change: `verification` is already a JSON column.
  - No change to L0/L1 verification rules, to the tailor API request, or to the
    level semantics.
  - Not included (they were review findings outside this list): token-metering
    accuracy across multiple calls, headline seniority verification, acronym
    dual-forms, Unicode PDF fonts, Skills section placement, and PDF metadata spoofing.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Length budget: about 2 pages, 20 bullets in total, recency-weighted (owner's choice) | 1 page / no total cap | Fits 5-15 years of experience; old roles keep a line each rather than vanishing |
| On a coverage gap: one retry with the missing terms, then keep the best draft that passes, never worse than L1 (owner's choice) | Report only / a strict coverage threshold | Closes gaps for one extra call only when needed; a fixed threshold discards good rewrites when the JD is noisy |
| Remove the LLM critic (owner's choice) | Keep it as advisory | Same result every run, fully unit-testable, 1-2 fewer Bedrock calls per tailoring |
| Coverage stored in `verification.coverage`, backend only (owner's choice) | Show it in the review card now | Keeps the work to one layer |
| Coverage counts only *supported* terms (evidenced by the master or the inventory) | All JD terms | A term the candidate lacks cannot be truthfully added, so it must not lower the score or drive a retry; JD noise drops out by itself |
| Banned words count only when the bullet's cited sources do not already contain them | Count every occurrence | A master bullet that says "orchestrated" is the candidate's own voice, not AI slop |
| The banned-word prompt line is generated from `BANNED_AI_WORDS` | Keep two hand-maintained lists | They had already drifted ("comprehensive") |
| Parse fallback re-raises only `BedrockKeyError` | Re-raise every Bedrock error | The fallback exists for models that cannot read the document block; only a key failure is certain to fail again |
| New intent/spec pair instead of updating `2026-10-26-hunter-elite-ai-tailoring` | Amend that Draft | It is a separate initiative; its R1 "Pass 4 critic" gets a superseded note |

## Assumptions
- Resume dates are free text. A role's end year is the last 4-digit year in `end`;
  an empty `end` or one saying present/current/now means this year. An unparseable
  end counts as recent, so nothing is demoted on a guess.
- Hero roles are the blueprint's `hero_roles` that exist in the master (at most 2),
  else the two roles with the latest end year.
- Requirement terms of one character ("C", "R") are skipped as too noisy to match.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: not touched
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: not touched (JSON column only)
- [x] **Docs**: `python3 scripts/check_docs.py --fix --show-tokens` (BACKEND.md / API.md / TESTING.md)

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: none for the frontend. The gate adds pure-Python
  string scans over a single resume, which take microseconds.
- **API Cost / Rate Limits**: down. Before: 4 calls, 6 on a critic fail. After: 3 calls,
  4 on a gap retry. The parse fix removes a wasted call on a failing user key.
- **Security / Authentication**: no change to auth, tokens, CSP or secrets. The JD is
  untrusted, and the requirement terms derive from it (and from the model's
  decomposition), but only terms found in the candidate's own resume text are
  stored. No UI renders them in this task.
  `security-reviewer` is therefore not required. A later UI must escape them.
- **Quality regression**: the L1 floor means a draft that loses coverage is replaced
  by the candidate's own bullets, never shipped.
