# Technical Specification: Close account pre-hijacking through the magic link

**Related Intent**: `.claude/intents/2026-11-06-magic-link-prehijack.md`
**Target Audience**: Visitor / Recruiter; Work Sample
**Status:** Approved by the owner 2026-11-06 ("proceed")

---

## Requirements & Acceptance Criteria

"Unverified" means an active account with `email_verified_at IS NULL`.

| ID | Observable outcome | Deterministic check |
| :--- | :--- | :--- |
| **R1** | `POST /auth/magic-link/request` for an unverified account sends **no** magic-link mail. It sends `send_account_setup_email(email, token)`, where `token` is a password-reset token: JWT `type` is `password_reset`, it has a `one_time_tokens` row with purpose `PURPOSE_PASSWORD_RESET`, and the TTL is 15 minutes, the same as forgot-password | New integration test: patch both `send_magic_link_email` and `send_account_setup_email`. The setup sender gets a token; the magic-link sender is never called |
| **R2** | The status and body of `POST /auth/magic-link/request` are identical for an unknown address, a verified account and an unverified account | Extend `test_magic_link_does_not_reveal_whether_an_account_exists` (or add a sibling) so it also covers an unverified account and asserts equal status and JSON |
| **R3 (the regression)** | An attacker registers address A with password P. The inbox owner requests a sign-in link, gets the setup token and redeems it at `POST /auth/reset-password` with a new password Q. Afterwards login with P → **401**, login with Q → **200**, and `GET /auth/me` shows `email_verified_at` set | New integration test `test_a_sign_up_password_never_survives_the_inbox_owner_signing_in` |
| **R4** | `POST /auth/magic-link/verify` with a valid, unspent magic token for an unverified account → **400**, with a detail that tells the visitor to request a new sign-in link to finish setting up. It issues no refresh token, and `email_verified_at` stays `NULL` | New integration test. The token is minted directly with `issue_one_time_token(..., PURPOSE_MAGIC_LINK, ...)` + `create_magic_link_token` (no request can produce one any more). The test asserts no `refresh_tokens` row for the user, and that login with the sign-up password is still 403 |
| **R5** | Magic links for verified accounts behave exactly as before, including the 2FA challenge branch | All existing magic-link tests pass unmodified, apart from the two named in R7 |
| **R6** | For an unverified account, `POST /auth/reset-password` accepts the account's current (sign-up) password as `new_password`. Only the current hash is left out of the reuse check, and only while `email_verified_at IS NULL`; history hashes are still checked. A verified account reusing its current password is still refused | New integration tests: unverified, setup token, reset to the sign-up password → 200 and login works; a verified account resetting to its current password → 400; an unverified account resetting to a password in its history → 400. (Amended in implementation: no reset reuse-refusal test existed, so the two refusals are new.) |
| **R7** | The two tests that asserted the old behaviour are rewritten, not deleted. `test_redeeming_a_magic_link_confirms_the_address` becomes "a sign-in link request for an unverified account sends the setup link, and redeeming it confirms the address". `test_confirming_twice_does_not_move_the_timestamp` confirms through the setup or reset path, then signs in by magic link, and asserts the timestamp is unchanged | `pytest -k "confirms_the_address or confirming_twice"` passes, and the diff shows both still present. The first is renamed `test_a_sign_in_link_request_sends_the_setup_link_and_redeeming_it_confirms_the_address`, because its old name now claims something false |
| **R8** | `send_account_setup_email` links to `https://rjasti.com/#reset_token=<token>` (the existing reset page). Its subject contains "Finish setting up". The plain-text body says a sign-in link was requested for an address that has not been confirmed, asks the recipient to choose a password, gives the 15-minute expiry, and says to ignore the mail if they did not ask. It logs only `_token_fingerprint(token)`, never the raw token, and sends through `_send` | New unit tests in `tests/backend/unit/test_notifications.py`, mirroring the magic-link ones: link format, subject, and the raw token absent from captured logs. Add the sender to the parametrised SMTP-failure case at `:64` |
| **R9** | `verify_magic_link` no longer calls `confirm_address_if_unverified`. `reset_password_with_token` still does. The helper's docstring stops naming the magic link | `grep -n confirm_address_if_unverified server/services/auth_service.py` shows the definition plus exactly one call, in the reset path |
| **R10** | Docs match the code. In `docs/SECURITY.md`, "A redeemed link confirms the address" is rewritten: reset links confirm, and magic links neither confirm nor sign in an unverified account. It carries the pre-hijacking rationale. `docs/SECURITY.md` "Known limitations" gains the verification-link path as an accepted risk, with the stronger fix (password-bound verification) as the remedy. In `docs/API.md`, `:201-202` and the `### POST /auth/magic-link/request` section, and `docs/BACKEND.md` `:448` and `:455`, describe the new branch and the refusal. `docs/BACKEND.md:596` lists the new sender | `python3 scripts/check_docs.py` exits 0. The verifier reads the named sections |
| **R11** | Backend gates are green | `ruff check server tests`; `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [ ] Frontend SPA: none. The setup link lands on the existing `#reset_token=` handler.
  - [x] Backend API: `server/services/auth_service.py`, `server/services/notification_service.py`. No route or schema file changes.
  - [ ] Database Schema: none.
  - [ ] CI/CD & Deploy: none.

