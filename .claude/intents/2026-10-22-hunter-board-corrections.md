# Intent: Hunter — re-tailor, correct, reopen and undo on the board

Status: Approved by owner ("Proceed", 2026-10-22); in implementation

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Hunter is a staff-only tool he uses daily)
- **Problem Statement**:
  Hunter's state machine (`server/services/hunter/states.py`, spec
  `2026-10-03-hunter.md` §2.4) only moves forward, so a slip on the board cannot be
  taken back:
  1. A job in **Applying** (`awaiting_submission`, `awaiting_verification`) cannot be
     re-tailored: `TAILORABLE` (`applications.py:77`) leaves those statuses out.
  2. After **Applied**, a card moved to the wrong column (say Offer instead of
     Interviewing, or Rejected by mistake) cannot go back: the outcome rows are
     forward-only, and `rejected`/`withdrawn` have no moves out at all.
  3. A **Skipped** (or `failed`) job in Closed cannot be reopened: both are terminal.

  The review also found these gaps, which follow from the same forward-only design:
  4. `metrics.py` counts any application that *ever* entered a response state, so a
     mistaken "Responded" inflates the response rate permanently.
  5. Moving back to Applied leaves the follow-up reminder off, because a response
     cleared `follow_up_due_at`, and an outcome's timestamp (say `offer_at`) stays set
     after the move is undone.
  6. The review card offers no action at all on a closed job.
  7. Nothing undoes a move or a skip made a moment ago.

## Goal
A slip on the board costs one click to take back. Re-tailoring is available from
Applying; post-submission cards can be moved to any other post-submission status; a
"marked by me" application can be un-applied; Skipped and Failed reopen to To prepare;
a board move or a skip offers **Undo** for ten minutes. Metrics, follow-ups and outcome
timestamps all reflect the corrected history, not the mistake.

## Scope
- **In**:
  - Re-tailor from `awaiting_submission` and `awaiting_verification`. The approval is
    cleared, and the package then goes through review again.
  - Board "Move to": back to Ready for review from those two statuses.
  - A new `CORRECTIONS` table in `states.py`:
    - any post-submission status (`submitted`, `responded`, `interviewing`, `offer`,
      `rejected`, `withdrawn`) to any other;
    - `submitted` → `awaiting_submission` (un-apply);
    - `skipped` / `failed` → `queued` (reopen).
  - Un-apply only when the submission was user-reported (`submission_proof.method ==
    "user_reported"`). It clears the submission columns and the sealed answers snapshot.
  - `POST /hunter/applications/{id}/undo`, and an `undo` action on the card and the
    board.
  - A "Reopen" form on the review card for closed jobs.
  - Metrics replay corrections. Follow-up and outcome timestamps follow corrections.
- **Out (non-goals)**:
  - No change to `TRANSITIONS` or `PHASE2_TRANSITIONS`: the worker's and the mail
    suggester's moves are unchanged. Corrections are only for the board's Move and Undo.
  - Never un-apply an automatic or uncertain-resolved submission: Hunter really sent it.
  - No drag and drop (R86 stands).
  - No schema change or migration.
  - No change to `scheduled`/`submitting` handling: Unschedule stays the way out of
    `scheduled`.
  - No framework (ADR-001); no new origin (ADR-016).

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Corrections live in a separate `CORRECTIONS` table, applied only through `pipeline.transition(..., allowed=...)` by `move` and `undo` | Widen `TRANSITIONS` or the `user` row | `suggestions.approve` and `record_outcome` also run as actor `user`. A wider table would let a stale mail suggestion pull an Offer back to Responded. The worker also imports `states.py`, and its tables stay frozen (R54). |
| Un-apply only for `user_reported` submissions (owner's choice) | Never; always | Hunter really sent an automatic submission, so un-applying it would make the ledger lie. A manual "I applied" may simply have been a misclick. |
| Reopen goes to `queued` (owner's choice) | `discovered`; the pre-skip status | Matches the existing `filtered_out → queued` requeue. Under an auto mode, the autopilot tailors it, which is what To prepare means. |
| Undo is a separate endpoint that reverses the latest user move or skip within 10 min, and only for pairs whose reverse is consistent | Generic "move to any earlier status" | Undo must not restore a cleared approval: a requeue from Applying clears `approved_*`. The allowlist keeps every undo a state the normal flow could have produced. |
| Undo restores `block_reason` from the event that entered the restored status | Leave it null | `needs_input(jd_text_required)` drives the review card's JD field. Losing it would break the card. |
| Metrics replay the ledger, and a correction truncates the application's effective path | Count the current status only | That keeps funnel windows, ghosting and per-variant rates the same as today when no correction happened. |
| Re-tailoring from Applying keeps the previously approved (locked) document | Delete it | Locked documents are never deleted anywhere else. Retention already handles old documents, and keeping it avoids a new deletion path. |

## Assumptions
- **Undo window: 10 minutes.** Long enough to notice a slip, short enough that a stale
  Undo cannot undo a later decision. Undo is also void as soon as any later event lands.
- **A reopened rejected or withdrawn job stays post-submission.** Correcting a mistaken
  "Rejected" moves it within the post-submission statuses; it never returns to
  pre-submission.
- **Follow-up restored on a move back to `submitted`:** due
  `submitted_at + N × (follow_up_count + 1)` days, unless the reminder was dismissed or
  `follow_up_count ≥ 2`.

## Impacted layers
| Layer | Touched | Notes |
| :--- | :--- | :--- |
| Frontend SPA | Yes | `hunter-board.js`, `hunter-review.js`, `hunter-pipeline.js`, `hunter-labels.js`, `hunter-api.js` |
| Backend API | Yes | `states.py`, `applications.py`, `metrics.py`, `hunter_automation_routes.py`, `schemas/hunter_automation.py` |
| Database | No | No column, constraint or migration |
| Worker | No | `states.py` gains data only; worker tables unchanged |
| Docs | Yes | `docs/API.md`, `docs/BACKEND.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md` |

## Risks
- **Un-apply destroys the sealed answers snapshot.** Mitigated: it is user-reported only,
  the ledger keeps both transitions, and the board asks for confirmation first.
- **Reopening into `queued` under an auto mode spends AI budget.** That is the documented
  meaning of To prepare, and the confirm copy says so.
- **Metric replay changes numbers for existing data.** It does not: without a correction
  event, the replay reproduces today's sets exactly, which a test pins.
