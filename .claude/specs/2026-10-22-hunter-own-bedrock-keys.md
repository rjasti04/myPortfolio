# Technical Specification: Hunter — bring your own Bedrock API key

**Related Intent**: `.claude/intents/2026-10-22-hunter-own-bedrock-keys.md`
**Target Audience**: Owner / Work Sample
**Status**: Implemented (79d76f9; verifier PASS 2026-10-22)

---

## Requirements & Acceptance Criteria

| ID | Requirement (one observable outcome) | Deterministic check |
| :--- | :--- | :--- |
| R1 | Table `hunter.ai_keys` exists with the columns, partial unique index `uq_hunter_ai_keys_one_active` (one active key per user) and `uq_hunter_ai_keys_user_label`, created by one new Alembic revision with a working downgrade | `tests/backend/unit/test_hunter_schema.py` lists `ai_keys` and asserts both indexes; a second active row for one user raises `IntegrityError`; CI `alembic check` |
| R2 | The browser worker cannot read `ai_keys` | `"ai_keys"` in `worker_grants.FORBIDDEN`; `tests/backend/unit/test_hunter_worker_grants.py` and `test_hunter_worker_isolation.py` pass |
| R3 | `GET /api/hunter/ai-keys` returns the caller's keys (never another user's), `active_key_id` (`null` = System key), `system_model_id`, `regions`, `model_suggestions`, `max_keys`, `configured`; no response field carries the key | API test: two users each see only their own; the raw key string never appears in any response body of R3-R9 |
| R4 | `POST /api/hunter/ai-keys` needs a fresh step-up | Without step-up → 403 `step_up_required`; with one → 201 |
| R5 | A created key is stored sealed under purpose `model`, opens back to the exact key under its row's context, and `key_hint` is its last 4 characters | Test: `ciphertext` does not contain the key bytes; `vault_crypto` open with the rebuilt context returns the key; opening it with another row's context raises `SealError` |
| R6 | Create runs the probe first; a refused probe stores nothing and answers 422 with `ai_key_refused`, `ai_key_throttled` or `ai_key_model_unavailable` | Test per code with a stubbed Bedrock error; row count unchanged |
| R7 | The probe sends `Authorization: Bearer <key>` to `https://bedrock-runtime.<region>.amazonaws.com/model/<model_id>/converse`, never a SigV4 signature (even with instance credentials in the environment), and never sets `AWS_BEARER_TOKEN_BEDROCK` in `os.environ` | Unit test capturing the prepared request via botocore's `before-send` event, run with fake `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` set; `os.environ` unchanged after |
| R8 | Probe call 1 (system prompt, `maxTokens` = `bedrock_service.HUNTER_LONGEST_ANSWER_TOKENS` = 8000) must succeed; probe call 2 (a tiny PDF document block, `maxTokens` 16) sets `reads_documents` true on success, false on `ValidationException` | Unit tests for both outcomes; a test asserts every Hunter `*_MAX_TOKENS` constant (parse, tailor, mail, extract, brief, LinkedIn, translate, prep) ≤ `HUNTER_LONGEST_ANSWER_TOKENS` |
| R9 | Input validation: `label` 1-60 chars after strip and unique per user (409 `ai_key_label_taken`); `region` in the server list; `model_id` matches `^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$`; `api_key` 20-4096 printable non-whitespace ASCII; an 11th key → 409 `ai_key_limit` | Parametrized API tests → 422 / 409 |
| R10 | More than 10 probes (create + test) by one user in a rolling hour → 429 `ai_key_rate_limited`, counted from `hunter.ai_key.probed` audit rows | API test |
| R11 | `PUT /api/hunter/ai-keys/active` with `{"key_id": <id>}` activates it (any previously active key is cleared in the same transaction); `{"key_id": null}` makes the System key active; another user's id → 404 | API tests |
| R12 | `DELETE /api/hunter/ai-keys/{id}` → 204; deleting the active key leaves the System key active; another user's id → 404. `POST /api/hunter/ai-keys/{id}/test` re-probes the stored key, updates `reads_documents`, `last_checked_at`, `last_error`, and answers 200 with the key (a failed probe is a 200 whose `last_error` is set) | API tests |
| R13 | With a user key active, every Hunter AI call site passes that key's `BedrockTarget` to `converse_json`, which uses the user-key client and `target.model_id`; with none active, the call uses the system client and `HUNTER_MODEL_ID` exactly as before | Test: active key + stubbed `converse_json` capturing `target` for the resume parse, L2 tailoring and mail classification; a test asserting all eight call sites' closures forward `target` (parametrized over the modules); existing Hunter AI tests pass unchanged |
| R14 | A user-key call makes no reservation or spend in `hunter.ai_usage` (it succeeds even when the daily budget is exhausted) and adds `calls`, `input_tokens`, `output_tokens`, `last_used_at` to the key row and clears `last_error` | Test with `ai_daily_budget_usd = 0` and an active key: parse succeeds; ledger row absent or unchanged; key counters equal the stubbed usage |
| R15 | A user-key failure fails with a reason code and never retries on the System key: refused → `ai_key_refused`, throttled → `ai_key_throttled`, model gone/invalid → `ai_key_model_unavailable`, unopenable seal or unconfigured sealer → `ai_key_unreadable`, resume parse on a key with `reads_documents = false` → `ai_key_no_documents` without calling Bedrock. The key row's `last_error` records it; a tailoring job blocked this way gets the code as its block reason | Tests: system client/`converse_json(target=None)` never called; `_block` reason equals the code; HTTP status 429 for `ai_key_throttled`, 502 otherwise |
| R16 | The key value is registered with the log redactor on create and on every open, and no log record or audit `details` contains it; audit events `hunter.ai_key.created`, `.activated`, `.deleted`, `.probed` carry key id, label, model_id, region and result only | `caplog` test over create + a parse; audit rows asserted |
| R17 | Without `HUNTER_MODEL_KMS_KEY_ID` (no sealer for `model`), `GET` answers `configured: false`, `POST` answers 503 `ai_keys_not_configured`, and everything else in Hunter is unchanged | Test with a sealer lacking the purpose |
| R18 | The Hunter Profile tab shows an "AI model" section: a radio group of "System key" + saved keys (label, model, region, `…hint`, documents badge, last error, usage); switching the radio calls R11; add form (label, region select, model ID with suggestions, password-type key input with `autocomplete="off"`, "Make it active"); a `step_up_required` answer opens the existing step-up dialog and retries once; the key input is cleared after every submit; Test and Delete (with confirm) buttons; `configured: false` disables the form with an explanation; every new code has a label in `hunter-labels.js` | `frontend/tests/hunter-ai-keys.test.js` (jsdom) covers render, switch, add (incl. step-up retry and field clearing), test, delete, unconfigured; `npm run lint`; `npm test` incl. the build size budget |
| R19 | ADR-030 is recorded, the AGENTS.md ADR-023 non-goal row names the exception, `.env.example` lists `HUNTER_MODEL_KMS_KEY_ID`, and `docs/` (API, DATABASE, CONFIGURATION, SECURITY, OPERATIONS, BACKEND, JAVASCRIPT, TESTING) and README describe the feature | Reading; `python3 scripts/check_docs.py` passes |
| R20 | All gates pass | `ruff check server tests`; `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55`; `npm run lint`; `npm test`; `python3 scripts/check_docs.py`; `python3 scripts/check_csp_hashes.py`; CI `alembic check` |

