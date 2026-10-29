# Technical Specification: Client-side filters on Hunter's Home status board

**Related Intent**: `.claude/intents/2026-10-29-hunter-board-filters.md`
**Target Audience**: Owner
**Status**: Approved 2026-10-29 (non-interactive web session)

---

## Requirements & Acceptance Criteria

Every check below is in `frontend/tests/hunter-filters.test.js` unless it names
another file. `now` is fixed in the unit tests.

**The predicate** (`filterItems(items, filters, now)` in `hunter-filters.js`):

- **R1. No filter keeps everything.** With `emptyFilters()`, `filterItems` returns
  every item in its original order, and `isFiltering(emptyFilters())` is `false`.
- **R2. Text search.**
  - Matching is a case-insensitive substring over `title`, `company` and the host of
    `apply_url` (`hostOf`), after trimming; a whitespace-only query filters nothing.
  - The URL path never matches: searching "jobs" does not match
    `https://boards.greenhouse.io/acme/jobs/1`.
- **R3. Status.** `status: "<code>"` keeps that status only; `status: "group:<id>"`
  keeps every item whose `statusGroup()` is `<id>` (`progress`, `employer`, `closed`).
- **R4. Toggles.**
  - `attention: true` keeps exactly the five `ATTENTION_STATUSES`: `needs_input`,
    `ready_for_review`, `awaiting_submission`, `submit_uncertain` and `queued`.
  - `ghosted: true` keeps items with `ghosted === true`.
- **R5. Fit**, with the bands of `fitTone()`. The score is first rounded, as
  `fitBadge()` rounds it, so 69.5 counts as 70 and agrees with the "Fit 70/100" badge.
  - `fit: "strong"` keeps a score of 70 or more;
  - `"fair"` keeps 40 or more;
  - `"weak"` keeps a finite score below 40;
  - `"unscored"` keeps a null, undefined, empty or non-finite score.
- **R6. Job site.** `site: "<vendor>"` keeps items whose `target` or `employer_target`
  equals it.
- **R7. Source.** `source: "<text>"` keeps items whose `sourceLabel(item)` equals the
  text. A `source_kind: "job_alert"` item and a `source: "mail_alert"` item (with no
  `source_kind`) both match "Job alert email".
- **R8. Code filters.** Each keeps items whose field equals the value:
  - `match` compares `employer_match_state`;
  - `block` compares `block_reason`;
  - `rewrite` compares `String(rewrite_level)`;
  - `mode` compares `apply_mode_at_decision`.
- **R9. Date window.** The stamp is `status_changed_at`, else `submitted_at` (as
  `ageOf`). An unparseable or missing stamp never matches a set window.
  - `changed_7`, `changed_30` and `changed_90` keep a stamp no more than N days before
    `now`.
  - `stale_30` keeps a stamp more than 30 days before `now`.
  - `applied_7`, `applied_30` and `applied_90` compare `submitted_at` only.
- **R10. Filters combine with AND.** For example, `site: "greenhouse"` and
  `attention: true` keep only Greenhouse jobs in an attention status.

**The bar and the board** (driven through `createPipeline` against a stubbed fetch):

- **R11. The bar's markup.**
  - With items loaded, `#hunter-board` holds `form[role="search"]` named "Filter jobs".
  - It holds a labelled "Search jobs" `input[type="search"]` and a labelled "Status"
    `select()` combobox, whose native `<select>` is `sr-only`.
  - It holds two `button.hunter-chip` toggles, "Needs attention" and "No reply", each
    with `aria-pressed` and a count of the loaded items it would keep.
  - It holds a "More filters" `<details>`. The bar renders in List and in Board.
  - With no items and no filter set, the bar is absent and "No jobs yet." shows, as today.
- **R12. Filtering redraws the results only.**
  - After an `input` event on the search box, the Applications table lists only the
    matching rows.
  - `document.activeElement` is still the same search input.
  - No request is added: the `GET /api/hunter/applications` call count is unchanged.
  - Choosing a Status option, or pressing a toggle, narrows the rows the same way. A
    pressed toggle reads `aria-pressed="true"`.
- **R13. Board view.** In Board, a filter narrows the cards. Each column's count is
  the number of filtered cards in it, not the server's `counts`.
