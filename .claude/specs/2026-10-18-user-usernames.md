# Technical Specification: Usernames for Account Registration, Profile and Login

**Related Intent**: [.claude/intents/2026-10-18-user-usernames.md](file:///Users/inbox_inm6dkz/myPortfolio/.claude/intents/2026-10-18-user-usernames.md)
**Target Audience**: Visitor / Recruiter / Work Sample / Owner

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/auth.js`, `frontend/js/auth-ui.js`, `frontend/index.html`, `frontend/styles.css`)
  - [x] Backend API (`server/routes/auth_routes.py`, `server/services/auth_service.py`, `server/schemas/auth.py`, `server/middlewares/rate_limit.py`)
  - [x] Database Schema (`server/models/user.py`, `server/alembic/versions/t3c4d5e6f7a8_add_username_unique_constraint.py`)
  - [x] Documentation & Tests (`docs/SECURITY.md`, `tests/backend/integration/test_auth.py`, `frontend/tests/auth-register.test.js`)

---

## 2. API Contract & Schemas

### 1. `GET /auth/username-available?u={username}`
- **Authentication**: Deliberately Anonymous
- **Rate Limit**: Dedicated bucket `_username_check_hits`: 20 requests/minute per client IP (IPv6 /64)
- **Query Parameter**: `u: str` (length 1–50)
- **Response Model**:
  ```python
  class UsernameAvailabilityResponse(BaseModel):
      available: bool
      reason: Optional[str] = None
  ```
- **Rules**:
  - Regex validation: `^[a-z0-9][a-z0-9._-]{2,29}$`
  - Reserved names: `admin`, `root`, `support`, `rjasti`, `api`, `system`, `help`, `moderator`, `staff`, `superuser`
  - If held by unverified account created > 7 days ago: `available: True` (squatting policy allows takeover).
  - Status code: `200 OK`

### 2. `POST /auth/register`
- **Authentication**: Deliberately Anonymous
- **Rate Limit**: Strict auth bucket (5 req/min)
- **Request Model**:
  ```python
  class UserCreate(BaseModel):
      email: EmailStr
      password: str = Field(..., min_length=8)
      username: str = Field(..., min_length=3, max_length=30)
  ```
- **Validation**:
  - Normalizes username to lowercased and stripped string.
  - Matches pattern `^[a-z0-9][a-z0-9._-]{2,29}$`.
  - Rejects reserved names with `400 Bad Request`.
  - Reclaims username if previous holder is unverified and > 7 days old (clears previous holder's username to `NULL`).
  - If username is active/verified or held by recent unverified user (<= 7 days): returns `409 Conflict` (`{"detail": "Username is already taken"}`).
  - Returns `202 Accepted` (`REGISTER_ACCEPTED`) when registered or if email already exists (existing anti-enumeration behavior).

### 3. `PATCH /auth/username`
- **Authentication**: `get_current_user` (Bearer JWT)
- **Rate Limit**: Strict auth bucket (5 req/min, in `AUTH_RATE_LIMITED_PATHS`)
- **Request Model**:
  ```python
  class UsernameChangeRequest(BaseModel):
      username: str = Field(..., min_length=3, max_length=30)
  ```
- **Response Model**: `UserResponse`
- **Behavior**:
  - Normalizes to lowercase and validates pattern + reserved names.
  - If same as current: no-op 200.
  - Reclaims username if previous holder is unverified and > 7 days old.
  - If taken: `409 Conflict`.
  - Updates `current_user.username`, writes `AuditEvent(event_type="username_changed", details={"old_username": old_username, "new_username": new_username})`.

### 4. `POST /auth/login`
- **Authentication**: Deliberately Anonymous
- **Rate Limit**: Strict auth bucket (5 req/min)
- **Request Model**:
  ```python
  class UserLogin(BaseModel):
      identifier: Optional[str] = Field(None, min_length=1, max_length=255)
      email: Optional[EmailStr] = None
      password: str
  ```
  *(Model validator populates `identifier` from `email` if `identifier` is omitted for backward compatibility).*
- **Authentication Logic**:
  - If `identifier` contains `@`: query `User.email == identifier.strip().lower()`.
  - Else: query `User.username == identifier.strip().lower()`.
  - If user not found: call `spend_verification_time, 2` and return generic 401 `login_failed()`.
  - Lockout, soft-delete, 2FA, password verification, and audit event behavior remain identical.

---

## 3. Database Schema & Migration Plan

### Model Updates (`server/models/user.py`):
```python
username = Column(String(30), unique=True, index=True, nullable=True)
```

### Alembic Migration (`server/alembic/versions/t3c4d5e6f7a8_add_username_unique_constraint.py`):
- **Down Revision**: `s2b3c4d5e6f7`
- **Upgrade**:
  1. Data migration:
     - `UPDATE users SET username = LOWER(TRIM(username)) WHERE username IS NOT NULL;`
     - Clean up rows with invalid format, length, or reserved names: set `username = NULL`.
     - Deduplicate existing usernames by keeping the oldest record (`created_at` or `id`) and setting duplicates to `NULL`.
  2. Create unique index:
     - `op.create_index(op.f('ix_users_username'), 'users', ['username'], unique=True)`
- **Downgrade**:
  - `op.drop_index(op.f('ix_users_username'), table_name='users')`

---

## 4. Frontend Implementation & DOM Contract

### 1. `frontend/index.html`:
- **Sign In Tab**:
  - Change `#login-email` input type to `text`, name `identifier`, autocomplete `username`.
  - Change label to "Email or username".
- **Register Tab**:
  - Add `#register-username` input (`minlength="3"`, `maxlength="30"`, `required`).
  - Add `#register-username-feedback` element for live status (checking, available, taken, invalid).
- **Change/Set Username Tab**:
  - Add `<div class="auth-tab-content" id="auth-tab-username">` with `#username-form`, `#username-input`, and `#username-feedback`.

### 2. `frontend/js/auth.js`:
- `loginUser(identifier, password)`: sends `{ identifier, password }`.
- `registerUser(email, password, username)`: sends `{ email, password, username }`.
- `checkUsernameAvailable(username)`: calls `GET /auth/username-available?u=${encodeURIComponent(username)}`.
- `changeUsername(username)`: calls `PATCH /auth/username` with `{ username }`.

### 3. `frontend/js/auth-ui.js`:
- Register form: debounced (400ms) availability check on `#register-username` input.
- Login form: handles either email or username, handles unverified 403 gracefully.
- Account menu: adds `#nav-username-btn` displaying "Change username" (or "Set username" if `user.username` is NULL).
- Username modal: manages input validation, availability check, submit, toast notification, and nav user label update.
- On login: if `user.username` is NULL, displays a non-blocking toast nudging the user to set a username.

---

## 5. Security & Rate Limiting Review
- [x] Dedicated rate limit of 20 req/min on `GET /auth/username-available`.
- [x] Strict auth rate limit (5 req/min) preserved on login, register, and username change.
- [x] Login endpoint timing attack defenses maintained (identical dummy bcrypt verification cost for unknown username and unknown email).
- [x] Anti-squatting 7-day expiration for unverified accounts.
- [x] Sanitization: all user-provided usernames rendered into the DOM use `textContent` or `escapeHTML()`.
- [x] Verification that inline script hashes in `frontend/index.html` remain unchanged or are recomputed via `scripts/check_csp_hashes.py`.

---

## 6. Verification & Test Plan
Quality gates executed in sequence:
```bash
# 1. Backend tests & coverage
PYTHONPATH=. pytest tests/backend/integration/test_auth.py --cov=server --cov-report=term-missing --cov-fail-under=55
ruff check server tests

# 2. Database migrations check
PYTHONPATH=. alembic check

# 3. Frontend lint and tests
npm run lint
npm test

# 4. CSP hashes & doc counts
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py --fix --show-tokens
```
