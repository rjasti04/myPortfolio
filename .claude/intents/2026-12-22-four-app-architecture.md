# Intent: Four-application architecture, Portfolio first

**Date**: 2026-12-22
**Status**: Approved (the owner's request asks for implementation without a further go-ahead)
**Companion spec**: `.claude/specs/2026-12-22-four-app-architecture.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample
  - [x] 3. Owner
- **Problem Statement**: Portfolio, Hunter and Admin share one vanilla codebase,
  one stylesheet and one build. The large initialisers (`chat.js`, `auth-ui.js`,
  Hunter's review card) are hard to change safely, and no app can be built or
  tested on its own.

## 2. Goal
Four independently built applications on the one FastAPI backend. This initiative
starts with the Portfolio: a React version that looks and behaves the same, proven
against the live page and ready for a cutover the owner approves.

## 3. Scope
- **In scope**: the audit (Phase 1); `apps/portfolio/`, `shared/`, CI and guard
  rails (Phase 2); the Portfolio SPA in React (Phase 3).
- **Explicit Non-Goals**:
  - Changing what production serves. No cutover, no deploy or Apache change.
  - Any change to `server/`, the database, API contracts or environment variables.
  - Redesigning the Portfolio.
  - Touching Quant, or moving it.
  - Hunter and Admin (Phases 4 and 5), and the Dev Tools and `/privacy` pages,
    which follow the SPA in their own change.

## 4. Constraints
- **Standing decisions**:
  - ADR-001, ADR-038: amended by ADR-039 at the owner's request.
  - ADR-016: no third-party asset origin; npm packages are bundled.
  - ADR-008, ADR-018, ADR-024, ADR-033: unchanged and carried over.
  - ADR-023: the client still sends messages only.
  - `POST /chat`, `/chat/summarize`, `/sessions`, `GET /theme` stay anonymous.
- **Other constraints**: the storage keys and the Web Lock name are shared with
  Admin, Hunter and Quant and cannot change.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Build beside `frontend/`, cut over later | Convert in place | A merge to `main` deploys; Hunter and Admin use the same modules |
| Prerender and hydrate | Client-only | First paint, metadata and scripts-off reading must not regress |
| Same class names and stylesheets | New styling | An exact match is required and can be compared |
| No router or state library | React Router, Redux | Hash rules already exist; React state is enough |
| `shared/` is aliased TypeScript source | npm workspaces | No version skew, no root lockfile change |
| Quant keeps its client | Move it onto `shared/` | Protected app |

## 6. Assumptions
- "Start this with Portfolio" means Phases 1 to 3 first, then a stop for review
  before Hunter and Admin.
- "Report progress through commits and pull requests" is the request for one
  draft pull request from this branch.
- Exact visual parity is judged in Chromium at desktop and phone widths, in both
  themes, after fonts load.
- A cutover, moving `quant/` and deleting legacy pages each wait for approval.

## 7. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend SPA** (`frontend/`): unchanged; its suite still runs
- [x] **Portfolio app** (`apps/portfolio/`, `shared/`): typecheck, lint, Vitest, build, budget, boundaries, Playwright
- [ ] **Backend API**, **Database**, **Hunter worker**: none
- [x] **CI/CD** (`.github/workflows/ci.yml`): new job; `deploy.yml` unchanged
- [x] **Agent config** (`.claude/`, `AGENTS.md`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes**: `check_csp_hashes.py`, `check_docs.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: React adds about 60 KiB gzipped. Prerendering
  keeps first paint independent of it, and on-demand chunks hold the first load down.
- **API Cost / Rate Limits**: none; same requests.
- **Security / Authentication**: token handling is rewritten in TypeScript, so it goes
  through `security-reviewer`; the CSP and its hashes are compared with the live page.
- **Data / Rollback**: nothing ships, so reverting the merge is enough.
