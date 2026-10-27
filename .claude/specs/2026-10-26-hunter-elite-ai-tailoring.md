# Spec: Hunter Elite AI Tailoring, Anti-Detection & Dual Format

Intent: `.claude/intents/2026-10-26-hunter-elite-ai-tailoring.md`
Status: Draft

## Requirements & Acceptance Criteria

- **R1: Multi-Pass Agentic Tailoring Architecture**
  - In `server/services/hunter/tailor.py`, replace the single-shot prompt with a 4-pass agentic loop for L2/L3:
    - Pass 1: `decompose_jd(jd_text)` extracts core mission, hard requirements, nice-to-haves, primary tech stack, and acronyms (`temperature: 0.1`).
    - Pass 2: `create_blueprint(master, jd_profile, level)` maps candidate experience to requirements, selects hero roles/bullets, generates targeted professional title headline, and drafts narrative summary (`temperature: 0.3`).
    - Pass 3: `synthesize_bullets(master, blueprint, jd_profile, level)` rewrites bullets using the Google XYZ formula ("Accomplished [X] by doing [Z], resulting in [Y]"), alternating sentence length (burstiness), using `temperature: 0.65` and `top_p: 0.9`. Explicitly bans AI cliché vocabulary (*spearheaded, leveraged, orchestrated, pivotal, seamless, testament, fostered*).
    - Pass 4: `critic_and_polish(tailored_draft, master, jd_profile, level)` verifies keyword density, recency weighting, citation alignment, and burstiness before returning the final `ResumeStructure`.
      - *Superseded by `.claude/specs/2026-10-26-hunter-tailoring-coverage-gate.md`: the LLM critic is removed; a deterministic coverage, banned-word and length-budget gate decides acceptance.*
  - Check: Unit tests with mock Bedrock responses asserting 4 sequential calls with correct temperatures and schema output.

- **R2: Parameterized Bedrock Converse JSON**
  - In `server/services/bedrock_service.py:converse_json`, add optional parameters `temperature: float = 0.2` and `top_p: Optional[float] = None`.
  - Check: Unit tests verifying that custom temperature and top_p values are passed to Bedrock `inferenceConfig`.

- **R3: Bidirectional Acronym & Synonym Resolution**
  - In `server/services/hunter/verify.py` and `tailor.py`, add `TECH_ALIASES` mapping acronyms to expanded forms (`k8s` $\leftrightarrow$ `kubernetes`, `aws` $\leftrightarrow$ `amazon web services`, `gcp` $\leftrightarrow$ `google cloud platform`, `postgres` $\leftrightarrow$ `postgresql`, `ts` $\leftrightarrow$ `typescript`, `js` $\leftrightarrow$ `javascript`, `ci/cd` $\leftrightarrow$ `continuous integration`, etc.).
  - Check: Pytest verifying that a master resume with "AWS" matches a JD requiring "Amazon Web Services" without being marked missing or rejected.

- **R4: Document Camouflage & Targeted Headline in DOCX**
  - In `server/services/hunter/render.py:render_docx`:
    - Remove fixed timestamp `2000-01-01`.
    - Generate plausible human timestamps: `created` jittered to 2–5 days ago, `modified` to 1–3 hours ago.
    - Set `revision` to random integer between 3 and 8.
    - Set `last_modified_by` and `author` to candidate name (`resume.contact.name` or "User").
    - If `target_title` is present, render bold 12pt title run right beneath candidate name before contact info.
  - Check: Pytest asserting that generated DOCX properties have non-year-2000 timestamps, revision $\ge 3$, and target title is present in paragraphs.

