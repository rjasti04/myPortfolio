# Technical Specification: Hunter job source attribution

**Related Intent**: `.claude/intents/2026-10-27-hunter-job-source-attribution.md`
**Target Audience**: Owner
Status: Approved 2026-10-27, in implementation

---

## Requirements & Acceptance Criteria

- **R1**: Each `GET /hunter/applications` item carries `source` and `source_kind`
  copied from its posting. A job ingested from a job-alert mail lists as
  `source: "mail_alert"`, `source_kind: "job_alert"`. A job added through
  `POST /hunter/links` with `via: "paste"` lists as `"link"` / `"paste"`.
  *Check*: an integration test asserts both pairs through the HTTP list.
- **R2**: `ApplicationSummary.source` and `.source_kind` are `Optional[str] = None`.
  No existing field changes name, type or default. *Check*: the schema diff, and
  the existing Hunter tests stay green.
- **R3**: `server/services/hunter/postings.py` exports
  `POSTING_SOURCES = ("link", "board", "search", "mail_alert")` and
  `POSTING_VIAS = (*INTAKE_VIAS, "board_poll")`. The board-poll intake writes
  `source_kind` from `POSTING_VIAS`, not from a second literal. *Check*: grep, and
  `test_hunter_labels_contract.py` imports both.
- **R4**: `hunter-labels.js` exports `POSTING_SOURCES` (link, board, search,
  mail_alert) and `POSTING_VIAS` (paste, share_target, bookmarklet, extension,
  job_alert, board_poll) as plain string maps. It also exports
  `sourceLabel(item)`, which returns the `POSTING_VIAS` label for
  `item.source_kind` when it is set, else the `POSTING_SOURCES` label for
  `item.source` when that is set, else `""`. *Check*: the labels contract test is
  parametrised over both maps, and a `node --test` case covers the three
  `sourceLabel` branches.
- **R5**: Each Kanban card renders a `span.hunter-tile-meta.hunter-tile-source`
  holding `sourceLabel(item)` and `vendorLabel(item.target)` joined by ` · `. An
  empty part is dropped, and the span is omitted when both are empty. *Check*:
  `hunter-board.test.js` asserts "Job alert email · LinkedIn" for a
  `{source: "mail_alert", source_kind: "job_alert", target: "linkedin"}` item, and
  no span when all three fields are missing.
- **R6**: The list view's table has a "Source" column right after "Company". Its
  cell shows the same text as R5, or "—" when it is empty. *Check*:
  `hunter-board.test.js` (or the pipeline list test) asserts the header order and
  the cell text.
- **R7**: The review card's `.hunter-facts` includes a `span.hunter-source`
  ("Via {sourceLabel(posting)}") when the posting has a source, placed before the
  vendor span. It is absent otherwise. *Check*: `hunter-review.test.js`.
- **R8**: `hunter-dashboard.js` uses the shared `POSTING_SOURCES` instead of its
  local `SOURCES` map, and the "By source" split text is unchanged. *Check*: the
  existing dashboard tests pass, and grep finds no `const SOURCES` in
  `hunter-dashboard.js`.
- **R9**: All attribution text is set via `el(…, text)` / `textContent`. No
  `innerHTML` is added. *Check*: diff review by the verifier.
- **R10**: `docs/API.md`'s `GET /hunter/applications` row names `source` and
  `source_kind`. `check_docs.py` passes. *Check*: grep, plus the gate.
