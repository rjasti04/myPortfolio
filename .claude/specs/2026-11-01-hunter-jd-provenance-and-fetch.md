# Technical Specification: Hunter JD Provenance, Truncation Warnings, and Quick-Fetch Retry

**Related Intent**: `.claude/intents/2026-11-01-hunter-jd-provenance-and-fetch.md`
**Target Audience**: Owner
Status: Draft

---

## Requirements & Acceptance Criteria

**JD Provenance & Truncation (R1–R3)**
- **R1** `tailor_application` records `jd_sha256` (the 64-char hexadecimal SHA-256 of `posting.jd_text`) in `document.verification["tailoring"]["jd_sha256"]` for any tailoring run where `posting.jd_text` exists. `PackageOut.verification["tailoring"]` includes this field.
- **R2** `document.verification["tailoring"]["jd_truncated"]` is `True` if `len(posting.jd_text.strip()) > tailor.JD_PROMPT_CHARS` (30,000 characters), and `False` otherwise.
- **R3** In `frontend/js/hunter/hunter-review.js`, if `pkg.verification?.tailoring?.jd_truncated` is true, a `warn` notice is rendered:
  `"The job description exceeded 30,000 characters; tailoring used the first 30,000 characters."` as plain text. Packages where `jd_truncated` is false or missing render no notice.

**Quick-Fetch Re-attempt Endpoint (R4–R6)**
- **R4** Endpoint `POST /hunter/applications/{id}/fetch-jd` is added under `server/routes/hunter_routes.py`, protected by `require_superuser`.
  - Returns `{ "status": "ok", "jd_text": str, "jd_source": str, "fit_score": Optional[int] }` on successful fetch.
  - Returns `{ "status": "blocked", "reason": "jd_text_required", "message": str }` if the target site blocks automated fetch or yields text under 100 characters.
  - Returns `404` if the application is not owned by the authenticated user.
- **R5** On successful fetch:
  - Updates `posting.jd_text`, `posting.jd_sha256`, and `posting.jd_source` via `postings.set_jd(...)`.
  - Fills in missing `title`, `company`, or `locations` if extracted by `fetch_description`.
  - Computes fit score via `postings.score_fit(db, user, posting, application)`.
  - If `application.status == "needs_input"` and `application.block_reason == "jd_text_required"`, clears `block_reason` and transitions the application to `queued` with actor `"user"`.
- **R6** In `frontend/js/hunter/hunter-review.js`:
  - When `application.block_reason === "jd_text_required"`, a `"Retry Fetch"` button is rendered alongside the manual textarea.
  - Clicking `"Retry Fetch"` invokes `api.fetchJobDescription(application.id)`.
  - On `"ok"`, updates the textarea content, clears the blocked state, and announces success.
  - On `"blocked"`, displays an inline message or toast informing the user that automated fetch is blocked for this site and manual paste is required.

**Documentation & Quality Gates (R7–R8)**
- **R7** `docs/API.md`, `docs/BACKEND.md`, and `docs/SECURITY.md` describe the new `POST /hunter/applications/{id}/fetch-jd` route and the `jd_sha256`/`jd_truncated` fields in `verification.tailoring`.
- **R8** All CI quality gates pass: `npm run lint`, `npm test`, `ruff check server tests`, `PYTHONPATH=. pytest`, `check_csp_hashes.py`, and `check_docs.py --fix --show-tokens`.

---

## 1. Architectural Impact & Component Overview

```
                      ┌──────────────────────────────────────┐
                      │    POST /hunter/applications/        │
                      │         {id}/fetch-jd                │
                      └──────────────────┬───────────────────┘
                                         │
                        postings.fetch_description(link)
                                         │
                 ┌───────────────────────┴───────────────────────┐
                 ▼                                               ▼
         [Scrape / ATS OK]                                [Blocked / Empty]
                 │                                               │
      - postings.set_jd(...)                          Return status: "blocked"
      - postings.score_fit(...)                       Keep needs_input
      - transition to "queued"                                   │
                 │                                               ▼
                 ▼                                    Review card displays:
     Return status: "ok" + text                       "Site blocked fetch; paste below"
                 │
                 ▼
     Review card auto-populates
```

---

## 2. API Contract & Schemas

- **New Route**: `POST /api/hunter/applications/{id}/fetch-jd`
  - **Auth**: Bearer JWT (`require_superuser`)
  - **Response Schema (`FetchJdOut`)**:
    ```python
    class FetchJdOut(BaseModel):
        status: Literal["ok", "blocked"]
        reason: Optional[str] = None
        message: Optional[str] = None
        jd_text: Optional[str] = None
        jd_source: Optional[str] = None
        fit_score: Optional[int] = None
    ```
- **Modified Schema**:
  - `PackageOut.verification`: `tailoring` dictionary gains `jd_sha256: Optional[str]` and `jd_truncated: Optional[bool]`.
