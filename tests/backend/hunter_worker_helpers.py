"""Fixtures for the worker and broker suites (R51-R58).

Rows are written straight to the test database, as `hunter_helpers` does: a
staff account through the real registration, then a profile, a locked
resume and an application in whatever state the test needs.
"""

import hashlib
import os
import shutil
import tempfile
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta

from server.models.hunter import HunterDocument, HunterProfile
from server.services.hunter import broker, tailor
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application

APPLY_URL = "https://boards.greenhouse.io/acme/jobs/123"
SECRET_ANSWER = "SECRET-ANSWER-7731"


def session_factory():
    """A session factory over the test database, for the broker and the store."""

    @asynccontextmanager
    async def factory():
        async with db_session() as db:
            yield db

    return factory()


async def staff(async_client, label: str = "worker"):
    return await make_account(async_client, label)


async def add_profile(user_id, **values):
    defaults = {
        "id": uuid.uuid4(), "user_id": user_id, "contact_email": f"{uuid.uuid4().hex[:8]}@example.com",
        "legal_first_name": "Ada", "legal_last_name": "Example", "phone_e164": "+15125550100",
        "apply_mode": "review_each", "pace_active_start_min": 0, "pace_active_end_min": 1440, "pace_active_days": 127,
        "pace_min_interval_minutes": 15, "pace_max_per_day": 25, "per_company_cap_30d": 5, "max_open_per_company": 10,
        "warmup_remaining": 5,
    }
    defaults.update(values)
    async with db_session() as db:
        db.add(HunterProfile(**defaults))
        await db.commit()


async def add_document(user_id, content: bytes = b"%PDF-1.4 tailored resume", locked: bool = True):
    document_id, master_id = uuid.uuid4(), uuid.uuid4()
    sha = hashlib.sha256(content).hexdigest()
    async with db_session() as db:
        db.add(HunterDocument(
            id=master_id, user_id=user_id, kind="master_resume", mime="application/pdf", filename="master.pdf",
            content=b"%PDF-1.4 master", size_bytes=15, sha256=hashlib.sha256(b"%PDF-1.4 master").hexdigest(),
        ))
        await db.flush()
        db.add(HunterDocument(
            id=document_id, user_id=user_id, kind="tailored_resume", parent_id=master_id, mime="application/pdf",
            filename="resume.pdf", content=content, size_bytes=len(content), sha256=sha,
            locked_at=utcnow() if locked else None,
        ))
        await db.commit()
    return document_id, sha


def default_plan():
    return [
        {"question_key": "work_auth_us", "question_text": "Are you authorized to work in the US?", "source": "saved",
         "answer_mode": "saved", "sensitivity": "normal", "value": "Yes", "masked": False, "required": True},
        {"question_key": "custom:why", "question_text": "Why do you want to work here?", "source": "saved",
         "answer_mode": "saved", "sensitivity": "normal", "value": SECRET_ANSWER, "masked": False, "required": True},
        {"question_key": "custom:visa", "question_text": "Visa details", "source": "ask",
         "answer_mode": "ask", "sensitivity": "normal", "value": None, "masked": False, "required": True},
        {"question_key": "custom:gender", "question_text": "Gender", "source": "saved",
         "answer_mode": "saved", "sensitivity": "special", "value": None, "masked": True, "required": False},
    ]


async def leased_application(
    user_id, *, status: str = "submitting", plan=None, token=None, expires_in: int = 90,
    approved_by: str = "user", company=None, apply_url: str = APPLY_URL, **values,
):
    """An approved application holding a lease (or, for `scheduled`, due now).
    Returns `(application_id, lease_token)`."""
    plan = default_plan() if plan is None else plan
    document_id, sha = await add_document(user_id)
    package = tailor.package_sha256(sha, 1, [], plan)
    lease = {}
    if status == "submitting":
        token = token or uuid.uuid4().hex
        lease = {"lease_token": token, "lease_owner": "test", "lease_expires_at": utcnow() + timedelta(seconds=expires_in),
                     "attempt_count": 1, "submit_started_at": utcnow()}
    application_id = await make_application(
        user_id, status=status, company=company or f"Acme {uuid.uuid4().hex[:6]}", apply_url=apply_url,
        document_id=document_id, rewrite_level=1, answers_plan=plan, package_sha256=package,
        approved_snapshot_sha256=package, approved_by=approved_by, approved_at=utcnow(), executor="form_bot",
        **{**lease, **values},
    )
    return application_id, token


@asynccontextmanager
async def running_broker(read_timeout: float = 10.0, worker_uid=None):
    """The broker on a temporary socket, accepting this process's uid."""
    directory = tempfile.mkdtemp(prefix="hb")
    path = os.path.join(directory, "run", "broker.sock")
    listener = await broker.start_server(
        path, session_factory, worker_uid=os.getuid() if worker_uid is None else worker_uid,
        read_timeout=read_timeout,
    )
    try:
        yield path
    finally:
        listener.close()
        await listener.wait_closed()
        shutil.rmtree(directory, ignore_errors=True)
