# Technical Specification: Hunter — re-tailor, correct, reopen and undo on the board

**Related Intent**: `.claude/intents/2026-10-22-hunter-board-corrections.md`
**Amends**: `.claude/specs/2026-10-03-hunter.md`. R82 gains corrections, the
un-apply exception and Back to review. §2.4 and §2.4a are unchanged.
**Target Audience**: Owner
**Status**: Approved ("Proceed", 2026-10-22); in implementation

Terms used below:
- **POST**: the post-submission statuses `{submitted, responded, interviewing, offer,
  rejected, withdrawn}`.
- **Correction**: a user move from `f` to `t` where `f ∈ POST` and `t ∉
  TRANSITIONS[f]`.

---

## Requirements & Acceptance Criteria

| ID | Requirement (one observable outcome) | Deterministic check |
| :--- | :--- | :--- |
| R1 | `states.CORRECTIONS` exists. For every `s ∈ POST` it maps `s` to `POST − {s} − TRANSITIONS[s]`. It adds `submitted → awaiting_submission`, `skipped → queued` and `failed → queued`. `TRANSITIONS` and `PHASE2_TRANSITIONS` are byte-for-byte unchanged | `test_hunter_states.py`: the existing frozen-table tests pass unchanged, and a new test pins `CORRECTIONS` |
| R2 | No actor's `states.allowed_moves()` and no `is_allowed()` result includes a correction. A mail suggestion, `record_outcome` or the worker cannot make one | Unit test over actors `user`, `system`, `mail`, `worker`. An API test: `POST /outcome {outcome:"responded"}` on an `offer` row → 409 |
| R3 | `POST /re-tailor` works from Applying. `POST /applications/{id}/tailor` from `awaiting_submission` or `awaiting_verification` succeeds: the ledger shows `→ ready_for_review → queued → tailoring → ready_for_review`. The first step clears `approved_snapshot_sha256`, `approved_at`, `approved_by` and `scheduled_at`, and sets `executor` back to `user`. `allowed_actions` includes `tailor` in both statuses | Integration test in `test_hunter_corrections.py`. `test_allowed_actions`-style assertion |
| R4 | `allowed_moves` comes from the server. It contains everything it contains today. It adds `ready_for_review` from `awaiting_submission`/`awaiting_verification`, every `CORRECTIONS[s]` target, and `awaiting_submission` from `submitted` **only** when `submitted_via == "user"` and `submission_proof.method == "user_reported"` (security review: the proof's `method` can be written by the worker, `submitted_via` cannot). It never contains `scheduled`, `submitting` or `tailoring` | `test_hunter_modes.py::test_allowed_moves_follow_the_state_machine`, updated and parametrized over every status. A `submitted` row with `method: "auto"`, one with `"user_resolved_uncertain"`, and one with `submitted_via: "auto"` but `method: "user_reported"` all exclude `awaiting_submission` |
| R5 | `POST /move` performs any `allowed_moves` target through `pipeline.transition(..., allowed=…)`. A target outside `allowed_moves` stays 409 `move_not_allowed`. Every move event carries `details.via = "board"` | API tests: `offer → interviewing`, `rejected → submitted` and `skipped → queued` each answer 200. `discovered → offer` → 409 |
| R6 | Timestamps follow a correction. The `{f}_at` column of the status left is cleared when `f ∈ OUTCOMES`. `{t}_at` keeps its existing value, or is set to now when `t ∈ OUTCOMES` and the column is null | Test: `interviewing → offer → interviewing` leaves `offer_at` null and `interviewing_at` at its first value |
| R7 | The follow-up comes back after a correction to `submitted`. `follow_up_due_at` becomes `submitted_at + follow_up_after_days × (follow_up_count + 1)`, unless `follow_up_dismissed_at` is set or `follow_up_count ≥ 2` | Test in `test_hunter_followups.py` |
| R8 | Un-apply (`submitted → awaiting_submission`, user-reported only) does two things. It clears `submitted_at`, `submitted_via`, `submitted_document_id`, `submitted_document_sha256`, `submission_proof`, `confirmation`, every `submitted_answers_*` column and `follow_up_due_at`, and resets `follow_up_count` to 0. It also keeps `document_id`, the approval and the document lock, so "I applied" works again straight away | Test: un-apply, then `POST /applied` → 200 and a freshly sealed snapshot |
| R9 | `POST /applications/{id}/undo {version}` reverses the application's latest event, or answers 409 `undo_not_available`. The event is reversed only when all of these hold: (a) it is a `transition` by actor `user`; (b) it carries `details.via ∈ {"board","skip"}`; (c) it is ≤ 10 minutes old; (d) its `to_status` equals the current status; (e) its `(from → to)` pair is in `UNDOABLE`. `UNDOABLE` holds: any POST-to-POST pair except un-apply; `{discovered, filtered_out, needs_input, ready_for_review, awaiting_submission} → skipped`; `{filtered_out, needs_input, ready_for_review, skipped, failed} → queued`. The version check works as on every other route (409 `version_conflict`) | Parametrized API tests: each condition failing alone → 409 `undo_not_available`; an `awaiting_submission → ready_for_review` move → 409; un-apply → 409 |
| R10 | A successful undo moves to `from_status` with `details.via = "undo"`. It restores the `block_reason` the undone move cleared, which every board move and skip records as `details.prior_block_reason` (amended after verification: the ledger's `reason_code` mixes block reasons with move reasons such as `user_skipped` and `unscheduled`, and a status entered by the autopilot with `consent_expired` would have lost its block), and applies R6/R7 when the pair is a correction. An undo is itself not undoable | Test: `needs_input(jd_text_required) → skipped → undo` gives `needs_input`, `block_reason = "jd_text_required"`, and then `allowed_actions` has no `undo`; `ready_for_review(consent_expired)` → skip or requeue → undo gives `block_reason = "consent_expired"` |
| R11 | `/skip` records `details.via = "skip"`. `ApplicationDetailOut.allowed_actions` contains `undo` exactly when R9 would succeed, and `reopen` when the status is in `{skipped, failed, rejected, withdrawn}` and `allowed_moves` is non-empty | API tests on the detail response after a skip, after a move and after 11 minutes (`created_at` backdated) |
| R12 | Metrics replay the ledger in `(created_at, id)` order and keep an effective path for each application. A correction truncates the path to the last occurrence of its `to` status, or replaces the last entry when there is none. The funnel, `response_rate`, ghosting and group rates come from the effective paths. With no correction events, every figure equals the current algorithm's | `test_hunter_metrics.py`: an existing fixture unchanged; `submitted → responded → (correction) submitted` counts as not responded; un-apply drops the submission; `interviewing → rejected → (correction) withdrawn` stays responded |
| R13 | On the board, a "Move to" whose target leaves Applied for Applying (un-apply) asks for confirmation first. The confirmation says the submission record and the saved answers snapshot will be removed. Closing moves keep their existing confirmation | `frontend/tests/hunter-board.test.js` |
| R14 | After a successful board move whose response `allowed_actions` includes `undo`, the board shows a message "Moved {title} to {status}." with an **Undo** button, in a persistent slot above the columns. Undo posts `/undo` with the response's `version`, reloads, and announces "Move undone." A 409 shows the server's message in the same slot | `hunter-board.test.js` / `hunter-home.test.js` (jsdom) |
| R15 | The review card renders an **Undo last move** button when `allowed_actions` includes `undo`. It also renders a **Reopen** form ("Reopen as" `<select>` from `application.allowed_moves` + button) when it includes `reopen`. Both go through the card's existing `act()`. The labels and the `undo_not_available` message live in `hunter-labels.js`/`hunter-api.js` | `frontend/tests/hunter-review.test.js` |
| R16 | Docs describe the new rules: `docs/API.md` (`/move`, `/undo`), `docs/BACKEND.md` (states, corrections, metrics replay), `docs/JAVASCRIPT.md` (board/review), `docs/TESTING.md` counts | Reading; `python3 scripts/check_docs.py` passes |
| R17 | All gates pass | `ruff check server tests`; `PYTHONPATH=. pytest`; `npm run lint`; `npm test`; `python3 scripts/check_docs.py`; `python3 scripts/check_csp_hashes.py` |

---

## 1. Architectural Impact & Component Overview
- **Impacted layers**: [x] Frontend SPA (`frontend/js/hunter/`) · [x] Backend API · [ ] Database · [ ] Worker
- **Backend**:
  - `server/services/hunter/states.py`: adds `POST_SUBMISSION`, `CORRECTIONS` and
    `UNDOABLE` (data only; standard library only, R48 holds).
  - `server/services/hunter/applications.py`:
    - `TAILORABLE` gains the two Applying statuses.
    - The `tailor_application` path clears the approval.
    - `allowed_moves` and `allowed_actions` change as in R4 and R11.
    - `move` applies the correction values.
    - Adds `undo`, `_undo_target` and `_correction_values`.
    - `skip` records `via`.
  - `server/services/hunter/metrics.py`: replaces the event loop with the path replay.
  - `server/routes/hunter_automation_routes.py`: adds the `/undo` route.
  - `server/schemas/hunter_automation.py`: adds `UndoIn {version: Optional[int]}`.
- **Frontend**:
  - `hunter-board.js`: un-apply confirmation; passes the move response to `onMoved`.
  - `hunter-pipeline.js`: undo slot.
  - `hunter-review.js`: `undo` and `reopen` builders, added to `ACTION_ORDER`.
  - `hunter-api.js`: the `undo_not_available` message.

## 2. API Contract & Schemas
| Route | Guard | Body | 200 | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `POST /api/hunter/applications/{id}/undo` (new) | Router-level `require_superuser` (as every `hunter_automation_routes` route), plus ownership through `_owned` (another user's id → 404) | `{"version": int \| null}` | `ApplicationDetailOut` | 409 `undo_not_available`, 409 `version_conflict` |
| `POST /api/hunter/applications/{id}/move` (changed) | Unchanged | Unchanged | Unchanged | Unchanged codes; more targets are allowed (R4) |
| `POST /api/hunter/applications/{id}/tailor` (changed) | Unchanged | Unchanged | Unchanged | No longer 409 from `awaiting_submission` / `awaiting_verification` |

`allowed_actions` vocabulary gains `undo` and `reopen`. There is no new response field.

## 3. Database Schema & Migration Plan
None. Every column used already exists, and no CHECK constraint ties `status` to
`submitted_at`. `ck_hunter_applications_scheduled_approved` is not affected, because
no correction enters `scheduled` or `submitting`.

## 4. Frontend Implementation & DOM Contract
- **Board un-apply confirmation**: `confirmFirst({ title: "Move back to Applying?",
  body: "This removes the record that you applied and the saved copy of the answers.
  The tailored resume stays.", confirmLabel: "Move back" })`.
- **Undo slot**: a `div.hunter-msg-slot` with `role="status"` above `.hunter-board-columns`,
  rendered by `hunter-pipeline.js`. Its Undo `button` is labelled "Undo: move {title}
  back". The text goes in via `textContent`, and the slot is emptied on the next load
  that isn't the undo itself.
- **Review card**:
  - `undo` builds a plain button.
  - `reopen` builds `form.hunter-form--inline` with `field("Reopen as", select)`, where
    each option label comes from `statusLabel`.
  - Neither uses colour alone to convey meaning.
- No new CSS tokens; existing classes only. No inline script, so no CSP hash changes.

## 5. Security & Rate Limiting Review
- **Endpoints**: the new endpoint uses the same superuser guard and owner check as
  `/move`. It writes only the caller's own row, through the CAS in `pipeline.transition`.
- **Un-apply**: it nulls the caller's own sealed snapshot columns, so no key material is
  touched. The ledger is append-only, so both transitions stay on record.
- **User-controlled output**: none new. Titles go through `textContent`, as today.
- **Rate limits**: unchanged. The `security-reviewer` pass is limited to the new route
  and the un-apply data removal.

## 6. Verification & Test Plan
| R | Proof |
| :--- | :--- |
| R1, R2 | `tests/backend/unit/test_hunter_states.py` (new tests; existing ones unchanged) + `test_hunter_corrections.py::test_outcome_cannot_correct` |
| R3 | `tests/backend/integration/test_hunter_corrections.py::test_retailor_from_applying[awaiting_submission, awaiting_verification]` |
| R4 | `tests/backend/integration/test_hunter_modes.py::test_allowed_moves_follow_the_state_machine` (updated) + `test_hunter_corrections.py::test_unapply_only_when_user_reported` |
| R5, R6 | `test_hunter_corrections.py::test_corrections_move`, `::test_correction_timestamps` |
| R7 | `tests/backend/integration/test_hunter_followups.py::test_correction_to_submitted_restores_follow_up` |
| R8 | `test_hunter_corrections.py::test_unapply_then_apply_again` |
| R9, R10, R11 | `test_hunter_corrections.py::test_undo_*` (parametrized) |
| R12 | `tests/backend/integration/test_hunter_metrics.py::test_corrections_*` + existing metrics tests unchanged |
| R13, R14 | `frontend/tests/hunter-board.test.js`, `frontend/tests/hunter-home.test.js` |
| R15 | `frontend/tests/hunter-review.test.js` |
| R16, R17 | `check_docs.py`, `check_csp_hashes.py`, ruff, pytest, `npm run lint`, `npm test` |

## Delivery plan
1. **Backend** (`backend-implementer`), closing R1–R12.
   - Files: `states.py`, `applications.py`, `metrics.py`, `hunter_automation_routes.py`,
     `schemas/hunter_automation.py`, `tests/backend/unit/test_hunter_states.py`,
     `tests/backend/integration/test_hunter_corrections.py` (new),
     `test_hunter_modes.py`, `test_hunter_followups.py`, `test_hunter_metrics.py`.
2. **Frontend** (`frontend-implementer`), closing R13–R15. It can run in parallel with
   step 1, because §2 fixes the interface.
   - Files: `hunter-board.js`, `hunter-pipeline.js`, `hunter-review.js`,
     `hunter-api.js`, `hunter-labels.js` (if a label is needed),
     `frontend/tests/hunter-board.test.js`, `hunter-home.test.js`,
     `hunter-review.test.js`.
3. **Docs** (`docs-implementer`), closing R16.
   - Files: `docs/API.md`, `docs/BACKEND.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md`.
4. **Orchestrator**: runs the `testing` gates and `check_docs.py --fix`, then the
   `security-reviewer` on step 1's route and un-apply, then `verify`, closing R17.