---

## 1. Architectural Impact & Component Overview
- **Impacted Layers**:
  - [x] Frontend SPA (`frontend/js/hunter/`, `frontend/styles.css` Hunter region only)
  - [x] Backend API (`server/routes/`, `server/services/`, `server/schemas/`, `server/config/`)
  - [x] Database Schema (`server/models/hunter/`, `server/alembic/versions/`)
  - [ ] CI/CD & Deploy (none; the KMS key is a manual operator step documented in OPERATIONS.md)

Flow of a Hunter AI call after the change:

```
feature (parse, tailor, ...) ─► budget.run_metered(db, profile, estimate, call, needs_documents=?)
                                   │ ai_keys.active_target(db, user_id)
                                   ├─ None ──► existing path: reserve ► slot ► call(None) ► settle
                                   └─ target ► (no_documents check) ► slot ► call(target)
                                                ► record_use / record_error ► AIKeyFailed(code)
call(target) ─► bedrock_service.converse_json(..., target=target)
                  target None ► system client, HUNTER_MODEL_ID
                  target      ► per-call bearer client(region), target.model_id, ClientError ► BedrockKeyError(code)
```

## 2. API Contract & Schemas

All routes on a new `server/routes/hunter_ai_routes.py` router with
`dependencies=[Depends(require_superuser)]`, mounted in `server/main.py` the way
`hunter_prep_routes` is (under `/api` and at the root). Guard tier: **staff
(superuser)**; `POST /ai-keys` additionally **step-up** (`require_step_up("ai_key")`).
Every response sets `Cache-Control: no-store`. Every query is scoped to the caller's
`user_id`; another user's id is a 404.

