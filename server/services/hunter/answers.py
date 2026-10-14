"""The answer bank (R11): one answer per question and scope, in a mode.

- `saved`: Hunter fills the answer in.
- `ask`: the user answers it on each application.
- `decline`: Hunter picks the form's decline option. Every special-category
  question (EEO, veteran, disability, ...) starts here and stays here until
  the user changes it.

Scope is `global` or `company:<key>` for an answer that only applies to one
employer. A special-category answer is sealed under the answers KMS key and
never stored in the clear; the table's CHECK constraint refuses a row that
tries. Special values are only ever returned to their owner, and never reach
Bedrock or the logs.
"""

import hashlib
import json
import re
import unicodedata
import uuid
from typing import Any, Iterable, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterAnswer
from server.models.user import User
from server.schemas.hunter import AnswerIn, AnswerOut, AnswersOut, PlannedAnswer
from server.services.hunter import catalog
from server.services.hunter.common import not_found, unavailable, unprocessable
from server.services.hunter.vault_crypto import SealedBlob, SealerUnavailable, build_context, sealer_for

PURPOSE = "answers"
CUSTOM_PREFIX = "custom:"

# Free-text spellings of a yes/no/decline that a form's own options name
# differently. Only used to land a value on one of the form's own options.
_SYNONYMS = {
    "yes": ("yes", "y", "true", "1", "i am", "i do", "i will"),
    "no": ("no", "n", "false", "0", "i am not", "i do not", "i will not"),
    "decline": (
        "decline", "decline to answer", "decline to self identify", "decline to self-identify",
        "i don't wish to answer", "i do not wish to answer", "prefer not to say",
        "prefer not to answer", "i choose not to disclose", "not specified",
    ),
}


def match_hash(text: str) -> str:
    """sha256 of the question text, case- and punctuation-folded, so the same
    question worded with different spacing or a trailing asterisk matches."""
    folded = unicodedata.normalize("NFKC", text).casefold()
    folded = re.sub(r"[^\w]+", " ", folded).strip()
    return hashlib.sha256(folded.encode("utf-8")).hexdigest()


def canonical_option(value: Any, options: Optional[list[str]]) -> Any:
    """A free-text or boolean answer mapped onto one of `options`, else as given."""
    if not options or value is None:
        return value
    if isinstance(value, bool):
        value = "yes" if value else "no"
    if not isinstance(value, str):
        return value
    wanted = value.strip().casefold()
    for option in options:
        if option.casefold() == wanted:
            return option
    for family, spellings in _SYNONYMS.items():
        if wanted in spellings:
            for option in options:
                folded = option.casefold()
                if folded in spellings or folded.startswith(family):
                    return option
    return value


def decline_option(options: Optional[list[str]]) -> Optional[str]:
    """The form option that declines, if the question offers one."""
    for option in options or []:
        if option.casefold() in _SYNONYMS["decline"] or "decline" in option.casefold() or "not wish" in option.casefold():
            return option
    return None


def _context(answer: HunterAnswer) -> dict[str, str]:
    return build_context(
        purpose=PURPOSE, user_id=answer.user_id, owner_id=answer.id, secret_id=answer.id,
        version=1, tenant=answer.scope,
    )


def _sealer():
    try:
        return sealer_for(PURPOSE)
    except SealerUnavailable:
        raise unavailable("answers_vault_not_configured") from None


async def read_value(answer: HunterAnswer) -> Any:
    """The answer's value; a special one is opened with the answers key."""
    if answer.sensitivity == "special":
        plaintext = await _sealer().open(SealedBlob.from_row(answer), _context(answer))
        return json.loads(plaintext)["value"]
    return (answer.value_json or {}).get("value")


async def _to_out(answer: HunterAnswer) -> AnswerOut:
    return AnswerOut(
        question_key=answer.question_key,
        scope=answer.scope,
        answer_mode=answer.answer_mode,
        sensitivity=answer.sensitivity,
        value_kind=answer.value_kind,
        value=await read_value(answer),
        question_text=answer.question_text,
        source=answer.source,
        use_count=answer.use_count,
        last_used_at=answer.last_used_at,
        updated_at=answer.updated_at,
    )


async def list_answers(db: AsyncSession, user: User) -> AnswersOut:
    rows = (
        await db.execute(
            select(HunterAnswer)
            .where(HunterAnswer.user_id == user.id)
            .order_by(HunterAnswer.question_key, HunterAnswer.scope)
        )
    ).scalars().all()
    return AnswersOut(items=[await _to_out(row) for row in rows])


async def put_answer(db: AsyncSession, user: User, question_key: str, data: AnswerIn) -> AnswerOut:
    entry = catalog.question(question_key)
    if entry is None and not question_key.startswith(CUSTOM_PREFIX):
        raise not_found()
    if entry is None and not data.question_text:
        raise unprocessable("question_text_required")
    special = bool(data.special) or bool(entry and entry["sensitivity"] == "special_category")
    options = (entry or {}).get("options") or data.question_options
    value = data.value
    if data.answer_mode == "decline" and value is None:
        value = decline_option(options)
    value = canonical_option(value, options)

    answer = (
        await db.execute(
            select(HunterAnswer).where(
                HunterAnswer.user_id == user.id,
                HunterAnswer.question_key == question_key,
                HunterAnswer.scope == data.scope,
            )
        )
    ).scalar_one_or_none()
    if answer is None:
        answer = HunterAnswer(id=uuid.uuid4(), user_id=user.id, question_key=question_key, scope=data.scope)
        db.add(answer)
    answer.answer_mode = data.answer_mode
    answer.value_kind = data.value_kind
    answer.question_text = data.question_text or (entry["typical_phrasings"][0] if entry else None)
    answer.question_options = data.question_options
    answer.match_hash = match_hash(answer.question_text) if answer.question_text else None
    answer.source = "user"
    wrapped = {"value": value}
    if special:
        blob = await _sealer().seal(json.dumps(wrapped).encode("utf-8"), _context(answer))
        answer.sensitivity = "special"
        answer.value_json = None
        for name, column_value in blob.columns().items():
            setattr(answer, name, column_value)
    else:
        answer.sensitivity = "normal"
        answer.value_json = wrapped
        for name in ("ciphertext", "nonce", "wrapped_dek", "kms_key_arn", "alg", "enc_context"):
            setattr(answer, name, None)
    await db.commit()
    return await _to_out(answer)


