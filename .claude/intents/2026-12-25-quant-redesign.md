# Intent: Quant Frontend Redesign — Chartroom

**Date**: 2026-12-25
**Status**: Superseded by `.claude/intents/2026-12-30-quant-signal-box.md`
**Companion spec**: `.claude/specs/2026-12-25-quant-redesign.md`

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, crisp craft, clean code)
  - [x] 3. Owner (Priority: Personal quantitative research & simulated paper-trading desk)
- **Problem Statement**:
  The previous Quant UI (`apps/quant/`, "Institutional Modern") used a generic slate-navy/cyan sidebar dashboard template that was never shaped around how the owner actually works in Quant (`research → backtest → validate → deploy to paper → monitor`). In particular, the deployment setup flow split awkwardly across two consecutive steppers (`/new` and `/deployments/:id`), computed suggested names before universe selection, dumped noisy paper-trading blockers over every step (including for read-only research superusers), left unsettled sensitivity grids unpolled inside the workspace, wiped unsaved risk threshold edits when saving dollar limits, and sent users on one-way detours to `/risk` or `/` without a return path.

## 2. Goal
Deliver **Chartroom**, a purpose-built visual system, information architecture, and plain-English deployment launchpad for `apps/quant/` built around the owner's custom midnight-navy, cobalt, emerald, international-orange, and celestial-gold palette — making the end-to-end research-to-paper path immediately legible while keeping every feature, permission, Step-Up guard, API call, CSP directive, and bundle ceiling intact.

## 3. Scope
- **In scope**:
  - New **Chartroom** `--q-*` design token system in `apps/quant/src/styles/tokens.css` (Dark default + WCAG 2.2 AA Light companion) and self-hosted `Space Grotesk Variable`, `IBM Plex Sans Variable`, and `JetBrains Mono Variable`.
  - Full-width **2-Tier Top Pipeline Masthead** replacing the desktop collapsible sidebar, with 7 stage-grouped destinations (`Overview`, `Strategies`, `Backtests & Compare`, `Validation`, `Paper`, `Risk & Limits`, `Data & Alerts`) plus a persistent `+ New strategy` CTA and `< 1024 px` mobile drawer. All 12 existing routes remain live and bookmarkable.
  - Signature **5-Point Waypoint Rail** (`DEF · PRG · TST · CAP · RUN`) with non-color geometric markers and plain-English `Next: …` directives.
  - **Pipeline & Desk Pulse** Overview layout with 5 KPI drill-downs, compact Kill Switch & system health strip, 3-column Strategy Pipeline board, and recent risk events.
  - Reordered `/new` wizard (`1. Strategy → 2. Universe → 3. Name & Parameters → 4. Review & Save Draft` + 4-step Launchpad preview).
  - **Split Launchpad Dossier** (`/deployments/:id`) with auto-resume to next incomplete stage, plain-English explanations & forward CTAs, role-aware contextual blocker grouping with `?returnTo=` round-trip banners on `/risk` and `/`, live sensitivity-grid polling on `?step=research`, decoupled Dollar Limits vs. Risk Thresholds forms, and upfront Rejected-verdict override disclosure.
  - Paired top view switches connecting `/backtests` ↔ `/compare` and `/data` ↔ `/alerts`, plus Chartroom styling across Validation tearsheet, all 8 lazy-loaded ECharts charts, Paper Book, Risk & Limits, and the headerless 50/50 Login & Stealth Access Gate.
  - Updated Design System section in `.claude/rules/quant-frontend.md` (flagged for owner approval in PR) and 48-shot Playwright visual audit across all 12 pages × 2 themes × 2 viewports (`375 px`, `1280 px`).
- **Explicit Non-Goals**:
  - No changes to backend Python API routes, Pydantic schemas, database models, or Alembic migrations.
  - No changes to RBAC permissions (ADR-037), Step-Up triggers, or paper-trading-only guarantees (ADR-035).
  - No changes to `frontend/`, `apps/hunter/`, `apps/admin/`, `apps/portfolio/`, or `shared/`.
  - No relaxation of the strict CSP in `apps/quant/index.html` or the `120 KiB` JS / `25 KiB` CSS gzip bundle budget.