| Method & path | Body | 2xx | Errors |
| :--- | :--- | :--- | :--- |
| `GET /api/hunter/ai-keys` | — | 200 `AIKeysOut` | — |
| `POST /api/hunter/ai-keys` | `AIKeyIn` | 201 `AIKeyOut` | 403 `step_up_required`; 409 `ai_key_limit`, `ai_key_label_taken`; 422 validation, `ai_key_refused`, `ai_key_throttled`, `ai_key_model_unavailable`; 429 `ai_key_rate_limited`; 503 `ai_keys_not_configured` |
| `PUT /api/hunter/ai-keys/active` | `AIKeyActiveIn` | 200 `AIKeysOut` | 404 |
| `POST /api/hunter/ai-keys/{key_id}/test` | — | 200 `AIKeyOut` | 404; 429 `ai_key_rate_limited`, `ai_busy`; 503 `ai_keys_not_configured` |
| `DELETE /api/hunter/ai-keys/{key_id}` | — | 204 | 404 |

`server/schemas/hunter_ai.py`:

```python
class AIKeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=60)        # stripped; blank after strip → 422
    region: str                                             # must be in ai_keys.REGIONS
    model_id: str = Field(min_length=3, max_length=128)     # MODEL_ID_PATTERN
    api_key: SecretStr = Field(min_length=20, max_length=4096)  # printable ASCII, no whitespace
    activate: bool = False

class AIKeyActiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key_id: Optional[UUID] = None                           # None → System key

class AIKeyOut(BaseModel):
    id: UUID
    label: str
    region: str
    model_id: str
    key_hint: str                 # last 4 characters
    reads_documents: bool
    active: bool
    created_at: datetime
    last_used_at: Optional[datetime]
    last_checked_at: Optional[datetime]
    last_error: Optional[str]     # one of the ai_key_* codes
    calls: int
    input_tokens: int
    output_tokens: int

class AIKeysOut(BaseModel):
    configured: bool
    active_key_id: Optional[UUID]  # None → System key
    system_model_id: str           # settings.HUNTER_MODEL_ID
    max_keys: int
    regions: list[str]
    model_suggestions: list[str]
    keys: list[AIKeyOut]           # oldest first
```

Constants in `server/services/hunter/ai_keys.py`: `MAX_KEYS = 10`,
`PROBES_PER_HOUR = 10`, `MODEL_ID_PATTERN` (R9), `REGIONS = ("us-east-1",
"us-east-2", "us-west-2", "ca-central-1", "eu-central-1", "eu-west-1", "eu-west-2",
"eu-west-3", "eu-north-1", "ap-south-1", "ap-northeast-1", "ap-northeast-2",
"ap-southeast-1", "ap-southeast-2", "sa-east-1")`, `MODEL_SUGGESTIONS = (
"us.anthropic.claude-sonnet-4-5-20250929-v1:0", "us.anthropic.claude-opus-4-5-20251101-v1:0",
"us.anthropic.claude-haiku-4-5-20251001-v1:0", "us.amazon.nova-pro-v1:0",
"openai.gpt-oss-120b-1:0")` — suggestions only (a `<datalist>`); the probe, not this
list, decides what is accepted.

