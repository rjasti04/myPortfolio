# Technical Specification: One dialog stack for every scrimmed surface

**Related Intent**: `.claude/intents/2026-11-06-dialog-stack.md`
**Target Audience**: Visitor / Recruiter; Work Sample
**Status:** Approved by the owner 2026-11-06 ("proceed")

---

## Requirements & Acceptance Criteria

A **layer** is an open scrimmed surface registered on the stack in `modal.js`. The **top layer** is the last one registered that is still open.

| ID | Observable outcome | Deterministic check |
| :--- | :--- | :--- |
| **R1** | **Inert follows the top layer.** <br>• With layer A open and then layer B, every sibling on B's ancestor chain is `inert`, including A. B and its ancestors are not. <br>• Remove B, and A's outside is inert while A is not. <br>• Remove A while B is still open, and the page behind B stays inert. <br>• Once the stack is empty, nothing this module marked is still inert. <br>• An element that was `inert` before any layer opened is still `inert` afterwards. <br>• An `[aria-live]` sibling is never marked. | New `frontend/tests/dialog-stack.test.js` (jsdom), using `pushLayer`/`removeLayer` and `openModal`/`closeModal`. Both existing "stacked modals" tests in `utils.test.js` still pass unmodified. |
| **R2** | **One Escape closes one layer.** <br>• With two layers open, one Escape `keydown` calls only the top layer's `onEscape`. A second Escape closes the next. <br>• An Escape whose event is already `defaultPrevented` is ignored by the stack. <br>• There is exactly one document `keydown` listener for layers, however many are open. | `dialog-stack.test.js`: the two-layer Escape sequence; a pre-prevented Escape leaves both open; spy on `document.addEventListener` and count `keydown` registrations across three `openModal` calls (1). |
| **R3** | **Tab is trapped in the top layer only.** Tab from the last focusable element of the top layer's trap element wraps to its first, and Shift+Tab wraps back. A lower layer's controls are never reached. | `dialog-stack.test.js` |
| **R4** | **"A dialog is open" is the stack.** `navigation.js`'s `isModalOpen()` returns `hasOpenLayer()`, and the hand-kept selector list is deleted. A digit shortcut does not navigate while any layer is open, including the chat widget. | A test in `route-semantics.test.js` or `dialog-stack.test.js`: push a layer, dispatch `keydown` `"2"`, and assert the active section and hash are unchanged. `grep -n "pdf-modal.active" frontend/js/navigation.js` returns nothing. |
| **R5** | **The chat widget is a layer (#7).** <br>• Opening the chat registers `.chat-widget` with the dialog as its trap; closing removes it. <br>• While it is open, `#main-content` and the site header are `inert`, `#chat-toggle-btn` is not, and Tab stays within the widget. <br>• Escape closes the chat and focuses `#chat-toggle-btn`, as today. <br>• The chat's own document `keydown` handler for Escape and Tab is deleted. | A chat test, using the existing `initChat` harness pattern (`chat-stop.test.js`), that opens and closes via the toggle and asserts inert state and Escape. Diff check: the old handler at `chat.js:~1786-1797` is removed. |
| **R6** | **The chat yields to dialogs above it (#4).** <br>• With the auth modal (or any `openModal` dialog) open over the open chat, a click inside that dialog does not close the chat, and one Escape closes only the dialog. The chat then stays open, it is the top layer again, and `#main-content` is still inert. <br>• A click on the page outside the widget, while the chat is the top layer, still closes it. | A chat test: open the chat, `openModal` a test dialog, click inside it, press Escape, and assert the states at each step. |
| **R7** | **The sidebar stands down for any layer.** The AI sidebar's Escape handler (`chat.js:~1315`) does nothing while a layer is open or the event is `defaultPrevented`. Escape in a confirm dialog over the drawer closes only the confirm. | A chat test on the drawer layout (`innerWidth` ≤ 768): open the sidebar, open a confirm, press Escape, and assert the confirm closed and the sidebar is still open. |
| **R8** | **A route change closes the chat (#3).** Every route change dismisses layers registered with `onNavigate`, and the chat registers one. Back and forward are covered too: after `syncSectionWithHash`, the chat is closed and `body.chat-open` is removed. Navigating focuses nothing in the chat. | A test: open the chat, call `setActiveSection("ai")` and separately `syncSectionWithHash("#home")`, and assert the chat is closed with no `chat-open` class. |
| **R9** | **The keyboard overlay is a layer.** <br>• `#keyboard-overlay` registers on open and is removed on close. <br>• Tab wraps inside it, which fixes the swapped `handleFocusTrap(overlay, e)` call at `navigation.js:692`. <br>• Escape closes it through the stack, and `?` still toggles it. <br>• Its own Escape branch and its `Tab` listener are deleted. | A test: press `?`, Tab past the last control and assert wrap, press Escape and assert closed, with focus restored. |
| **R10** | **No palette over a layer.** Ctrl/⌘+K does not open the command palette while a layer is open, and it still opens otherwise. | A test in the existing palette test file, or `dialog-stack.test.js`. |
| **R11** | **Nothing else regresses.** <br>• `openModal`/`closeModal` keep their signatures and behaviour: initial focus, focus restore, the idempotent re-open, the reference-counted scroll lock, the swipe dismiss and `onClose`. <br>• `confirm-dialog.js`, `auth-ui.js` and `resume-pdf.js` are unchanged or only touched trivially. | The existing suite passes, including `utils.test.js` and `auth-nav-session.test.js`. |
| **R12** | **Docs match the code.** The `docs/JAVASCRIPT.md` sections for `modal.js`, `navigation.js`, `chat.js` and `palette.js` describe the stack API and who registers. | `python3 scripts/check_docs.py` exits 0, and the verifier reads the four sections. |
| **R13** | **Gates are green.** | `npm run lint`; `npm test`, which builds `dist/` and enforces the size budget; `python3 scripts/check_ui_standards.py`; `python3 scripts/check_csp_hashes.py` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] **Frontend SPA:** `frontend/js/modal.js`, `chat.js`, `navigation.js`, `terminal/palette.js`. `index.html` and `styles.css` are untouched.
  - [ ] Backend API: none
  - [ ] Database Schema: none
  - [ ] CI/CD & Deploy: none

### `modal.js`: the stack API
```js
// The only new exports. Existing exports keep their signatures.
export function pushLayer(el, { trap = el, onEscape = null, onNavigate = null } = {}) {}
export function removeLayer(el) {}            // removes el wherever it is in the stack
export function hasOpenLayer() {}             // boolean
export function isTopLayer(el) {}             // boolean
export function dismissLayersOnNavigate() {}  // calls each layer's onNavigate, top first
```
- `layers` is an array of `{ el, trap, onEscape, onNavigate }`. Pushing an `el` that is already registered does nothing; it is not moved to the top.
- **`syncInert()`** runs after every push and remove. It removes `inert` from every element in a module-level `markedInert` set and clears the set. If a top layer exists, it walks the top layer's ancestor chain up to `<body>` and marks each sibling that is neither `[aria-live]` nor already `inert`, adding each one to `markedInert`. This replaces `modalInerted`, `modalLifted`, `openModals`, `heldByOpenModal` and `setOutsideInert`.
- **One `keydown` listener** on `document`, bubble phase, installed lazily by the first `pushLayer`. It binds to the `document` current at that moment, which keeps the tests' jsdom swaps working. Its behaviour:
  - with no layers, it returns;
  - on `Escape` that is not `defaultPrevented`, it calls `preventDefault()` and then the top layer's `onEscape?.()`;
  - on `Tab`, it calls `handleFocusTrap(event, top.trap)`.
- **`openModal`** = scroll lock + `pushLayer(modal, { onEscape: () => closeModal(modal) })` + focus and swipe, as today. **`closeModal`** = `removeLayer(modal)` before the focus restore + unlock + `onClose`, as today. `modalKeydown` and the per-modal listener go.

### `chat.js`
- `setChatOpen(open)` calls `pushLayer(widget, { trap: dialog, onEscape: () => { setChatOpen(false); toggleBtn?.focus(); }, onNavigate: () => setChatOpen(false) })` on open and `removeLayer(widget)` on close. It stays the single writer.
- The document `keydown` handler at `~1786` is deleted.
- Click-outside (`~1781`) returns early when `widget.contains(t)`, when `t.closest('[role="dialog"], [role="alertdialog"]')` matches, or when `!isTopLayer(widget)`.
- The sidebar Escape handler (`~1315`) adds `if (e.defaultPrevented || hasOpenLayer()) return;`.

### `navigation.js`
- `isModalOpen()` returns `hasOpenLayer()`. Keep the function name; its docstring explains the stack.
- `setActiveSection` calls `dismissLayersOnNavigate()` first.
- The keyboard overlay's `toggleOverlay` calls `pushLayer(overlay, { onEscape: toggleOverlay })` on open and `removeLayer(overlay)` on close, keeping its own scroll lock and focus handling. The `Escape` branch in its document handler and the `overlay` `Tab` listener are deleted. The `?` branch keeps its guard `isModalOpen() && !overlay.classList.contains("active")`.

### `terminal/palette.js`
- `open()` returns early when `hasOpenLayer()`.

---

## 2. API Contract & Schemas
None. Frontend only, with no HTTP change.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **ADR-001:** plain functions and module state. No class hierarchy and no framework.
- **No markup, CSS or inline-script change**, so the CSP hashes are unchanged.
- **`inert` is the only attribute the stack writes.** `aria-hidden` and `aria-modal` stay with each surface's own code, as today.
- **`chat.js` stays lazy.** It imports the new names from `modal.js`, which is already eager, so the import adds no chunk.

## 5. Security & Rate Limiting Review
- [x] Rate limits: not applicable.
- [x] No secrets: not applicable.
- [x] Inline scripts: none touched, so `check_csp_hashes.py` is unchanged.
- No auth, session, CSP or user-controlled output change, so `security-reviewer` is not dispatched (`AGENTS.md` §2).

---

## 6. Verification & Test Plan
| R-ID | Proved by |
| :--- | :--- |
| R1–R3 | `frontend/tests/dialog-stack.test.js` (new); the existing `utils.test.js` "stacked modals" tests |
| R4 | the digit-shortcut test plus the `grep` in R4 |
| R5–R7 | chat tests using the `initChat` harness pattern |
| R8 | the route-change test (`setActiveSection` and `syncSectionWithHash`) |
| R9 | the keyboard-overlay test |
| R10 | the palette test |
| R11 | the full `npm test` suite |
| R12 | `check_docs.py` plus the verifier reading the sections |
| R13 | the gate commands |

```bash
npm run lint
npm test
python3 scripts/check_ui_standards.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

---

## Delivery plan
| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `frontend-implementer` | `frontend/js/modal.js`, `frontend/js/chat.js`, `frontend/js/navigation.js`, `frontend/js/terminal/palette.js`, `frontend/tests/dialog-stack.test.js` (new), and whichever existing test files the R4–R10 tests extend | R1–R11 |
| 2 (parallel with 1: disjoint files, API fixed above) | `docs-implementer` | `docs/JAVASCRIPT.md` | R12 |
| 3 | orchestrator | the gates, run once after the last edit, plus the `check_docs.py --fix` repair; a `docs/TESTING.md` row for `dialog-stack.test.js` (amended in implementation: no step owned it, and `check_docs.py` requires a row for every test file) | R13 |

**Recorded deviations (accepted at implementation):**
- **Listener rebinding:** the single keydown listener moves to the current `document` if it has been replaced since it was installed. Only jsdom swaps between test files do that; within one document there is still exactly one listener (R2).
- **Fallback layer element:** `chat.js` registers `widget || dialog`. The fallback applies only to partial test harnesses with no `.chat-widget`; the real markup always has one.
| 4 | orchestrator → `verifier` | read-only. Fix loop until `Final status: PASS` | all |

`README.md` is unaffected, so `readme-implementer` is not dispatched. `security-reviewer` is not dispatched (§5).
