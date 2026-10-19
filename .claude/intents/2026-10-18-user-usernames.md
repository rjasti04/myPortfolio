# Intent: Usernames for Account Registration, Profile and Login

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [x] 1. Visitor / Recruiter (Priority: First paint, mobile responsiveness, accessibility, intuitive UX)
  - [x] 2. Portfolio as a Work Sample (Priority: Architectural discipline, vanilla ES modules, clean code)
  - [x] 3. Owner (Priority: Analytics dashboard, Bedrock chat demo, personal utility)
- **Problem Statement**:
  Currently, registered users have no option to choose a username during account registration. The database schema has an unindexed, non-unique `username` column, but accounts identify themselves only via email. Users should be able to create a unique handle at registration, change it later if available, and sign in using either their email address or username.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: Pure vanilla ES modules. No frontend frameworks or external component abstractions.
  - ADR-016: Zero third-party asset requests. All scripts, fonts, and stylesheets must remain local/self-hosted.
  - ADR-023: Client cannot dictate model ID, system prompt, or token ceilings.
  - Strict timing-attack and brute-force defenses: `/auth/login` must cost exactly 2 bcrypt dummy verifications and return the identical 401 response whether an unknown email or an unknown username is supplied.
  - Email enumeration resistance remains intact: `/auth/register` still returns 202 whether or not the email already exists; username availability is treated as a public handle with dedicated rate limiting.
- **Explicit Non-Goals**:
  - Usernames for password reset (`/auth/forgot-password`) or magic links (`/auth/magic-link/request`) — these remain email-only for delivery security.
  - Case-sensitive usernames (all usernames are case-insensitive and stored lowercased).
  - Indefinite username squatting by unverified accounts (unverified accounts hold their handle for 7 days; expired handles may be claimed).

## 3. Impacted Layer Matrix & Quality Gates
Determine impacted layers and execute matching quality gates:

- [x] **Frontend**: `npm run lint` && `npm test` && `npm run build`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest --cov=server --cov-report=term-missing --cov-fail-under=55`
- [x] **Database**: `PYTHONPATH=. alembic check` (from `server/`)
- [x] **Docs / Hashes**: `python3 scripts/check_csp_hashes.py` && `python3 scripts/check_docs.py --fix --show-tokens`

## 4. Risks & Mitigations
- **Brute-Force & Enumeration**:
  - *Risk*: A public username availability endpoint could be abused to harvest user handles or flood database queries.
  - *Mitigation*: Dedicated sliding-window rate limit (20 req/min per IPv4 or IPv6 /64 bucket) on `GET /auth/username-available`. Format is validated client-side first; UI debounces 400ms before querying.
  - *Risk*: Differentiating response times between valid and invalid usernames at login.
  - *Mitigation*: Identical dummy bcrypt verification penalty (`spend_verification_time, 2`) applied for non-existent usernames as for non-existent emails.
- **Data Integrity & Squatting**:
  - *Risk*: Throwaway signups squatting desirable usernames without verifying email.
  - *Mitigation*: Unverified accounts retain usernames for a 7-day grace period; stale unverified claims are reclaimed upon new registration or rename.
- **Backward Compatibility**:
  - *Risk*: Existing users without usernames, or old cached client scripts sending `{ email, password }`.
  - *Mitigation*: Migration normalizes existing usernames and drops invalid/duplicate values to NULL. Login endpoint accepts both `identifier` and legacy `email` fields. Signed-in users without usernames receive an unobtrusive nudge toast to set a username.
