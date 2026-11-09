# Technical Specification: Security batch: 2FA reactivation, chat-output forms, magic-link login CSRF

**Related Intent**: `.claude/intents/2026-11-08-security-batch.md`
**Target Audience**: Visitor / Recruiter; Work Sample
**Status:** Approved by the owner 2026-11-08 ("proceed")

---

## Requirements & Acceptance Criteria

| ID | Observable outcome | Deterministic check |
| :--- | :--- | :--- |
| **R1 (#10)** | **Deleted 2FA account, correct password.** `POST /auth/login` answers `requires_2fa: true` with a pre-auth token. The account stays deleted: `deleted_at` is unchanged and `is_active` is false. | New integration test in `tests/backend/integration/test_auth.py`: enable 2FA, delete the account, log in with the password, then read the row. |
| **R2 (#10)** | **Wrong code, then correct code.** `POST /auth/2fa/verify` with a wrong code → 400 and the account is still deleted. With a correct code → 200 with tokens, `deleted_at` is `NULL`, `is_active` is true, and an `account_auto_reactivated` log line is written. | Same test, continued. |
| **R3 (#10)** | **Deleted account without 2FA.** Unchanged: the password alone reactivates it. A deleted account past `ACCOUNT_REACTIVATION_WINDOW` is still refused with the generic 401. `verify_2fa_login` still refuses an inactive account that was not deleted. | The existing reactivation and purge tests pass unmodified, plus a new test with an inactive, never-deleted account holding a valid pre-auth token → 400. |
| **R4 (#11)** | **Chat output carries no form controls or inline styles.** <br>• **Sanitized output:** no `form`, `input`, `button`, `textarea`, `select`, `option` or `style` element and no `style` attribute survives the sanitizer, whatever the model sends. <br>• **Markdown unchanged:** headings, lists, code, tables and links render as before. <br>• **Copy button kept:** each code block's Copy button is still there and still copies the block's text. <br>• **Built after sanitizing:** `renderBotHTML` creates the Copy button after `DOMPurify.sanitize`; the code renderer emits a bare `<pre><code>`, and the click handler copies the sibling `<code>`'s `textContent`, not a `data-code` attribute. So the button cannot be forged by a reply. (Amended in implementation: forbidding `button` had removed the renderer's own Copy button.) <br>• **Amended after security review:** <br>  – **Real buttons only:** the copy and retry click handlers match only `button.code-copy-btn` / `button.retry-btn`. Every `<button>` in a reply was built by the module, so a `<span class="code-copy-btn">` or `<span class="retry-btn" data-retry-text>` from a reply does nothing. <br>  – **One code block per button:** `addCopyButtons` decorates only a `<pre>` whose sole element child is one `<code>`, and copies `pre > code`. A `<pre>` with a hidden extra `<code>` gets no button. <br>  – **Site classes stripped from replies:** the reply sanitizer drops `hidden`, drops `id`, and keeps `class` only when every token matches `^(language-\|hljs)`, so a reply cannot borrow the site's own classes to draw a convincing panel. The hook is scoped to `renderBotHTML` and does not touch other `DOMPurify.sanitize` callers. <br>• **Amended again at implementation (two conflicts):** <br>  – **Highlight after sanitizing.** `highlightCode` emits `highlighted-code`, `lang-*` and `token-*` classes, which the allowlist strips. So, like the Copy button: <br>    · the renderer emits `<pre><code class="language-<lang>">escaped</code></pre>`; <br>    · after sanitizing, each decorated block's `<code>` is rebuilt from `highlightCode(code.textContent, lang)`; <br>    · each decorated `<code>` is first flattened to its `textContent` (follow-up review: `<rp>`/closed `<details>` could hide copied text); `lang` comes only from a `language-` class and must match `/^[a-z0-9+#-]{0,20}$/`, otherwise it is treated as plain text, because `highlightCode` interpolates it unescaped. <br>    Code blocks keep their colours, and a reply cannot borrow highlight classes. <br>  – **Module-built cards are not replies.** The catch-path error card (`.chat-error-boundary` + `button.retry-btn`) went through `renderBotHTML` and lost its Retry button once `button` was forbidden. `appendMessage` takes `{ trusted: true }` for HTML the module built, which bypasses the reply sanitizer. Only that card uses it; its `detail` and `retryText` interpolations stay `escapeHTML`'d. A test proves a failed turn shows a working `button.retry-btn`. | Extend `frontend/tests/chat-render.test.js`: feed raw HTML containing each element and a `style=` attribute, assert none survive, and assert a markdown sample's output is unchanged. |
| **R5 (#11)** | **`form-action` is pinned.** The SPA CSP is exactly `form-action https://formsubmit.co/inboxtorj@gmail.com`, and that equals the `action` of `#contact-form` in `frontend/index.html`, in `frontend/` and in the built `dist/`. | A test (build or frontend) that parses both and asserts they are equal, and that the directive has no bare host. `python3 scripts/check_csp_hashes.py` still passes with the same three hashes. |
| **R6 (#12)** | **The token carries a hint.** <br>• **Claim:** a magic-link token minted by `POST /auth/magic-link/request` carries a `hint` claim, and it still verifies at `POST /auth/magic-link/verify`. No HTTP response contains the hint. <br>• **Final format (owner's call, 2026-11-09, after the follow-up security review):** the full address, with an internationalised domain as punycode (`email_hint`). Every mask was impersonable, because a mask hides the length. The two mask formats below are superseded. Test: `test_the_email_hint_is_the_whole_address_with_an_ascii_domain`. <br>• **Format (amended after security review):** the first-character mask was easy to impersonate, so the hint shows enough of the local part to tell addresses apart, plus the full domain: <br>  – local part of 5+ characters: first two + `***` + last two (`ra***ev@gmail.com`); <br>  – 3–4 characters: first + `***` + last (`b***b@x.io`); <br>  – 1–2 characters: first + `***`. | Integration test: capture the mailed token, decode it, assert `hint`, and redeem it. The R2 enumeration test of the pre-hijack fix still passes. |
| **R7 (#12)** | **Nothing is redeemed before confirmation.** Opening the SPA with a magic token calls `confirmAction` before any request to `/auth/magic-link/verify`. The dialog body names the hint when the token has one, and says "the account it was sent for" when it has none or cannot be decoded. When an access token is already stored, the body also says the existing session will be replaced. The text is set via `textContent`. | Frontend test: stub `fetch`, set `window.__rjAuthLink` with a token whose payload has a hint, run the auth-UI init, and assert the confirm dialog's text and that no verify request has gone out. Repeat with no hint, and with a stored token. |
| **R8 (#12)** | **Cancel and confirm.** "Not now" makes no verify request, leaves the stored tokens untouched, and removes the token from the address bar. "Sign in" redeems as today, including the 2FA hand-off. | The same frontend test file: cancel path, and confirm path (verify called once, then `auth-changed`). The existing magic-link 2FA tests pass. |
| **R11 (#10, amended after security review)** | **The pre-auth token records its origin.** It carries `via`: `"password"` from `authenticate_user`, `"magic_link"` from `verify_magic_link`. `verify_2fa_login` admits a deleted-within-the-window account only when `via == "password"`. A magic-link pre-auth token cannot reactivate a deleted account, which closes the delete-vs-redeem commit race. A pre-auth token with no `via` (minted before deploy, 5-minute life) is treated as not `"password"`. | Integration test: mint a `via="magic_link"` pre-auth token for a deleted 2FA account, then a correct code → 400 and the account stays deleted. The R1/R2 test still passes, because its pre-auth token came from the password. |
| **R9** | **Docs match the code.** <br>• `docs/SECURITY.md`: the 2FA section or the reactivation text; output encoding (the sanitizer list); CSP (`form-action` pinned); a login-CSRF note for magic links. <br>• `docs/API.md`: the magic-link token row (`hint`) and login/2FA verify reactivation. <br>• `docs/BACKEND.md`: the `authenticate_user` and `verify_2fa_login` rows. <br>• `docs/JAVASCRIPT.md`: the `chat.js` sanitizer, the `auth-ui.js` magic-link flow and the new `auth.js` helper. <br>• `docs/FRONTEND.md:142`: the CSP block's `form-action` (amended in implementation; the docs step found it). | `python3 scripts/check_docs.py` exits 0; the verifier reads the sections. |
| **R10** | **Gates are green.** | `ruff check server tests`; `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`; `npm run lint`; `npm test`; `python3 scripts/check_ui_standards.py`; `python3 scripts/check_csp_hashes.py` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA: `frontend/js/chat.js`, `frontend/js/auth-ui.js`, `frontend/js/auth.js`, and `frontend/index.html` (the CSP `<meta>` only)
  - [x] Backend API: `server/services/auth_service.py`, `server/auth/security.py`
  - [ ] Database Schema: none
  - [ ] CI/CD & Deploy: none

### Backend
**`authenticate_user`** (`auth_service.py:~506`). Replace the reactivation block (`~558-562`) and the inactive check after it:
```python
# A deleted account comes back only with every factor it had. With 2FA on,
# the password is half of that, so reactivation waits for verify_2fa_login.
reactivating = user.deleted_at is not None   # purged accounts were refused above
if reactivating and not user.is_totp_enabled:
    _reactivate(user)                        # deleted_at=None, is_active=True, log
if not user.is_active and not (reactivating and user.is_totp_enabled):
    ...existing "Inactive user" 400...
```
- The email-verification gate and the 2FA branch are unchanged. The 2FA branch's commit now writes no reactivation.
- **`_reactivate(user)`** is a new private helper holding the three lines and the `account_auto_reactivated` log, shared with `verify_2fa_login`.

**`verify_2fa_login`** (`~1400`). Replace `not user.is_active` in the guard with `not (user.is_active or _within_reactivation_window(user, now))`. After `consume_totp` succeeds, and before minting tokens, call `_reactivate(user)` if `user.deleted_at`.
- **`_within_reactivation_window(user, now)`** is `user.deleted_at is not None and now - _as_utc(user.deleted_at) <= ACCOUNT_REACTIVATION_WINDOW`.

**`create_magic_link_token(subject, jti, hint: Optional[str] = None)`** (`server/auth/security.py:235`). Add `"hint": hint` to the claims when given.
- **Masking:** `request_magic_link` passes `hint=mask_email_hint(user.email)`.
- **`mask_email_hint(email)`** is a new function in `auth_service.py`: `local, _, domain = email.partition("@"); return f"{local[:1]}***@{domain}"`.
- **ASCII only**, so the client's `atob` decode is exact.

### Frontend
**`chat.js:24`:**
```js
const RENDER_SANITIZE_CONFIG = {
  FORBID_TAGS: ["img", "image", "form", "input", "button", "textarea", "select", "option", "style"],
  FORBID_ATTR: ["style"],
};
```
Extend the comment above it with the #11 reason.

**Copy button after sanitizing (amended).**
- **Renderer:** the marked code renderer (`chat.js:~56`) stops emitting `<button class="code-copy-btn" data-code=…>`; it emits a bare `<pre><code>`.
- **`renderBotHTML`:** after `DOMPurify.sanitize`, parse the result into a template or fragment and prepend a `button.code-copy-btn[type=button]` the module created itself to each `<pre>` that contains a `<code>`. Return the HTML as before.
- **Click handler (`~66`):** copies `btn.parentElement.querySelector("code").textContent`.

A reply that sends its own `<button>` loses it to the sanitizer like any other.

**`index.html` CSP `<meta>` (line 7):** `form-action https://formsubmit.co` becomes `form-action https://formsubmit.co/inboxtorj@gmail.com`. No inline `<script>` is touched, and `index.html` stays out of Prettier.

**`auth.js`:** a new `export function readTokenClaim(token, name)`. It decodes the same way `getTokenSubject` does, factored so both share one decoder, and returns a string claim or `null`. Its comment says it is display-only and authorises nothing.

**`auth-ui.js`, magic-link block (`~1539`).** Before `openAuthModal`/`verifyMagicLink`:
```js
const hint = readTokenClaim(magicTokenParam, "hint");
const replacing = Boolean(getAuthToken());
const ok = await confirmAction({
  title: "Finish signing in?",
  body: `This link signs this browser in as ${hint || "the account it was sent for"}.` +
        (replacing ? " You're already signed in here, and continuing replaces that session." : "") +
        " If you didn't ask for it, choose Not now.",
  confirmLabel: "Sign in", cancelLabel: "Not now", destructive: false,
});
```
- **Cancel:** clean the URL (as the block already does) and return.
- **Confirm:** the existing flow runs unchanged.
- **Exact copy:** the wording may be tightened, but the three facts must stay: the hint or fallback, the replacement warning, and the way out.

---

## 2. API Contract & Schemas
| Route | Change |
| :--- | :--- |
| `POST /auth/login` | For a deleted-within-the-window account with 2FA: `requires_2fa: true` without reactivating. The response shape is unchanged. |
| `POST /auth/2fa/verify` | Accepts a deleted-within-the-window account and reactivates it after a valid code. The response shape is unchanged. |
| `POST /auth/magic-link/request` | Unchanged response. The mailed token gains a `hint` claim. |
| `POST /auth/magic-link/verify` | Unchanged. An unknown claim does not affect verification. |

All of these are pre-authentication, with guard tiers unchanged and the 5/min auth bucket unchanged. No Pydantic schema changes.

## 3. Database Schema & Migration Plan
None.

## 4. Frontend Implementation & DOM Contract
- **Text only:** `confirmAction` sets title and body with `textContent`, so the hint cannot inject markup.
- **No new markup, CSS or inline script.** The CSP hashes are unchanged.
- **`chat.js` stays lazy.** `auth.js` and `auth-ui.js` are already in the graph.

## 5. Security & Rate Limiting Review
- [x] **Rate limits:** unchanged.
- [x] **No secrets:** the hint is a masked address, only inside a token mailed to that address. No new log line carries more than `user_id`.
- [x] **CSP:** `form-action` narrowed. Inline-script hashes are unchanged (`check_csp_hashes.py`).
- **`security-reviewer` must run on this diff:** auth, the CSP and user-controlled output all changed.

---

## 6. Verification & Test Plan
| R-ID | Proved by |
| :--- | :--- |
| R1, R2 | new test in `tests/backend/integration/test_auth.py` |
| R3 | existing reactivation and purge tests, plus the new inactive-not-deleted 2FA test |
| R4 | `frontend/tests/chat-render.test.js` additions |
| R5 | the form-action/action equality test, plus `check_csp_hashes.py` |
| R6 | new integration test, plus the existing magic-link enumeration tests (mask format amended) |
| R11 | new integration test (a `via="magic_link"` pre-auth token cannot reactivate) |
| R7, R8 | a new frontend test file, e.g. `frontend/tests/auth-magic-confirm.test.js` |
| R9 | `check_docs.py`, plus the verifier reading the sections |
| R10 | the gate commands |

---

## Delivery plan
| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `backend-implementer` | `server/services/auth_service.py`, `server/auth/security.py`, `tests/backend/integration/test_auth.py` (and `tests/backend/unit/*` only if a unit test fits better) | R1–R3, R6, R11 |
| 2 (parallel: disjoint files, interface fixed above: the claim is named `hint`, ASCII format) | `frontend-implementer` | `frontend/js/chat.js`, `frontend/js/auth.js`, `frontend/js/auth-ui.js`, `frontend/index.html` (CSP `<meta>` only), `frontend/tests/chat-render.test.js`, a new magic-confirm test, and the R5 test file | R4, R5, R7, R8 |
| 3 (parallel) | `docs-implementer` | `docs/SECURITY.md`, `docs/API.md`, `docs/BACKEND.md`, `docs/JAVASCRIPT.md` | R9 |
| 4 | orchestrator | gates once after the last edit; `check_docs.py --fix`; a `docs/TESTING.md` row for any new test file | R10 |
| 5 | orchestrator → `security-reviewer` | read-only, on the diff. Fix Critical/High first | — |
| 6 | orchestrator → `verifier` | fix loop until `Final status: PASS` | all |