- **R5: Pure-Python ATS-Friendly PDF Rendering via fpdf2**
  - Add `fpdf2` to `server/requirements.in` and compile hash-pinned `server/requirements.txt`.
  - In `server/services/hunter/render.py`, add `render_pdf(resume: ResumeStructure, target_title: Optional[str] = None, headings: Optional[dict[str, str]] = None) -> bytes`.
  - Generate a single-column, ATS-parseable PDF using standard fonts (Helvetica/Arial), clear section margins, consistent leading, and embedded PDF metadata (`/Author`, `/Title`, `/CreationDate`, `/ModDate`).
  - Check: Pytest asserting valid PDF header `b"%PDF-"`, non-zero bytes, text extraction matching resume content, and metadata fields populated.

- **R6: Profile Preferred Format & Alembic Migration**
  - Add column `preferred_format VARCHAR(10) NOT NULL DEFAULT 'pdf'` to `hunter.profiles` with check constraint `preferred_format IN ('pdf', 'docx')`.
  - Down revision: `c3d4e5f6a7b8`. Single head, clean `alembic check`.
  - Update `server/models/hunter/profile.py`, `server/schemas/hunter.py:ProfileIn, ProfileOut`, and `frontend/js/hunter/hunter-profile.js` to expose the preferred format select.
  - Check: Alembic migration tests, Pydantic schema validation, and httpx endpoint tests.

- **R7: Document Generation & Download Route Flexibility**
  - In `server/services/hunter/applications.py:tailor_application`:
    - Check candidate's `profile.preferred_format`. If `'pdf'`, render PDF as primary document; if `'docx'`, render DOCX. Store both formats or render on-demand.
  - In `server/routes/hunter_routes.py:download_document`:
    - Support query parameter `?format=pdf` or `?format=docx`. If requested format differs from stored document, render on-the-fly using the stored `structured` JSON and return appropriate MIME and filename.
  - Check: Pytest verifying `GET /hunter/documents/{id}/file?format=pdf` returns `application/pdf` and `?format=docx` returns `application/vnd.openxmlformats-...`.

- **R8: Tailoring Budget Bypass & 16,000 Token Default**
  - In `server/services/hunter/budget.py` and `applications.py`:
    - Bypass the `$5.00` daily dollar budget refusal specifically for tailoring calls (`run_metered(..., bypass_cap=True)`), while still recording ledger transaction rows for auditability.
    - Set default `TAILOR_MAX_TOKENS = 16000` in `tailor.py` and clamp effective ceiling accordingly.
  - Check: Pytest proving tailoring succeeds even when user's daily budget is zero or exhausted.

- **R9: Verification, Quality Gates & Documentation Updates**
  - Update `docs/DATABASE.md`, `docs/API.md`, and `docs/ADR.md`.
  - Run `scripts/check_docs.py --fix --show-tokens`.
  - Backend tests pass: `PYTHONPATH=. pytest tests/backend/test_hunter_tailor.py tests/backend/test_hunter_render.py tests/backend/test_hunter_applications.py`.
  - Linter passes: `ruff check server tests`.

---

## Components
- `server/requirements.in` / `server/requirements.txt` (`fpdf2`)
- `server/alembic/versions/` (migration for `preferred_format`)
- `server/models/hunter/profile.py` (`preferred_format`)
- `server/schemas/hunter.py` (`preferred_format` in `ProfileIn`/`ProfileOut`)
- `server/services/bedrock_service.py` (`temperature` and `top_p` in `converse_json`)
- `server/services/hunter/tailor.py` (4-pass agentic loop, Google XYZ, banned words, `TAILOR_MAX_TOKENS = 16000`)
- `server/services/hunter/verify.py` (`TECH_ALIASES`)
- `server/services/hunter/render.py` (`render_pdf`, humanized timestamps, `target_title` in DOCX/PDF)
- `server/services/hunter/budget.py` (cap bypass for tailoring)
- `server/services/hunter/applications.py` (format selection, 4-pass orchestration)
- `server/routes/hunter_routes.py` (format query param on file download)
- `frontend/js/hunter/hunter-profile.js` (preferred format dropdown)
- `frontend/js/hunter/hunter-review.js` (dual-format download buttons)