- **R14. The result line.**
  - While any filter is on, a `role="status"` line reads "Showing N of M jobs.
    Downloads include every job."
  - When the server's `counts` total more than the loaded items, it adds "Filters cover
    the M most recently updated jobs."
  - A "Clear filters" button resets every filter, redraws the board, puts focus in the
    search box and announces "Filters cleared.".
  - With no filter on, the line is empty and the button is hidden.
- **R15. No match.** A filter that keeps nothing shows "No jobs match these filters."
  in place of the tables or columns, and the bar stays, so the filter can be cleared.
- **R16. "More filters".**
  - Each select in it renders only when the loaded items hold at least two distinct
    values for its field (an empty field counts as one), or when it is set.
  - For Fit, the values are the bands, with "not scored" as one band. "40 and up" is
    offered whenever a band it includes is present (40–69, or 70 and up).
  - "When" renders when any loaded item carries a date. Its "Applied in …" options
    appear only when some item has `submitted_at`.
  - The options are "Any …" first, then only the values present, in label-map order.
  - The `<summary>` shows the number of set filters in the disclosure once it is
    more than 0.
  - The disclosure's open state survives a filter change and a reload.
  - With every item on one `target`, no "Job site" select is drawn.
- **R17. State stays in the module.**
  - Filters survive a reload (`load()` after a move) and a List / Board switch.
  - `clear()` resets them.
  - Nothing is written to `localStorage` or `sessionStorage`.
- **R18. Paging resets.**
  - A filter change returns the List to its first page (pager range "1–").
  - It also clears the Board's per-column offsets (`resetColumnOffsets()`).
  - When a filter leaves no open applications but some closed ones, the Closed
    `<details>` is opened.
- **R19. Shortcuts.** `j` / `k` pressed on a `[role="combobox"]` or `[role="listbox"]`
  element does not move focus to a card.
- **R20. Gates and docs.**
  - `npm run lint`, `npm test`, `python3 scripts/check_ui_standards.py` and
    `python3 scripts/check_docs.py` all pass.
  - `docs/JAVASCRIPT.md` has a `hunter-filters.js` section, and its pipeline section
    describes the bar.
  - `docs/TESTING.md` has a row for `hunter-filters.test.js`.
  - The existing `hunter-home.test.js`, `hunter-board.test.js` and
    `hunter-gate.test.js` pass unchanged.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/`, `frontend/hunter.css`). This is the staff
    console, not `index.html` or `styles.css`.
  - [ ] Backend API
  - [ ] Database Schema
  - [ ] CI/CD & Deploy
- **New**: `frontend/js/hunter/hunter-filters.js`, `frontend/tests/hunter-filters.test.js`.
- **Changed**:
  - `frontend/js/hunter/hunter-pipeline.js`: `renderBoard`, `load`, `clear` and
    `handleKeydown`; `hostOf` moves out.
  - `frontend/hunter.css`: the bar's rules.
  - `scripts/build.mjs`: the Hunter JS size budget, with its dated reason.
  - `docs/JAVASCRIPT.md` and `docs/TESTING.md`.
- `hunter-board.js` keeps its interface: `renderKanban(data, options)` already takes
  `{items, counts}`, so the pipeline passes the filtered items with `counts: {}`.

## 2. API Contract & Schemas
None. No route, schema or query parameter changes. `GET /hunter/applications` is still
called once per load, with no parameters.

`GET /hunter/applications/export` stays unfiltered, and the result line says so. Its
`?since=` compares `HunterApplication.created_at`, which `ApplicationSummary` does not
carry, so passing it would download a different set than the board shows. The
reasoning is in the intent's "Decisions".

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract

**`hunter-filters.js` exports:**
- `ATTENTION_STATUSES` (Set)
- `hostOf(url)` (moved verbatim from the pipeline)
- `emptyFilters()`
- `isFiltering(filters)`
- `moreCount(filters)`: how many of the "More filters" fields are set
- `fitBand(score)`: `"strong"` | `"fair"` | `"weak"` | `null`, by `fitTone`'s cut-offs
- `matchesFilters(item, filters, now)` and `filterItems(items, filters, now)`
- `filterBar({ items, filters, statusOrder, moreOpen, onChange, onClear, onMore })`:
  - returns `{ node, update(filters, { shown, loaded, total }), focus() }`;
  - `onChange(patch)` receives one field's new value; `onMore(open)` reports the
    disclosure's toggle.

**Filter state:**

```js
{ q: "", status: "", attention: false, ghosted: false, fit: "", site: "",
  source: "", match: "", when: "", block: "", rewrite: "", mode: "" }
