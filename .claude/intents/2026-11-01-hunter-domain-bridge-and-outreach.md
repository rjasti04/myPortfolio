# Intent: Hunter Tailoring Domain Bridge Strategy & Multi-Channel Outreach Engine

Status: Approved
Spec: `.claude/specs/2026-11-01-hunter-domain-bridge-and-outreach.md`
Follows: `.claude/intents/2026-11-01-hunter-tailoring-quality.md`

## Goal
Expand Hunter's tailoring intelligence and application review workflow by:
1. Integrating the **Domain Bridge Strategy** (structural parallel mapping for cross-industry roles) into resume blueprinting and synthesis.
2. Introducing a profile-driven **Narrative Anchors** framework on `HunterProfile` to ground strategic mapping to candidate-specific proof pillars (Scale/Real-Time, In-House Platform/Vendor Replacement, Customer 360/MDM, AI/Bedrock).
3. Implementing an automated **AI Outreach & Application Notes Engine** that generates 3 high-impact outreach assets per tailored application (Application Note $\le$ 400 chars, LinkedIn DM 75–100 words, Cold Email 150–200 words with 3 bullets).
4. Enforcing deterministic validation gates on the generated messages (length bounds, banned AI clichés, and technology hallucination detection).
5. Surfacing outreach drafts in Hunter's review modal with one-click clipboard copy, character counters, and `mailto:` integration.

## Scope
**In**:
1. **Schema & Migration**:
   - Add `narrative_anchors` (JSON, nullable) to `hunter.profiles`, pre-seeded with Rajeev's 4 core domain pillars.
   - Add `outreach_drafts` (JSON, nullable) to `hunter.applications`.
   - Single linear Alembic migration.
2. **Pydantic Schemas**:
   - `NarrativeAnchor`, `ApplicationNoteDraft`, `LinkedInDMDraft`, `ColdEmailDraft`, and `OutreachDrafts`.
   - Updated profile and application schemas.
3. **Resume Prompting & Domain Bridge**:
   - Add the "Structural Parallel Rule" to `_COMMON_RULES` and `BLUEPRINT_PROMPT` in `server/services/hunter/tailor.py`.
   - Inject profile narrative anchors into the Blueprint stage so target pain points map to matching verified achievements.
4. **Outreach Generation & Deterministic Gating**:
   - Add `generate_outreach_drafts()` in `server/services/hunter/tailor.py` using a focused Bedrock call with decomposition + blueprint + resume facts + anchors.
   - Deterministic validator enforcing character length ($\le$ 400 chars for App Note), word bounds (75–100 for LinkedIn, 150–200 for Email), banned AI words, and technology grounding (`technologies_in`).
   - Store generated drafts on `HunterApplication.outreach_drafts` during L2/L3 tailoring.
5. **API & UI**:
   - Expose `outreach_drafts` on application endpoints and provide `POST /hunter/applications/{id}/outreach` for on-demand regeneration.
   - In `frontend/js/hunter/hunter-review.js`, render a dedicated "Tailored Outreach & Notes" section with character/word counter badges and copy buttons.

**Out**:
- Adding `.docx` export (retaining zero-dependency PDF/HTML per ADR-021).
- Automatically sending outreach emails (Hunter remains strictly drafts-only; the user sends from their own client).
- Modifying non-Hunter features.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Profile-driven narrative anchors on `HunterProfile` | Hardcoding personal pillars in `tailor.py` | Preserves clean code architecture and multi-tenant extensibility while letting the candidate configure specific proof points. |
| Sequential Bedrock pass using shared blueprint | Monolithic single-pass resume + outreach prompt | Modular token budgets, avoids overloading synthesis prompt context, and allows independent outreach regeneration. |
| Deterministic gate (length, banned words, tech scan) | Unvalidated LLM output or LLM-as-judge | Adheres to ADR-023 determinism, ensures strict compliance with ATS text limits, and prevents hallucinated technologies. |
| ATS HTML/PDF rendering | Adding `python-docx` | Preserves ADR-021 (no new Python dependencies) and avoids bloat. |

