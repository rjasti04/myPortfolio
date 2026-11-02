# Technical Specification: Hunter Tailoring Truthfulness and Visible Fallbacks

**Related Intent**: `.claude/intents/2026-10-30-hunter-tailoring-truthfulness.md`
**Target Audience**: Owner
Status: Draft

---

## Requirements & Acceptance Criteria

**Model compatibility (#6)**
- **R1** System key: when `converse` raises a `ValidationException` whose message names `temperature`, `top_p`, `topP` or sampling, `converse_json` retries exactly once with neither `temperature` nor `topP` in `inferenceConfig`, and returns that answer. Any other `ValidationException` is not retried.
- **R2** User key: the same retry happens before error mapping, so the first refusal raises no `BedrockKeyError`. A refusal on the retry still maps to its `ai_key_*` code.
- **R3** `probe_key` sends no sampling parameter on either call, so a sampling-refusing model passes call 1 and is not reported as unable to read documents.
- **R4** `top_p` no longer exists on `converse_json`, on `call_fn` in `_model_tailoring`, or in `synthesize_bullets`' call. Decompose, blueprint, synthesis and single-turn temperatures are unchanged.

**Visible fallbacks (#5)**
- **R5** `TailoringOutcome.fallback_reason` is `None` when a model draft is kept. Otherwise it is `model_failed` (synthesis and the single-turn prompt both failed), `invalid_answer` (the first draft failed the schema), `failed_verification` (no draft was accepted) or `coverage_floor` (the best draft covered less than L1). `tailor.FALLBACK_REASONS` lists all four.
- **R6** In `tailor_application`, an exception from `_model_tailoring` other than a budget refusal or `HTTPException` gives `model_failed`, and a model draft rejected at line 496's check gives `failed_verification`.
- **R7** After any fallback, `document.rewrite_level`, `application.rewrite_level`, the `ready_for_review` event's `rewrite_level` and `verification.level` are all `1`; the output is verified at level 1; and `tailor.package_sha256(document.sha256, application.rewrite_level, claims, plan) == application.package_sha256`.
- **R8** For a requested level of 2 or 3, `document.verification["tailoring"]` is `{"requested_level", "applied_level", "fallback_reason"}`, and `PackageOut.verification` includes it. Levels 0 and 1 have no such key.
- **R9** An L3 request that fell back passes `autopilot`'s rewrite-level check, since its stored level is 1.
- **R10** A fallback logs one `hunter_tailoring_fell_back` event with `user_id`, `requested_level` and `reason`. A swallowed decompose, blueprint, synthesis or retry failure logs `hunter_tailoring_pass_failed` with `step` and the exception type. Neither event contains resume or job text.

**Truthfulness (#1-#4)**
- **R11** At L2, a sentence with under `SUPPORT_THRESHOLD` of its content words in the cited bullets produces a claim with reason `not_in_source` and status `flagged`: "Reduced fraud losses for regulated banking clients with caching" citing a caching bullet is flagged.
- **R12** Word support uses only the cited bullets plus the `TECH_ALIASES` forms of their technologies, at L2 and L3. It ignores trailing punctuation and matches `-s`, `-es`, `-ed` and `-ing` forms (`process`/`processes`, `migrated`/`migrating`), without stripping a word ending in `ss`. A faithful rewrite still passes at L2 with no claims.
- **R13** At L2, a non-summary bullet citing a bullet from another section rejects with `cross_section_source:<bullet id>`. At L3 each of its sentences is a claim whose reason includes `cross_section_source`. Summary bullets may cite any section. A bullet citing the summary from a role counts as cross-section.
- **R14** At L2 and L3, two role or project bullets with the same normalised text (case, spacing, trailing punctuation) reject with `duplicate_bullet:<bullet id>`, unless the master holds at least as many copies. The summary is not compared. L1 is unchanged.
- **R15** A technology absent from the cited bullets but in the skills list or `skills_inventory` is flagged with kind `skill_placement`, giving a claim whose reason contains it. One in neither stays kind `technology`. Numbers are checked against the cited bullets only. The test `test_l2_the_skills_inventory_counts_as_a_source` is replaced to assert this.
- **R16** Blank model bullets are dropped from the summary, experience and projects, and "Achievement" no longer appears in `tailor.py`. `assemble` raises `TailoringRejected("schema")` when the answer leaves no role or project bullet at all.
- **R17** `_COMMON_RULES` tells the model to cite only its own role or project, with the summary free to cite any, and `_Review.feedback()` explains `cross_section_source` and `duplicate_bullet` in plain words.

**Review card**
- **R18** A package whose `verification.tailoring.fallback_reason` is set shows one `warn` message naming the requested level, the applied level and the reason, rendered as text. A package without it, including an older document with no `tailoring` key, shows nothing.
- **R19** After a fallback, the re-tailor form's level control preselects `requested_level`; otherwise it keeps `application.rewrite_level`.
- **R20** `claimReasons` gives readable labels for `skill_placement` and `cross_section_source`, and a test proves every `tailor.FALLBACK_REASONS` value has a label in `hunter-labels.js`.

**Docs and gates**
- **R21** `docs/SECURITY.md`, `docs/BACKEND.md`, `docs/API.md`, `docs/TESTING.md`, the rewrite-level ADR and `verify.py`'s docstring describe the new rules, and no doc still says the skills inventory counts as a source.
- **R22** All gates in §6 pass, and `verifier` returns `Final status: PASS`.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/hunter-review.js`, `hunter-labels.js`)
  - [x] Backend API (`server/services/bedrock_service.py`, `server/services/hunter/{verify,tailor,applications}.py`)
  - [ ] Database Schema
  - [ ] CI/CD & Deploy

```python
# bedrock_service.py: shared by both call paths
def _converse_tolerant(converse, request):
    try:
        return converse(**request)
    except ClientError as exc:
        if not _refuses_sampling(exc):
            raise
    return converse(**_without_sampling(request))
```
- System key: `await asyncio.to_thread(_converse_tolerant, self.client.converse, request)`.
- User key: `_converse_with_key` calls `_converse_tolerant` inside its existing `try`, so mapping is unchanged for everything else.

```python
# tailor.py
class TailoringOutcome(NamedTuple):
    resume: ResumeStructure
    target_title: Optional[str]
    requirements: list[str]
    fallback_reason: Optional[str] = None
```
Each early return uses `fallback._replace(fallback_reason=...)`.

`verify()` keeps `skills_inventory`, now used only to tell `skill_placement` from `technology`. It iterates `(section, bullet)` from `iter_bullets(output)` and compares with a `source id -> section` map built from the master.

---

## 2. API Contract & Schemas
- **Route**: no new route. `GET` application detail and the tailor responses keep their shape.
- **Authentication**: unchanged (`get_current_user`, staff-only).
- **Response**: `PackageOut.verification` is already `dict[str, Any]`. It gains:
  ```python
  "tailoring": {"requested_level": 3, "applied_level": 1, "fallback_reason": "coverage_floor"}  # or None
  ```
- **Values**: claim reasons gain `cross_section_source` and the `skill_placement` kind; violations gain `cross_section_source:<id>` and `duplicate_bullet:<id>`.
- **Errors**: none added.

---

## 3. Database Schema & Migration Plan
None. `HunterDocument.verification` is an existing JSON column, and existing rows are not backfilled.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**: `FALLBACK_REASONS` and `fallbackReasonLabel()` in `hunter-labels.js`; `skill_placement` in `FLAG_KINDS`; `cross_section_source` in `CLAIM_REASONS`. `hunter-review.js` adds `renderFallback(pkg)` beside `renderCoverage(pkg)`, using the existing `message(text, "warn")`.
- **State Management**: none added.
- **DOM Sanitization**: labels and levels are rendered as text. No `innerHTML`.
- **Styling**: reuses the `message()` styles, so no new CSS is expected.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits unchanged; no endpoint added.
- [x] No secrets logged; R10 restricts logs to codes and exception types.
- [x] No inline-script change, so CSP hashes are unaffected.
- [x] ADR-023: the retry only removes server-chosen sampling; the client gains nothing.
- [x] `security-reviewer` runs because the verifier decides what autopilot may approve (`autopilot.py:420-423`).

---

## 6. Verification & Test Plan

| R-ID | Proved by |
| :--- | :--- |
| R1, R2, R3 | New tests in `tests/backend/unit/test_bedrock_user_keys.py` with stubbed `ClientError`s |
| R4 | `test_hunter_tailor.py` asserts no `top_p` reaches `call_fn`; `grep -n top_p server/services/bedrock_service.py server/services/hunter/` returns nothing |
| R5 | `test_hunter_tailor.py`, one test per reason plus the success case |
| R6, R7, R8 | `test_hunter_autopilot.py` extends `test_tailoring_model_failure_falls_back_to_l1`; new cases cover a rejected draft and the package hash |
| R9 | `test_hunter_autopilot.py` |
| R10 | Log-capture tests in `test_hunter_tailor.py` and `test_hunter_autopilot.py`, asserting no sample text appears |
| R11-R15 | `test_hunter_verify.py` |
| R16 | `test_hunter_tailor.py`, `test_hunter_token_limits.py`; `grep -n Achievement server/services/hunter/tailor.py` returns nothing |
| R17 | `test_hunter_tailor.py` |
| R18, R19 | `frontend/tests/hunter-review.test.js`, including a hostile-string text check and a package with no `tailoring` key |
| R20 | `frontend/tests/hunter-api.test.js`, `tests/backend/unit/test_hunter_labels_contract.py` |
| R21 | `docs-reviewer`-style check by `verifier`, plus `check_docs.py` |
| R22 | The commands below, then `verifier` |

```bash
npm run lint
npm test
ruff check server tests
PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```

Existing fixtures may need more faithful text where the stricter L2 rules now produce claims. A fixture changes only to stay faithful to its source, never to weaken an assertion.

**Not proven here:** real Bedrock refusal text and real L2 claim volume. Both are stated as assumptions in the intent.

---

## Delivery plan
Sequential, so no two steps share a file at the same time.

1. **Sampling** - `server/services/bedrock_service.py`, `server/services/hunter/applications.py` (`call_fn`), `tailor.py:769`, `tests/backend/unit/test_bedrock_user_keys.py`. Owner: orchestrator. Closes R1-R4.
2. **Verifier** - `server/services/hunter/verify.py`, `tests/backend/unit/test_hunter_verify.py`. Owner: orchestrator. Closes R11-R15.
3. **Tailor** - `server/services/hunter/tailor.py`, `tests/backend/unit/test_hunter_tailor.py`, `test_hunter_token_limits.py`. Owner: orchestrator. Closes R5, R10 (tailor side), R16, R17.
4. **Application flow** - `server/services/hunter/applications.py`, `tests/backend/integration/test_hunter_autopilot.py`. Owner: orchestrator. Closes R6-R9, R10.
5. **Review card** - `frontend/js/hunter/hunter-labels.js`, `hunter-review.js`, `frontend/tests/hunter-review.test.js`, `hunter-api.test.js`, `tests/backend/unit/test_hunter_labels_contract.py`. Owner: orchestrator. Closes R18-R20.
6. **Docs** - `docs/SECURITY.md`, `docs/BACKEND.md`, `docs/API.md`, `docs/TESTING.md`, `docs/ADR.md`. Owner: `docs-implementer`. Closes R21.
7. **Gates and review** - §6's commands, `security-reviewer`, then `verify`. Owner: orchestrator. Closes R22.
