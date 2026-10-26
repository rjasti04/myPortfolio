# Intent: Design System Standards & Quality Gate Enforcement

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: Visual polish, Liquid Glass aesthetics, fluid responsiveness, WCAG 2.2 AA accessibility, zero broken unstyled native controls)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES module component conventions, robust AI agent protocols)
  - [x] 3. Owner (Priority: High consistency across Hunter, Admin, and SPA without manual back-and-forth debugging)
- **Problem Statement**:
  When AI agents add new features or update existing ones, they often introduce inconsistent UI elements (e.g. raw native `<select>` dropdowns instead of bespoke Liquid Glass comboboxes, hardcoded colors/shadows instead of design tokens, inconsistent card/container structures). The repository needs explicit rules in `.claude/rules/design-system.md` covering JavaScript UI generation, component standards, subagent restrictions, and an independent verification gate backed by an automated check script.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No external UI frameworks (React, Vue) or component libraries.
  - ADR-016: Zero third-party asset requests. All icons, fonts, and assets remain local.
  - `check_agent_config.py`: Invariants for agent roles, disallowed tools, and non-empty path triggers must remain green.
  - Token budget: Keep `.claude/rules/design-system.md` focused and concise (~1,500 - 2,500 tokens).
- **Explicit Non-Goals**:
  - Rewriting existing working components in other standalone pages (`ucl.html`, `worldcup.html`).
  - Introducing heavy CSS-in-JS or build-time template preprocessors.
  - Modifying backend APIs or database schemas.

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [x] **Agent & Rules Configuration**: `python3 scripts/check_agent_config.py` && `PYTHONPATH=. server/.venv/bin/pytest tests/tooling`
- [x] **Frontend Quality & Build**: `npm run lint` && `npm test` && `npm run build`
- [x] **Documentation & Integrity**: `python3 scripts/check_docs.py --fix --show-tokens` && `python3 scripts/check_csp_hashes.py`
- [x] **Static UI Standards Gate**: `python3 scripts/check_ui_standards.py`

## 4. Risks & Mitigations
- **Context Token Bloat**: Keeping rules concise with token tables and bulleted component recipes rather than sprawling prose.
- **Agent Drift**: Using `paths: frontend/js/**/*.js` so any script that touches the DOM automatically receives the rule.
- **False Positives in Static Check**: Ensuring `check_ui_standards.py` accounts for allowed `<select>` elements that carry `.sr-only` (accessible hidden controls in two-way sync).