# The questions planned for an application when its form's own questions are
# not known: the ones nearly every employer-hosted form asks.
CORE_QUESTION_KEYS = (
    "work_auth_us", "needs_sponsorship_now", "needs_sponsorship_future", "desired_salary_range",
    "notice_period", "earliest_start_date", "willing_to_relocate", "how_did_you_hear",
    "linkedin_url", "github_url", "eeo_sex_gender", "race_ethnicity", "protected_veteran_status",
    "disability_status_cc305",
)


def core_keys_for(regions: Optional[Iterable[str]]) -> list[str]:
    """The core keys that apply in `regions`, in catalog order: what the setup
    checklist counts, Answers marks and an application plans with no form of
    its own. No regions: every core key (as `catalog.for_regions`)."""
    core = set(CORE_QUESTION_KEYS)
    return [entry["key"] for entry in catalog.for_regions(regions or []) if entry["key"] in core]


def hash_index(rows: Iterable[HunterAnswer], company_key: Optional[str]) -> dict[str, HunterAnswer]:
    """`match_hash -> answer` over the rows that may speak for this application: the user's global answers
    and the ones scoped to *this* company, the company's winning over a global one for the same wording. A
    row scoped to another company is never in it (what the user saved only for Acme is not Beta's)."""
    company_scope = f"company:{company_key}" if company_key else None
    index: dict[str, HunterAnswer] = {}
    for row in sorted(rows, key=lambda r: (r.scope == company_scope, r.question_key)):
        if row.match_hash and (row.scope == "global" or row.scope == company_scope):
            index[row.match_hash] = row  # later (company-scoped) rows override earlier (global) ones
    return index


async def plan(
    db: AsyncSession,
    user_id,
    company_key: Optional[str],
    form_questions: Optional[list[dict]] = None,
    regions: Optional[Iterable[str]] = None,
) -> list[PlannedAnswer]:
    """The answers an application would send, with where each came from.

    Without the form's own questions, the plan is the core questions for the
    profile's `regions` (`core_keys_for`). Special values are never put in
    the plan: `masked` tells the UI to fetch
    one from GET /answers when its owner clicks to see it. A plan is stored on
    the application as-is, so it must never hold one either.
    """
    rows = (await db.execute(select(HunterAnswer).where(HunterAnswer.user_id == user_id))).scalars().all()
    by_key: dict[tuple[str, str], HunterAnswer] = {(row.question_key, row.scope): row for row in rows}
    by_hash = hash_index(rows, company_key)
    company_scope = f"company:{company_key}" if company_key else None

    questions = form_questions or [
        {"key": key, "label": (catalog.question(key) or {}).get("typical_phrasings", [key])[0], "required": False}
        for key in core_keys_for(regions)
    ]
    planned: list[PlannedAnswer] = []
    for question in questions:
        key = question.get("key") or ""
        label = question.get("label") or key
        entry = catalog.question(key) if key else None
        answer = None
        source = None
        if company_scope and (key, company_scope) in by_key:
            answer, source = by_key[(key, company_scope)], "company"
        elif (key, "global") in by_key:
            answer, source = by_key[(key, "global")], "saved"
        elif label and match_hash(label) in by_hash:
            answer, source = by_hash[match_hash(label)], "saved"
        special = bool(
            (answer is not None and answer.sensitivity == "special")
            or (entry and entry["sensitivity"] == "special_category")
        )
        if answer is not None:
            mode = answer.answer_mode
            value = None if special else (answer.value_json or {}).get("value")
        else:
            mode = entry["default_mode"] if entry else "ask"
            source = "catalog_default" if entry else "ask"
            value = decline_option((entry or {}).get("options")) if mode == "decline" and not special else None
        planned.append(
            PlannedAnswer(
                question_key=key or f"form:{match_hash(label)[:16]}",
                question_text=label,
                source=source,
                answer_mode=mode,
                sensitivity="special" if special else "normal",
                value=value,
                masked=special,
                required=bool(question.get("required")),
            )
        )
    return planned


async def snapshot(db: AsyncSession, user_id, planned: list[dict]) -> bytes:
    """The answers exactly as an application sends them, special values
    included - for the sealed `submitted_answers` record, never for storage
    in the clear."""
    rows = (await db.execute(select(HunterAnswer).where(HunterAnswer.user_id == user_id))).scalars().all()
    by_key = {(row.question_key, row.scope): row for row in rows}
    entries = []
    for item in planned:
        value = item.get("value")
        if item.get("masked"):
            row = by_key.get((item["question_key"], "global"))
            value = await read_value(row) if row is not None else None
        entries.append({
            "question_key": item["question_key"],
            "question_text": item.get("question_text"),
            "answer_mode": item.get("answer_mode"),
            "source": item.get("source"),
            "value": value,
        })
    return json.dumps({"answers": entries}, sort_keys=True).encode("utf-8")
