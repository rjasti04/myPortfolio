# Technical Specification: Hunter shell - persistent sidebar and one utility header

**Related Intent**: `.claude/intents/2026-10-24-hunter-sidebar-shell.md`
**Target Audience**: Owner / Work Sample

---

## 1. Architectural Impact
- [x] Frontend: `frontend/hunter.html`, `frontend/hunter.css`, `frontend/js/hunter/hunter.js`
  - Logo label only: `frontend/admin.html`, `frontend/index.html`, `frontend/privacy.html`
- [ ] Backend
- [ ] Database
- [ ] CI/CD

No API, schema or auth change. No inline `<script>` is edited, so the CSP hashes stand.

---

## 2. Target layout

```
>= 1024px, landscape                    < 1024px or portrait (unchanged idea)
+-------------------------------------+ +------------------------------+
| Hunter  [Admin] Signed in as ...  | | Hunter [Admin]  |active|...| |
|            Active 12 | Attn 3 | 4 | +------------------------------+
+---------+---------------------------+ | [Choose section v]       [R] |
| DAILY   |                           | +------------------------------+
| Home 52 |   active panel            | | panel                        |
| Insights|                           |
| Network |                           |
| Prep    |                           |
| SETUP   |                           |
| Resumes |                           |
| ...     |                           |
| [Refresh]                           |
+---------+---------------------------+
```

---

## 3. Requirements

**R1 - One utility header.** `.admin-hero` becomes a single slim row,
`.hunter-topbar`, holding three things:
- the `h1` "Hunter";
- the role badge and the "Signed in as" text;
- the KPI bar on the right.

`#hunter-kpi-bar` moves inside that row, but keeps its id, its three
`.hunter-kpi-tile` children and the `kpi-*` ids. The tiles become compact inline chips:
label and value on one line, `--text-lg` value, no card elevation. The bar's Home-only
`hidden` toggle in `selectTab` is unchanged. Target height is 64px or less at desktop
widths, down from ~88px plus the KPI block.

**R2 - Persistent sidebar at width >= 1024px in landscape.**
- **Layout.** `.hunter-shell` becomes a two-column grid: the topbar spans both columns,
  then `.admin-nav` (sidebar, ~13.5rem) sits next to the panels.
- **Tabs.** `#hunter-tabs` stacks vertically and full width. Each tab has its icon and
  label left-aligned and its badge pushed to the end.
- **Position.** The sidebar is `position: sticky` under `--header-height`.
- **Panels.** They stay `[role=tabpanel]` siblings. Only their grid column is set.
- **Refresh.** `#hunter-controls` sits at the foot of the sidebar.
- **Select.** `#hunter-tab-select-wrap` is hidden in this range.

**R3 - Select below 1024px or in portrait.** The existing labelled `<select>` stays, so
mobile is unchanged. The `@media (width <= 1180px)` rule is removed, because the sidebar
makes 1180px meaningless. The 768px/portrait rule widens to
`(width < 1024px), (orientation: portrait)`. 1024 is a design-system breakpoint.

**R4 - Visible group labels, outside the accessibility tree.** "Daily" and "Setup"
headings appear in the sidebar:
- **How.** Both are tablist pseudo-elements using `content: "Daily" / ""`. They are
  ordered with the existing `order` and `data-group-start="setup"` mechanism: `::after`
  with `order: -1` for Daily, `::before` with `order: 1` for Setup.
- **Not names.** They are never part of a tab's accessible name.
- **Fallback.** In the select, the `<optgroup>`s are unchanged.

**R5 - Zones by fill, not hairlines.**
- The sidebar gets `background: var(--surface-soft)` and `border-radius: var(--radius-md)`.
- The topbar uses the same fill.
- The 1px `border-bottom` on `.admin-nav` is dropped at sidebar widths.
- The selected tab gets `--accent-soft` fill, `--accent-text` ink and an inset 3px
  start-edge bar in `--accent-fill`.
- Hover uses `--surface`.
- Forced colors: the selected tab gets `border: 1px solid Highlight`, so selection does
  not rely on fill alone.

**R6 - High-contrast count badge.** `.admin-tab[data-badge]::after` changes to:
- `background: var(--accent-fill)`, `color: var(--on-accent)`;
- `border-radius: var(--radius-full)`;
- `font-weight: var(--weight-bold)`;
- `margin-inline-start: auto` in the sidebar, so it right-aligns.

These are the analysis's `--primary-color`, `white` and `999px` mapped to real tokens.

**R7 - Uniform iconography.** Tab icons get:
- a fixed `width: 1.25em` with centred text, so labels align;
- `color: var(--muted)`, or `currentColor` on the selected tab;
- one weight (`fas`).

There is no markup change beyond what R1 and R2 need.

**R8 - Vertical tablist semantics.**
- **Orientation.** `hunter.js` sets `aria-orientation` on `#hunter-tabs`: `vertical` at
  sidebar widths, `horizontal` otherwise. It reads a `matchMedia` defined once in
  `js/config.js`, following the "add a missing breakpoint there" rule.
- **Keys.** ArrowDown and ArrowUp move like ArrowRight and ArrowLeft. Home, End and the
  roving tabindex are unchanged.
- **Focus.** Focus ring: `3px solid var(--focus-ring)` at `-3px` inside the sidebar.

**R9 - Logo label in name.** `aria-label` becomes `"RJ - Rajeev Jasti, home"` in all four
header copies (`hunter.html`, `admin.html`, `index.html`, `privacy.html`). That keeps
header parity and meets WCAG 2.5.3.

**R10 - Tests.**
- **Update `hunter-gate.test.js`.**
  - Replace the 1180px assertion with assertions on the sidebar media rule and the
    `< 1024px` select rule.
  - Add ArrowDown/ArrowUp navigation and `aria-orientation`.
  - Add the Daily/Setup pseudo-labels using `/ ""` alt text.
- **Update `hunter-home.test.js`.** Its KPI phone-grid assertion must still hold, or is
  adjusted to the chip layout.
- **Add.** The logo accessible name contains "RJ".

---

## 4. Frontend DOM Contract (unchanged)
- `#hunter-tabs [role=tab]` ids, `data-tab`, `aria-controls` and order; `TABS` in
  `hunter.js`.
- `#hunter-tab-select` with its two `<optgroup>`s and its "Choose section" label.
- `#hunter-kpi-bar`, `#kpi-active`, `#kpi-attention`, `#kpi-interviews`,
  `#hunter-role-badge`, `#hunter-who`, `#hunter-status`, `#hunter-refresh`.

## 5. Security
- [x] No endpoint, secret or user-controlled output touched.
- [x] No inline script edited, so no CSP hash change.

## 6. Verification & Test Plan
```bash
npm run lint
npm test
python3 scripts/check_docs.py --fix --show-tokens
```
Evidence: one check at 1024px landscape that all ten tabs are visible in the sidebar, and
one at 390px portrait that the select is used.

## 7. Assumptions (confirm or override)
1. The sidebar appears at **width >= 1024px in landscape**. Below that, the select stays.
   The ~895px case from the analysis therefore becomes **1024px+**. An alternative is a
   768px threshold with a narrower 11rem sidebar, which costs panel width on tablets.
2. The logo fix applies to **all four** header copies, not just Hunter.
3. The KPI chips stay **Home-only**, as today.