New reason codes (constants in `server/services/hunter/common.py`): `ai_key_refused`,
`ai_key_throttled`, `ai_key_model_unavailable`, `ai_key_unreadable`,
`ai_key_no_documents`, `ai_key_limit`, `ai_key_label_taken`, `ai_key_rate_limited`,
`ai_keys_not_configured`. All ≤ 48 characters (block-reason column).

### 2.1 Bedrock layer — `server/services/bedrock_service.py`

```python
HUNTER_LONGEST_ANSWER_TOKENS = 8000   # every Hunter *_MAX_TOKENS ≤ this (R8)

@dataclass(frozen=True)
class BedrockTarget:
    """A user's own Bedrock API key (ADR-030). Plaintext lives only for the call."""
    key_id: uuid.UUID
    api_key: str = field(repr=False)
    region: str
    model_id: str
    reads_documents: bool

class BedrockKeyError(Exception):
    def __init__(self, code: str): ...   # .code is an ai_key_* code

def user_key_client(target: BedrockTarget):  # blocking; call on the worker thread
    """A fresh botocore session whose token provider reads a private environ dict
    {"AWS_BEARER_TOKEN_BEDROCK": api_key} (botocore.tokens.ScopedEnvTokenProvider),
    with NO credential provider, creating "bedrock-runtime" in target.region with
    bedrock_config merged with Config(auth_scheme_preference="httpBearerAuth").
    A missing token must fail, never fall back to SigV4/instance credentials."""

async def converse_json(self, messages, *, max_tokens, documents=None, system=None,
                        target: Optional[BedrockTarget] = None) -> ConverseJSONResult
    # target None: unchanged. Otherwise client = user_key_client(target) built inside the
    # to_thread function, modelId = target.model_id, result.model_id = target.model_id,
    # botocore ClientError mapped by error code:
    #   AccessDeniedException, UnrecognizedClientException, ExpiredTokenException,
    #   InvalidSignatureException, or HTTP 401/403            -> BedrockKeyError("ai_key_refused")
    #   ThrottlingException, ServiceQuotaExceededException,
    #   ServiceUnavailableException, TooManyRequestsException -> BedrockKeyError("ai_key_throttled")
    #   ResourceNotFoundException, ValidationException,
    #   ModelNotReadyException                                -> BedrockKeyError("ai_key_model_unavailable")
    # Anything else (timeouts, connection errors, non-JSON ValueError) propagates as today.

async def probe_key(self, target: BedrockTarget) -> bool   # returns reads_documents
    # Call 1: system=[{"text": PROBE_SYSTEM}], one user text, maxTokens=HUNTER_LONGEST_ANSWER_TOKENS,
    #         errors mapped as above (any ValidationException -> ai_key_model_unavailable).
    # Call 2: a module-level minimal valid one-page PDF (bytes constant, < 2 KB) as a
    #         DocumentBlock {"format": "pdf", "name": "probe"} + text, maxTokens=16.
    #         Success -> True; ValidationException -> False; other errors mapped as above.
```

### 2.2 Budget — `server/services/hunter/budget.py`

```python
REFUSED = (BudgetExhausted, SlotUnavailable, ai_keys.AIKeyFailed)

async def run_metered(db, profile, estimate, call, *, needs_documents: bool = False):
    # target = await ai_keys.active_target(db, profile.user_id)   (may raise AIKeyFailed)
    # target None  -> existing behaviour, but `await call(None)`.
    # target set   -> if needs_documents and not target.reads_documents: AIKeyFailed("ai_key_no_documents")
    #                 slot = await try_acquire_background_slot(min_free=2) (None -> SlotUnavailable)
    #                 result = await call(target); BedrockKeyError -> ai_keys.record_error + AIKeyFailed(code)
    #                 success -> ai_keys.record_use(db, target.key_id, result.input_tokens, result.output_tokens)
    #                 no reserve/settle on hunter.ai_usage
def as_http(exc):  # AIKeyFailed -> coded(429 if code == "ai_key_throttled" else 502, code)
```

