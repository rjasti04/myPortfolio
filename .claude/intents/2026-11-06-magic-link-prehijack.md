# Intent: Close account pre-hijacking through the magic link

**Status:** Approved by the owner 2026-11-06 ("proceed")
**Spec:** `.claude/specs/2026-11-06-magic-link-prehijack.md`
**Source:** review finding #2 (security-reviewer audit, 2026-11-06)

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter. A visitor who signs in by magic link must not share their account with whoever registered their address first.
  - [x] 2. Portfolio as a Work Sample. Pre-account-takeover is a known vulnerability class (Sudhodanan & Paverd, 2022), and the site's auth is part of what gets judged.
  - [ ] 3. Owner
- **Problem Statement**:
  1. An attacker registers `victim@x.com` with a password P they know. The account stays unverified, and `register` answers 202 whether or not an account exists.
  2. Later the victim signs in by magic link, or tries to register and follows the "you already have an account, sign in" mail. `request_magic_link` checks only `is_active` (`server/services/auth_service.py:1485`).
  3. `verify_magic_link` calls `confirm_address_if_unverified` (`:1528`), which marks the address confirmed. It never touches `hashed_password`.
  4. P now passes the `email_verified_at` gate at `:568`. The attacker logs in with P and keeps a live, persistent session on the victim's account: chat history and the session panel.
  5. A victim who only ever uses magic links never learns that a password exists, so nothing evicts the attacker.

  The behaviour is deliberate today. `docs/SECURITY.md` ("A redeemed link confirms the address") added it to stop a dead end, and `test_redeeming_a_magic_link_confirms_the_address` asserts it ("the password now works too"). The dead end it fixed is real: a registrant who skipped the verification mail could not get in. The fix has to keep that dead end closed.

## Goal
A password only works once someone has proven they control the inbox while that password was in force. A magic link proves control of the inbox, but proves nothing about the sign-up password. So a magic-link request for a never-verified account no longer signs anyone in. It mails a "finish setting up: choose a password" link. Redeeming it confirms the address, replaces the password that nobody has vouched for with one the inbox owner chose, and revokes every outstanding token. All of that is already how a password reset works. A genuine registrant still gets in, and an attacker's password never becomes valid through this path.

## Scope
**In:**
- `request_magic_link`: for an active account with `email_verified_at IS NULL`, issue a password-reset token and send a new account-setup mail instead of a magic link. The response does not change.
- `verify_magic_link`: refuse a never-verified account, and stop confirming addresses.
- `reset_password_with_token`: for a never-verified account, do not count the current (sign-up) hash as a "recent password", so a genuine registrant can choose their original password again.
- `notification_service.send_account_setup_email`.
- Tests: the inverse of the current assertion, the pre-hijack regression, and the new template.
- Docs: `docs/SECURITY.md` and `docs/API.md`.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001, ADR-016, ADR-023: unaffected. No frontend change, no new origin, no chat change.
  - Enumeration resistance (`docs/SECURITY.md` "Account enumeration resistance"): `POST /auth/magic-link/request` keeps one status and one body for every outcome. The new branch does the same request-path work as the existing one: one token insert, one commit, and one background mail.
  - No schema change, so no migration.
- **Explicit Non-Goals**:
  - **The verification-link path.** The victim clicks "Confirm your email" in the attacker's sign-up mail, despite its "if you did not create an account, ignore this message" line. That confirms P. The owner chose to accept this and document it as a known limitation (2026-11-06) rather than make `/auth/verify-email` require the password.
  - **SPA copy.** The setup link reuses the existing `#reset_token=` page, so its "reset password" wording stays.
  - **The other review findings.** #10 (2FA reactivation before the second factor), #12 (magic-link login CSRF), #18 (timing enumeration) and #19 (per-recipient mail cap) are separate tasks.
  - **The "you already have an account" mail and `resend-verification`.** Both are unchanged.

## 3. Impacted Layer Matrix & Quality Gates
- [ ] **Frontend**: none
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [ ] **Database**: none (no model change)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` (and `check_csp_hashes.py`, unaffected)

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: none.
- **API Cost / Rate Limits**: same number of mails. The magic-link routes stay in the auth rate-limit bucket.
- **Security / Authentication**:
  - A token minted under the old behaviour can still be redeemed for up to 10 minutes after deploy. `verify_magic_link` refuses unverified accounts itself, so the guard does not depend on the request side.
  - A reset now confirms the address for a flow that started as a sign-in request. That is the existing, reviewed reset behaviour, including `revoke_user_tokens`.
- **UX**:
  - A genuine registrant who asks for a sign-in link gets one extra step: choose a password, then sign in. They never lose a password silently, because the scrub alternative was rejected.
  - Reusing the sign-up password is allowed, so typing the same one again is not refused as "recently used".

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Send a set-password link (the reset token and flow) for unverified accounts | Scrub the password to a random hash and still sign in | Scrubbing silently breaks a genuine registrant's password and leaves change-password, delete-account and 2FA behind a reset they don't know they need. Reusing the reset flow keeps all three working and needs no new token type. |
| Same | Refuse and resend the verification mail | Does not close the hole: if the victim clicks that confirm link, P becomes valid. |
| Accept the verification-link path as a known limitation | Require the password on `/auth/verify-email` | Owner's call, 2026-11-06. The victim has to confirm a sign-up they did not make, against the mail's explicit warning. Requiring the password changes an API contract and the SPA's verify page. |
| Exclude the current hash from the reuse check only while unverified | Keep the check for every account | That hash was never vouched for. Refusing it would only stop the genuine registrant from typing the password they chose at sign-up. Verified accounts keep the full check. |
| Do not repair accounts confirmed by a magic link before the fix; record them as a known limitation | A one-off remediation script | Owner's call, 2026-11-06, after the security review raised it (Medium). The script would change production data and needs its own spec; `docs/SECURITY.md` "Known limitations" records the risk and the remedy. |
| Reverses the recorded "a redeemed link confirms the address" for magic links only | Keep it | It was the root cause. It still holds for reset links, which replace the password. |

## Assumptions
- No account can have `is_totp_enabled` while `email_verified_at IS NULL`. Enabling 2FA needs a signed-in session, and every sign-in path either requires verification or confirms first. So the magic-link 2FA branch never sees an unverified account.
- `get_db` does not commit when a request raises, so the refusal in `verify_magic_link` leaves the consumed token's row unspent. That is harmless, because the token can never succeed.
