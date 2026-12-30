# Intent: Quant Redesign - Signal Box

**Date**: 2026-12-30
**Status**: Implemented
**Companion spec**: `.claude/specs/2026-12-30-quant-signal-box.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  The current Quant UI ("Chartroom") was never designed for how the owner uses Quant, and
  the path from an idea to a strategy running on paper is hard to follow. A review of the
  live app found: the next instruction is cut off mid-sentence on Overview; the five steps
  are three-letter codes in 9px type; the button that starts paper trading is disabled with
  its reason somewhere else on the page; the same object is called a deployment and a
  strategy; the validation page prints four headline figures twice and names its gates in
  code; and the drawdown axis repeats its labels. More than half the text on Overview is
  11px or smaller.

## 2. Goal
Opening Quant answers "what is waiting for me?" first. Every strategy is a train on one
line from set-up to paper, stopped at the signal that holds it, with the button that clears
the signal beside it. The owner picked this concept, **Signal Box**, from three mocks on
2026-12-30 and asked for the review findings to be fixed in the same work.

## 3. Scope
- **In scope**: a new visual system (palette, type, shape, signature signals) in light and
  dark; a new shell and navigation; a rethought Overview and strategy page; Validation led
  by its verdict; every other page restyled and reworded to match; the six review findings;
  the design section of `.claude/rules/quant-frontend.md` and the docs the change made wrong.
- **Explicit Non-Goals**: no new or changed API call, permission, route, storage key or
  feature; no live trading; no change to the worker, the API or the database; no change to
  `frontend/`, `apps/hunter/`, `apps/admin/`, `apps/portfolio/` or `shared/`; no higher
  bundle ceiling; no figure on screen that the API does not return.

## 4. Constraints
- **Standing decisions**:
  - ADR-038: Quant stays independent. `--q-*` tokens only, `quant_theme` and
    `[data-quant-theme]` unchanged, nothing read or borrowed from another app.
  - ADR-016: no third-party asset origin. Barlow is bundled from `@fontsource`.
  - ADR-035 and ADR-037: paper trading only, the indicator stays on every page, and a
    superuser with research access sees no trading control.
  - ADR-001: untouched, `frontend/` is not part of this work.
- **Other constraints**: 120 KiB gzip of initial JS and 25 KiB of CSS; the CSP pinned in
  `index.html`; WCAG 2.2 AA in both themes; never colour alone.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Signal Box | Highlighter, Envelope | The owner's choice from the mocks |
| Six masthead items, with Backtests, Report and Compare under **Results** and Data and Alerts together | Keep seven items | Matches research, test, run, watch. Every URL still works, so deep links and bookmarks survive |
| One word, "strategy", in all visible text | "Deployment" | Two names for one thing was a review finding. API fields, routes and types keep `deployment` |
| Signals drawn as SVG inside an HTML grid | One large SVG board | Text stays real text: it wraps, scales and is read by a screen reader |
| Keep dark as the default theme | Light first, as in the Overview mock | The stored preference and its default are existing behaviour |
| Barlow and Barlow Semi Condensed | Keep the three Chartroom faces | The concept's voice is railway signage. Two families replace three |
| Stop all trading is a button that opens a dialog with the optional reason | The form always open on Overview | The form held prime space for something used rarely. The call and its confirmation are the same |
| Equity and cash on separate charts | One shared axis | On one axis cash flattened equity to a straight line |

## 6. Assumptions
This is a Claude Code web session, which `.claude/rules/orchestration.md` treats as
non-interactive, and the owner has already passed the one gate their request set (pick a
concept). So the work goes on without a second "Proceed", on these assumptions:
- "Fix the bugs as well" means the six findings in the review table, plus the smaller notes
  listed with it (tiny type, the kill-switch form's position, equity and cash on one axis).
- The mock's sample labels that the API does not return for a list of strategies (lock date,
  Sharpe, holdings count, sessions run) are left out rather than invented.
- "Result so far" uses the existing `GET /nav`, and the alert lines the existing
  `GET /alerts`. Both are already called by other pages with the same permission.
- Moving a control is not changing a feature. Every control keeps its call, payload,
  confirmation and step-up.

## 7. Impacted Layer Matrix & Quality Gates

- [ ] **Frontend SPA** (`frontend/`): untouched
- [ ] **Backend API** (`server/`): untouched
- [ ] **Database** (`server/models/`, `server/alembic/`): untouched
- [ ] **Hunter worker / extension** (`server/hunter_worker/`, `extension/hunter/`): untouched
- [ ] **CI/CD** (`.github/workflows/`): untouched
- [x] **Agent config** (`.claude/`, `.agents/`, `AGENTS.md`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Hashes** (`docs/`, `README.md`, `frontend/index.html`): `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`
- [x] **Quant frontend** (`apps/quant/`): the seven `npm --prefix apps/quant` gates in the spec, §6

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: only 2.4 KiB of the 120 KiB JS budget is free today.
  New drawing code goes in the lazy page chunks, and `check:budget` decides. Two static font
  families replace three variable ones.
- **API Cost / Rate Limits**: Overview adds two reads (`/nav`, `/alerts`). Both are cached
  by TanStack Query and shared with the pages that already use them.
- **Security / Authentication**: no auth, token or CSP change. The risk is a trading control
  shown to a research-only user, so tests cover both roles on Overview and the strategy page.
- **Data / Rollback**: none. Reverting the commit restores the old UI; `quant_theme` keeps
  its key and values.
