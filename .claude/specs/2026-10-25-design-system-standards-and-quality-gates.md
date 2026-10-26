# Technical Specification: Design Standards & Quality Gate Enforcement

**Related Intent**: [.claude/intents/2026-10-25-design-system-standards-and-quality-gates.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-25-design-system-standards-and-quality-gates.md)
**Target Audience**: Visitor / Recruiter / Work Sample / Owner

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Agent Rules & Configuration (`.claude/rules/design-system.md`, `.claude/agents/`)
  - [x] Automated Static Tooling (`scripts/check_ui_standards.py`, `tests/tooling/test_ui_standards.py`)
  - [x] Verification Checklist & Protocol (`.claude/agents/verifier.md`)

---

## 2. Requirements & Acceptance Criteria

### R1: Expanded Path Triggers in `.claude/rules/design-system.md`
- The `paths` frontmatter list in `.claude/rules/design-system.md` must include `frontend/js/**/*.js` so any task editing frontend logic automatically preloads the design system contract.

### R2: Comprehensive Component Specifications in `.claude/rules/design-system.md`
- **Containers & Cards**:
  - Surface: `var(--surface-soft)` for base cards, `var(--surface-overlay)` for popovers/modals.
  - Rim: `border: 1px solid var(--border-soft)` or `box-shadow: inset 0 0 0 1px var(--glass-rim)`.
  - Blur: `backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);` (`var(--blur-md)`).
  - Elevation: `var(--elev-1)` for cards, `var(--elev-3)`/`var(--elev-4)` for popovers/modals.
  - Radius: `var(--radius-lg)` (16px) for cards/modals, `var(--radius-md)` (8px) for inner widgets, `var(--radius-full)` for pills.
- **Dropdowns & Comboboxes**:
  - Trigger: `min-height: 44px`, `role="combobox"`, `aria-haspopup="listbox"`, `aria-expanded`, animated chevron arrow, and `var(--focus-ring)` on focus.
  - Popover: Floating anchored `role="listbox"`, `var(--surface-overlay)`, `var(--blur-md)`, `var(--elev-4)`, `var(--glass-rim)`.
  - Items: `role="option"`, `aria-selected`, active checkmark indicator.
  - Two-Way Sync: Visually hidden `<select class="sr-only">` preserving matching `id` and `name` for form serialization and test contracts.
  - Keyboard Navigation: `ArrowDown`/`ArrowUp`, `Home`/`End`, `Enter`/`Space`, `Escape` (closing with focus restoration), `Tab`.
- **Dynamic JS UI Guidelines**:
  - Reuse central factories (`select()`, `field()`, `button()`, `card()`, `message()`) instead of ad-hoc DOM construction.
  - Prohibit unstyled native `<select>` dropdowns in user-facing views.
  - Sanitize dynamic markup with `DOMPurify.sanitize()`.
- **Form Fields & Inputs**:
  - Minimum touch font floor of 16px to prevent iOS auto-zoom.
  - Label association via `<label for="...">`.
  - Validation styling with `aria-invalid="true"`.
- **Buttons & Interactive Controls**:
  - Minimum touch hit target of 44px.
  - Focused outline with `var(--focus-ring)`.

### R3: Subagent Operating Protocols
- `.claude/agents/frontend-implementer.md`: Enforce Liquid Glass component standards and prohibit bare native selects.
- `.claude/agents/frontend-reviewer.md`: Add audit criteria for design token adherence, touch targets >= 44px, and Liquid Glass combobox wrappers.
- `.claude/agents/verifier.md`: Include `python3 scripts/check_ui_standards.py` in the quality gates and add requirement checks for UI consistency.

### R4: Automated Static Check Script (`scripts/check_ui_standards.py`)
- Python script scanning `frontend/` (exempting `ucl.html` and `worldcup.html` per ADR-016).
- Flags unstyled `<select` tags that lack `.sr-only`.
- Flags hardcoded colors or raw pixel box-shadows in component CSS.
- Exits 0 on success, non-zero on violations with exact `file:line` locations.

### R5: Tooling Tests (`tests/tooling/test_ui_standards.py`)
- Unit tests validating `check_ui_standards.py` on valid code, invalid code, and exempted files.

---

## 3. Delivery Plan & Quality Gates
1. Update `.claude/rules/design-system.md` with JS paths, dynamic DOM rules, and component specs.
2. Update `.claude/agents/frontend-implementer.md`, `.claude/agents/frontend-reviewer.md`, and `.claude/agents/verifier.md`.
3. Implement `scripts/check_ui_standards.py` and `tests/tooling/test_ui_standards.py`.
4. Run all quality gates:
   - `python3 scripts/check_agent_config.py`
   - `PYTHONPATH=. server/.venv/bin/pytest tests/tooling`
   - `python3 scripts/check_ui_standards.py`
   - `npm run lint`
   - `npm test`
   - `python3 scripts/check_docs.py --fix --show-tokens`
   - `python3 scripts/check_csp_hashes.py`
