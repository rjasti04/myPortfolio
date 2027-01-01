# Intent: Sign-In Pages for Hunter and Admin, One Way to a New Password, and a Quant Logo

**Date**: 2026-12-31
**Status**: Approved for Hunter, Admin, the password link and the logo (owner, 2026-12-31); Quant's new page is "Departure board" (owner, 2026-12-31)
**Companion spec**: `.claude/specs/2026-12-31-app-sign-in-pages.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  Quant has a sign-in page. Hunter and Admin only show a line that sends the reader to the
  main site to sign in and come back. None of the three can lead to a new password: the main
  site has the form, but no address opens it. And Quant, alone of the three, has no logo and
  no icon in its browser tab.

## 2. Goal
Whoever opens Hunter or Admin signed out signs in there, second factor included, and lands on
the page they asked for. A forgotten password is one press away on all three sign-in pages.
Quant has a mark of its own.

## 3. Scope
- **In scope**:
  - Hunter's page before the log-in, as mock "Park sign"; Admin's, as mock "Three bars". Both
    chosen by the owner from the [mock canvas](https://claude.ai/artifact/2xQ4ZrdiprudfHckBtW2LT).
  - Password and second-factor sign-in in both.
  - An address of the main site that opens "Reset your password", linked from all three apps.
  - Quant's logo: the mark, the masthead, its present sign-in page, the browser tab.
  - Quant's redesigned page: "Departure board", chosen by the owner from three mocks on the
    same canvas. The link "Account and 2FA" goes, as in the mock: it led to the contact form.
- **Explicit Non-Goals**: registering, magic links or the reset form inside an app; a change to
  any API route, token, rate limit or permission; a new word for who may open which app.

## 4. Constraints
- **Standing decisions**:
  - ADR-016: no third-party asset. The scene, the marks and the icons are files of the apps.
  - ADR-001: `frontend/` stays vanilla modules; its share is a few lines of `auth-loader.js`.
  - ADR-035, ADR-038: Quant keeps its neutral refusal and the "Paper trading only" plate.
  - ADR-039, ADR-040: each app keeps its own design; no app imports another.
- **Other constraints**: the frozen session contract (token keys, `rj-auth-refresh`,
  `auth-changed`); every app's CSP as it is; first-load budgets not raised (Hunter has 10 KiB
  of JS left, the main site's critical JS 0.9 KiB).

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| What follows a sign-in answer is decided in `shared/auth/sign-in.ts` | A copy in each app | Two apps must not differ on when a single-use token is spent |
| Hunter's landscape is two SVG files, named in the CSS | Inline SVG in the script | 12 KiB of paths would go over the first-load budget, for everybody already logged in |
| The scene shows only once somebody is not let in | Show it while the session is checked | It would flash on every visit of a logged-in reader |
| `/#forgot-password` on the main site | A reset form in each app | One form, one place that mails the link; the address carries no secret |
| The app never passes on what was typed as the email | Prefill it through the address | An address ends up in the history and in analytics |

## 6. Assumptions
- Choosing the two mocks, after asking for mocks "before you implement", is the go-ahead for
  those two pages. The link and the logo were asked for outright.
- The logo is built in with the pages that exist, since every one of the three Quant mocks
  carries it unchanged.

## 7. Impacted Layer Matrix & Quality Gates
- [x] **Frontend SPA** (`frontend/`): `npm run lint` && `npm test` (builds `dist/` and enforces the size budget)
- [x] **Apps** (`apps/hunter/`, `apps/admin/`, `apps/quant/`) and `shared/`: `.claude/rules/apps-migration.md`, `.claude/rules/quant-frontend.md`
- [x] **Backend API** (`server/`): untouched; its contract tests read the apps' source: `PYTHONPATH=. pytest`
- [ ] **Database** (`server/models/`, `server/alembic/`)
- [ ] **Hunter worker / extension** (`server/hunter_worker/`, `extension/hunter/`)
- [ ] **CI/CD** (`.github/workflows/`)
- [ ] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`)
- [x] **Docs / Hashes** (`docs/`, `README.md`): `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: Hunter's form adds a few KiB to the first load; the scene
  is fetched only where it shows. Every budget is checked and none is raised.
- **API Cost / Rate Limits**: none new. The sign-in routes keep their own limits and lockout.
- **Security / Authentication**: two more pages take a password. They post it to the same
  routes over the same client, keep it out of React state, storage and the address, and leave
  the decision who gets in to `/auth/me`, as today. `security-reviewer` reads it.
- **Data / Rollback**: no data. Rolling back restores the line that sends the reader to the site.