- **R11**: The gates pass: `ruff check server tests`, `PYTHONPATH=. pytest`,
  `npm run lint`, `npm test`, `python3 scripts/check_docs.py`.

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/hunter-labels.js`, `hunter-board.js`,
    `hunter-pipeline.js`, `hunter-review.js`, `hunter-dashboard.js`;
    `frontend/hunter.css` only if the new meta line needs a rule)
  - [x] Backend API (`server/schemas/hunter.py`, `server/services/hunter/applications.py`,
    `server/services/hunter/postings.py`)
  - [ ] Database schema: none
  - [ ] CI/CD: none

## 2. API Contract & Schemas
- **Route**: `GET /hunter/applications` (unchanged path and query)
- **Authentication**: Staff (`get_current_user` plus the Hunter staff gate). Unchanged.
- **Response Model** (additive):
  ```python
  class ApplicationSummary(BaseModel):
      ...
      # How the job entered the pipeline (`postings.source` / `.source_kind`).
      source: Optional[str] = None
      source_kind: Optional[str] = None
  ```
  `_summary()` sets `source=posting.source, source_kind=posting.source_kind`.
  The `GET /hunter/applications/{id}` posting already carries both fields (`PostingOut`).
- **Error Responses**: unchanged.

## 3. Database Schema & Migration Plan
None. `hunter.postings.source` and `.source_kind` already exist.

## 4. Frontend Implementation & DOM Contract
- `hunter-labels.js`: `POSTING_SOURCES`, `POSTING_VIAS`, `sourceLabel(item)`.
  Proposed words:
  - sources: link "A link you added", board "Job board", search "Saved search",
    mail_alert "Job alert email" (the dashboard's current wording);
  - vias: paste "Pasted link", share_target "Shared to Hunter", bookmarklet
    "Bookmarklet", extension "Browser extension", job_alert "Job alert email",
    board_poll "Watched job board".
- `hunter-board.js` `renderCard`: after the company meta, append the R5 span.
- `hunter-pipeline.js`: a `source` entry in `TABLE_COLUMNS` after `company`, and
  an `applicationCell` branch for it. One shared helper builds the
  `{via} · {vendor}` text for R5 and R6. It lives in `hunter-labels.js`
  (`provenanceLabel(item)`) so the board and the pipeline do not duplicate it.
- `hunter-review.js` `render()`: the R7 span before the vendor span.
- No new design tokens. The existing `.hunter-tile-meta` and `admin-muted`
  styles apply.

## 5. Security & Rate Limiting Review
- [x] Rate limits: unchanged.
- [x] No secrets: the fields are enum codes from the caller's own posting.
- [x] CSP: no inline-script change.
- `security-reviewer`: not required. No change to auth, tokens, rate limits, the
  CSP or user-controlled output (R9).

## 6. Verification & Test Plan

| R-ID | Proof |
| :--- | :--- |
| R1 | New integration test: a mail-alert ingest and a paste, then `GET /hunter/applications` asserting both pairs |
| R2 | Schema diff; full `PYTHONPATH=. pytest` green |
| R3 | `test_hunter_labels_contract.py` imports `POSTING_SOURCES`, `POSTING_VIAS`; grep for the board-poll literal |
| R4 | Contract test parametrisation; `node --test` cases for `sourceLabel` / `provenanceLabel` |
| R5 | `frontend/tests/hunter-board.test.js` card case |
| R6 | `frontend/tests/hunter-board.test.js` list-table case |
| R7 | `frontend/tests/hunter-review.test.js` facts case |
| R8 | Existing dashboard tests; grep |
| R9 | Verifier diff read |
| R10 | grep `docs/API.md`; `python3 scripts/check_docs.py` |
| R11 | All five gates |

## Delivery plan

1. **Backend**, `backend-implementer`, closes R1-R3:
   - files: `server/schemas/hunter.py`, `server/services/hunter/applications.py`,
     `server/services/hunter/postings.py`, a new or extended integration test,
     and `tests/backend/unit/test_hunter_labels_contract.py` (the new
     parametrise rows; this step depends on step 2's keys, which this spec fixes);
   - gates: `ruff`, then the touched tests.
2. **Frontend**, `frontend-implementer`, in parallel with step 1 (disjoint files,
   interface fixed above), closes R4-R9:
   - files: `hunter-labels.js`, `hunter-board.js`, `hunter-pipeline.js`,
     `hunter-review.js`, `hunter-dashboard.js`, possibly `frontend/hunter.css`,
     `frontend/tests/hunter-board.test.js` and `hunter-review.test.js`.
3. **Docs**, `docs-implementer`, after steps 1 and 2, closes R10:
   - files: `docs/API.md` (the applications row); `docs/JAVASCRIPT.md` /
     `docs/TESTING.md` only where counts or module notes change.
4. **Orchestrator** runs all gates once (R11), then `check_docs.py --fix --show-tokens`,
   then `verify`.
