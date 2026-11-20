# Intent: Review Follow-ups — Quick Wins, Lazy Theme Editor, Error Triage, Contact Inbox, 2FA Recovery Codes

Status: Approved 2026-11-19 — P1 64dd8ba, P2 a68a9e7, P3 ab7b430 committed; Phase 4 in progress

## Goal

Act on the verified gaps from the 2026-11-19 external review in four independently
shippable phases. When it is done: the AI persona and the sitemap describe the site as
it is; the 58 KB theme editor no longer loads for every visitor; client errors already
stored in `user_activity_events` are readable in `/admin`; a contact message survives
an SMTP failure and is readable in `/admin`; and a user who loses their authenticator
can recover the account themselves with a single-use recovery code instead of the
operator running `scripts/clear_2fa.py` over SSH.

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: smaller first-load JS (Phase 1), an AI that answers correctly about `/cron`, `/crypto`, `/json`, `/diff` (Phase 1), and recruiter messages no longer lost to SMTP (Phase 3)
  - [x] 2. Portfolio as a Work Sample: critical-path bundle budget, Sentry-lite triage without a third-party script, recovery codes rounding out the auth showcase
  - [x] 3. Owner: error triage card and contact inbox in `/admin`; self-service 2FA recovery
- **Problem Statement**:
  1. `persona.siteFacts` (`content/resume.json:253`) leaves out all four Dev Tools and the public Activity view, and `bedrock_service.py` tells the model to deny anything unlisted, so the AI gives wrong answers about this site.
  2. `frontend/sitemap.xml:33` says "Four games"; `/arcade` has six.
  3. `main.js:46` (and `theme.js:2`, via shared exports) pulls all of `theme-customizer.js` (1,462 lines, 58 KB) into the eager bundle. Most visitors never open the palette.
  4. The only bundle budget is one SPA+apps total (`build.mjs:343`, 99% full), so it cannot tell critical-path bloat apart from lazy-chunk growth.
  5. The skills-carousel dots are `role="tab"` without roving tabindex (A11Y-7).
  6. `docs/design-system.md` lists Z-1, Z-2, BTN-1, A11Y-1, A11Y-2 and MOD-1 as open, and the review says they are fixed.
  7. `client_error` events (name, message, stack head, path) are stored but shown only as a count.
  8. `POST /contact` (`contact_routes.py`) emails and forgets. An SMTP failure or a spam-filtered message leaves no record.
  9. No 2FA recovery codes (`docs/SECURITY.md` "Known limitations"). A lost authenticator can only be recovered by the operator, over SSH.

## Scope

**In:** the nine problems above, delivered as four phases:
- **P1:** quick wins plus the lazy theme editor and the split budget.
- **P2:** the error card.
- **P3:** the contact inbox.
- **P4:** recovery codes.

Each phase is implemented, gated, verified to PASS and committed before the next one starts.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules; new admin views follow the existing `admin-*.js` module idiom.
  - ADR-016: no third-party origin. Error triage is self-hosted, with no Sentry SDK.
  - ADR-023: untouched; only `siteFacts` content changes, never the prompt structure or the model.
  - ADR-014: both new tables come in through Alembic revisions on the single head (`e1f2a3b4c5d6`).
  - `POST /contact` stays anonymous, and its response contract (200 / 502 → FormSubmit fallback) is unchanged.
- **Explicit Non-Goals**:
  - The CSS reclaim pass on the ACTIVITY / AI PAGE regions of `styles.css`, and APP-4. Each needs its own audit.
  - Lazy-loading the customizer on `/admin` or `/hunter`. Those pages have their own entries, and Hunter has its own budget.
  - The other open review items: HSTS, PWA `shortcuts`, Passkeys/WebAuthn, `20261109-U1`, `20261109-C1`. The user did not select them.
  - Showing a remaining-recovery-code count in `/auth/me`. The use notification email reports it instead.
  - Encrypting `totp_secret` at rest. That is a separate known limitation.
  - A reply-from-admin feature in the inbox. A `mailto:` link is enough.
  - Storing the submitter's IP with a contact message (data minimisation).

