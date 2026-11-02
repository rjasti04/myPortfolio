# Intent: Hunter Tailoring Truthfulness and Visible Fallbacks

Status: Draft
Spec: `.claude/specs/2026-10-30-hunter-tailoring-truthfulness.md`
Follows: `.claude/intents/2026-10-27-hunter-tailoring-followups.md` (shipped)

## Goal
A tailored resume must say only what the master supports, and the user must always know what
Hunter really did. Every L2/L3 draft is held to its cited bullets, anything those bullets do not
support reaches the user as a claim to confirm, and a run that fell back to the L1 reorder is
recorded and shown as L1. Tailoring also keeps working on Bedrock models that refuse sampling
parameters.

## Scope
**In** (steps 1 and 2 of the 2026-10-30 review; finding numbers refer to that review):
- #6: Hunter's Converse calls survive a model that refuses `temperature`; `top_p` is removed.
- #5: every fallback carries a reason, is recorded at the level applied and shows on the review card.
- #1: unsupported wording at L2 becomes a claim.
- #2: a bullet may not cite another role or project, and bullets may not be duplicated.
- #3: a technology found only in the skills list becomes a claim.
- #4: the "Achievement" placeholder is removed.

**Out:** see Non-Goals.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner - Hunter is the owner's staff-only job-application tool
- **Problem Statement**:
  - The L2 prompt promises nothing beyond the cited bullets, but only numbers, technologies and
    scope verbs are checked. An invented domain claim passed with no flags.
  - A bullet under one employer can cite another employer's work, and the same bullet can appear twice.
  - Anything in the skills list is allowed in every bullet, so a real skill can land under a job
    where it was never used.
  - An empty model bullet prints as the literal word "Achievement" and passes L2.
  - A dropped draft is saved labelled L2 or L3 with nothing telling the user or the logs why.
  - On a model that refuses `temperature`, every System-key run can silently become L1, and a
    valid personal key fails its save-time probe.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules, no framework.
  - ADR-016: no third-party asset origin.
  - ADR-021: no new Python dependency.
  - ADR-023: prompts, sampling and ceilings stay server-owned; the client gains no control.
  - ADR-032: autonomous mode's waiver of the claims brake is unchanged.
  - The verifier stays deterministic: no model judges a model.
- **Explicit Non-Goals**:
  - The evaluation set and the other quality work: retry design, bullet budget, keyword matching,
    banned-word stems, prompt-injection hardening, bullet lint (#7-#14), and the Argon ideas.
  - The chat path's own `temperature` in `bedrock_service.py`.
  - Schema changes or backfilling existing documents.
  - A retry triggered by claims alone: `_Review.rank` already prefers fewer claims.
  - Changing `SUPPORT_THRESHOLD`.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Unsupported L2 wording is a claim to tick (owner's choice) | Reject the draft; a lower threshold | Nothing unsupported goes out unconfirmed, and a good rewrite is not thrown away. L2 applications with claims wait for review |
| Skills-only technology is a claim with its own `skill_placement` kind (owner's choice) | Keep it allowed; reuse the `technology` kind | Reverses a tested R12 rule on purpose. The separate kind tells the user it is a real skill placed under this job, which `New technology` would misstate |
| A fallback is recorded as L1, with the requested level kept in `verification.tailoring` (owner's choice) | Keep the requested level plus a note | Level, metrics, the package hash and approval rules then describe what is really sent. An L3 request that fell back becomes eligible for autopilot, which is safe because it holds only the master's own sentences |
| Retry once without sampling on a `ValidationException` that names a sampling parameter | A table of model capabilities; dropping `temperature` everywhere | Users can name any model, so a table rots. Older models keep their tuned temperatures |
| No in-memory record of which models refuse sampling | A per-model cache | A refused call returns quickly, and a cache of user-named ids needs bounding for little gain |
| The probe sends no sampling at all | The same retry | The probe needs no tuning, and its document call reads any `ValidationException` as "no documents" |
| Cross-section citation rejects at L2 and is a claim at L3 | Reject at both | L2 forbids going beyond the cited bullets; L3 allows inference, surfaced for confirmation |
| Keep the positional match in `assemble` (this changes the review's suggested fix) | Remove it | The section rule now catches a misplaced cited bullet, L2 rejects an uncited one and L3 makes it a claim. Removing it only turns loose but correct answers into fallbacks |
| Blank model bullets are dropped; a draft with none left is a schema failure | Reject on any blank; keep a placeholder | One blank must not cost the draft, but an answer with no usable bullets must not pass as a rewrite of unchanged master bullets |
| Word support ignores trailing punctuation and common suffixes | Exact words | At L2 "matches the job's language" is the point of the level, so "second." and "migrating" must not read as unsupported |
| New intent/spec pair | Amend the 2026-10-27 pair | That pair is shipped; this is a distinct change to the verifier |

## Assumptions
- **Production model:** `HUNTER_MODEL_ID` in production is unknown; `.env` was not read. The fix
  does not depend on it, but #6's urgency does.
- **Bedrock's refusal text:** the retry assumes a Converse `ValidationException` names the refused
  parameter. Tests use stubs, so one live call on a current model is an owner's step after merge.
  The API reference covers the Messages API; Converse is assumed to behave the same way.
- **Claim volume:** real L2 runs will show more claims, especially on summaries. The volume cannot
  be measured without the evaluation set, and the 60% threshold is reused unchanged.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: not touched; `verification` is an existing JSON column
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: a small review-card notice; `npm test` enforces the size budget.
- **API Cost / Rate Limits**: a model that refuses sampling costs one quick extra refused request
  per call. No other call is added.
- **Security / Authentication**:
  - The verifier is the brake autopilot relies on, so `security-reviewer` runs.
  - More claims can only hold more applications for review, except in autonomous mode, where a
    flagged document may still go and is logged (ADR-032).
  - An L3 request that fell back to L1 can now be auto-approved; it contains only master sentences.
  - Fallback labels are server constants rendered as text. Logs carry reason codes and exception
    types, never resume or job text.
- **Behaviour**:
  - Existing documents keep their stored level, and the review card must tolerate a missing
    `tailoring` key.
  - After a fallback, the re-tailor control must preselect the level the user asked for, or a retry
    would quietly stay at L1.
