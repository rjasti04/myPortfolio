# Intent: One-click Skip on the Home board, with skipped jobs hidden by default

Status: Approved 2026-10-29 (non-interactive web session: implemented on the stated assumptions)
Spec: `.claude/specs/2026-10-29-hunter-quick-skip.md`
Builds on: `.claude/specs/2026-10-29-hunter-board-filters.md` (the filter bar this adds a toggle to)

## Goal

The owner can mark a job "not interested" straight from the Status board, without
opening it, and find it again later. Every List row and Board card the server lets
him skip gets a one-click **Skip** button. Skipped jobs drop out of the board by
default. A **Show skipped** toggle brings them back, and each skipped job then offers
**Reopen**.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Hunter is staff-only)
- **Problem Statement**:
  - Skipping a job today takes several steps. In List, the owner opens the review
    card, presses Skip and confirms. In Board, he picks "Skipped" in the card's "Move
    to" select, presses Move and confirms. Triaging a page of alert-email jobs means
    doing this for every one.
  - Skipped jobs stay on the board: folded under Closed in List, and in the Board's
    Closed column.
  - The owner asked for a soft delete, "not interested", that is hidden by default,
    can be shown, and can be undone. He asked whether Skip already does this.

## Scope

In:
- A Skip button on each List row and Board card whose `allowed_moves` includes
  `skipped`.
- A Reopen button on each shown skipped job whose `allowed_moves` includes `queued`.
- Skipped jobs hidden from List and Board by default, counts included.
- A "Show skipped" chip toggle in the filter bar, and choosing Status "Skipped" also
  shows them.
- After a quick move: the board's existing message slot with Undo, and focus on the
  next job's quick button.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla modules; reuse `button()`, `send()`, `busy()` and the existing
    undo slot.
  - ADR-016: no new origin.
  - No API, schema or migration change. Skip and Reopen use the existing
    `POST /hunter/applications/{id}/move`, which already checks `allowed_moves`, the
    version and the owner (`require_superuser`).
  - The hidden state lives in the module only, as the other filters do; nothing goes
    into web storage.
- **Explicit Non-Goals**:
  - A separate "not interested" flag or column. Skip already is that soft delete (see
    Decisions); a second flag would duplicate it and need a migration.
  - A hard delete. The record is what stops the same job from being added again.
  - Bulk select and skip.
  - A quick Skip in "Your next steps". Its Undo would show in the board's slot, far
    below the row it came from.
  - Changing the review card's Skip or the Board's "Move to" select. Both keep their
    confirm dialogs.

## 3. Impacted Layer Matrix & Quality Gates

- [x] **Frontend**: `npm run lint` && `npm test` (build and size budget included) &&
  `python3 scripts/check_ui_standards.py`
- [ ] **Backend**: not touched
- [ ] **Database**: not touched
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py`. `check_csp_hashes.py` is
  unaffected.

## Decisions

- **Reuse Skip as the "not interested" mark.** The server's Skip already behaves as
  the owner asked, so a new flag was rejected:
  - it is a status, `skipped`, in the Closed group, and the job, its posting and its
    history are all kept;
  - the move is logged with reason `user_skipped`;
  - Undo can reverse it for 10 minutes (`UNDO_WINDOW`; `(source, skipped)` is in
    `states.UNDOABLE`);
  - it can be reopened at any time, `skipped → queued`, in `states.CORRECTIONS`;
  - the job stays in the database, so the same posting is not added again.
- **"Reopen" goes to Queued, the one move the server allows from Skipped.** It does
  not return the job to "Found": Hunter will tailor it again. The review card's
  existing "Reopen as" does the same. The spec says so in the button's result message.
- **No confirm on the quick buttons.** Undo replaces the dialog: the slot reads
  "Skipped {title}." with Undo for 10 minutes. A confirm on every click would undo the
  point of a one-click triage. The "Move to" select and the review card keep their
  confirms, because those are deliberate, slower paths.
- **Use `POST …/move` with `to: "skipped"`, not `…/skip`.** Its check is
  `allowed_moves`, which is the field that decides whether the button shows. Its
  answer is what `moved()` already turns into the Undo slot.
- **Hiding skipped jobs is not a "filter on".** It is the board's default view, so
  `isFiltering()` ignores it. The server's `counts` are kept, minus the `skipped` key,
  rather than being swapped for the page counts, and "Clear filters" turns "Show
  skipped" back off. Choosing Status "Skipped" shows them, as an explicit request.
- **Focus moves to the next job's quick button** in the same List group or Board
  column, else the previous one, else the card heading (`focusCard`). That lets a
  keyboard user skip down a list. Each button is named for its job ("Skip {title}"),
  so it is clear which job the focus is on.

## Assumptions

- "Job summary tiles" means the Board view's cards (`.hunter-tile`) and the List rows,
  which are the two places the owner sees a job without opening it.
- The owner wants the default view without skipped jobs. Before this change they sat
  folded under Closed; now they are fully out of the way until he asks for them.
- The Hunter CSS budget has 0.5 KiB left, and the JS budget about 5 KiB. This change
  adds two small CSS rules and about 1.5 KiB of JS, so neither budget moves.

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: about 1.5 KiB of JS and two CSS rules, all in
  the Hunter bundle; `build.test.js` holds both budgets.
- **API Cost / Rate Limits**: one existing `POST …/move` per click, as the select
  already sends. Reopen queues the job for tailoring, the same AI spend the review
  card's Reopen already causes.
- **Security / Authentication**: unchanged. The route already requires a superuser,
  checks ownership and the version, and allows only `allowed_moves`. Button names are
  set with `setAttribute` and the text with `textContent`, so there is no new sink.
  `security-reviewer` is not required.
