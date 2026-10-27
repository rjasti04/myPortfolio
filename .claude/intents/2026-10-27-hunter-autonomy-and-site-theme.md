# Intent: Hunter Autonomous Mode, Profile UX and the Site Default Theme

Status: Draft
Spec: `.claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md`

## Goal
Seven owner requests and three verifier follow-ups:

1. Edit the skills inventory in Hunter's Profile tab.
2. Add an **Autonomous** apply mode that auto-submits even L3 packages with unverified claims, once fit ≥ the auto minimum, and logs every unconfirmed claim it sends.
3. Make every Hunter dropdown container opaque.
4. Make "Where you apply" a searchable multi-select of region groups and countries.
5. Let "jobs per day from email alerts" be 0.
6. Validate Hunter inputs as they are typed, not only on save.
7. Give the admin a new **Theme** tab that sets the site's default palette and light/dark mode. Every visitor uses that default unless they have saved their own theme.

The verifier follow-ups:

- make the 2FA test's TOTP codes independent of the machine's DST offset;
- widen the exact-limit inflation test;
- annotate the stale drift row in `docs/design-system.md`.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: the default theme is what every visitor first sees.
  - [ ] 2. Portfolio as a Work Sample
  - [x] 3. Owner: Hunter is his tool, and the Theme tab is his control.
- **Problem Statement**:
  - **Skills inventory:** it feeds tailoring, coverage and verification, but can only be set through the API.
  - **Autopilot brake:** it never auto-submits a package with unverified claims, a rewrite above L2, or a verification status other than `pass`. So L3 automation is impossible.
  - **Dropdowns:** Hunter's menus are translucent glass, and the page bleeds through them.
  - **Regions:** "Where you apply" is a long checkbox grid.
  - **Email alerts:** capture cannot be turned off (minimum 1).
  - **Validation:** out-of-range input is only reported on Save.
  - **Theme:** the site theme exists only as each visitor's local choice, so the owner cannot set a default.

## Scope
**In:**
- **Hunter backend:**
  - the `autonomous` apply mode (schema, model check constraints, migration, autopilot rule, claim log);
  - `jobs_per_day_alerts` minimum of 0.
- **Hunter frontend:**
  - the skills inventory editor;
  - the countries multi-select;
  - the Autonomous mode, and showing the claims it sent;
  - opaque dropdowns;
  - inline validation.
- **Site theme:**
  - a `site_theme` table and migration;
  - anonymous `GET /api/theme`;
  - admin-only `PUT`/`DELETE /api/admin/theme`;
  - an admin "Theme" tab;
  - the client's default-theme cache and precedence (in `theme-bootstrap.js`, `theme.js` and `theme-customizer.js`).
- ADR entries, docs, and the three test and doc follow-ups.

**Out:** see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001 (vanilla modules) and ADR-016 (no third-party assets).
  - ADR-014 (Alembic only).
  - ADR-023 (server-owned prompts).
  - `design-system.md` component rules: custom comboboxes, never a bare `<select>`.
  - `index.html`'s inline scripts stay untouched, so no CSP hash changes.
