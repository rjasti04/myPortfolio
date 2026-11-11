# Intent: Security batch: 2FA reactivation, chat-output forms, magic-link login CSRF

**Status:** Approved by the owner 2026-11-08 ("proceed")
**Spec:** `.claude/specs/2026-11-08-security-batch.md`
**Source:** review findings #10, #11 and #12 (security-reviewer audit, 2026-11-06)

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter: a signed-in visitor's account, and a visitor's chat input, are what is at risk.
  - [x] 2. Portfolio as a Work Sample: all three are recognised vulnerability classes (second-factor bypass, content injection, login CSRF).
  - [ ] 3. Owner
- **Problem Statement**:
  - **#10, a deleted 2FA account is restored by the password alone.** `authenticate_user` (`server/services/auth_service.py:~558`) sets `deleted_at=None`, `is_active=True` as soon as the password matches. On the 2FA branch it then commits before any code is checked. Someone who knows only the password can undo the owner's deletion and stop the 30-day purge without passing the second factor.
  - **#11, model output can draw a fake form.** `RENDER_SANITIZE_CONFIG` (`frontend/js/chat.js:24`) forbids only `img`/`image`. DOMPurify therefore keeps `<form>`, `<input>`, `<button>`, `<textarea>`, `<select>` and `style` attributes, and the CSP allows `style-src-attr 'unsafe-inline'`. `form-action https://formsubmit.co` allows any path on that host. A prompt-injected reply could render a full-page "session expired" form that posts a password to `formsubmit.co/<attacker>`.
  - **#12, magic-link login CSRF.** A `#magic_token=` link is redeemed as soon as the page opens (`frontend/js/auth-ui.js:~1539`), with no prompt, replacing any session already in the browser. An attacker requests a link for their own account and sends it to a victim. The victim is now signed in as the attacker, and what they type into the AI chat is saved to the attacker's history.

## Goal
- A second factor is required to bring back a deleted 2FA account.
- Chat output cannot contain a working form, and the CSP backs that up.
- A sign-in link never signs a browser in without the visitor confirming which account it is for, and it says so when it would replace an existing session.

## Scope
**In:**
- **#10:** for a deleted account with 2FA, `authenticate_user` defers reactivation until `verify_2fa_login` accepts a code, and `verify_2fa_login` accepts a deleted-within-the-window account.
- **#11:**
  - The chat sanitizer forbids form controls, `<style>` and the `style` attribute.
  - The SPA CSP's `form-action` is pinned to the exact URL the no-JS contact form posts to.
- **#12:**
  - The magic-link token carries a display-only masked address (`hint`).
  - The SPA asks "Finish signing in?" via the existing `confirmAction` dialog before redeeming, names the masked address, and warns when a session would be replaced.
  - Cancelling leaves the token unspent and the browser untouched.
- Tests for all three, plus `docs/SECURITY.md`, `docs/API.md`, `docs/BACKEND.md` and `docs/JAVASCRIPT.md`.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001 (vanilla modules).
  - ADR-016 (no new origin; the only change narrows the one sanctioned egress).
  - ADR-023 untouched.
  - **Inline scripts:** none are edited. Only the CSP `<meta>` content changes, so `check_csp_hashes.py` must still pass with the same three hashes.
  - **Magic links still work across devices:** a link requested on a laptop and opened on a phone still works, per the owner's choice (2026-11-08) of confirmation over browser binding.
  - **Enumeration resistance:** `POST /auth/magic-link/request` keeps one response for every outcome. The hint is only in the mailed token, never in an HTTP response.
- **Explicit Non-Goals**:
  - Binding a magic link to the browser that requested it (rejected; see Decisions).
  - Dropping `style-src-attr 'unsafe-inline'` from the CSP. The SPA's own inline styles depend on it, and removing it is a separate audit.
  - The other review findings: #18 timing enumeration, #19 per-recipient mail cap, #20 schema `max_length`, #24 `target="_blank"` noise.
  - The standalone pages (`ucl.html`, `worldcup.html`, and the app pages that already have `form-action 'none'`).

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test` (builds and checks the size budget) && `python3 scripts/check_ui_standards.py`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: none (no model change)
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: negligible: a few lines in `auth-ui.js`/`auth.js`, and `chat.js` stays lazy.
- **API Cost / Rate Limits**: none.
- **Security / Authentication**:
  - **The hint claim is unsigned display text on the client.** The JWT signature covers it, but the SPA reads it without verifying. It labels the prompt and authorises nothing; the server still verifies the whole token. It is set with `textContent`.
  - **A pinned `form-action` path containing `@`.** CSP source paths allow `@` (RFC 3986 `pchar`). The pin is asserted equal to the form's `action` by a test, so the two cannot drift.
  - **Links in flight have no hint.** Tokens minted before the deploy have no `hint` claim, so the prompt falls back to "the account it was sent for".
- **UX:** one extra click on every magic-link sign-in. That is the price of the fix, and the owner accepted it.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Confirm with a masked address before redeeming (#12) | Bind the link to the requesting browser | Owner's call, 2026-11-08. Binding breaks cross-device and in-app-browser sign-in and changes the verify API. |
| Same | Guard only an existing session | A signed-out victim would still be signed in silently. |
| Carry the hint in the signed token | A new "peek" endpoint returning the masked address | No new endpoint or enumeration surface; the token already reaches only the inbox, or the attacker who minted it for their own account. |
| ASCII mask `r***@gmail.com` | `r•••@gmail.com` | The client decodes the payload with `atob`, which yields Latin-1. A non-ASCII bullet would be garbled without a `TextDecoder` step. **Superseded (2026-11-09):** |
| Show the full address, domain as punycode (owner's call, 2026-11-09) | Keep a mask and record the risk | Two security reviews showed every mask is impersonable by a targeted attacker, because it hides the length. The token already signs in to exactly that address, so showing it hides nothing worth hiding. |
| Reuse `confirmAction` (#12) | A new auth-modal panel | No new markup, CSS or CSP hash. It already sets text with `textContent`, and since `a78f516` it is a proper layer on the dialog stack. |
| Forbid form controls and `style` in the sanitizer, and pin `form-action` (#11) | Pin `form-action` only | The sanitizer removes the fake form itself. The CSP pin is defence in depth for anything that slips past it. |
| Pin `form-action` to the no-JS form's exact `action` | `form-action 'none'` | The no-JS contact form is the documented fallback (`AGENTS.md`) and posts to that URL. The JS path uses `fetch` and needs only `connect-src`. |
| Defer reactivation into `verify_2fa_login` (#10) | Refuse password login for deleted 2FA accounts | The owner of a deleted account should still be able to come back, with both factors. |

## Assumptions
- `delete_user_account` sets `deleted_at` and `is_active=False` (`auth_service.py:~1197`), and nothing else sets `is_active=False` together with `deleted_at`. A deleted-within-the-window account is therefore exactly `deleted_at` set and `now - deleted_at <= ACCOUNT_REACTIVATION_WINDOW`.
- No legitimate model answer needs a form control or an inline `style`, because `marked` emits neither.