`call` becomes `Callable[[Optional[BedrockTarget]], Awaitable[ConverseJSONResult]]` at all
eight call sites (`documents.ensure_parsed` with `needs_documents=True`,
`applications._model_tailoring`, `mail_classify`, `postings`, `briefs`, `linkedin_text`,
`translate`, `prep`): each closure takes `target` and forwards `target=target`. Every
`except (budget.BudgetExhausted, budget.SlotUnavailable)` becomes `except
budget.REFUSED`, and any place that turns a refusal into a reason (e.g.
`applications.tailor_application` line ~381) maps `AIKeyFailed` to `exc.code`. Grep
`SlotUnavailable` across `server/` and handle every hit.

### 2.3 Service — `server/services/hunter/ai_keys.py`

`class AIKeyFailed(Exception)` (`.code`); `PURPOSE = "model"`; context =
`build_context(purpose="model", user_id, owner_id=row.id, secret_id=row.id,
version=row.version, tenant=row.region)`.

- `list_keys(db, user) -> AIKeysOut`
- `create(db, user, data, request) -> AIKeyOut`: `register_secret(key)` first; then
  validation (R9) → count (409) → label taken (409) → sealer for `model` (503) → probe
  rate (429) → `probe_key` (422 with code; audit `probed` with result) → seal and insert
  → audit `created` → if `activate`: `_activate`.
- `activate(db, user, key_id | None, request) -> AIKeysOut`: clear `active_since` on the
  user's active row, flush, set it on the target row, commit (as
  `documents._activate`); audit `activated` with `key_id` or `"system"`.
- `delete(db, user, key_id, request)`; audit `deleted`.
- `test(db, user, key_id, request) -> AIKeyOut`: rate limit → open → probe → update
  `reads_documents` / `last_checked_at` / `last_error` (None on success) → audit `probed`.
- `active_target(db, user_id) -> Optional[BedrockTarget]`: the active row, opened and
  registered with the redactor; `SealError` / `SealerUnavailable` →
  `AIKeyFailed("ai_key_unreadable")` (and `record_error`).
- `record_use(db, key_id, input_tokens, output_tokens)` and `record_error(db, key_id,
  code)`: conditional `UPDATE`s scoped by id, then commit.
- Must not import `budget` (budget imports this module).

### 2.4 Configuration
- `server/config/settings.py`: `HUNTER_MODEL_KMS_KEY_ID = _env_text("HUNTER_MODEL_KMS_KEY_ID")`.
- `server/services/hunter/vault_crypto.py`: `PURPOSES` gains `"model"`; `get_sealer()`'s
  key map gains `"model": settings.HUNTER_MODEL_KMS_KEY_ID`.

## 3. Database Schema & Migration Plan
- **Model**: `HunterAIKey(SealedMixin, TimestampMixin, Base)` in
  `server/models/hunter/ai_key.py`, exported from `server/models/hunter/__init__.py`,
  `__tablename__ = "ai_keys"`, schema `hunter`:

| Column | Type | Null | Default |
| :--- | :--- | :--- | :--- |
| `id` | `uuid_pk()` | no | |
| `user_id` | `user_fk()` | no | |
| `label` | `String(60)` | no | |
| `region` | `String(32)` | no | |
| `model_id` | `String(128)` | no | |
| `key_hint` | `String(8)` | no | |
| `reads_documents` | `Boolean` | no | `false` |
| `version` | `Integer` | no | `1` |
| `active_since` | `DateTime(tz)` | yes | |
| `last_used_at`, `last_checked_at` | `DateTime(tz)` | yes | |
| `last_error` | `String(48)` | yes | |
| `calls` | `Integer` | no | `0` |
| `input_tokens`, `output_tokens` | `BigInteger` | no | `0` |
| sealed columns | `SealedMixin` | no | |

  Constraints: `UniqueConstraint("user_id", "label", name="uq_hunter_ai_keys_user_label")`;
  partial unique `Index("uq_hunter_ai_keys_one_active", "user_id", unique=True,
  postgresql_where=active_since IS NOT NULL, sqlite_where=same)`; `CheckConstraint("version
  >= 1")`, `CheckConstraint("calls >= 0")`.
