# Intent: Hunter — bring your own Bedrock API key

Status: Approved by owner answers (2026-10-22); implemented in 79d76f9

## 1. Problem & Persona Context
- **Target Persona Priority**:
  - [ ] 1. Visitor / Recruiter
  - [x] 2. Portfolio as a Work Sample (credential handling done to the vault's standard)
  - [x] 3. Owner (Hunter is a staff-only tool he uses daily)
- **Problem Statement**:
  Every Hunter AI call (resume parse, tailoring, mail fallback, posting extraction,
  briefs, LinkedIn text, translation, interview prep) runs on one server-owned model
  (`HUNTER_MODEL_ID`) through the EC2 instance role, billed to the site's AWS account
  and capped by the per-user daily AI budget. A staff user cannot use a stronger or
  cheaper model, cannot run past the shared budget at their own expense, and has no
  choice when the system model is the wrong fit (e.g. a long resume).

## Goal
A Hunter user can save one or more of their own Amazon Bedrock API keys, each with a
label, a region and a model ID, and choose in the Profile tab which one Hunter uses. The
default, and the choice whenever no key is active, is the **System key** (the instance
role and `HUNTER_MODEL_ID`), exactly as today. Example: keys "Claude key" and "GPT-OSS
key" saved; active = System key; the user switches the active key to "Claude key", and
from then on every Hunter AI call for that user runs on their key and model.

## Scope
- In: Bedrock API keys (the single-string bearer key from the Bedrock console), saved
  per user, sealed with KMS envelope encryption; a save-time probe that proves the key,
  region and model work and measures whether the model reads documents; picking the
  active key (or System); test and delete; routing all eight Hunter AI call sites
  through the active key; per-key usage counters; clear failure reasons; the Profile
  tab UI; ADR-030; docs.
- Out: see Non-Goals.

## 2. Constraints & Non-Goals
- **Inviolable Constraints**:
  - ADR-001: vanilla ES modules.
  - ADR-016: no third-party asset origin; the browser talks only to the first-party API.
    The key is sent by the *server* to `bedrock-runtime.<region>.amazonaws.com`, an
    endpoint the API already calls.
  - ADR-023: **narrowed, not dropped** (see Decisions / ADR-030). Prompts and token
    ceilings stay server-owned for every key; the System key's model stays
    `HUNTER_MODEL_ID`. Only a call billed to the user's own key may use a model the user
    named. `/chat` is untouched.
  - ADR-027: one KMS key per purpose, encryption context bound to the row; staff only
    (`require_superuser`).
  - ADR-028: the browser worker never sees a key (`ai_keys` is in `FORBIDDEN`).
  - ADR-014: Alembic only.
- **Explicit Non-Goals**:
  - Non-Bedrock providers (OpenAI API, Anthropic API). Owner chose Bedrock only.
  - IAM access-key pairs, ARNs, provisioned throughput, application inference profiles.
  - Choosing a different key per task; one active key serves every Hunter AI call.
  - Silent fallback to the System key when the user key fails (owner chose: fail with a
    clear reason).
  - Capping user-key calls with the daily AI budget (owner chose: log usage only).
  - Editing a saved key (delete and add again), revealing or exporting a saved key.
  - Portfolio chat (`/chat`) using user keys.

## Decisions
| Decision | Alternative rejected | Why |
| :--- | :--- | :--- |
| Bedrock API key only | IAM key pair; both | Owner choice. A Bedrock API key is scoped to Bedrock, so a leak cannot reach the rest of the AWS account. |
| Bearer auth on a per-call botocore session whose token provider is fed a private `environ` dict | Setting `AWS_BEARER_TOKEN_BEDROCK` in `os.environ` | The env var is process-global: two users' calls would race and the instance role could sign a user call. Spiked offline: `Config(auth_scheme_preference="httpBearerAuth")` sends `Authorization: Bearer` even with instance credentials present, and never touches `os.environ`. |
| Model ID typed by the user, with server suggestions, proven by a save-time probe | A hard-coded model allowlist with capability flags | IDs and capabilities move monthly and could not be verified from here (AWS docs host unreachable); a stale allowlist fails silently. The probe measures the truth for the user's own key and region. |
| Probe = (1) system prompt + `maxTokens = 8000` (Hunter's largest ceiling) must succeed; (2) a tiny PDF document block sets `reads_documents` | Trusting the model to cope | Hunter needs system prompts and up to 8,000-token answers for every task; only the resume parse needs documents, so a model without them is still usable once the resume is parsed. |
| Fail with a clear reason code; never fall back to System | Silent fallback | Owner choice; nothing bills the site account unless the user chose System. |
| User-key calls skip `hunter.ai_usage` reservation and spend; usage is counted on the key row | Same daily cap | Owner choice: their key bills their account. The background-slot rule still applies (it protects the API's own concurrency, not the AWS bill). |
| Fourth KMS purpose `model` with `HUNTER_MODEL_KMS_KEY_ID` | Reuse the portal key | ADR-027: one key per purpose, separate CloudTrail trail and IAM condition. Until set, the feature answers 503 and the System key works as before. |
| Step-up to **add** a key; none to switch, test or delete | Step-up for everything / nothing | The threat is a stolen bearer token adding the attacker's key and routing the user's resumes to the attacker's AWS account. Switching among the user's own keys, testing or deleting cannot exfiltrate anything. |
| Active key stored as `active_since` on `ai_keys` with a partial unique index | A FK column on `profiles` | Same pattern as the active master resume; a composite FK with `ON DELETE SET NULL` would also null `user_id`. No `profiles` change, so the worker grant on `profiles` is untouched. |

## Assumptions
- This is a Claude Code on the web session, which `.claude/rules/orchestration.md`
  treats as non-interactive for gatekeeping; the owner answered the four design
  questions in this session, so implementation proceeds on those answers without a
  separate "Proceed".
- "Codex key" in the request means a key for an OpenAI model; on Bedrock that is the
  open-weight `openai.gpt-oss-*` family (the owner chose Bedrock only).
- The 10-keys-per-user and 10-probes-per-hour limits are sensible defaults for a
  staff-only tool; they are constants, not settings.
- `alembic check` needs PostgreSQL, which this environment lacks; CI runs it.

## 3. Impacted Layer Matrix & Quality Gates
- [x] **Frontend**: `npm run lint` && `npm test`
- [x] **Backend**: `ruff check server tests` && `PYTHONPATH=. pytest -n auto --dist worksteal --cov=server --cov-fail-under=55`
- [x] **Database**: `alembic check` (CI; no local PostgreSQL)
- [x] **Docs / Hashes**: `python3 scripts/check_docs.py` && `python3 scripts/check_csp_hashes.py`

## 4. Risks & Mitigations
- **Performance / Asset Size Impact**: one new lazy section in the Hunter Profile tab;
  must stay within the build size budget. A fresh botocore session per user-key call
  costs ~100 ms CPU, run on the worker thread with the call itself, at Hunter's low call
  rate.
- **API Cost / Rate Limits**: user-key calls bill the user's account; the probe costs a
  few hundred tokens and is limited to 10 per user per hour. System-key cost and
  budget behaviour are unchanged.
- **Security / Authentication**: a stored third-party credential. Sealed under its own
  KMS key and row-bound context, write-only (never returned, logged or exported),
  registered with the log redactor, step-up to add, audit events without the key,
  region from a server list so the key only ever goes to an AWS Bedrock endpoint,
  worker forbidden from the table, `security-reviewer` before verification.
