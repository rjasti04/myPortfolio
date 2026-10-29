# Intent: Client-side filters on Hunter's Home status board

Status: Approved 2026-10-29 (non-interactive web session: implemented on the stated assumptions)
Spec: `.claude/specs/2026-10-29-hunter-board-filters.md`

## Goal

The Status board on Hunter's Home tab can be narrowed without a request: a text
search plus filters on status, fit, job site, intake source, employer match, date,
"no reply", block reason, rewrite level and apply mode. Both views use them: List
(the Applications and Closed tables) and Board (the eight columns). Every filter
reads a field that `GET /hunter/applications` already returns in `ApplicationSummary`,
so the backend, the schema and the API contract do not change.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Hunter is staff-only)
- **Problem Statement**:
  - `renderBoard` (`hunter-pipeline.js`) and `renderKanban` (`hunter-board.js`) draw
    every returned application, up to the 500 rows `list_applications` returns. The only
    choice is List or Board, and both page 10 or 5 rows at a time.
  - Most of the owner's jobs come from LinkedIn alert emails. Finding "the Greenhouse
    jobs that need input" or "what I applied to this week" means paging through the
    whole board by eye.
  - Every field needed to answer those questions is already on each item.

## Scope

In:
- A text search over role title, company and the `apply_url` host.
- Status: one status or a group (In progress, With employer, Closed).
- A "Needs attention" toggle (`needs_input`, `ready_for_review`, `awaiting_submission`,
  `submit_uncertain`, `queued`) and a "No reply" toggle (`ghosted`).
- Under "More filters":
  - fit score band (`fit_score`);
  - job site (`target` / `employer_target`);
  - where the job came from (`source_kind`, else `source`);
  - employer match (`employer_match_state`);
  - a date window (`status_changed_at` / `submitted_at`);
  - block reason (`block_reason`);
  - rewrite level (`rewrite_level`);
  - apply mode (`apply_mode_at_decision`).
- A result line ("Showing N of M jobs.") and a "Clear filters" button.
- An empty state for a filtered board that matches nothing.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules, no framework; the filter bar is built from the existing
    `field()`, `input()`, `select()` and `button()` helpers in `hunter-api.js`.
  - ADR-016: no third-party assets. This feature makes no network call at all.
  - ADR-023: not touched.
  - `.claude/rules/design-system.md`: no unstyled native `<select>` (`select()` keeps
    its native select `sr-only`); 44px touch targets; tokens only.
  - Like the List / Board choice, the filter state lives only in the module, never in
    web storage (`hunter-ui.js`: dismissed notes are the one thing Hunter stores).
- **Explicit Non-Goals**:
  - Section 2 of the request (the backend-supported filters: workplace type, location,
    saved search, salary, resume variant or experiment, follow-up due). Those need new
    `ApplicationSummary` fields, which is an API contract change. They are a separate task.
  - Server-side query parameters on `GET /hunter/applications`, and filtered exports.
  - Filtering "Your next steps", the suggestions, the KPI tiles or the tab badge. The
    filters narrow the Status board only.

## 3. Impacted Layer Matrix & Quality Gates

- [x] **Frontend**: `npm run lint` && `npm test` (`npm test` already builds `dist/` and
  enforces the size budget) && `python3 scripts/check_ui_standards.py`
