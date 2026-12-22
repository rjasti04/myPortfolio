---
trigger: glob
globs: "frontend/js/**/*.js"
description: "Component helpers, sanitising and breakpoints for UI built in frontend/js/."
paths:
  - frontend/js/**/*.js
---

# UI Built in JavaScript

`design-system.md`, beside this file, holds the tokens, surfaces and component
specs. This one says which helper to call, so markup and behaviour are not
written twice.

| Need | Admin (`js/admin-ui.js`) | Hunter (`js/hunter/hunter-api.js`) |
| :--- | :--- | :--- |
| An element | `el(tag, className, text)` | the same, imported from `admin-ui.js` |
| Dropdown | `selectField({ id, label, options, value, onChange })` | `select(options, value, { name })`, `multiSelect(groups, values, { … })` |
| Field and input | `searchField({ … })` | `field(label, control, { hint, action })`, `input(type, { … })` |
| Button | a `.admin-btn` built with `el()` | `button(text, { variant, iconName })`; `busy(btn, promise)` while it works |
| Card, badge | `card({ title, … })`, `badge(text, variant)` | the same, imported from `admin-ui.js` |
| Feedback | `emptyState()`, `failureCard()` | `message(text, tone)` inline, `announce(text)` for the live region |
| Confirmation | `confirmAction({ … })` in `js/confirm-dialog.js` | `confirmFirst({ … })` |

- **No bare `<select>`.** The native one exists only as the hidden twin of a
  custom combobox (`sr-only`), kept in step both ways with a `change` event. The
  helpers do this; `scripts/check_ui_standards.py` fails CI on one without it.
- **Text goes in as text**: `textContent`, or the third argument of `el()`. A value
  interpolated into an HTML string goes through `escapeHTML()` (`js/utils.js`).
  HTML that came from a user, a model or the API goes through
  `DOMPurify.sanitize()`. A URL from data goes through `safeHref()`
  (`hunter-api.js`).
- **Breakpoints come from `js/config.js`** (`compactViewport`, `mobileDevice`,
  `adminSheetViewport`, `hunterSidebarViewport`). Add a missing one there rather
  than restating a width.
- **Durations come from the tokens**: `motionMs("fast", 120)` in `js/config.js`
  reads `--motion-fast`. Check `prefersReducedMotion` before animating.
- **An animation loop keeps its `requestAnimationFrame` handle** and cancels it on
  teardown. Aim for 60 fps on a mid-range phone.
- **Every popover** closes on `Escape` and on a click outside, and returns focus to
  its trigger.

Gates: `npm run lint`, `npm test` and `python3 scripts/check_ui_standards.py`.
