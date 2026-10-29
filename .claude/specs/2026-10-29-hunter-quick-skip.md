# Technical Specification: One-click Skip on the Home board, with skipped jobs hidden by default

**Related Intent**: `.claude/intents/2026-10-29-hunter-quick-skip.md`
**Target Audience**: Owner
**Status**: Approved 2026-10-29 (non-interactive web session)

---

## Requirements & Acceptance Criteria

Every check is in `frontend/tests/hunter-quick-skip.test.js` unless it names another
file.

**Visibility** (`hunter-filters.js`):

- **R1. Hidden skipped jobs, as data.**
  - `visibleItems(items, filters)` drops every `status: "skipped"` item unless
    `filters.skipped` is true or `filters.status === "skipped"`.
  - `visibleCounts(counts, filters)` drops the `skipped` key under the same rule and
    returns a new object.
  - `emptyFilters().skipped` is `false`.
  - `isFiltering({ ...emptyFilters(), skipped: true })` is `false`: showing more is
    not narrowing.
- **R2. The "Show skipped" toggle.**
  - The bar holds `button.hunter-chip[data-filter="skipped"]`, reading "Show skipped"
    with the count of loaded skipped jobs and an `aria-pressed` state.
  - It is drawn only when a loaded job is skipped, or it is on.
  - "Clear filters" turns it off.

**The board:**

- **R3. Hidden by default, in both views.** With no filter set and a skipped job
  loaded:
  - List leaves it out of both tables, and the Closed summary count leaves out the
    server's `skipped` count.
  - Board leaves it out of the Closed column, and the column count leaves out
    `skipped` too.
  - Pressing "Show skipped" brings it back in both views with no request.
  - Choosing Status "Skipped" shows the skipped jobs as well.
- **R4. All skipped.** When every loaded job is skipped and hidden, the results read
  "Only skipped jobs here. Choose Show skipped to see them." instead of "No jobs yet.".
- **R5. List buttons.** The Applications and Closed tables gain a last column,
  "Action" (`td.admin-cell-action`):
  - a row whose `allowed_moves` includes `skipped` holds a "Skip" button named
    "Skip {title}";
  - a shown skipped row whose `allowed_moves` includes `queued` holds a "Reopen" button
    named "Reopen {title}";
  - any other row's cell is empty.
  - The other columns keep their order. `hunter-home.test.js`'s header assertion gains
    "Action".
- **R6. Board buttons.**
  - A card whose `allowed_moves` includes `skipped` holds the same "Skip {title}"
    button between its open button and its "Move to" form.
  - A shown skipped card holds "Reopen {title}" when `allowed_moves` includes `queued`.
  - The "Move to" select and its confirm are unchanged (`hunter-board.test.js` passes
    unchanged).
- **R7. Skip.**
  - Pressing Skip posts `POST /api/hunter/applications/{id}/move` with
    `{ to: "skipped", version }`, with no confirm dialog, then reloads.
  - The job is no longer shown.
  - When the answer's `allowed_actions` includes `undo`, the board's message slot reads
    "Skipped {title}." with an Undo button. Undo posts `…/undo` as before (R14 of the
    board).
- **R8. Reopen.**
  - Pressing Reopen posts `…/move` with `{ to: "queued", version }`, with no confirm.
  - The slot reads "Reopened {title} as Queued.", with Undo when it is offered.
- **R9. Focus.** After a quick move, focus goes to the quick button of the next job
  in the same List group or Board column, else the previous one. Failing both, it goes
  to the job's own card through `focusCard(id)`: its open button while the job is still
  shown, else the board's heading.
- **R10. Refusals.**
  - A 401, or a 403 that is not a step-up prompt, goes to `onDenied`.
  - A 409 reloads, then shows the server's message in the slot, with focus on the job's
    card (`focusCard`).
  - Any other failure shows the message in the slot, sends no reload and puts focus
    back on the button.
- **R11. Gates and docs.**
  - `npm run lint`, `npm test`, `python3 scripts/check_ui_standards.py` and
    `python3 scripts/check_docs.py` all pass, within the Hunter budgets as they are
    (JS 334, CSS 58).
  - `docs/JAVASCRIPT.md` describes the quick buttons and the hidden default in the
    pipeline, board and filters sections.
  - `docs/TESTING.md` has a row for `hunter-quick-skip.test.js` and the changed
    `hunter-home.test.js` assertion.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**: [x] Frontend (`frontend/js/hunter/`, `frontend/hunter.css`) ·
  [ ] Backend · [ ] Database · [ ] CI/CD