- **Explicit Non-Goals**:
  - No server-side injection of the theme into HTML. The first visit before the cache fills shows the built-in theme.
  - No per-user theme stored on the server. A visitor's "saved theme" stays in `localStorage`.
  - The default theme does not apply to the standalone app pages (crypto, json, diff, cron, arcade, ucl, worldcup), which use their own theme vocabulary.
  - Autonomous mode does not bypass consent, pause, warm-up, the pacing caps, `answers_unresolved`, the executor check, or the immutable-fingerprint rejection. A `rejected` package is never built, so it never ships.
  - The 2FA flake is not claimed fixed. The TOTP-clock change removes one real latent cause, nothing more.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| **Autonomous: bypass every claim brake but log every claim** (owner's choice). Argued against a standing decision: **ADR-027** ("L3 may add claims, each flagged until the user ticks it") is amended by a new **ADR-032** for this mode only | Keep a brake for invented numbers and tools; bypass with no log | The owner chose full automation with an audit trail. Turning it on still needs the existing step-up and consent (R60), and the claims sent are recorded on the `auto_approved` event and shown on the application |
| The claim log lives in the existing `auto_approved` event's `details` | A new column | No schema change for the log, and the event timeline already renders on the application |
| **Site theme: palette + light/dark mode, configured in a new admin-only Admin tab** (owner's choice). New **ADR-033** | Palette only; server-side HTML injection | The owner chose both. Injection would make the static site dynamic and change the CSP hashes on every edit |
| Default delivered by anonymous, cacheable `GET /api/theme`. The client caches it in `localStorage` (`rj_theme_default`), and `theme-bootstrap.js` applies it before first paint on later visits | Fetch before first paint | A blocking fetch would cost first paint, which outranks everything for visitors (AGENTS.md "What This Project Is") |
| Precedence: the visitor's saved mode (`theme`) and palette (`rj_theme_palette`) > the admin default > the OS preference and built-in palette. Customiser "Reset" falls back to the admin default | The default overrides visitor choices | Matches "unless they have custom theme saved" |
| `GET /api/theme` is a new deliberately anonymous endpoint. It is read-only and returns non-sensitive config | Requiring auth | Every visitor, signed in or not, needs it. This is recorded as a change to the anonymous surface |
| Countries multi-select keeps region groups (e.g. EU) first, then countries by name (owner's choice). Stored codes are unchanged | Countries only | The answers catalog keys on the group codes |
| Skills inventory as editable rows: name, years, level (owner deferred to me) | Tag input | It is the only option that covers every `SkillItem` field |
| Opaque Hunter dropdowns: amend `.claude/rules/design-system.md` §2 for Hunter (opaque surface, no backdrop blur) | Keep the glass | The owner's explicit request |
| Inline validation: one shared helper in `hunter-api.js` driven by each control's constraints (`min`, `max`, `required`, `pattern`, `maxlength`, `type`) | Per-form ad-hoc checks | One behaviour everywhere, and it can be tested once |

## Assumptions
- `jobs_per_day_alerts = 0` means no new postings are captured from email alerts. Alert mail is still read for application status.
- When the admin sets no mode, the default mode is "system" (null), and the OS preference applies.
- The admin's palette uses the theme customiser's three raw colours (primary, secondary, accent). Each client derives the light and dark variants with the customiser's existing `getDerivedPalette`.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (includes the build and the budgets) && `python3 scripts/check_ui_standards.py`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-fail-under=55`
- [x] **Database**: `PYTHONPATH=. alembic check` (from `server/`), against a Postgres if available; otherwise CI's run
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**:
  - **Requests:** one small anonymous request after load on the SPA, admin and Hunter pages. It never blocks first paint.
  - **Bundles:** the SPA and Hunter bundles grow. `npm test` enforces the budgets, and the build file's rule re-budgets Hunter if needed.
- **API Cost / Rate Limits**: no Bedrock change. `GET /api/theme` is one primary-key read with `Cache-Control: public, max-age=300` and sits under the general per-IP limit.
- **Security / Authentication**:
  - **New anonymous endpoint:** `GET /api/theme`.
  - **New admin-only writes:** `PUT` and `DELETE /api/admin/theme`.
  - **Colour validation:** values are strictly `^#[0-9a-fA-F]{6}$` before they reach any CSS custom property. Nothing goes through `innerHTML`.
  - **Autonomous mode:** it can send unconfirmed claims to employers under the owner's name. The mitigations are a step-up to enable it, consent, the log, and visibility on the application.
  - **Review:** `security-reviewer` runs.
- **Data integrity**:
  - **Migration:** one Alembic revision adds `site_theme` and widens both `apply_mode` check constraints.
  - **Downgrade:** it reverts `autonomous` rows to `auto_strong` first, so the narrower constraint holds.