**`request_magic_link`** (`auth_service.py:1467`), after the `is_active` check:
```python
if user.email_verified_at is None:
    # A magic link proves the inbox, not the sign-up password; signing in here
    # would vouch for a password someone else may have chosen (pre-hijacking).
    # Route through the reset flow instead: it confirms the address, replaces
    # the password and revokes tokens.
    setup_jti = issue_one_time_token(db, user.id, PURPOSE_PASSWORD_RESET, PASSWORD_RESET_TTL)
    await db.commit()
    setup_token = create_password_reset_token(subject=str(user.id), jti=setup_jti)
    if background_tasks:
        background_tasks.add_task(send_account_setup_email, user.email, setup_token)
    logger.info("magic_link_rerouted_to_account_setup", user_id=str(user.id))
    return generic_response
```
- If the reset TTL is still a literal (`timedelta(minutes=15)` at `:1043`), hoist it into one `PASSWORD_RESET_TTL` constant and use it in both places, so the two paths cannot drift.
- The request path does the same work as the existing branch (one insert, one commit, one background task), so timing parity holds.

**`verify_magic_link`** (`:1500`): after the `not user or not user.is_active` check, refuse an unverified account with `HTTPException(400, detail="Finish setting up your account first: request a new sign-in link and follow it to choose a password.")`. Delete the `confirm_address_if_unverified(..., via="magic_link")` call and its comment.

**`reset_password_with_token`** (`:1054`): build the reuse candidates from `[user.hashed_password]` only when `user.email_verified_at is not None`. Otherwise use the history hashes alone. A one-line comment says why.

**`notification_service.send_account_setup_email(email, token)`**: a new sender modelled on `send_password_reset_email`. Same link, same `_wrap_html`/`_send`, its own copy, `log_event="account_setup_email"`. Import it into `auth_service` next to the other senders, so tests can patch `auth_service.send_account_setup_email`.

---

## 2. API Contract & Schemas
| Route | Auth | Change |
| :--- | :--- | :--- |
| `POST /auth/magic-link/request` | Pre-authentication (anonymous by nature), auth rate bucket 5/min, unchanged | None to the request or response. A side effect only: an unverified account gets the setup mail |
| `POST /auth/magic-link/verify` | Pre-authentication, unchanged | A new **400** for an unverified account. The response model `TokenResponseOr2FA` is unchanged |
| `POST /auth/reset-password` | Pre-authentication (token), unchanged | The reuse check is relaxed for unverified accounts only (R6) |

No Pydantic schema changes, and nothing to add to the guard-tier list (`security-audit`): no route is added and no guard changes.

---

## 3. Database Schema & Migration Plan
None. `one_time_tokens` already supports `PURPOSE_PASSWORD_RESET`, and no column changes.

---

## 4. Frontend Implementation & DOM Contract
None. The SPA's magic-link form shows the generic message, as it does today. The new 400 on verify is shown through the existing error path for magic-link verify failures. The reset page already handles `#reset_token=`.

---

## 5. Security & Rate Limiting Review
- [x] **Rate limits:** unchanged. Both routes stay in the 5/min auth bucket (`docs/API.md:88`).
- [x] **No secrets logged:** the new sender logs only the token fingerprint (R8), and the new log line carries `user_id` only.
- [x] **CSP:** no inline script touched.
- **Enumeration:** one body and status for every outcome (R2). The request-path work is the same on both branches.
- **Old tokens:** a magic token minted for an unverified account before deploy is refused by R4, so the fix does not depend on request-side behaviour.
- **Residual risk, accepted by the owner:** a victim who clicks the attacker's sign-up verification link confirms P (R10 documents it).
- **`security-reviewer` runs on this diff**, because auth changed.

---

## 6. Verification & Test Plan
| R-ID | Proved by |
| :--- | :--- |
| R1 | new integration test in `tests/backend/integration/test_auth.py` |
| R2 | extended `test_magic_link_does_not_reveal_whether_an_account_exists` (or a sibling) |
| R3 | `test_a_sign_up_password_never_survives_the_inbox_owner_signing_in` |
| R4 | new integration test (directly minted magic token) |
| R5 | existing magic-link tests, unmodified |
| R6 | new integration test, plus the existing verified-reuse refusal test |
| R7 | the two rewritten tests |
| R8 | new unit tests in `tests/backend/unit/test_notifications.py` |
| R9 | the `grep` in R9 |
| R10 | `python3 scripts/check_docs.py`, plus the verifier reading the named sections |
| R11 | the gate commands |

```bash
ruff check server tests
PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

---

## Delivery plan
| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | `backend-implementer` | `server/services/auth_service.py`, `server/services/notification_service.py`, `tests/backend/integration/test_auth.py`, `tests/backend/unit/test_notifications.py` | R1–R9 |
| 2 (parallel with 1: disjoint files, interface fixed above) | `docs-implementer` | `docs/SECURITY.md`, `docs/API.md`, `docs/BACKEND.md` | R10 |
| 3 | orchestrator | `testing` gates once, after the last edit; `check_docs.py --fix` repair | R11 |
| 4 | orchestrator → `security-reviewer` | read-only, on the diff; fix Critical/High first | — |
| 5 | orchestrator → `verifier` | read-only; fix loop until `Final status: PASS` | all |

`README.md` is unaffected (no layout, script, migration or tooling change), so `readme-implementer` is not dispatched.