- **New**: `frontend/tests/hunter-quick-skip.test.js`.
- **Changed**:
  - `frontend/js/hunter/hunter-filters.js`: `skipped` in `EMPTY`, `visibleItems`,
    `visibleCounts` and the chip.
  - `frontend/js/hunter/hunter-pipeline.js`: `quickButton`, `quickMove`,
    `nextQuickTarget`, the Action column, `paintResults` visibility, the R4 text, and
    `moved()`'s focus target.
  - `frontend/js/hunter/hunter-board.js`: the `quick(item)` option drawn on each card.
  - `frontend/hunter.css`: the Action cell's width.
  - `frontend/tests/hunter-home.test.js`: the header list.
  - `docs/JAVASCRIPT.md` and `docs/TESTING.md`.

## 2. API Contract & Schemas
None. The quick moves call the existing `POST /hunter/applications/{id}/move`
(`MoveIn {to, version}` → `ApplicationDetailOut`), whose guard is `require_superuser`
plus an ownership check (`_owned`) and `allowed_moves`. A move the server refuses
answers 409 `move_not_allowed` or `version_conflict`.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **`hunter-filters.js`:**
  - `EMPTY.skipped = false`; `MORE` and `isFiltering` ignore it.
  - `hidesSkipped(filters)` is `!filters?.skipped && filters?.status !== "skipped"`.
  - `visibleItems(items, filters)` and `visibleCounts(counts, filters)` apply
    `hidesSkipped`.
  - `filterBar` appends `toggle("skipped", "Show skipped", icon("eye"), n)` after
    "No reply", only when `n > 0` or `filters.skipped`. Check that `eye` ships in
    `fonts.css`; otherwise use `filter`.
- **`hunter-pipeline.js`:**
  - `paintResults` computes `shown = visibleItems(all, filters)`, then
    `items = filtering ? filterItems(shown, filters) : shown`, and
    `counts = filtering ? {} : visibleCounts(data.counts, filters)`.
  - When `shown` is empty and `all` is not, it writes R4's text.
  - `quickButton(item)` returns
    `button("Skip"|"Reopen", { iconName: "times"|"rotate-right", label: "Skip {title}"|"Reopen {title}" })`
    with class `hunter-quick` and `data-quick-id`, or `null`.
  - `TABLE_COLUMNS` gains `{ key: "action", label: "Action", className: "admin-cell-action" }`;
    its cell is `quickButton(item) || ""`.
  - `quickMove(item, to, trigger)`:
    - finds the next target first (`nextQuickTarget`), then sends the move under
      `busy()`;
    - on success calls `moved(text, id, detail, selector)`, whose new fourth argument
      is the focus selector, falling back to `focusCard(id)`;
    - on failure follows R10.
  - `renderKanban` receives `quick: quickButton`.
- **`hunter-board.js`:** `renderCard` appends `quick(item)` in a
  `div.hunter-action-row`, when it returns a button, before the Move form.
- **Text:** every string is set with `textContent` and every name with
  `setAttribute`; nothing uses `innerHTML`.
- **CSS:** one rule, `.hunter-app-table .admin-cell-action { min-width: 0; }`, so the
  new column does not take `admin.css`'s 150px. The phone layout already gives
  `admin-cell-action` the full row.

## 5. Security & Rate Limiting Review
- [x] No endpoint, auth or rate-limit change. The existing route already guards
  ownership, `allowed_moves` and the version.
- [x] No secrets involved.
- [x] `index.html` is untouched, so no CSP change.
- No new rendering of user-controlled text, so `security-reviewer` is not required
  (intent §4).

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1 | `hunter-quick-skip.test.js`, "visibility" unit case |
| R2–R10 | `hunter-quick-skip.test.js`, DOM cases through `createPipeline` against a stubbed fetch |
| R5 (header) | `hunter-home.test.js`'s updated header assertion |
| R6 (select unchanged) | `hunter-board.test.js`, unchanged |
| R11 | `npm run lint`, `npm test`, `python3 scripts/check_ui_standards.py`, `python3 scripts/check_docs.py` |

## Delivery plan

1. **Orchestrator**: `hunter-filters.js`, the visibility rule and the chip (R1, R2).
2. **Orchestrator**: `hunter-pipeline.js`, `hunter-board.js` and `hunter.css`
   (R3–R10).
3. **Orchestrator**: `hunter-quick-skip.test.js` and the `hunter-home.test.js` header
   (R1–R10).
4. **`docs-implementer`**: `docs/JAVASCRIPT.md` and `docs/TESTING.md` (R11). Then the
   orchestrator runs `check_docs.py --fix`.
5. **Orchestrator**: run the gates once, then `verify` until PASS.

These steps run in sequence; there are no parallel steps.
