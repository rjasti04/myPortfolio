# Intent: Skip Queued Jobs and Batch Skip with Checkboxes in Hunter

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Personal job search tool in Hunter, efficiency when triaging discovered/queued roles)
- **Problem Statement**:
  1. In the Hunter application, jobs in `queued` state (e.g. newly discovered or imported postings awaiting resume tailoring) do not have a Skip feature or option. The application state machine currently limits `queued` to transitioning only to `tailoring`. If the owner decides a queued job is unsuitable before tailoring, there is no way to skip it from List view, Board view, or the Review dialog.
  2. Triaging multiple jobs requires skipping them one by one. There is no multi-select or select-all checkbox feature to select multiple jobs and skip them in bulk.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No external UI frameworks (React, Vue) or component libraries.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-028: Hunter browser worker secret isolation; backend security rules and least-privilege database operations.
  - WCAG 2.2 Level AA accessibility: Accessible checkboxes with clear labels, keyboard operability (Tab and Space), header checkbox `indeterminate` state, and screen reader announcements via live regions.
- **Explicit Non-Goals**:
  - Skipping closed or terminal applications (jobs already rejected, offer, withdrawn, or skipped).
  - Bulk actions other than skip (e.g., bulk approve or bulk apply).
  - Drag-and-drop selection in the Kanban board.
  - Schema/migration changes: `status = 'skipped'` is already valid under the existing check constraint `ck_hunter_applications_status`.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` && `npm run build`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: No migration required (check constraints already permit 'skipped').
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Concurrent Updates & Conflict**: Bulk skip checks user ownership and filters to applications in `SKIPPABLE` state, executing transitions atomically in a single database transaction and returning the list of successfully skipped IDs.
- **Header Table Layout & Existing Test Assertions**: Adding a "Select" column to `TABLE_COLUMNS` in `hunter-pipeline.js` updates table header structure; tests asserting table headers (`hunter-home.test.js`, `hunter-quick-skip.test.js`) and documentation (`docs/JAVASCRIPT.md`, `docs/TESTING.md`) must be kept in lockstep.
- **Accessibility & Touch Targets**: Checkbox touch targets meet accessibility standards (minimum 44x44px hit areas or accessible label padding).

## 5. Goal
Enable the owner to skip queued jobs across all Hunter surfaces (Quick Skip in List view, Quick Skip and Move dropdown in Board view, and the Skip button in Review dialog), and provide an accessible checkbox multi-select feature in List view with a "Select all" header checkbox and a bulk "Skip selected" action backed by a transactional backend endpoint.

## 6. Scope
- **In Scope**:
  - Backend state machine: Add `"skipped"` to `TRANSITIONS["queued"]`, `"queued"` to `SKIPPABLE`, and `("queued", "skipped")` to `UNDOABLE`.
  - Backend API: Add `POST /api/hunter/applications/bulk-skip` with Pydantic v2 schemas `BulkSkipIn` and `BulkSkipOut`.
  - Contract: Add `/hunter/applications/bulk-skip` to `HUNTER_PATHS` in `test_frontend_api_contract.py`.
  - Frontend List table: Add `select` column with row checkboxes for skippable jobs, and a "Select all" header checkbox.
  - Frontend selection toolbar: Show selected count, "Skip selected" button, and "Deselect all" button when ≥ 1 jobs are selected.
  - Frontend bulk skip execution: Call `/bulk-skip`, clear selection, reload board, announce via live region, and focus appropriately.
  - Tests & Docs: Backend integration/unit tests, frontend unit/DOM tests, and documentation sync.
- **Out of Scope**:
  - Batch editing or batch note changes.
  - Checkboxes inside Kanban cards.

## 7. Decisions
- **Dedicated Bulk Skip Endpoint vs. Parallel Requests**: Implement `POST /api/hunter/applications/bulk-skip` rather than firing multiple individual `/skip` calls. An atomic backend endpoint reduces network round-trips, avoids connection saturation, prevents partial UI failures, and operates within a single database transaction.
- **Checkbox Feature in List View**: List view is the primary and default view of the Status board. Placing row checkboxes and a header checkbox in the Applications table aligns with standard data-table interaction patterns.

## 8. Assumptions
- Bulk skip requests are bounded to a reasonable maximum (e.g. 100 applications per call).
- Only open applications in `SKIPPABLE` state can be selected for skipping. Closed applications cannot be skipped.

