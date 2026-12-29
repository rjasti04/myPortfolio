# Intent: Admin in the Site's Own Look (Instrument), Made Readable at a Glance

**Date**: 2026-12-29
**Status**: Approved (owner, 2026-12-29)
**Companion spec**: `.claude/specs/2026-12-29-admin-instrument.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  The owner does not like the design Admin has had since #418 ("Broadcast Control / Signal
  Desk") and finds it "not so visually intuitive". What the screenshots show: a dark rail and
  panels inside panels take the room the figures need; every panel and tile looks equally
  important; permissions are unlabelled glyphs; three primary buttons compete in one list;
  columns of a list do not line up; a page's title is said three times; two of six tabs hide
  behind "More" on a phone. And it does not look like the site it belongs to, which moved to
  the Instrument look (ADR-040).

## 2. Goal
Admin wears the site's Instrument look and answers "what is this, what matters, what can I
press" without study: words beside marks, one colour that always means "here, now or press",
the important things first, columns that line up. Everything it can do today it still does,
with the same words, permissions and requests.

## 3. Scope
- **In scope**: the look and layout of the whole of `apps/admin/` (tokens, typeface, shared
  parts, frame, gate, dialogs, notices, all six tabs), its tests where they assert markup this
  changes, its README and the docs that describe it.
- **Explicit Non-Goals**: a new feature, permission, word on a control, request or address; any
  change to `frontend/`, `server/`, `shared/`, another app or the deploy; a chart library; a new
  npm dependency; a saved layout or density setting.

## 4. Constraints
- **Standing decisions**:
  - ADR-001: `frontend/` is not touched; Admin is already React.
  - ADR-016: the typeface is a file of the app's own. No third-party origin, no `<style>` element.
  - ADR-037: which tabs, panels and switches an account sees does not change.
  - ADR-039: the app imports only itself, `shared/` and npm packages; the session contract stays.
  - ADR-040: this takes that look to Admin. It said the apps' colours are "a separate decision";
    this is that decision, for Admin alone.
- **Other constraints**: WCAG 2.2 AA in both themes; readable from 360 px; the size budgets hold
  and none is raised; motion only where it helps and none under reduced motion.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Direction A, the site's look | B (light and quiet), C (dense ledger) | The owner's choice from three mock-ups |
| One column per permission on Users | A's list of words in one column | The owner's choice, taken from C: who holds what is read down a column |
| Tabs across the top; all six in the phone's bottom bar | The dark rail; four tabs and "More" | Nothing to discover, and the page gets the rail's 240 px |
| Orange only for "here, now or press": the open tab, the picked window, the main action, the busiest day, what is live | Orange as decoration or as the data colour | One meaning can be learned; data is drawn in ink and greys |
| Client errors straight after Traffic | At the foot, before AI usage | It is the one panel that asks for something to be done. One order in the page and on screen, at every width |
| Geist, the site's own file | Keep IBM Plex | One family with the site, and 120 KiB of fonts becomes 29 |
| System monospace for addresses, codes and log lines | Geist Mono, IBM Plex Mono | What the site does; nothing to download |
| Traffic stays dark in the light theme | A light plot | The mock-up the owner chose; the one dark block marks where to look first |

## 6. Assumptions
- The owner answered "yes" to changing layout and order and "Go"; the session runs on the web, so
  the build follows this pair without another stop.
- "C's permission columns" means C's five columns (Analytics, Errors, IPs, Hunter, Quant) in A's
  colours: a filled mark when held, a dash when not. Visitor IPs keeps its warning colour, as the
  chip it replaces had.
- Visitors, Inbox, Theme and Logs were not drawn. They follow the same rules, and the owner sees
  screenshots of all six before the pull request leaves draft.

## 7. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend SPA** (`frontend/`)
- [ ] **Backend API** (`server/`)
- [ ] **Database** (`server/models/`, `server/alembic/`)
- [ ] **Hunter worker / extension**
- [ ] **CI/CD** (`.github/workflows/`)
- [ ] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`)
- [x] **Docs / Hashes** (`docs/`, `README.md`): `python3 scripts/check_docs.py`
- [x] **Admin app** (`apps/admin/`): `npm --prefix apps/admin run` `typecheck`, `lint`, `test`,
  `build`, `test:dist`, `check:budget`, `check:boundaries`, `test:e2e`, `test:visual`, and the two
  backend contract tests

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: fonts fall by about 90 KiB. CSS has under 2 KiB of room, so
  the rail's and the tiles' styles go before the new ones come.
- **API Cost / Rate Limits**: none; the requests are the same and a test counts them.
- **Security / Authentication**: user-typed and third-party text moves into new markup. It stays
  React text, the hostile-string tests stay, and `security-reviewer` reads the diff.
- **Data / Rollback**: no data. Reverting the pull request restores the old look.
