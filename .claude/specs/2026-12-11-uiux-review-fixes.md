# Technical Specification: UI/UX review fixes (2026-12-11 sweep)

**Date**: 2026-12-11
**Status**: Approved
**Related Intent**: `.claude/intents/2026-12-11-uiux-review-fixes.md`
**Target Audience**: Visitor / Recruiter, Work Sample

---

## Requirements & Acceptance Criteria
Each R-ID is one observable outcome with a deterministic check. "CSS test"
means an assertion in `frontend/tests/uiux-review-fixes.test.js` that reads the
named stylesheet rule by rule.

| ID | Requirement | Deterministic check |
| :--- | :--- | :--- |
| R1 | The first click on `#chat-toggle-btn` opens the chat once `chat.js` has loaded. When the module was already up (AI page), that click is not replayed, so the chat is not toggled twice; a failed import replays nothing | `uiux-review-fixes.test.js`: `wireLazyChatToggle` replays the click after load, not when already ready, not after a failed import |
| R2 | A `/chat/stream` request that never gets a response sets `#chat-status`/`#ai-topbar-status` to `unavailable`/"Unavailable". The next request that gets any response restores "Online" | `chat-stop.test.js`: a rejected fetch then a successful turn |
| R3 | `createOverview().load()` resolves `false` when every panel failed. The KPI tiles then read "Couldn't load" whenever the overview panel failed, and App activity clears its "Updated …" label after its latest load painted nothing | `admin-overview.test.js`: all panels 500 → `false`, the tiles' hint text; code review of `app-activity.js` |
| R4 | Auth-UI error lines show "Couldn't reach the server. Check your connection and try again." for a fetch network failure, and still show the server's own message otherwise | `uiux-review-fixes.test.js`: `errorMessageFor` cases; `grep -c "\.message ||" frontend/js/auth-ui.js` counts only `result.message` lines (3) |
| R5 | `.chat-input` can shrink (`min-width: 0`), so the widget's Send button stays inside the dialog at 375px | CSS test |
| R6 | `.chat-message` and `#ai .chat-message` break long unbroken strings (`overflow-wrap: anywhere`) | CSS test |
| R7 | `/crypto`, `/json` and `/diff` headers go two-tier at <=1280px, and `--header-h` there is the measured 121px so the sticky rail clears the header. The brand text can shrink, so the title ellipsises rather than running under the actions. `/crypto` above 1280px shows icon-only Share, Apps and Clear; Clear shows its label again while confirming | CSS test; `ui-review.mjs` sweep shows no `hScroll` for any app page at 375/768/1024/1440 |
| R8 | `#resume .item-badge` wraps its own text in the phone block (`white-space: normal`) | CSS test |
| R9 | `.contact-channel-value` wraps instead of ellipsising at <=640px, and the email address breaks after its `@` (`<wbr>`) | CSS test; markup assertion |
| R10 | `.contact-form-privacy a` is painted with `--accent-text` | CSS test |
| R11 | At <=1150px, `main` and the Contact shell reserve the chat button's footprint (`--chat-fab-clearance`) at their end, so no section's last control sits under the button | CSS test; a Playwright check at 375/768/1024 shows nothing under `#chat-toggle-btn` at the page end |
| R12 | `/cron`'s `.tz-select` has the builder selects' border, radius, background and text colour | CSS test |
| R13 | `:focus-visible` draws an outline on `/cron` `.primary-input` and `.test-textarea`, `/crypto` `.code-area`, `/json` `.code-area` and `.text-input` | CSS test |
| R14 | The light-theme app tokens measured below AA pass: `--text-muted` on `--bg-subtle` >= 4.5 (cron, crypto, json, diff); `--accent-cron` on white and on `--bg-subtle` >= 4.5, and white on it >= 4.5; `--accent-regex` (the same panel role) with white >= 4.5; crypto `--primary` with white >= 4.5; crypto `--accent-encoder` on white >= 4.5; `--color-error` on white >= 4.5 (cron, crypto, json, diff) | CSS test computes WCAG contrast from the declared hex values |
| R15 | Under `(pointer: coarse)`, `/cron` `.chip-btn` and `.ai-sidebar-toggle` are at least `--min-touch-target` / 44px | CSS test |
| R16 | `/ucl` and `/worldcup` hide the header wordmark at <=430px instead of truncating it | test reads both files' inline `<style>` |
| R17 | `/cron`'s pinned `.rail-card` (>=1080px) shows a shadow at its foot while more triggers are below, and none at the end or when everything fits | CSS test (a `local` cover over a `scroll` shadow in the >=1080px block) |
| R18 | An overflowing `.mode-tabs` row fades its scrollable edge (scroll-driven, a progressive enhancement) | CSS test (`app-chrome.css` `animation-timeline: scroll(self inline)`) |
| R19 | Token literals replaced: chat bubble uses an `--elev-*` token (`--elev-2`, what `--shadow-sm` aliased) and a `--radius-*` token; `.chat-input-area` uses `--space-*`; `.contact-form-privacy` margin uses `--space-*`; `/cron` `.chip-btn` uses weight 600 | CSS test |
| R20 | Copy: the arcade footer says "Cron & Regex Visualizer"; the hobby card says "Food & Cooking" | `grep` |
| R21 | All gates pass | commands in §6 |
| R22 | Docs the change made wrong are updated: `docs/FRONTEND.md` App chrome breakpoint, `docs/TESTING.md` rows, any `docs/JAVASCRIPT.md` statement the JS changes contradict | `check_docs.py`; docs diff review |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/`, `frontend/index.html`, `frontend/styles.css`)
  - [ ] Backend API
  - [ ] Database Schema
  - [ ] Hunter worker or extension
  - [ ] CI/CD & Deploy
  - [x] Docs & README (`docs/`)
  - [x] Agent config (`.claude/` intent and spec only)
- **Components**:
  - `main.js`: `wireLazyChatToggle(toggle, loadChat, isReady)`, exported, replays the first toggle click after `initChat()`.
  - `chat.js`: an `assistantUnreachable` flag read by `syncChatStatus()`.
  - `admin-overview.js`: an honest `load()` result and failure hints on the tiles.
  - `app-activity.js`: clears "Updated" on a failed load.
  - `auth.js`: `errorMessageFor(err, fallback)`.
  - `auth-ui.js`: every error line goes through it.
  - CSS rules per R5-R19, and the copy changes in R20.

---

## 2. API Contract & Schemas
None. No route, request or response changes.

---

## 3. Database Schema & Migration Plan
None.

---

## 4. Frontend Implementation & DOM Contract
- **Module Structure**: existing modules only. Two new named exports: `wireLazyChatToggle` (`main.js`) and `errorMessageFor` (`auth.js`).
- **State Management**: one closure flag in `initChat()`, one module flag (`chatReady`) in `main.js`.
- **DOM Sanitization**: unchanged. Error lines stay `textContent`.
- **Styling**: tokens per `.claude/rules/design-system.md`. App pages keep their own vocabulary; the app-chrome breakpoint moves to 1280 (a design-system breakpoint); media queries are ordered wide to narrow.
- **Accessibility**: focus rings (R13), touch targets (R15), contrast (R14). Icon-only buttons keep their existing `aria-label` and `title`.

---

## 5. Security & Rate Limiting Review
- [x] Rate limits configured on endpoints: n/a, no endpoint changes.
- [x] No secrets logged or returned in payload: unchanged.
- [x] Inline script modifications accounted for in CSP hashes: none edited; `check_csp_hashes.py` still runs.
- [x] `security-reviewer` scheduled: the `auth.js`/`auth-ui.js` diff is error copy only, but it touches the auth module.

---

## 6. Verification Map
| ID | Test / gate | Command |
| :--- | :--- | :--- |
| R1, R4-R20 | `frontend/tests/uiux-review-fixes.test.js` | `node --test frontend/tests/uiux-review-fixes.test.js` |
| R2 | `frontend/tests/chat-stop.test.js` (new case) | `node --test frontend/tests/chat-stop.test.js` |
| R3 | `frontend/tests/admin-overview.test.js` (new case) | `node --test frontend/tests/admin-overview.test.js` |
| R4 | grep count | `grep -c "\.message ||" frontend/js/auth-ui.js` → 3 |
| R7, R11 | Playwright evidence (orchestrator-run, reported) | `node scripts/ui-review.mjs` with `scripts/serve.py` |
| R20 | grep | `grep -n "Cron &amp; Regex Visualizer" frontend/arcade.html`; `grep -n "Food &amp; Cooking" frontend/index.html` |
| R21 | layer gates | below |
| R22 | docs gate + diff | `python3 scripts/check_docs.py` |

Layer gates (run once, after the last edit):

```bash
npm run lint
npm test
python3 scripts/check_agent_config.py
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
python3 scripts/check_ui_standards.py
```

---

## 7. Delivery Plan
| Step | Files | Owner | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `frontend/js/main.js`, `frontend/js/chat.js`, `frontend/js/admin-overview.js`, `frontend/js/app-activity.js`, `frontend/js/auth.js`, `frontend/js/auth-ui.js` | orchestrator | R1-R4 |
| 2 | `frontend/styles.css` | orchestrator | R5, R6, R8-R11, R15 (AI toggle), R19 |
| 3 | `frontend/app-chrome.css`, `frontend/crypto.css`, `frontend/json.css`, `frontend/diff.css`, `frontend/cron.css` | orchestrator | R7, R12-R15, R17, R18, R19 (cron) |
| 4 | `frontend/index.html`, `frontend/arcade.html`, `frontend/ucl.html`, `frontend/worldcup.html` | orchestrator | R16, R20 |
| 5 | `frontend/tests/uiux-review-fixes.test.js`, `frontend/tests/chat-stop.test.js`, `frontend/tests/admin-overview.test.js` | orchestrator | R1-R20 checks |
| 6 | `docs/FRONTEND.md`, `docs/TESTING.md`, `docs/JAVASCRIPT.md` (as needed) | `docs-implementer` | R22 |
| 7 | — | `security-reviewer` (auth error copy) | — |
| 8 | gates, Playwright evidence, `verify` | orchestrator, `verifier` | R21 |
