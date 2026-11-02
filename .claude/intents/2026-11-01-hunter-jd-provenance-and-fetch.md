# Intent: Hunter Job Description Provenance, Truncation Warnings, and Quick-Fetch Retry

Status: Draft
Spec: `.claude/specs/2026-11-01-hunter-jd-provenance-and-fetch.md`
Follows: `.claude/intents/2026-10-30-hunter-tailoring-truthfulness.md` (shipped)

## Goal
Provide full provenance and transparency for the job description used during resume tailoring, notify the user when an oversized job description is truncated, and provide an on-demand quick-fetch retry button for stalled job applications blocked on missing job descriptions.

## Scope
**In**:
1. **JD Provenance**: Include `jd_sha256` in `verification.tailoring` metadata, linking the tailored resume package immutably to the exact job description text used.
2. **JD Truncation Warnings**: When a job description exceeds `tailor.JD_PROMPT_CHARS` (30,000 characters), record `jd_truncated: True` in `verification.tailoring` and display a clear, accessible warning on the review card.
3. **Quick-Fetch Retry Endpoint**: Add `POST /api/hunter/applications/{id}/fetch-jd` to allow staff users to trigger an immediate re-fetch of the original posting URL when an application is in `needs_input` with `block_reason == "jd_text_required"`.
4. **Review Card UI**: Render the truncation warning badge on the review card, and provide a "Retry Fetch" button next to the manual JD paste textarea in `needs_input`.

**Out**:
- Automated periodic background retries for non-LinkedIn jobs (the owner prefers an on-demand button in the review card).
- Changing prompt contents or the 30k character ceiling (covered in Phase 3).
- Modifying the underlying parser or database schema (all metadata fits in existing JSON columns and responses).

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner - Hunter is the owner's staff-only job-application tool
- **Problem Statement**:
  - Resumes are tailored against job descriptions, but until now, packages did not record the SHA-256 hash of the specific JD text used. If the JD changes or is edited later, there is no audit trail.
  - Job descriptions exceeding 30,000 characters are silently truncated before reaching the LLM prompts without warning the user.
  - When non-LinkedIn ATS postings fail an initial scrape during intake (e.g. transient network blips, temporary blocks, or slow loading), the application gets stuck in `needs_input` (`jd_text_required`). The user currently has no option to retry the fetch other than manually finding the URL, copying the text, and pasting it.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Vanilla ES modules, no framework.
  - ADR-016: No third-party asset origin.
  - ADR-021: No new Python dependency.
  - ADR-027: Staff-only routes behind `get_current_user` (`require_superuser`).
  - SSRF protection: Re-fetch must use the existing allowlisted, SSRF-guarded `postings.fetch_description`.
  - DOM safety: All labels and warning messages must be rendered as text nodes (`textContent`), never `innerHTML`.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Store `jd_sha256` and `jd_truncated` in `verification["tailoring"]` | Add new database columns to `documents` table | `verification` is already a JSON column returned in `PackageOut.verification`; avoiding DB schema migrations prevents downtime and maintains backward compatibility. |
| Dedicated endpoint `POST /hunter/applications/{id}/fetch-jd` | Re-use `POST /hunter/enrich` | `/enrich` is specifically tailored for LinkedIn guest jobs with batching, hourly caps, and company metadata extraction; a dedicated endpoint cleanly handles single-application re-fetches for any ATS source. |
| Button next to JD paste box in Review Card | Auto-retry daemon | The user explicitly requested an interactive button on the review card; automated scrapers can hit rate limits or IP bans without user supervision. |

