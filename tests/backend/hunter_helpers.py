"""Shared helpers for the Hunter suites.

Not in conftest.py, for the reason `helpers.py` gives: a module that imports
conftest runs it twice and rebinds the database override.
"""

import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx
import pyotp
from typing import Iterable, Optional
from sqlalchemy import select

from server.auth.permissions import PERMISSION_COLUMNS, Permission
from server.db.database import get_db
from server.main import app
from server.models.user import User
from tests.backend.helpers import register_verified_account

PASSWORD = "Str0ngPassw0rd!"


class Vendor:
    """A MockTransport answering vendor APIs from a dict of routes.

    A route is keyed by path (any method) or by `(METHOD, path)`, which wins;
    an unknown one answers 404. Every request is recorded, so a test can say
    what was fetched - or that nothing was."""

    def __init__(self):
        self.routes = {}
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        route = self.routes.get((request.method, request.url.path)) or self.routes.get(request.url.path)
        return route(request) if route else httpx.Response(404, json={})

    @property
    def transport(self):
        return httpx.MockTransport(self.handler)

    def hits(self, path):
        return [r for r in self.requests if r.url.path == path]


async def public_resolver(_host):
    """A stub DNS answer: every host is one public address."""
    return ["93.184.216.34"]


def unique_email(label: str) -> str:
    return f"{label}-{uuid.uuid4().hex[:8]}@example.com"


@asynccontextmanager
async def db_session():
    """A session on the test database - the same override the app uses."""
    generator = app.dependency_overrides[get_db]()
    db = await generator.__anext__()
    try:
        yield db
    finally:
        await generator.aclose()


@dataclass
class Account:
    email: str
    user_id: uuid.UUID
    access_token: str
    refresh_token: str
    totp_secret: Optional[str] = None

    @property
    def headers(self) -> dict:
        return {"Authorization": f"Bearer {self.access_token}"}