## Decisions
| Decision | Rejected alternative | Why |
| :--- | :--- | :--- |
| One intent/spec with four phases, each verified and committed separately (user choice) | Four separate pairs; one big PR | Failures stay inside their phase without four rounds of gatekeeping |
| Split `theme-customizer.js` into `theme-palette.js` (pure helpers, eager) and `theme-customizer.js` (popover UI, lazy) | Dynamic `import()` of the existing file | esbuild splits at module granularity. While `theme.js` imports `reapplyCustomTheme` from the same file, the whole file stays eager |
| Add a **critical-path** budget group alongside the existing total | Replace the total | The total still guards apps and lazy chunks. The new group catches eager regressions, which the total cannot |
| Critical path = the precache shell (both page entries, their static closure, the classic and vendored scripts, the eager stylesheets) | `main` entry closure only (the spec's first wording) | Every one of those loads on every first visit; measuring `main` alone would miss a regression through `auth-ui.js`. Changed after Phase 1 verification |
| Error triage reuses `user_activity_events` with the `STAFF` guard (`require_superuser`), like every `/admin/analytics/*` route | New `client_errors` table; admin-only guard | No migration needed. Error text is not personal data, and superusers already see the event mix |
| Contact inbox is **admin-only** (`require_admin`), with a 365-day purge (user choice) | Superuser access; manual-only retention | Messages hold third-party PII. A fixed retention period is defensible in `privacy.html` |
| Contact row is written **before** SMTP. A DB failure is logged and the email is still attempted | Fail the request when the DB fails | Durability must not take away the delivery path that already exists |
| 10 recovery codes, `xxxxx-xxxxx` (Crockford base32, 50 bits each). Regenerate with password + TOTP. Each use sends an email (user choice) | No regeneration | Regenerating without a disable/enable cycle keeps the second factor in place |
| Codes stored as **HMAC-SHA256 under a key derived from `JWT_SECRET`** | bcrypt/scrypt per code; plain SHA-256 | 50-bit codes under unsalted SHA-256 can be brute-forced offline from a DB dump; with a server-side key, a DB-only leak gives nothing. bcrypt across 10 hashes per attempt costs seconds. Cost: rotating `JWT_SECRET` voids every code set. That is documented, and the TOTP still works |
| One code field accepts either a 6-digit TOTP or a recovery code, and both count toward the same `CODE_TALLY` | A separate `/2fa/recover` endpoint | Keeps a single lockout counter and a single UI path; no new anonymous surface |
| Recovery codes are accepted at sign-in (`/auth/2fa/verify`) and `/auth/2fa/disable` only — not at Hunter's `POST /hunter/step-up` (`server/services/hunter/step_up.py:82`) or `/auth/2fa/recovery-codes` | Accept them wherever a TOTP is asked for | They exist to recover an account (sign in, disable, re-enrol), not to re-authenticate sensitive actions; accepting them at step-up would widen what one leaked code can do |
| `_username_hits` "leak" closed with a test only | Code change | Re-checked: the 1% sweep at `rate_limit.py:279-282` already deletes its keys. The review's claim was stale |

## Assumptions
- `JWT_SECRET` is stable in production. Rotating it voids recovery codes, and that will be documented in `docs/SECURITY.md` and `docs/CONFIGURATION.md`.
- The six design-system items are marked done **only** where the fix is confirmed in the tree. Any that are not stay open and are reported.
- Hunter has no 2FA verify form of its own; it signs in through the SPA's auth modal. If the implementer finds one, it gets the same input change.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (builds `dist/`, enforces budgets): P1, P2, P3, P4
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest`: P1 (test), P2, P3, P4
- [x] **Database**: `alembic check` plus upgrade → downgrade -1 → upgrade: P3, P4
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens` && `npm run check:resume`: every phase

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: P1 should lower the critical path by roughly 40–50 KiB raw. The lazy editor adds one click-time fetch, which is mitigated by prefetching on `pointerenter`/`focus` of `#palette-toggle`. A first click before the module arrives must still open a populated panel (R7).
- **API Cost / Rate Limits**: no Bedrock change. The error aggregate is bounded by window, limit and the `event_type` filter. `/admin/contact*` is staff-gated and goes through the global limiter. `/auth/2fa/recovery-codes` joins `AUTH_RATE_LIMITED_PATHS`.
- **Security / Authentication**: P4 changes 2FA, a credential flow, so `security-reviewer` is mandatory. P3 stores anonymous PII, so it needs an admin-only guard, `textContent`-only rendering and the retention sweep. P2 renders attacker-controllable strings (anyone can POST events), so it uses `textContent` only with server-side length caps.
