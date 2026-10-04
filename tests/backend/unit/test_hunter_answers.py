"""Tests for Hunter Answer Bank service (R11)."""
from contextlib import asynccontextmanager
import uuid
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import get_db
from server.main import app
from server.models.user import User
from server.services.hunter.answers import (
    upsert_answer,
    get_answer,
    list_answers,
    delete_answer,
)


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    db = await anext(gen)
    try:
        yield db
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


async def _create_user(db: AsyncSession) -> User:
    user = User(
        id=uuid.uuid4(),
        email=f"hunter-test-{uuid.uuid4()}@example.com",
        hashed_password="test-hash",
        is_active=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@pytest.mark.asyncio
async def test_normal_answer_storage_and_roundtrip(async_client):
    async with _test_db() as db_session:
        user = await _create_user(db_session)
        answer = await upsert_answer(
            session=db_session,
            user_id=user.id,
            question_key="experience_years",
            scope="global",
            answer_mode="saved",
            sensitivity="normal",
            value={"years": 5, "details": "Full stack engineering"},
            value_kind="object",
            question_text="How many years of experience do you have?",
        )
        await db_session.commit()

        assert answer.sensitivity == "normal"
        assert answer.value_json == {"years": 5, "details": "Full stack engineering"}
        assert answer.ciphertext is None
        assert answer.nonce is None

        retrieved = await get_answer(
            session=db_session,
            user_id=user.id,
            question_key="experience_years",
            scope="global",
        )
        assert retrieved is not None
        assert retrieved["value"] == {"years": 5, "details": "Full stack engineering"}
        assert retrieved["sensitivity"] == "normal"


@pytest.mark.asyncio
async def test_special_category_answer_storage_and_crypto(async_client):
    secret_value = {"disability_status": "Decline to state", "accommodation": False}
    async with _test_db() as db_session:
        user = await _create_user(db_session)
        answer = await upsert_answer(
            session=db_session,
            user_id=user.id,
            question_key="disability_disclosure",
            scope="global",
            answer_mode="decline",
            sensitivity="special",
            value=secret_value,
            value_kind="object",
            question_text="Voluntary self-identification of disability",
        )
        await db_session.commit()

        # R11: stored ONLY as ciphertext, value_json IS NULL
        assert answer.sensitivity == "special"
        assert answer.value_json is None
        assert answer.ciphertext is not None
        assert answer.nonce is not None
        assert answer.wrapped_dek is not None

        # Retrieve with decryption
        retrieved = await get_answer(
            session=db_session,
            user_id=user.id,
            question_key="disability_disclosure",
            scope="global",
            decrypt_special=True,
        )
        assert retrieved is not None
        assert retrieved["value"] == secret_value

        # Retrieve with masking (e.g. for general UI lists)
        retrieved_masked = await get_answer(
            session=db_session,
            user_id=user.id,
            question_key="disability_disclosure",
            scope="global",
            decrypt_special=False,
        )
        assert retrieved_masked is not None
        assert retrieved_masked["value"] is None
        assert retrieved_masked.get("masked") is True


@pytest.mark.asyncio
async def test_answer_modes_and_scopes(async_client):
    async with _test_db() as db_session:
        user = await _create_user(db_session)
        # Valid modes: saved, ask, decline
        for mode in ("saved", "ask", "decline"):
            ans = await upsert_answer(
                session=db_session,
                user_id=user.id,
                question_key=f"mode_test_{mode}",
                scope="global",
                answer_mode=mode,
                sensitivity="normal",
                value={"mode": mode},
            )
            assert ans.answer_mode == mode

        # Invalid mode raises ValueError
        with pytest.raises(ValueError, match="Invalid answer_mode"):
            await upsert_answer(
                session=db_session,
                user_id=user.id,
                question_key="invalid_mode_q",
                scope="global",
                answer_mode="automatic",
                sensitivity="normal",
                value={"ok": True},
            )

        # Valid company scope
        comp_ans = await upsert_answer(
            session=db_session,
            user_id=user.id,
            question_key="referral_source",
            scope="company:acme_corp",
            answer_mode="saved",
            sensitivity="normal",
            value="Employee referral: John Doe",
        )
        assert comp_ans.scope == "company:acme_corp"

        # Invalid scope raises ValueError
        with pytest.raises(ValueError, match="Invalid scope"):
            await upsert_answer(
                session=db_session,
                user_id=user.id,
                question_key="bad_scope_q",
                scope="invalid_scope",
                answer_mode="saved",
                sensitivity="normal",
                value="something",
            )


@pytest.mark.asyncio
async def test_list_and_delete_answers(async_client):
    async with _test_db() as db_session:
        user = await _create_user(db_session)
        await upsert_answer(
            session=db_session,
            user_id=user.id,
            question_key="q_list_1",
            scope="global",
            answer_mode="saved",
            sensitivity="normal",
            value=100,
        )
        await upsert_answer(
            session=db_session,
            user_id=user.id,
            question_key="q_list_2",
            scope="company:megacorp",
            answer_mode="ask",
            sensitivity="normal",
            value=200,
        )
        await db_session.commit()

        all_answers = await list_answers(db_session, user.id)
        assert len(all_answers) >= 2

        comp_answers = await list_answers(db_session, user.id, scope="company:megacorp")
        assert len(comp_answers) == 1
        assert comp_answers[0]["question_key"] == "q_list_2"

        # Delete
        deleted = await delete_answer(db_session, user.id, "q_list_1", scope="global")
        assert deleted is True

        retrieved = await get_answer(db_session, user.id, "q_list_1", scope="global")
        assert retrieved is None
