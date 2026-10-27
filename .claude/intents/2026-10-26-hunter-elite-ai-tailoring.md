# Intent: Hunter Elite AI Tailoring, Anti-Detection & Dual Format

Status: Draft

## Persona and problem
Hunter user/operator applying to competitive roles. The current resume tailoring pipeline uses a single-shot, cost-capped prompt with a hardcoded `temperature: 0.2` and static timestamps (`2000-01-01 00:00:00`) in DOCX generation. This creates two distinct problems:
1. Low ATS and human recruiter pickup: bullets are rephrased without deep strategic decomposition of the job description's primary requirements, missing the Google XYZ achievement formula, lacking two-way tech acronym/synonym matching, and missing a targeted professional headline.
2. AI detection and heuristic flagging: low temperature (0.2) collapses token perplexity and burstiness (the primary signals commercial AI detectors look for), repetitive LLM clichés (*spearheaded, leveraged, orchestrated, pivotal*) appear, and static year-2000 timestamps/revision metadata in `python-docx` flag automated script generation.

## Goal
Transform Hunter's resume tailoring into an elite 4-pass agentic pipeline:
1. Pass 1: JD Decomposition & Requirement Taxonomy (extracting core mission, hard requirements, nice-to-haves, primary stack, and acronyms).
2. Pass 2: Strategic Blueprint (mapping candidate experience to JD requirements, selecting hero bullets, crafting targeted professional headline and narrative summary).
3. Pass 3: Google XYZ Bullet Engineering with dynamic burstiness, variable temperature (0.65), top-p (0.9), and strict prohibition of AI cliché words.
4. Pass 4: Critic & Stylometry/ATS validation (ensuring high keyword density, recency weighting, and natural sentence length variation).
5. Document Camouflage & Rendering:
   - Dynamic human-like office metadata (creation date 2–5 days ago, modification 1–3 hours ago, revision count 3–8, realistic editing duration, author set to candidate).
   - Targeted professional headline rendered below candidate name.
   - Dual format support: DOCX + ATS-friendly pure-Python PDF rendering (`fpdf2`).
   - Profile setting: `preferred_format` (`pdf` or `docx`) in `hunter.profiles` with Alembic migration.
6. Bypass dollar budget check for tailoring calls while logging usage in the ledger, with default `tailor_max_tokens` raised to 16,000 for full reasoning depth.

## Scope
In:
- Add `fpdf2` dependency to `server/requirements.in` and compile into `server/requirements.txt`.
- Multi-pass tailoring pipeline in `server/services/hunter/tailor.py` upgrading L2 and L3.
- Parameterize `bedrock_service.converse_json` to support `temperature` and `top_p`.
- Add bidirectional tech acronym and synonym expansion in `verify.py` and `tailor.py`.
- Human metadata camouflage and targeted title rendering in `server/services/hunter/render.py` for DOCX and PDF (`render_pdf`).
- Add `preferred_format` column (`VARCHAR(10)`, default `'pdf'`) to `hunter.profiles` with an Alembic migration.
- Add `preferred_format` to `ProfileIn` and `ProfileOut` schemas, updating frontend Profile tab.
- Document download endpoint `/documents/{document_id}/file` supporting format selection (`?format=pdf` or `?format=docx`).
- Tailoring budget bypass: exempt tailoring runs from the `$5.00` daily dollar cap while keeping usage tracking.
- Full unit and integration tests for multi-pass tailoring, PDF/DOCX rendering, verification, and profile format settings.

Out (non-goals):
- Modifying `/chat` persona or ceilings (ADR-023 holds).
- Modifying non-tailoring Hunter AI calls (briefs, prep, mail).
- Adding heavy C-extension PDF engines (e.g. WeasyPrint/cairo); `fpdf2` is pure Python.

## Decisions
- **4-Pass Agentic Loop over Single-Shot**: User approved deeper multi-pass loop for maximum quality despite increased latency (~30s).
- **Upgrading Both L2 and L3**: L2 strictly sources numbers/tools to citations (zero unverified claims), L3 allows proactive inferences with unverified claims flagged for sign-off.
- **fpdf2 for PDF**: 100% pure-Python, zero C-libraries, clean single-column ATS layouts.
- **Profile-Configurable Format**: `preferred_format` (`pdf` | `docx`) in `hunter.profiles`, defaulting to `pdf`.
- **Exempt Tailoring from Dollar Budget**: Tailoring runs regardless of the daily dollar ceiling; `tailor_max_tokens` default set to 16,000.

## Impacted layers
Database (Alembic migration), Backend (`tailor.py`, `render.py`, `verify.py`, `documents.py`, `applications.py`, `budget.py`, `bedrock_service.py`, `schemas/hunter.py`, `models/hunter/profile.py`, `routes/hunter_routes.py`), Frontend (`hunter-profile.js`, `hunter-review.js`), Docs (`DATABASE.md`, `API.md`, `ADR.md`).

## Risks
- Multi-pass tailoring takes longer (~25–35s); the UI review card must gracefully show loading progress without timing out.
- High-temperature generation (0.65) must still strictly respect L2/L3 verification invariants (handled by Pass 4 Critic and deterministic `verify.py`).