- **Migration**: one revision `x7a8b9c0d1e2_hunter_ai_keys.py`, `down_revision =
  "w6f7a8b9c0d1"`, creating the table and indexes in `hunter`; downgrade drops them.
  Additive only, so the previous code keeps working (rollback policy).
- **Worker**: `"ai_keys"` added to `server/db/worker_grants.py` `FORBIDDEN`. `profiles`
  is not changed, so `PROFILE_SELECT_COLUMNS` is untouched.
- **Retention**: rows live until the user deletes them or the user row is deleted
  (`user_fk` cascade). Not part of any Hunter export.

## 4. Frontend Implementation & DOM Contract
- **New module** `frontend/js/hunter/hunter-ai-keys.js`, exporting
  `createAIKeys(container, ctx)`; mounted by `hunter-profile.js` as its own `<section>`
  after the profile form (never nested inside it, and outside the profile's dirty
  tracking and payload). Heading "AI model".
- **API** in `hunter-api.js`: `listAIKeys()`, `createAIKey(body)`,
  `setActiveAIKey(keyId|null)`, `testAIKey(id)`, `deleteAIKey(id)`.
- **List**: `role="radiogroup"` with `aria-labelledby` on the heading; first radio "System
  key" with `system_model_id` and the note "Counts against your daily AI budget"; one radio
  per key showing label, `model_id`, `region`, `…key_hint`, a badge "Reads resumes" or
  "Can't read resume files", the `last_error` label in a warn badge, and usage
  "N calls · X in / Y out tokens"; Test and Delete buttons (Delete confirms). Changing the
  radio calls `setActiveAIKey`; on failure the previous radio is restored and the error
  shown in a `role="status"` slot.
- **Add form**: Name, Region (`<select>` of `regions`), Model ID (`<input list>` with a
  `<datalist>` of `model_suggestions`), Bedrock API key (`type="password"`,
  `autocomplete="off"`, `spellcheck="false"`), "Make it active" checkbox, submit. Hint
  text: the key is sent to AWS Bedrock in the chosen region, stored encrypted, never
  shown again, and the site operator can technically decrypt it. On
  `step_up_required` open the existing step-up flow (`hunter-stepup.js`) and retry once.
  Clear the key field after every submit, success or failure. Hide the form when
  `keys.length >= max_keys`.
- **Unconfigured**: `configured === false` → the list still shows the System key; the
  form is replaced by "Personal keys are not set up on this server yet."
- **Labels**: every code in §2 added to `hunter-labels.js`, e.g. `ai_key_refused: "AWS
  refused your AI key: check it in Profile or switch to the System key"`,
  `ai_key_no_documents: "Your active AI model can't read resume files: switch keys to
  parse a new resume"`.
- **DOM safety**: text via `textContent` only; no `innerHTML` with server strings.
- **Styling**: existing Hunter classes and tokens; any addition goes in the Hunter
  region of `frontend/styles.css`, tokens only (`docs/DESIGN.md`).
- **Tests**: `frontend/tests/hunter-ai-keys.test.js` (jsdom) per R18.

## 5. Security & Rate Limiting Review
- [x] Staff-only router; step-up for adding a key; per-user scoping, 404 for others' ids.
- [x] Probe rate limit (10/hour/user) from audit rows, checked and recorded under a
  per-user lock; each probe takes a background Bedrock slot (none → 429 `ai_busy`);
  key count limit 10. (Security review, Medium.)
- [x] User-key clients pin `endpoint_url` and ignore configured endpoint overrides;
  `botocore`/`urllib3` loggers held at INFO+ so DEBUG never logs the bearer header;
  only a well-formed key is registered with the redactor. (Security review.)
- [x] The key is write-only: never returned, logged, exported or put in audit details;
  `SecretStr` in the schema; `register_secret` on create and open; `repr=False` on
  `BedrockTarget.api_key`.
- [x] Sealed with KMS under a dedicated purpose key; context binds user, row, version
  and region.
