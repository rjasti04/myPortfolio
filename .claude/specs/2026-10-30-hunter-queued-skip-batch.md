# Technical Specification: Skip Queued Jobs and Batch Skip with Checkboxes in Hunter

**Related Intent**: `.claude/intents/2026-10-30-hunter-queued-skip-batch.md`
**Target Audience**: Owner / Portfolio as a Work Sample
**Status**: Ready for Implementation

---

## Requirements & Acceptance Criteria

Every requirement carries a deterministic check.

- **R1. Queued state transition**:
  - `server/services/hunter/states.py`: `TRANSITIONS["queued"]` contains `"skipped"`.
  - `UNDOABLE` contains `("queued", "skipped")`.
  - `is_allowed("queued", "skipped", "user")` returns `True`.
- **R2. Queued application skippability**:
  - `server/services/hunter/applications.py`: `SKIPPABLE` contains `"queued"`.
  - `allowed_moves(app)` for an application with `status="queued"` contains `"skipped"`.
  - `allowed_actions(app)` for an application with `status="queued"` contains `"skip"`.
- **R3. Single skip for queued applications**:
  - `POST /api/hunter/applications/{id}/skip` on a queued application returns 200 with `status="skipped"`.
  - `POST /api/hunter/applications/{id}/move` with `{ to: "skipped", version }` returns 200 with `status="skipped"`.
  - Undoing the move via `POST /api/hunter/applications/{id}/undo` restores the application to `queued`.
- **R4. UI quick skip and review card for queued jobs**:
  - In List view, a queued application row renders the "Skip" button in its Action cell.
  - In Board view, a queued application card renders the "Skip" button and includes "Skipped" in the "Move to" select.
  - In Review dialog, a queued application displays the "Skip" button.
- **R5. Bulk skip API**:
  - `POST /api/hunter/applications/bulk-skip` requires authentication (`get_current_user`).
  - Request schema `BulkSkipIn`: `application_ids: list[UUID] = Field(min_length=1, max_length=100)`, `reason: Optional[str] = None`.
  - Response schema `BulkSkipOut`: `skipped_ids: list[UUID]`, `count: int`.
  - Atomically transitions every matching owned application whose status is in `SKIPPABLE` to `"skipped"` with `actor="user"`, `reason_code="user_skipped"`, and `details={"via": "skip"}`.
  - Returns 200 with the list of skipped IDs and the total count.
  - Non-existent IDs or applications not in `SKIPPABLE` state are safely ignored without blocking valid applications.
- **R6. Applications table checkboxes in List view**:
  - `TABLE_COLUMNS` in `hunter-pipeline.js` begins with `{ key: "select", label: "Select", className: "hunter-cell-select" }`.
  - Each row whose application has `"skipped"` in `allowed_moves` renders `<input type="checkbox" class="hunter-app-select" data-id="${item.id}" aria-label="Select ${title}">`.
  - Rows without `"skipped"` in `allowed_moves` (e.g. tailoring, or closed applications) render an empty cell.
  - The table header `<th>` for the select column renders a checkbox `<input type="checkbox" class="hunter-select-all" aria-label="Select all applications">` alongside accessible text "Select" (`<span class="sr-only">Select</span>` or text content).
- **R7. Checkbox selection logic & Select All**:
  - Checking the header "Select all" checkbox selects all skippable applications in the current table page.
  - Unchecking the header "Select all" deselects all applications in the table.
  - If a subset of skippable applications is selected, the header checkbox has `indeterminate = true` and `checked = false`.
  - Toggling an individual row checkbox updates the selection set and synchronizes the header checkbox state.
- **R8. Bulk selection bar**:
  - When 1 or more applications are selected, `.hunter-selection-bar` is rendered above the table (inside the open group).
  - It displays the count of selected items: `"<span class="hunter-selection-count">${count} selected</span>"`.
  - It includes:
    - `button.hunter-bulk-skip`: "Skip selected" with an icon.
    - `button.hunter-bulk-clear`: "Deselect all".
  - When 0 applications are selected, the bar is removed or hidden.
- **R9. Bulk skip client execution**:
  - Clicking "Skip selected" calls `POST /api/hunter/applications/bulk-skip` with the selected IDs.
  - On success:
    - Clears the selection.
    - Calls `load()` to refresh board data.
    - Announces `"Skipped ${count} ${count === 1 ? 'job' : 'jobs'}."` via `ctx.announce`.
    - Shows `"Skipped ${count} jobs."` in the message slot (`undoSlot`).
  - On failure or denial:
    - If denied (401/403): calls `ctx.onDenied()`.
    - Otherwise shows the error message and preserves selection.
  - Clicking "Deselect all" clears the selection and resets checkboxes.
