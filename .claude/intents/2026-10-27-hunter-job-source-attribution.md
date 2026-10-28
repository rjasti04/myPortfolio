# Intent: Hunter job source attribution

Status: Approved 2026-10-27, in implementation

## Goal

Every job on Hunter's status board and review card says how it got into the
pipeline (a job alert email, a pasted link, the share target, the extension, the
bookmarklet or a watched job board) and where it is posted (LinkedIn or the ATS
vendor). An owner looking at 52 jobs can then tell that 50 came from LinkedIn
alert emails and 4 from pasted links, and not take them for active board polling.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner (Hunter is staff-only)
- **Problem Statement**:
  A telemetry check found that the 52 jobs in the pipeline were not produced by
  board polling. 50 were ingested by `hunter-mail-sync` from 23 LinkedIn alert
  emails, and 4 were pasted links. Ingestion "paused" only because no new alert
  email had arrived since October 22. `postings.source` and
  `postings.source_kind` already record this, but the board's data
  (`ApplicationSummary`) leaves them out and no screen shows them. That gave the
  impression that Hunter was running web searches without tokens.

## Scope

In:
- `source` and `source_kind` on each `GET /hunter/applications` item, added
  alongside the existing fields.
- One shared label map in `hunter-labels.js` for both codes, covered by the
  labels contract test. The dashboard's local `SOURCES` map moves into it.
- An attribution line on each Kanban card ("Job alert email · LinkedIn"), a
  "Source" column in the list view, and a source fact on the review card. The
  review card already shows the vendor.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules only.
  - ADR-016: no new asset origin. This change adds none.
  - ADR-023: not touched.
- **Explicit Non-Goals**:
  - Ingest freshness or per-source counts on the pipeline ("last alert Oct 22").
    The owner chose attribution only.
  - Filtering or sorting the board by source.
  - Any schema or migration change. The columns already exist.
  - Backfilling `source_kind` on old rows. A row with no `source_kind` falls back
    to its `source` label.
  - Changing the dashboard's "By source" split text.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`
- [ ] **Database**: none. No model or column change, and `alembic check` is unaffected.
- [x] **Docs**: `python3 scripts/check_docs.py --fix --show-tokens` (`docs/API.md` sentence, module counts)

## Decisions
- **Show `source_kind` first, then `source`.** `source_kind` is the more specific
  code (`paste` and `share_target` both have `source = link`). Rejected: showing
  only `source`, which cannot tell a paste from an extension share.
- **Use the application's `target` for the vendor.** It is already on
  `ApplicationSummary` and is what the review card shows today. Rejected: adding
  `posting.target`, which would duplicate the same value.
- **Add `POSTING_SOURCES` and `POSTING_VIAS` constants next to `INTAKE_VIAS` in
  `services/hunter/postings.py`.** The labels contract test reads codes from
  server constants (spec R36 of the original Hunter spec). Rejected: literal
  tuples in the test, which would drift silently.
- **One combined label, `{via} · {vendor}`, on cards and in the list column.**
  Rejected: two separate columns, which cost mobile width (AGENTS.md priority 1).

## Assumptions
- `search` is a documented `postings.source` value that no code path writes yet.
  It gets a label anyway ("Saved search", as the dashboard has it).
- The attribution text is built only from server enum codes passed through a
  label map, and set via `textContent`. It is not user-controlled output, so no
  `security-reviewer` pass is needed. Auth on `GET /hunter/applications` is
  unchanged (Staff).

## 4. Risks & Mitigations
- **Performance / Asset Size**: a few hundred bytes of JS. The posting is already
  joined in `_summary()`, so there is no new query.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: no change to guard tiers. The fields are the
  caller's own posting metadata.