- [x] Egress: region from a server list, so the key is only ever sent to
  `bedrock-runtime.<region>.amazonaws.com`; bearer auth on a private session, so the
  instance role never signs a user-key call and `os.environ` is never written.
- [x] Worker: `ai_keys` forbidden (ADR-028).
- [x] No inline-script change; no CSP change (the browser still talks only to the API).
- `security-reviewer` runs before `verify`.

## 6. Verification & Test Plan

| R-ID | Proven by |
| :--- | :--- |
| R1 | `tests/backend/unit/test_hunter_schema.py` (table + indexes); `tests/backend/integration/test_hunter_ai_keys.py::test_the_database_allows_one_active_key_per_user`; CI `alembic check` |
| R2 | `tests/backend/unit/test_hunter_worker_grants.py` and `test_hunter_worker_isolation.py` with `ai_keys` in `FORBIDDEN` |
| R3, R4, R9, R10, R11, R12, R17 | `tests/backend/integration/test_hunter_ai_keys.py` |
| R5, R16 | `tests/backend/integration/test_hunter_ai_keys.py` (seal/open, caplog, audit rows) |
| R6, R7, R8 | `tests/backend/unit/test_bedrock_user_keys.py` (offline botocore `before-send` stub) and `test_hunter_ai_keys.py` (probe failures) |
| R13, R14, R15 | `tests/backend/integration/test_hunter_ai_key_routing.py` |
| R18 | `frontend/tests/hunter-ai-keys.test.js`; `npm run lint`; `npm test` |
| R19 | `python3 scripts/check_docs.py`; reading |
| R20 | the gate commands in the R20 row |

```bash
ruff check server tests
PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55
npm run lint
npm test
python3 scripts/check_csp_hashes.py
python3 scripts/check_docs.py
```

## Delivery plan

| Step | Owner | Files | Closes |
| :--- | :--- | :--- | :--- |
| 1 | orchestrator | this spec, the intent | — |
| 2 | `backend-implementer` | `server/models/hunter/ai_key.py`, `server/models/hunter/__init__.py`, `server/alembic/versions/x7a8b9c0d1e2_hunter_ai_keys.py`, `server/db/worker_grants.py`, `server/config/settings.py`, `server/services/hunter/vault_crypto.py`, `server/services/bedrock_service.py`, `server/services/hunter/{ai_keys,budget,common,documents,applications,mail_classify,postings,briefs,linkedin_text,translate,prep}.py`, `server/schemas/hunter_ai.py`, `server/routes/hunter_ai_routes.py`, `server/main.py`, `tests/backend/**` (new files above; `test_hunter_schema.py`, the worker-grant test, and any existing test whose stub `call()` signature changes) | R1-R17 |
| 3 (parallel with 2) | `frontend-implementer` | `frontend/js/hunter/hunter-ai-keys.js`, `frontend/js/hunter/hunter-profile.js`, `frontend/js/hunter/hunter-api.js`, `frontend/js/hunter/hunter-labels.js`, `frontend/styles.css` (Hunter region only), `frontend/tests/hunter-ai-keys.test.js` | R18 |
| 4 (parallel with 2-3) | orchestrator | `docs/ADR.md` (ADR-030 + index row; ADR-023 status note), `AGENTS.md` (non-goal row), `.env.example` | R19 (part) |
| 5 (after 2-3) | `docs-implementer` | `docs/API.md`, `docs/DATABASE.md`, `docs/CONFIGURATION.md`, `docs/SECURITY.md`, `docs/OPERATIONS.md`, `docs/BACKEND.md`, `docs/JAVASCRIPT.md`, `docs/TESTING.md` | R19 (part) |
| 5b (parallel with 5) | `readme-implementer` | `README.md` | R19 (part) |
| 6 | orchestrator | gates, `check_docs.py --fix` | R20 |
| 7 | `security-reviewer`, then `verifier` | read-only | all |

Steps 2 and 3 share no file; their interface is §2. Step 4 shares no file with 2, 3 or 5
(`docs-implementer` is told not to edit `docs/ADR.md`).