## 4. Constraints
- **Standing decisions**:
  - **ADR-016**: Zero third-party asset origins — all fonts (`@fontsource-variable/*`) and assets stay bundled locally under `'self'`.
  - **ADR-035**: Persistent `Paper trading only` indicator; zero live-trading controls; neutral identical `403`/`404` stealth unavailable screen; `noindex, nofollow`.
  - **ADR-037**: Research-only superusers see the `Research access (ADR-037)` notice and zero trading controls or Step-Up modals.
  - **ADR-038**: Strict separation in `apps/quant/`, `--q-*` tokens only, `localStorage.quant_theme` and `[data-quant-theme]` on `<html>`, zero cross-product imports, zero unsafe HTML sinks, lazy-loaded ECharts Canvas renderer with accessible data tables, initial gzipped JS ≤ 120 KiB and CSS ≤ 25 KiB.
- **Other constraints**:
  - Never inspect or borrow styling/tokens/components from `apps/hunter`, `apps/admin`, `apps/portfolio`, or `frontend/`.
  - Never rely on color alone for deltas, verdicts, stages, severities, waypoints, or chart series; tabular numerals (`.q-num`) for all numeric figures.

## 5. Decisions
| Decision | Alternative rejected | Reason / ADR weighed |
| :--- | :--- | :--- |
| Full-width 2-Tier Top Pipeline Masthead (no desktop sidebar) | Collapsible left sidebar | Gives charts, sensitivity heatmaps, comparison matrices, and 25-row risk tables maximum horizontal width and matches left-to-right pipeline flow. |
| WCAG-AA tuned button fills (`#1570D6`, `#C73B00`) with white ink while preserving exact `#1D8CF8` / `#FF5000` for borders, icons, focus rings, charts, and dark-surface text | White text directly on `#1D8CF8` (3.41:1) / `#FF5000` (3.28:1) | Preserves the owner's chosen palette character while mathematically satisfying WCAG 2.2 AA ≥ 4.5:1 text contrast everywhere. |
| Reorder `/new` wizard to `Strategy → Universe → Name & Parameters → Review` | Keep `Parameters` before `Universe` | Fixes the broken `suggestedName` calculation that depended on a universe not yet selected. |
| Split Launchpad Dossier with auto-resume on `/deployments/:id` | Single monolithic tab view with permanent 2-column error box | Makes required vs. optional steps, blockers, and next actions self-explanatory in plain English without overwhelming early-stage drafts or research-only users. |
| Hold `120 KiB` JS / `25 KiB` CSS gzip ceiling unchanged | Propose a budget bump | Keeping all redesigned UI inside lazy-loaded `AppShell` and route chunks keeps initial JS well within budget while variable Fontsource fonts fit comfortably inside CSS budget. |

## 6. Assumptions
None — every design, IA, palette, contrast, and workflow decision was aligned directly with the owner across interactive design rounds prior to approval.

## 7. Impacted Layer Matrix & Quality Gates
Tick the impacted layers; each one's gates run once, after the last edit:

- [ ] **Frontend SPA** (`frontend/`): untouched
- [x] **Quant Frontend** (`apps/quant/`): `typecheck`, `lint`, `test` (standalone), `build`, `check:budget`, `check:boundaries`, `test:e2e`
- [ ] **Backend API** (`server/`): untouched
- [ ] **Database** (`server/models/`, `server/alembic/`): untouched
- [ ] **Hunter worker / extension**: untouched
- [ ] **CI/CD** (`.github/workflows/`): untouched
- [x] **Agent config** (`.claude/rules/quant-frontend.md`, `.claude/intents/`, `.claude/specs/`): `python3 scripts/check_agent_config.py`
- [x] **Docs / Formatting / UI Standards**: `npm run format:check` && `python3 scripts/check_docs.py --fix --show-tokens` && `python3 scripts/check_ui_standards.py`

## 8. Risks & Mitigations
- **Performance / Asset Size Impact**: Initial JS budget sits near 117.2 / 120 KiB gzip. Mitigation: keep all new UI primitives, `WaypointRail`, `ReturnToBanner`, and page components strictly inside lazy-loaded `AppShell` / route chunks and remove dead `sidebarMode` state from `theme.tsx`. Verify with `check:budget`.
- **API Cost / Rate Limits**: Adding sensitivity-grid polling on `?step=research` matches `ValidationPage`'s existing 3 s poll only while a run is unsettled (`status === "running"` or `sensitivity_status` in `pending|in_progress`), stopping immediately once settled.
- **Security / Authentication**: `?returnTo=` round-trip links on `/risk` and `/` could introduce an open redirect if unvalidated. Mitigation: strictly allowlist relative paths matching `/^\/deployments\/[A-Za-z0-9_-]+(\?step=(config|prereg|research|limits|lifecycle))?$/`. Review via `security-reviewer`.
- **Data / Rollback**: Pure frontend change under `apps/quant/` with zero schema or API contract changes; reverting the branch restores the previous UI cleanly.