async def login(async_client, email: str, password: str = PASSWORD) -> dict:
    response = await async_client.post("/api/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return response.json()


async def make_account(
    async_client, label: str = "hunter", role: str = "superuser", monkeypatch=None, enable_totp: bool = True,
    permissions: Optional[Iterable[str]] = None,
) -> Account:
    """A verified, signed-in account with the given role.

    A superuser holds `permissions` - Hunter alone unless told otherwise, the
    one these tests exercise (ADR-037); it must name at least one, as the
    database's CHECK requires. `admin` needs `monkeypatch`: the admin is
    whoever ADMIN_EMAIL names, so the test points it at this account's address
    for its own duration.
    """
    email = unique_email(label)
    await register_verified_account(async_client, email, PASSWORD)
    async with db_session() as db:
        user = await db.scalar(select(User).where(User.email == email))
        if role == "superuser":
            user.superuser_granted_at = datetime.now(timezone.utc)
            for permission in (Permission.HUNTER,) if permissions is None else permissions:
                setattr(user, PERMISSION_COLUMNS[Permission(permission)], True)
        await db.commit()
        user_id = user.id
    if role == "admin":
        assert monkeypatch is not None, "an admin account needs monkeypatch"
        from server.auth import dependencies as auth_dependencies

        monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", email)
    tokens = await login(async_client, email)
    totp_secret = pyotp.random_base32() if enable_totp else None
    if enable_totp:
        async with db_session() as db:
            user = await db.scalar(select(User).where(User.id == user_id))
            user.totp_secret = totp_secret
            user.is_totp_enabled = True
            await db.commit()
    return Account(email, user_id, tokens["access_token"], tokens["refresh_token"], totp_secret)


async def step_up(async_client, account: Account, password: str = PASSWORD, code=None):
    body = {"password": password}
    if code is not None:
        body["code"] = code
    elif getattr(account, "totp_secret", None):
        async with db_session() as db:
            user = await db.scalar(select(User).where(User.id == account.user_id))
            if user:
                user.totp_last_step = None
                await db.commit()
        from server.services import auth_service
        body["code"] = pyotp.TOTP(account.totp_secret).at(auth_service._totp_time())
    return await async_client.post("/api/hunter/step-up", json=body, headers=account.headers)


SAMPLE_RESUME = {
    "contact": {"name": "Ada Example", "email": "ada@example.com", "phone": None, "location": "Austin, TX", "links": []},
    "summary": [{"text": "Backend engineer focused on payments infrastructure."}],
    "experience": [
        {
            "employer": "Acme Payments",
            "title": "Senior Software Engineer",
            "location": "Austin, TX",
            "start": "Jan 2021",
            "end": "Present",
            "bullets": [
                {"text": "Built a Kafka ingestion pipeline handling 40,000 events per second."},
                {"text": "Reduced p99 latency of the ledger API by 35% with PostgreSQL index tuning."},
                {"text": "Mentored four engineers through on-call rotations."},
            ],
        },
        {
            "employer": "Initech",
            "title": "Software Engineer",
            "location": None,
            "start": "2018",
            "end": "2020",
            "bullets": [
                {"text": "Maintained Python services for billing."},
                {"text": "Wrote integration tests with pytest."},
            ],
        },
    ],
    "education": [{"institution": "State University", "degree": "BS", "field": "Computer Science", "start": None, "end": "2018"}],
    "certifications": [{"name": "AWS Certified Developer", "issuer": "Amazon", "date": "2022"}],
    "skills": ["Python", "Kafka", "PostgreSQL", "AWS"],
    "projects": [],
}


def stub_converse(monkeypatch, responder):
    """Replace Bedrock with `responder(messages, **kwargs) -> data`. Returns the
    list of calls, for asserting how often (and with what) Bedrock was asked -
    including the `target` (a user's own key, or None for the System key)."""
    from server.services import bedrock_service as bedrock_module

    calls = []

    async def converse_json(messages, *, max_tokens, documents=None, system=None, target=None, **kwargs):
        calls.append({
            "messages": messages, "max_tokens": max_tokens, "documents": documents, "system": system, "target": target, **kwargs
        })
        data = responder(messages, documents=documents, system=system)
        return bedrock_module.ConverseJSONResult(data=data, input_tokens=1000, output_tokens=500, model_id="test-model")

    monkeypatch.setattr(bedrock_module.bedrock_service, "converse_json", converse_json)
    return calls


def docx_bytes(paragraphs=("Ada Example", "Senior Software Engineer at Acme Payments")) -> bytes:
    import io

    from docx import Document

    document = Document()
    for text in paragraphs:
        document.add_paragraph(text)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


PDF_BYTES = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"


JD_TEXT = (
    "Acme Payments is hiring a Senior Backend Engineer to build our payments platform. "
    "You will design Kafka pipelines, tune PostgreSQL, and ship Python services on AWS. "
    "We value ownership, clear writing and mentoring. Requirements: 5+ years of backend "
    "experience, Python, Kafka, PostgreSQL. Nice to have: Kubernetes and Terraform."
)


async def make_application(
    user_id,
    *,
    status: str = "queued",
    company: str = "Acme Payments",
    title: str = "Senior Backend Engineer",
    external_id: str = None,
    jd_text: str = JD_TEXT,
    target: str = "greenhouse",
    source: str = "link",
    **application_values,
):
    """A posting and its application, written straight to the database.
    Returns the application's id."""
    from server.models.hunter import HunterApplication, HunterPosting
    from server.services.hunter.common import utcnow
    from server.services.hunter.links import company_key

    posting_id, application_id = uuid.uuid4(), uuid.uuid4()
    now = utcnow()
    async with db_session() as db:
        db.add(HunterPosting(
            id=posting_id, user_id=user_id, canonical_key=f"url:{uuid.uuid4().hex}", source=source,
            target=target, external_id=external_id, title=title, company=company, company_key=company_key(company),
            jd_text=jd_text, locations=["Austin, TX"], created_at=now,
        ))
        await db.flush()
        db.add(HunterApplication(
            id=application_id, user_id=user_id, posting_id=posting_id, status=status, status_changed_at=now,
            target=target, company_key=company_key(company), version=1, **application_values,
        ))
        await db.commit()
    return application_id


async def make_master(async_client, account):
    """Upload and activate a DOCX master; parse it through whatever Bedrock
    stub the test installed. Returns the document id."""
    response = await async_client.post(
        "/api/hunter/documents",
        files={"file": ("master.docx", docx_bytes(), "application/octet-stream")},
        data={"activate": "true", "label": "Main"},
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


AI_KEY = "ABSKQmVkcm9ja0FQSUtleS1leGFtcGxlLWtleQ0123wxyz"
AI_MODEL_ID = "us.anthropic.claude-sonnet-4-5-20250929-v1:0"


async def insert_ai_key(
    user_id,
    *,
    label: str = "Claude key",
    api_key: str = AI_KEY,
    active: bool = False,
    reads_documents: bool = True,
    region: str = "us-west-2",
    model_id: str = AI_MODEL_ID,
    **values,
):
    """A sealed `hunter.ai_keys` row written straight to the database, as a
    probed save would leave it (ADR-030). Returns its id."""
    from server.models.hunter import HunterAIKey
    from server.services.hunter import ai_keys
    from server.services.hunter.common import utcnow
    from server.services.hunter.vault_crypto import sealer_for

    now = utcnow()
    row = HunterAIKey(
        id=uuid.uuid4(), user_id=user_id, label=label, region=region, model_id=model_id, key_hint=api_key[-4:],
        reads_documents=reads_documents, version=1, created_at=now, active_since=now if active else None, **values,
    )
    blob = await sealer_for("model").seal(api_key.encode("utf-8"), ai_keys._context(row))
    for column, value in blob.columns().items():
        setattr(row, column, value)
    async with db_session() as db:
        db.add(row)
        await db.commit()
    return row.id


async def make_linkedin_application(
    user_id,
    *,
    status: str = "discovered",
    title: str = "Senior Software Engineer",
    company: Optional[str] = "Acme",
    locations=("Austin, TX",),
    apply_url: Optional[str] = None,
    target: str = "linkedin",
    job_id: Optional[str] = None,
    created_at=None,
    jd_text: Optional[str] = None,
    posting_values: Optional[dict] = None,
    **application_values,
):
    """A LinkedIn (or Indeed) posting and its application, as intake leaves
    them, written straight to the database. Returns (posting_id, application_id)."""
    from server.models.hunter import HunterApplication, HunterPosting
    from server.services.hunter.common import utcnow
    from server.services.hunter.links import company_key

    job_id = job_id or str(uuid.uuid4().int)[:10]
    key = f"linkedin:{job_id}" if target == "linkedin" else f"{target}:{uuid.uuid4().hex[:16]}"
    posting_id, application_id = uuid.uuid4(), uuid.uuid4()
    now = created_at or utcnow()
    url = f"https://www.linkedin.com/jobs/view/{job_id}"
    async with db_session() as db:
        db.add(HunterPosting(
            id=posting_id, user_id=user_id, canonical_key=key, source="link", source_kind="paste", target=target,
            external_id=job_id, shared_url=url, canonical_url=url, apply_url=apply_url or url, title=title,
            company=company, company_key=company_key(company), locations=list(locations), jd_text=jd_text,
            first_seen_at=now, last_seen_at=now, created_at=now, **(posting_values or {}),
        ))
        await db.flush()
        db.add(HunterApplication(
            id=application_id, user_id=user_id, posting_id=posting_id, status=status, status_changed_at=now,
            target=target, apply_url=apply_url or url, company_key=company_key(company), version=1,
            **application_values,
        ))
        await db.commit()
    return posting_id, application_id