- **R10. Contract, quality gates, and documentation**:
  - `tests/backend/integration/test_frontend_api_contract.py` lists `/hunter/applications/bulk-skip` in `HUNTER_PATHS`.
  - Backend tests cover `test_queued_skip`, `test_queued_undo`, and `test_bulk_skip`.
  - Frontend tests in `hunter-quick-skip.test.js` and `hunter-home.test.js` pass with the updated `TABLE_COLUMNS` headers (`['Select', 'Role', 'Company', 'Source', 'Status', 'Age', 'Fit', 'Action']`).
  - New frontend test suite verifies checkbox selection, Select All, and bulk skip execution.
  - `docs/JAVASCRIPT.md`, `docs/TESTING.md` updated in lockstep.

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/hunter-pipeline.js`, `frontend/hunter.css`)
  - [x] Backend API (`server/routes/hunter_routes.py`, `server/services/hunter/applications.py`, `server/services/hunter/states.py`, `server/schemas/hunter.py`)
  - [ ] Database Schema (None: `skipped` is an existing allowed status in `ck_hunter_applications_status`)
  - [x] Contract & Tests (`tests/backend/integration/test_frontend_api_contract.py`, `tests/backend/`, `frontend/tests/`)

---

## 2. API Contract & Schemas

### Route: `POST /api/hunter/applications/bulk-skip`
- **Authentication**: `get_current_user` (Bearer JWT, staff-only hunter dependency)
- **Request Model**:
  ```python
  class BulkSkipIn(BaseModel):
      application_ids: list[UUID] = Field(min_length=1, max_length=100)
      reason: Optional[Annotated[str, Field(max_length=200)]] = None
  ```
- **Response Model**:
  ```python
  class BulkSkipOut(BaseModel):
      skipped_ids: list[UUID]
      count: int
  ```
- **Error Responses**:
  - `401 Unauthorized`: Missing or invalid JWT
  - `403 Forbidden`: Non-staff user
  - `422 Unprocessable Entity`: Validation failure (empty IDs or > 100 IDs)

---

## 3. Database Schema & Migration Plan
- **Model Modifications**: None.
- `hunter.applications` already has CheckConstraint with `status IN ('discovered', ..., 'queued', ..., 'skipped', ...)`.
- No Alembic migration needed.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**:
  - `frontend/js/hunter/hunter-pipeline.js`:
    - `TABLE_COLUMNS`: Add `{ key: "select", label: "Select", className: "hunter-cell-select" }` at index 0.
    - Checkbox selection state: `selectedIds = new Set()`.
    - `applicationCell`: Handles `column.key === "select"`.
    - `applicationTable`: Attaches header "Select all" checkbox with indeterminate state logic.
    - Selection bar: `.hunter-selection-bar` containing count, Skip selected button, and Deselect all button.
    - `bulkSkip()`: Invokes `POST ${API_BASE}/hunter/applications/bulk-skip`, handles feedback, reloads board.
  - `frontend/hunter.css`:
    - `.hunter-cell-select`: Compact column styling for checkbox alignment.
    - `.hunter-selection-bar`: Accessible, responsive action bar styled with theme tokens (`--surface-2`, `--border-subtle`, `--space-sm`, `--space-md`).
- **DOM Sanitization & Accessibility**:
  - All labels use `textContent` / `aria-label`.
  - Accessible name on all checkboxes (`aria-label="Select ${title}"`, `aria-label="Select all applications"`).
  - Touch targets ensure ease of clicking.

---

## 5. Security & Rate Limiting Review
- `POST /api/hunter/applications/bulk-skip` is protected by `get_current_user` and scoped strictly to `application.user_id == user.id`.
- Request size is capped at 100 IDs to prevent resource exhaustion.
- No user-supplied text is echoed unsanitized.

---

## 6. Verification & Test Plan

### Mapping: Requirement to Test
| Requirement | Test File / Assertion |
| :--- | :--- |
| **R1, R2** | `tests/backend/unit/test_hunter_states.py` asserting `queued -> skipped` in `TRANSITIONS` and `UNDOABLE`; `tests/backend/integration/test_hunter_applications.py` asserting `SKIPPABLE` and `allowed_moves`. |
| **R3** | `tests/backend/integration/test_hunter_applications.py`: `test_queued_skip_and_undo` asserting single skip and undo for a queued job. |
| **R4** | `frontend/tests/hunter-quick-skip.test.js`: Quick Skip button present on queued row and card. |
| **R5** | `tests/backend/integration/test_hunter_applications.py`: `test_bulk_skip` testing bulk skipping multiple queued/discovered jobs and ignoring non-skippable ones. |
| **R6, R7** | `frontend/tests/hunter-bulk-skip.test.js`: Renders row checkboxes, header Select all checkbox, toggles selection and indeterminate state. |
| **R8, R9** | `frontend/tests/hunter-bulk-skip.test.js`: Shows selection bar, clicking "Skip selected" sends `/bulk-skip`, clears selection, reloads, and announces. |
| **R10** | `test_frontend_api_contract.py`, `npm test`, `npm run lint`, `pytest`, `check_docs.py`. |

### Delivery Plan
1. **Backend Implementation**:
   - Update `server/services/hunter/states.py` (R1).
   - Update `server/services/hunter/applications.py` (R2, R5).
   - Update `server/schemas/hunter.py` (R5).
   - Update `server/routes/hunter_routes.py` (R5).
   - Update `tests/backend/integration/test_frontend_api_contract.py` (R10).
   - Add backend tests in `tests/backend/integration/test_hunter_bulk_skip.py` (or existing test files) (R1, R2, R3, R5).
2. **Frontend Implementation**:
   - Update `frontend/js/hunter/hunter-pipeline.js` (R4, R6, R7, R8, R9).
   - Update `frontend/hunter.css` (R6, R8).
   - Update `frontend/tests/hunter-home.test.js` and `frontend/tests/hunter-quick-skip.test.js` header assertions.
   - Add frontend tests in `frontend/tests/hunter-bulk-skip.test.js` (R6, R7, R8, R9).
3. **Docs & Quality Gates**:
   - Update `docs/JAVASCRIPT.md`, `docs/TESTING.md`.
   - Run `check_csp_hashes.py` and `check_docs.py --fix --show-tokens`.
   - Run `npm test`, `npm run lint`, and `pytest`.

