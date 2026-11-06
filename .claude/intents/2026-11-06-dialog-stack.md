# Intent: One dialog stack for every scrimmed surface

**Status:** Approved by the owner 2026-11-06 ("proceed")
**Spec:** `.claude/specs/2026-11-06-dialog-stack.md`
**Source:** review findings #3, #4 and #7 (frontend-reviewer audit, 2026-11-06), the verifier's Low note on `09c2b70` (outer dialog closed first), and a defect found while scoping this (the keyboard overlay's focus trap is called with its arguments swapped, `navigation.js:692`, so it never traps)

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: keyboard and screen-reader visitors hit a keyboard trap, two dialogs closing on one Escape, and a page that stays readable behind the chat scrim.
  - [x] 2. Portfolio as a Work Sample: three hand-rolled dialog implementations that disagree about who owns Escape are the kind of thing a reviewer notices.
  - [ ] 3. Owner
- **Problem Statement**: Five surfaces paint a full-page scrim and claim to be modal:
  - the auth modal, the confirm dialog and the résumé viewer, which go through `modal.js`;
  - the keyboard-shortcut overlay (`navigation.js`);
  - the chat widget (`chat.js`).

  Each owns its own Escape listener, focus trap and "outside" test, and nothing knows which one is on top. The results:
  - **#3:** `isModalOpen()` (`navigation.js:15`) is a hand-kept selector list that omits the chat widget. Digit shortcuts route behind an open chat. Routing to /ai hides the widget with CSS while `body.chat-open` keeps the scrim, so Tab is cancelled with nothing focusable (a keyboard trap). The back button (`syncSectionWithHash`) changes the route behind the chat the same way.
  - **#4:** every `openModal` adds its own document keydown listener, so one Escape in the device-revoke confirm also closes the auth modal under it. The chat's document click and Escape handlers ignore any dialog on top of the chat: the first click inside a login form opened over the chat closes the chat, and Escape closes both. The AI sidebar's Escape handler (`chat.js:1315`) fires under the delete-chat confirm.
  - **#7:** the chat widget sets `aria-modal="true"` and traps Tab, but nothing behind it is inert, so a screen reader's browse cursor reads the page through the scrim.
  - **Verifier note on `09c2b70`:** closing an outer dialog while an inner one is open un-inerts the page behind the still-open inner dialog.
  - **Keyboard overlay:** its focus trap is a no-op (`handleFocusTrap(overlay, e)`, with the arguments reversed).

## Goal
`modal.js` owns one ordered stack of open layers. Opening a scrimmed surface pushes it and closing it removes it. From that one fact, the module derives:
- what is inert (everything outside the top layer, recomputed on every change, so close order no longer matters);
- who handles Escape and Tab (the top layer only);
- whether "a dialog is open" (non-empty stack).

The chat widget and the keyboard overlay register as layers, so they get the same inert, Escape and Tab behaviour as the `modal.js` dialogs. A route change dismisses the chat.

## Scope
**In:**
- `modal.js`: the layer stack and its small exported API; `openModal`/`closeModal` rebuilt on it; one document-level keydown listener replacing one per modal; inert recomputed from the top layer (replacing the lift/hold bookkeeping from `09c2b70`).
- `chat.js`:
  - the widget registers as a layer, so its own Escape and Tab handler goes;
  - click-outside ignores clicks inside any other dialog and acts only when the chat is the top layer;
  - the AI sidebar's Escape handler stands down while a layer is open.
- `navigation.js`:
  - `isModalOpen()` asks the stack;
  - the keyboard overlay registers as a layer, which fixes the swapped trap;
  - `setActiveSection` dismisses layers that ask to close on navigation.
- `terminal/palette.js`: Ctrl+K does not open the palette while a layer is open.
- Tests, plus `docs/JAVASCRIPT.md` for the three modules.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules, no framework, and no `<dialog>`/top-layer rewrite.
  - ADR-016: no new origin.
  - CSP: `index.html` inline scripts untouched, so no hash change.
  - First paint: `modal.js` is already in the eager graph via `navigation.js`. `chat.js` stays lazy, and the bundle-size budget in `scripts/tests/build.test.js` must hold.
  - Live regions (`aria-live`) are never made inert, as today.
- **Explicit Non-Goals**:
  - Making the command palette, the mobile nav sheet, the header dropdowns, the theme customizer, the arcade shell or the Hunter review card into layers. Each keeps its own handling; the palette only gains the "don't open over a layer" guard.
  - Review finding #22 (a failed send reopening the widget and pulling focus), #21 (live-region replay) and #23 (disabled submit buttons dropping focus). These are separate fixes.
  - Any visual, CSS or markup change, or any change to scroll locking. The chat still does not lock page scroll, and the overlay keeps its own lock.
  - Native `<dialog>`/`showModal()`, which would move the dialogs into the browser's top layer and change stacking, styling and the CSS layering contract (`docs/design-system.md#layering`).

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (`npm test` also builds and enforces the size budget) && `python3 scripts/check_ui_standards.py`
- [ ] **Backend**: none
- [ ] **Database**: none
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` && `python3 scripts/check_csp_hashes.py`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: a few hundred bytes in `modal.js`, net of the deleted per-modal listeners. Recomputing inert walks one ancestor chain on open and close only, never on scroll or input.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**: none. No auth, token or CSP change, so `security-reviewer` is not required.
- **Behaviour**:
  - An inner handler that wants Escape for itself (a palette field, a listbox) must `preventDefault()`, and the stack then leaves that Escape alone. Today both would run, so this is strictly better.
  - While the chat is open, the toggle button stays in the chat's Tab ring, because the whole widget is the layer. That is the visible close control, and it is reachable rather than inert.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Recompute inert from the top layer on every push and remove | Keep `09c2b70`'s lift/hold bookkeeping and add hand-off on out-of-order close | One rule ("everything outside the top layer") replaces three maps and fixes the outer-closes-first case for free. It also stops lifting `inert` that something other than a dialog set (the verifier's other Low note). |
| One document `keydown` listener (bubble phase), installed by `modal.js` | One listener per open modal, as today, or a capture-phase listener | Only the top layer can act. Bubble phase lets an inner control that handles Escape and calls `preventDefault()` keep it. Capture would pre-empt inner controls. |
| The chat registers its whole `.chat-widget` (dialog plus toggle) | Register `#chat-dialog` only | The toggle is a sibling of the dialog and is its visible close control. Registering only the dialog would make the toggle inert while the chat is open. |
| Dismiss the chat in `setActiveSection` | In `navigateToSection` / `closeTransientUi` | Back and forward (`syncSectionWithHash`) never call `closeTransientUi`. `setActiveSection` is the one path every route takes. |
| Chat click-outside ignores clicks inside any `[role=dialog]`/`[role=alertdialog]`, and acts only when the chat is the top layer | Track pointerdown state | Stateless, and covers the case where a modal's close-button click removes that modal before the document handler runs. |
| Native `<dialog>` stays a non-goal | Migrate to `showModal()` | That is a larger, styling-visible change against the documented layering contract. |

## Assumptions
These were chosen without an interview, because each has a conventional default:
- A route change should close the chat widget. The chat is a page overlay, not part of a route.
- The command palette should not open over a modal layer, rather than stacking a sixth surface that competes for Escape.
- No other code relies on the per-modal keydown listener being attached to `document`. Checked: no `modalKeydown` consumer outside `modal.js`.
