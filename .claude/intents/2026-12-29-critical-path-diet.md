# Intent: Load account, chat and Activity code only when it is needed

**Date**: 2026-12-29
**Status**: Approved
**Companion spec**: `.claude/specs/2026-12-29-critical-path-diet.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (first paint and mobile data)
  - [x] 2. Portfolio as a Work Sample (budgets that hold, vanilla ES modules)
  - [ ] 3. Owner
- **Problem Statement**: Every visitor's first load fetches the sign-in dialog, its
  stylesheet, DOMPurify, marked, and all the chat and Activity styles. Most visitors
  open none of them. Measured on `main` at `9e167a2`, the critical path is 226.8 KiB of
  JavaScript against a ceiling of 227, and 227.8 KiB of CSS against 230, so the next
  ordinary change breaks the build. About half of the JavaScript is account and chat code.

## 2. Goal
A first visit fetches only what the landing page and the static sections use. Sign-in,
chat and Activity look and behave as they do now, and each fetches its own code and
styles the first time it is needed, with feedback while it loads and a retry when it fails.

## 3. Scope
- **In scope**, as two pull requests that can each ship alone:
  - **3a**: `auth-ui.js`, `auth-modal.css`, DOMPurify and marked load on demand.
  - **3b**: the Activity rules, then the chat and AI-page rules, move out of `styles.css`
    into their own stylesheets.
- **Explicit Non-Goals**:
  - No React, and nothing from `apps/portfolio/` is deployed. That is step 5's decision.
  - No change to `auth.js`, to how sessions are stored or refreshed, or to any API.
  - No redesign: the same pixels, apart from the Sign in button's loading state.
  - No edit to the three inline scripts in `index.html`.
  - No idle prefetch of the lazy files. It would spend the data this work saves.

## 4. Constraints
- **Standing decisions**:
  - ADR-001 (no framework): plain ES modules and CSS files.
  - ADR-016 (no third-party asset origin): the vendored scripts stay same-origin files.
- **Other constraints**:
  - `frontend/` keeps working unbuilt, served as static files.
  - The CSP and its three pinned hashes do not change.
  - `frontend/js/auth.js` stays the only code that refreshes a session on this page.
  - Mailed reset, verification and sign-in links keep working, including the older ones
    that carry the token in the query string.

## 5. Decisions
| Decision | Alternative rejected | Reason |
| :--- | :--- | :--- |
| A small `auth-loader.js` in the main bundle owns every trigger | Import `auth-ui.js` from `main.js` on idle | Idle loading still costs every visitor the bytes |
| The loader reads the two storage keys itself, and a test pins them to `auth.js` | Import the keys from `auth.js` | That import alone would pull `auth.js` back into the first load |
| The loader takes a query-string token out of the address bar before anything loads | Leave it to `auth-ui.js` as today | `auth-ui.js` may now arrive late or not at all, and the token is a credential |
| `chat.js` and the two vendored scripts download in parallel, and the markdown renderer is set up at first use | Load the vendored scripts, then import `chat.js` | One after the other adds a round trip to the first chat |
| A signed-in visitor still loads the account code at startup | Move the account menu into its own module | The header needs `auth.js` at once for them, so little would be saved |
| A section whose stylesheet is still loading is held invisible, and shown anyway if the file fails | Let it paint unstyled | A deep link to `#activity` would flash bare markup |
| Activity moves before chat in 3b, as separate commits | Both in one commit | Almost all Activity rules sit in one region. Chat rules are repeated in later regions, so that part can be dropped on its own |

## 6. Assumptions
- Losing offline chat and sign-in on a first offline visit is acceptable. Both need the
  API anyway, and each is cached after its first use.
- A ceiling about 2% above the measured size is right, as for the last critical-path cut.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test`
- [ ] **Backend API**: none
- [ ] **Database**: none
- [ ] **Hunter worker / extension**: none
- [ ] **CI/CD** (`.github/workflows/`): none. `.github/pr-autopilot.json` gains one path
- [x] **Agent config** (`.claude/hooks/_risk_paths.py`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: positive for a first visit. The first click on
  Sign in, or the first chat, now waits for a download. Hover and focus start it early,
  and the button shows that it is working.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: account code changes when it runs, not what it does.
  The risks are a mailed link that is lost, a token left in the address bar, and chat
  rendering before the sanitizer arrives. Each has a requirement and a test.
- **Data / Rollback**: reverting the pull request restores everything. No stored data changes.