- [ ] **Backend**: not touched
- [ ] **Database**: not touched
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` (the new module and the changed
  line counts in `docs/JAVASCRIPT.md` and `docs/TESTING.md`); `check_csp_hashes.py` is
  unaffected, because `index.html` is not edited

## Decisions

- **One new module, `frontend/js/hunter/hunter-filters.js`.** It holds the pure
  predicate (`matchesFilters` / `filterItems`), the option builders and the bar's DOM.
  Rejected: adding about 300 more lines to `hunter-pipeline.js`, which is already 892.
  Keeping the logic pure also lets the tests check it without a DOM.
- **`hostOf()` moves to `hunter-filters.js`.** The pipeline imports it from there, so
  the search and `jobName()` read one helper. Rejected: importing it back from the
  pipeline, which would make an import cycle. Nothing else imports the pipeline's
  `hostOf`, and no test or doc names it.
- **Fit bands follow `fitTone()` (70 / 40), not the request's 80 / 60 example.** The
  request asks for the bands to match the tiers in `fitBadge`, and `fitBadge` tones by
  `fitTone`: `ok` at 70 and up, `info` from 40. The options are "70 and up", "40 and up",
  "Below 40" and "Not scored", so a filter always agrees with the badge colour beside it.
- **Exports stay unfiltered and say so.** The request notes that `export_applications`
  takes `?since=`, but `since` compares `HunterApplication.created_at`.
  `ApplicationSummary` does not carry `created_at`, so no board filter can match it;
  passing it would download a different set than the screen shows. Instead, while
  filters are on, the result line adds "Downloads include every job." Filtered exports
  belong with the server-side work in the Non-Goals.
- **A filter shows only when it can change the result.** Each "More filters" select is
  drawn only when the loaded items hold at least two distinct values for its field (an
  empty field counts as a value), or when it is already set. Its options list only the
  values present, in the label map's order, plus the current one. With every job on
  Greenhouse, for example, "Job site" would filter nothing, so it stays hidden. The
  search, Status and the two toggles always show.
- **"Where it came from" filters on the words the Source column shows**
  (`sourceLabel(item)`), not on raw codes. That label merges `source_kind` and `source`,
  and an older posting can say "Job alert email" through either field
  (`via:job_alert` or `source:mail_alert`). Keying the option by its label makes the
  two one option. The value never leaves the page.
- **"Job site" matches `target` or `employer_target`.** A LinkedIn job the employer
  match also found on Greenhouse turns up under Greenhouse as well, which is what the
  employer line on its card already says.
- **The bar is built again on each board render, but filtering redraws only the
  results.** Typing or choosing redraws the tables or columns below the bar and updates
  the result line in place, so focus stays in the search box or on the toggle. A full
  render (load, view switch, page change, Clear filters) rebuilds the bar from the
  module state. Changing a filter resets the list and column pages to the first one.
- **Counts follow the filter.** While a filter is on, the tables, the Closed summary and
  the board columns count the filtered items rather than the server's `counts`, which
  cover every application. With no filter on, the counts and the `N tracked` meta are
  unchanged.
- **"Needs attention" is one constant** (`ATTENTION_STATUSES`). `load()` uses it for the
  KPI count as well, replacing its inline copy.
- **The `j` / `k` card shortcut ignores comboboxes and listboxes,** so a letter typed
  on a filter's trigger or menu does not move focus to a card.

## Assumptions

- A non-interactive web session (`.claude/skills/intent-planner` §1), so there is no
  interview. Persona: the owner. Core need: find a subset of up to 500 jobs quickly.
  Non-goals: the backend half of the request.
- Filtering 500 items in memory on every keystroke is cheap: only 10 table rows, or 5
  cards per column, are drawn. So the search input is not debounced; the request asks
  for an instant filter.
- When `counts` add up to more than the loaded items (more than 500 applications), the
  result line says the filters cover the most recently updated jobs that were loaded.
  That is honest about the 500-row cap without a backend change.

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: one new module, about 7.3 KiB minified, in
  the Hunter bundle only; the SPA bundle does not change. It takes the Hunter JS
  bundle to 328.8 KiB, over its 322 KiB ceiling, so `HUNTER_BUDGETS_KIB.js` rises to
  334 under `scripts/build.mjs`'s recorded rule (round up to the next 2 KiB, plus
  4 KiB). Hunter is staff-only: no visitor ever loads these bytes.
  `scripts/tests/build.test.js` enforces the budget.
- **API Cost / Rate Limits**: none. No request is added.
- **Security / Authentication**: none changed. Search text and server strings are
  written with `textContent` only, never as markup, so there is no new sink.
  `security-reviewer` is not required: auth, session tokens, rate limits, the CSP and
  secrets are untouched, and the change adds no new rendering of user-controlled text.
  The search value is only compared, never rendered.
