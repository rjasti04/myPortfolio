# Intent: Hunter parse and tailoring token limits

Status: Approved

## Persona and problem
Owner, as a Hunter user. Tailoring at rewrite level 2 or 3 fails with
`tailoring_failed` ("Tailoring failed. Try again, or lower the rewrite level.").
`TAILOR_MAX_TOKENS = 4000` (`server/services/hunter/tailor.py:26`) cuts off the
model's JSON on a full resume, which is the bug `08c9d36` fixed for the parse. A
null `sources` or `bullets` from the model also fails `ModelTailoring` validation
and raises `TailoringRejected`.

## Goal
L2/L3 tailoring succeeds on a long resume. A Hunter user can set their own parse
and tailoring output-token limits in Profile. The server clamps each value to a
ceiling it owns, and a blank field falls back to the code default.

## Scope
In:
- Raise the `TAILOR_MAX_TOKENS` default to 8000.
- In `tailor.assemble`, turn a null list into `[]` before validation.
- Add two nullable profile columns, `parse_max_tokens` and
  `tailor_max_tokens`, with an Alembic revision.
- Expose both through `ProfileIn`/`ProfileOut` and the Profile tab.
- Clamp both on the server: a floor of 1000, a ceiling of 8192 on the System
  key, and a ceiling of 32000 when the user's own Bedrock key is active.
- Make the daily AI budget estimate use the effective value.
- Write ADR-031 to narrow ADR-030.

Out (non-goals):
- Any change to prompts or models.
- `/chat` and its ceilings (ADR-023 still holds there).
- Limits for other Hunter AI calls: briefs, prep, translation and mail.

## Decisions
- **The user picks a value and the server enforces the ceiling.** The user
  chose this. It goes against ADR-030's "token ceilings stay server-owned", so
  ADR-031 records the narrowing. The hard cap is still a server constant, which
  keeps the part of ADR-023 that matters. Rejected: operator env vars only,
  which are per server rather than per user.
- **The ceiling is higher on an own key.** The user chose this. That spend
  bills to the user's own AWS account (ADR-030). The ADR-030 probe tests only
  8,000 tokens, so a model's own rejection of a larger value fails with its
  key-error reason and is not retried on the System key.
- **Out-of-range input returns 422.** A stored value is clamped again at call
  time, because the active key can change after it was saved.

## Impacted layers
Database (migration), backend (schemas, documents, tailor, applications,
autopilot, budget estimate), frontend (`hunter-profile.js`), docs (ADR.md,
DATABASE.md, API.md).

## Risks
- A larger limit reserves more of the daily budget on the System key. This is
  expected and shown in the field's help text.
- Autopilot's pre-check (`autopilot.py:265`) uses the constant, so it must use
  the effective value too.

## Assumptions
- 8192 is the System model's output ceiling, as cited in `08c9d36`.
- A floor of 1000 tokens. Below that, neither the parse nor tailoring can
  return a usable answer.