```

**Bar DOM:**

```
form.hunter-board-filters[role=search][aria-label="Filter jobs"][novalidate]
  div.hunter-form.hunter-form--inline.hunter-board-filter-row
    field "Search jobs"  input[type=search][name=q][maxlength=100][autocomplete=off]
    field "Status"       select()  ("Any status", "All in progress" | "All with employer" |
                                    "All closed" when present, then each status present,
                                    in STATUS_ORDER)
    button.hunter-chip[aria-pressed]  "Needs attention" + .hunter-chip-count
    button.hunter-chip[aria-pressed]  "No reply" + .hunter-chip-count
  details.hunter-details.hunter-board-more
    summary  "More filters" (+ .hunter-count when set)
    div.hunter-grid  of fields:
      Fit score, Job site, Where it came from, Employer match, When,
      Blocked by, Rewrite level, Apply mode
  div.hunter-board-filtered
    span.hunter-board-filtered-text[role=status]
    button "Clear filters" (hidden while nothing is set)
```

The disclosure is omitted when none of its selects qualifies under R16.

**Pipeline wiring:**
- `renderBoard(data)` builds, in order: the card, the toolbar, the bar (R11's
  condition), `undoSlot`, then `div.hunter-board-results`.
- `paintResults(host, data, bar)` filters, chooses the counts (`{}` while filtering)
  and draws List or Board into the host as today. It keeps the Closed `<details>`
  open across repaints and calls `bar.update`.
- The bar's `onChange` merges the patch and returns early when nothing changed:
  `select()` fires `change` more than once for one choice. It then resets
  `openOffset`, `closedOffset` and `resetColumnOffsets()`, and repaints the results.
- `onClear` resets the filters, redraws the board through `boardHost.replaceChildren`,
  focuses the search box and announces.
- `clear()` resets `filters` and `moreOpen`.

**Sanitisation and styling:**
- Every string is written with `textContent` (`el()`, `select()` options); there is
  no `innerHTML`.
- The search value is only compared, never rendered.
- New rules sit in `hunter.css` next to `.hunter-board-tools`, using tokens only, and
  the inline form already stacks at 640px and below.

## 5. Security & Rate Limiting Review
- [x] No endpoint, no rate-limit change, no request added.
- [x] No secrets involved.
- [x] `index.html` is not edited, so no CSP hash changes.
- No user-controlled output reaches a new sink, so `security-reviewer` is not
  dispatched (intent §4).

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1–R10 | `hunter-filters.test.js` "filterItems": pure unit cases with a fixed `now` |
| R11, R12, R14–R18 | `hunter-filters.test.js` "the Home filter bar": DOM cases through `createPipeline` |
| R13 | `hunter-filters.test.js` "Board view" case |
| R19 | `hunter-filters.test.js` "shortcuts" case |
| R20 | `npm run lint`, `npm test` (which includes `hunter-home`, `hunter-board`, `hunter-gate` and `hunter-icons`, plus the build size budget), `python3 scripts/check_ui_standards.py`, `python3 scripts/check_docs.py` |

```bash
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_docs.py
```

## Delivery plan

1. **Orchestrator**: `frontend/js/hunter/hunter-filters.js`, the predicate and the bar
   (R1–R10, R16).
2. **Orchestrator**: wire it into `frontend/js/hunter/hunter-pipeline.js` and add the
   bar's rules to `frontend/hunter.css` (R11–R15, R17–R19).
3. **Orchestrator**: `frontend/tests/hunter-filters.test.js` (R1–R19).
3a. **Orchestrator**: raise `HUNTER_BUDGETS_KIB.js` in `scripts/build.mjs` to cover the
    new module. Use the file's recorded rule (the measurement rounded up to the next
    2 KiB, plus 4 KiB) and add a dated comment. The Hunter bundle measured 328.8 KiB
    against a 322 KiB ceiling. CSS stays inside its 58 KiB (R20).
4. **`docs-implementer`**: the `hunter-filters.js` section and the pipeline paragraph
   in `docs/JAVASCRIPT.md`, and the `docs/TESTING.md` row (R20). Then the orchestrator
   runs `check_docs.py --fix` for the line counts.
5. **Orchestrator**: run the gates once, then `verify` until PASS (R20).

These steps run in sequence. Step 4 starts only after steps 1–3 have fixed the line
counts.
