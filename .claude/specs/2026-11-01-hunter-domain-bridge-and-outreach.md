# Technical Specification: Hunter Tailoring Domain Bridge Strategy & Multi-Channel Outreach Engine

**Related Intent**: `.claude/intents/2026-11-01-hunter-domain-bridge-and-outreach.md`
**Target Audience**: Owner
Status: Approved

---

## Requirements & Acceptance Criteria

**Database & Migrations (R1, R2, R3)**
- **R1** `HunterProfile` (`server/models/hunter/profile.py`) defines `narrative_anchors = Column(JSONType, nullable=True)`.
- **R2** `HunterApplication` (`server/models/hunter/application.py`) defines `outreach_drafts = Column(JSONType, nullable=True)`.
- **R3** An Alembic migration (`server/alembic/versions/`) creates both columns and seeds existing `hunter.profiles` with Rajeev's 4 core pillars (`scale_realtime`, `inhouse_vendor_replacement`, `customer360_crm_mdm`, `ai_ml`).

**Pydantic Schemas (R4)**
- **R4** `server/schemas/hunter.py` defines:
  - `NarrativeAnchor(domain_trigger, pain_point, proof_points)`
  - `ApplicationNoteDraft(text, char_count, sentence_count)`
  - `LinkedInDMDraft(text, word_count)`
  - `ColdEmailDraft(subject, body, word_count, bullets)`
  - `OutreachDrafts(application_note, linkedin_dm, cold_email, generated_at)`
  - Exposes `narrative_anchors` on `HunterProfileIn`, `HunterProfilePatch`, `HunterProfileOut`.
  - Exposes `outreach_drafts` on `ApplicationDetailOut` and `ApplicationListOut`.

**Domain Bridge Strategy in Resume Tailoring (R5, R6)**
- **R5** `_COMMON_RULES` and `BLUEPRINT_PROMPT` in `server/services/hunter/tailor.py` incorporate the **Structural Parallel Rule**:
  *"If the target company or role operates in an industry outside the candidate's background, never claim or imply experience in their domain. Instead, frame the candidate's high-volume B2B/B2C distribution, pricing, and order-to-cash architecture as an exact structural parallel to the target's engineering challenges."*
- **R6** `blueprint_resume()` in `server/services/hunter/tailor.py` accepts `narrative_anchors: Optional[list[dict[str, Any]]] = None`, injecting them into the blueprint prompt so Bedrock explicitly maps target requirements to candidate pillars.

**Multi-Channel Outreach Generation & Deterministic Validation (R7, R8)**
- **R7** `generate_outreach_drafts()` in `server/services/hunter/tailor.py`:
  - Executes a sequential Bedrock pass using the decomposed JD, the strategic blueprint, verified resume facts, and narrative anchors.
  - Generates 3 structured messages:
    1. *Application Note*: strictly 3–4 sentences, $\le$ 400 characters, high-impact structural parallel.
    2. *LinkedIn DM*: 75–100 words, conversational tone, low-friction CTA.
    3. *Value-Driven Cold Email*: 150–200 words, 3 high-impact bullets mapped to target pain points, low-friction CTA.
- **R8** `validate_outreach_drafts()` enforces deterministic quality gates:
  - App note character count $\le$ 400 (trims trailing whitespace/filler if needed).
  - LinkedIn DM word count bounds (75–100 words).
  - Cold email word count bounds (150–200 words) and exactly 3 bullets.
  - Zero words from `BANNED_AI_WORDS`.
  - Zero ungrounded technologies (using `technologies_in` vs candidate master resume).

**Application Integration & API (R9, R10)**
- **R9** `tailor_application()` in `server/services/hunter/applications.py`:
  - When tailoring at L2 or L3, invokes `generate_outreach_drafts()` and writes the result to `HunterApplication.outreach_drafts`.
- **R10** `server/routes/hunter_routes.py` adds `POST /hunter/applications/{application_id}/outreach` to allow on-demand generation or re-drafting of outreach messages.

**Frontend Review UI (R11)**
- **R11** In `frontend/js/hunter/hunter-review.js`, `createReview()` renders an "Outreach & Application Notes" section:
  - Displays the 3 message cards with character/word count indicators.
  - Provides a one-click "Copy" button for each message with visual "Copied!" feedback.
  - Offers a `mailto:` link for the Cold Email.
  - Provides a "Regenerate Outreach" button when viewing an application.

**Quality Gates (R12)**
- **R12** All repo quality gates pass cleanly:
  - `npm run lint` and `npm test`
  - `server/.venv/bin/ruff check server tests`
  - `PYTHONPATH=. server/.venv/bin/pytest`
  - `alembic check`
  - `python3 scripts/check_csp_hashes.py`
  - `python3 scripts/check_docs.py --fix --show-tokens`

