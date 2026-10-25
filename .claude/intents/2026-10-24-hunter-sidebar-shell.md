# Intent: Hunter shell - persistent sidebar and one utility header

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample (staff UI is demoed)
  - [x] 3. Owner (Hunter is a daily staff tool)
- **Problem Statement**:
  A DevTools UI/UX pass on `hunter.html` found four problems:
  - **Hidden navigation.** Below 1180px the ten tabs (`.admin-tabs`) are swapped for a
    `<select>`, so desktop-adjacent widths such as ~895px hide Network, Prep, Resumes
    and the rest behind a dropdown.
  - **Fragmented header.** Three stacked blocks - `.admin-hero` (~88px), `#hunter-kpi-bar`
    and `.admin-nav` (~51px) - take more than 140px before any content.
  - **Weak affordance.** Nav containers are transparent and separated only by 1px borders.
  - **Unreadable cues.** The tab count badge is a low-contrast tint. The logo link's
    accessible name ("Rajeev Jasti - Home") does not contain its visible text "RJ"
    (WCAG 2.5.3 Label in Name).

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules, no framework or component layer.
  - ADR-016: no new asset origin; Font Awesome stays self-hosted.
  - Design-system rules: tokens only. The analysis named `--gray-50`, `--primary-color`,
    `white` and `999px`; none of them exist or are allowed here, so each is mapped to a
    real token in the spec.
  - Existing contracts stay intact:
    - tab ids, panel ids and URL fragments (`TABS` in `hunter.js`);
    - the roving tabindex;
    - the KPI bar showing on Home only;
    - `ctx.setTabBadge`;
    - the `hunter.html`/`admin.html` header parity test.
- **Explicit Non-Goals**:
  - No change to `admin.html`'s Activity dashboard layout. Its header markup only gets
    the logo label fix, to keep parity.
  - No new tabs, no renamed tabs, and no change to tab content or panel internals.
  - No backend, API or schema change.
  - No collapsible or icon-only sidebar mode in this pass.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [ ] **Backend**
- [ ] **Database**
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py --fix --show-tokens` (no inline
  script touched, so CSP hashes are unaffected)

## 4. Risks & Mitigations
- **Performance / Asset Size**: CSS-only layout change plus a few lines of JS. The bundle
  size budget test covers it.
- **Accessibility**: the tablist becomes vertical. Mitigations:
  - `aria-orientation="vertical"` is set;
  - ArrowUp and ArrowDown are added, while ArrowLeft and ArrowRight keep working;
  - group labels stay out of the accessibility tree (the CSS `content: "x" / ""` pattern
    already in use).
- **Security**: none. The logged-out state, which holds no data, is unchanged.
