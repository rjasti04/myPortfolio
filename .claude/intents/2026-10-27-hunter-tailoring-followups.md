# Intent: Hunter Tailoring Follow-ups

Status: Draft
Spec: `.claude/specs/2026-10-27-hunter-tailoring-followups.md`
Follows: `.claude/intents/2026-10-26-hunter-tailoring-coverage-gate.md` (shipped in 6d91d23)

## Goal
Close every open item from the tailoring review:
- show the coverage report on the review card;
- meter every Bedrock call a tailoring run makes;
- stop the AI headline from claiming more seniority than the candidate has;
- write acronym and long forms together where the job uses the other one;
- render the PDF in a Unicode font;
- put Skills right after the Summary;
- replace the faked document metadata with honest, minimal properties.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner - Hunter is the owner's staff-only job-application tool
- **Problem Statement**:
  - `verification.coverage` is stored but never shown, so gaps can't be acted on before approving.
  - `_model_tailoring` reports only the last of its 3-4 calls' tokens.
  - The headline is unverified: the blueprint can claim "Staff" when the candidate is "Senior".
  - An ATS matching "Kubernetes" misses a skill written "k8s".
  - The Latin-1 Helvetica PDF turns "→", "≥" and non-Latin names into "?".
  - Skills sit at the bottom of page 1-2.
  - PDF and DOCX metadata claim Microsoft Word as the creator, with random fake edit history. That ranks nothing and looks deceptive if inspected.

## Scope
**In:**
- Backend:
  - `render.py`: font, extraction, section order, metadata;
  - `tailor.py`: headline, acronym forms;
  - `applications.py`: token metering, package coverage.
- Frontend: the review card's coverage section (`hunter-review.js`, `hunter.css`).
- One vendored font family (DejaVu Sans), with its licence.
- Docs for the above.

**Out:** see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES module, no framework.
  - ADR-016: no third-party asset origin in the SPA. The font is server-side only and is never served to the browser.
  - ADR-023: prompts stay server-owned.
  - ADR-021: no new Python dependency (requirements are hash-pinned). PDF text extraction stays in-house.
- **Explicit Non-Goals**:
  - No CJK coverage: DejaVu has none. A missing glyph must not crash rendering.
  - No change to the verification rules, the coverage gate, the length budget or the tailor API request.
  - No schema or migration change.
  - No change to the manually edited headline (`PATCH .../target-title`), which stays the user's call.
  - Not touching python-docx's packaged `app.xml` template defaults.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Vendor DejaVu Sans Regular and Bold 2.37, pinned by sha256 (owner's choice) | Noto Sans; transliterate to Latin-1 | Broad Latin, Greek, Cyrillic and symbol coverage under a permissive licence; the pin makes the binary reviewable |
| Honest, minimal metadata: author and title from the name, real timestamps, revision 1, no creator claim (owner's choice) | Keep the spoofing | ATSs don't rank on it, and faked provenance is a liability |
| An over-senior headline falls back to the latest real title (owner's choice) | Keep it as a claim to tick | The headline is the first line a recruiter reads; it must be true without extra work |
| Skills right after the Summary in both formats (owner's choice) | Keep it last | The stack is seen in the top third of page 1 |
| Dual acronym forms are applied deterministically to the Skills section; the prompt only asks for them in bullets | Rewriting bullet text after the model | Skills aren't fact-verified, so adding the alias is safe at every level. Rewriting bullets after the fact would break L1's byte-identity rule |
| `extract_text` decodes fpdf2's ToUnicode CMap instead of adding pypdf | New dependency | ADR-021, and it doubles as proof the PDF text is machine-readable, which is what an ATS needs |
| The coverage list is rendered with `textContent` | `innerHTML` | Terms are derived from the job description, which is untrusted |
| New intent/spec pair | Amend the 2026-10-26 pair | That pair is shipped and verified; these are distinct follow-ups |

## Assumptions
- **Latest real title:** the title of the role with the latest end year, ties broken by master order (the same ordering as `_hero_roles`).
- **No seniority word:** a title with none (e.g. "Software Engineer") counts as `mid`.
- **Getting the font:** it is fetched once by the orchestrator from the official `dejavu-fonts` GitHub release 2.37 and committed. Nothing is fetched at runtime.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: not touched
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**:
  - The SPA bundle grows only by the small coverage section; `npm test` enforces the size budget.
  - The repo grows by about 1.4 MB of TTF. fpdf2 subsets the font, so each PDF grows only by the glyphs it uses.
- **API Cost / Rate Limits**: none. Metering becomes accurate; no call is added.
- **Security / Authentication**:
  - The coverage terms rendered in the DOM come from the JD (`textContent` only, and an XSS-payload test).
  - The vendored binary is pinned by sha256.
  - `security-reviewer` runs because user-controlled output reaches the DOM.
- **Deploy**: the API host must ship `server/services/hunter/fonts/`. It lives inside the `server` package, so any deploy that ships `server/` ships it. `render_pdf` fails loudly (a clear error) if the files are missing.
