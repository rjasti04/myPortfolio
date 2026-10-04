"""API routes for Hunter copilot (ADR-027).

Every endpoint requires `require_superuser` (R6).
Vault reveal and export require `require_step_up` (R20).
"""

from __future__ import annotations

from typing import Any, Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, Response, UploadFile, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_session_jti, require_superuser
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.mail import MailConnection, MailMessage
from server.models.hunter.posting import Posting
from server.models.user import User
from server.schemas.hunter import (
    AnswerIn,
    AnswerOut,
    ApplicationDetailOut,
    ApplicationOut,
    ApproveIn,
    DocumentOut,
    LinkIn,
    LinkOut,
    MailConnectionOut,
    MailGoogleStartOut,
    MailImapIn,
    MailMessageOut,
    MetricsOut,
    OutcomeIn,
    PortalAccountCreateIn,
    PortalAccountOut,
    PostingOut,
    ProfileOut,
    ProfileUpdateIn,
    RevealOut,
    SkipIn,
    StatusSuggestionOut,
    StepUpIn,
    StepUpOut,
    TailorIn,
)
from server.services.hunter.answers import get_answer, list_answers, upsert_answer
from server.services.hunter.catalog import get_catalog
from server.services.hunter.documents import (
    activate_master,
    delete_document,
    document_to_dict,
    get_document,
    list_documents,
    upload_resume,
)
from server.services.hunter.fetch import fetch_job_description
from server.services.hunter.links import ingest_link
from server.services.hunter.mail_connect import (
    complete_google_connect,
    connect_forward_only,
    connect_imap,
    disconnect_mail,
    exchange_google_code,
    generate_google_oauth_start,
    validate_google_state,
)
from server.services.hunter.metrics import get_user_metrics
from server.services.hunter.pipeline import (
    approve_application,
    mark_applied,
    record_outcome,
    skip_application,
)
from server.services.hunter.postings import get_user_postings, update_posting_jd
from server.services.hunter.profile import (
    get_or_create_profile,
    profile_to_dict,
    update_profile,
)
from server.services.hunter.step_up import perform_step_up, require_step_up
from server.services.hunter.suggestions import (
    approve_suggestion,
    decline_suggestion,
    list_suggestions,
)
from server.services.hunter.tailor import tailor_application_package
from server.services.hunter.vault import (
    create_or_import_account,
    export_vault_csv,
    forget_account,
    list_accounts,
    reveal_secret,
)
from server.utils.ip_utils import client_ip_from_request

router = APIRouter(prefix="/hunter", tags=["hunter"])



def _map_account_out(account) -> PortalAccountOut:
    """Helper to map a PortalAccount model to PortalAccountOut with rotation_recommended."""
    details = account.details_used or {}
    rotation_rec = bool(details.get("rotation_recommended", False))
    return PortalAccountOut(
        id=account.id,
        company_name=account.company_name,
        login_url=account.login_url,
        login_email=account.login_email,
        username=account.username,
        vendor=account.vendor,
        portal_key=account.portal_key,
        auth_kind=account.auth_kind,
        origin=account.origin,
        state=account.state,
        rotation_recommended=rotation_rec,
        last_login_at=account.last_login_at,
        purged_at=account.purged_at,
    )


@router.post("/step-up", response_model=StepUpOut)
async def step_up(
    body: StepUpIn,
    current_user: User = Depends(require_superuser),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
) -> StepUpOut:
    """Step-up authentication verifying password + optional TOTP (R20)."""
    result = await perform_step_up(
        db=db,
        current_user=current_user,
        sid=sid,
        password=body.password,
        totp_code=body.totp_code,
    )
    return StepUpOut(**result)


@router.get("/vault/accounts", response_model=list[PortalAccountOut])
async def get_vault_accounts(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> list[PortalAccountOut]:
    """Lists non-purged portal accounts in the vault (R21)."""
    accounts = await list_accounts(db, current_user)
    return [_map_account_out(acc) for acc in accounts]


@router.post("/vault/accounts", response_model=PortalAccountOut, status_code=status.HTTP_201_CREATED)
async def create_vault_account(
    body: PortalAccountCreateIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> PortalAccountOut:
    """Creates or imports a portal account with sealed credentials (R21)."""
    account, _ = await create_or_import_account(db, current_user, body)
    return _map_account_out(account)


@router.post("/vault/accounts/{id}/reveal", response_model=RevealOut)
async def reveal_vault_account(
    id: uuid.UUID,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_superuser),
    _step_up: Any = Depends(require_step_up("reveal")),
    db: AsyncSession = Depends(get_db),
) -> RevealOut:
    """Reveals the decrypted password for a portal account (R21).

    Enforces single-use step-up and sets Cache-Control: no-store.
    """
    response.headers["Cache-Control"] = "no-store"
    client_ip = client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64]
    user_agent = request.headers.get("user-agent")

    return await reveal_secret(
        db=db,
        current_user=current_user,
        account_id=id,
        client_ip=client_ip,
        user_agent=user_agent,
        background_tasks=background_tasks,
    )


@router.post("/vault/export")
async def export_vault(
    current_user: User = Depends(require_superuser),
    _step_up: Any = Depends(require_step_up("export")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Exports credentials in standard Bitwarden CSV format (R21)."""
    csv_content = await export_vault_csv(db, current_user)
    return Response(
        content=csv_content,
        media_type="text/csv",
        headers={
            "Content-Disposition": 'attachment; filename="hunter_vault_export.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.delete("/vault/accounts/{id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vault_account(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    _step_up: Any = Depends(require_step_up("forget")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Forgets (tombstones) account and deletes its credentials (R21)."""
    await forget_account(db, current_user, id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Profile (R2.3, R16)
# ---------------------------------------------------------------------------


@router.get("/profile", response_model=ProfileOut)
async def get_profile_endpoint(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ProfileOut:
    """Get current user's profile."""
    prof = await get_or_create_profile(db, current_user)
    return ProfileOut(**profile_to_dict(prof))


@router.put("/profile", response_model=ProfileOut)
async def put_profile_endpoint(
    body: ProfileUpdateIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ProfileOut:
    """Update profile settings and constraints."""
    await get_or_create_profile(db, current_user)
    updated = await update_profile(db, current_user.id, body.model_dump(exclude_unset=True))
    return ProfileOut(**profile_to_dict(updated))


# ---------------------------------------------------------------------------
# Catalog (R10)
# ---------------------------------------------------------------------------


@router.get("/catalog")
async def get_catalog_endpoint(
    regions: Optional[str] = None,
    current_user: User = Depends(require_superuser),
) -> list[dict[str, Any]]:
    """Return question catalog, optionally filtered by comma-separated regions."""
    region_list = [r.strip() for r in regions.split(",") if r.strip()] if regions else None
    return get_catalog(region_list)


# ---------------------------------------------------------------------------
# Answers (R11)
# ---------------------------------------------------------------------------


@router.get("/answers", response_model=list[AnswerOut])
async def get_answers_endpoint(
    scope: Optional[str] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> list[AnswerOut]:
    """List answers with special category answers masked."""
    answers_list = await list_answers(db, current_user.id, scope=scope, decrypt_specials=False)
    return [AnswerOut(**a) for a in answers_list]


@router.put("/answers/{question_key}", response_model=AnswerOut)
async def put_answer_endpoint(
    question_key: str,
    body: AnswerIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> AnswerOut:
    """Create or update an answer in the user's answer bank."""
    await upsert_answer(
        session=db,
        user_id=current_user.id,
        question_key=question_key,
        scope=body.scope,
        answer_mode=body.answer_mode,
        sensitivity=body.sensitivity,
        value=body.value,
        value_kind=body.value_kind,
        question_text=body.question_text,
        question_options=body.question_options,
        source=body.source,
    )
    out = await get_answer(db, current_user.id, question_key, scope=body.scope, decrypt_special=False)
    if not out:
        raise HTTPException(status_code=404, detail="Answer not found after upsert")
    return AnswerOut(**out)


# ---------------------------------------------------------------------------
# Documents & Resumes (R8, R9)
# ---------------------------------------------------------------------------


@router.post("/documents", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
async def upload_document_endpoint(
    file: UploadFile = File(...),
    label: Optional[str] = Form(default=None),
    activate: bool = Form(default=False),
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> DocumentOut:
    """Upload and parse a master resume (R8, R9)."""
    content = await file.read()
    doc = await upload_resume(
        session=db,
        user_id=current_user.id,
        filename=file.filename or "resume",
        content=content,
        label=label,
        activate=activate,
    )
    return DocumentOut(**document_to_dict(doc))


@router.get("/documents", response_model=list[DocumentOut])
async def get_documents_endpoint(
    kind: Optional[str] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> list[DocumentOut]:
    """List documents belonging to the current user."""
    docs = await list_documents(db, current_user.id, kind=kind)
    return [DocumentOut(**document_to_dict(d)) for d in docs]


@router.get("/documents/{id}/file")
async def get_document_file_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Download document raw file content."""
    doc = await get_document(db, current_user.id, id)
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return Response(
        content=doc.content,
        media_type=doc.mime,
        headers={
            "Content-Disposition": f'inline; filename="{doc.filename}"',
        },
    )


@router.post("/documents/{id}/activate", response_model=DocumentOut)
async def activate_document_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> DocumentOut:
    """Swap the active master resume (R8)."""
    doc = await activate_master(db, current_user.id, id)
    return DocumentOut(**document_to_dict(doc))


@router.delete("/documents/{id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Delete a document if unlocked and unreferenced (R8)."""
    await delete_document(db, current_user.id, id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Links Intake & Postings (R14, R15, R18)
# ---------------------------------------------------------------------------


@router.post("/links", response_model=LinkOut, status_code=status.HTTP_200_OK)
async def post_links_endpoint(
    body: LinkIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> LinkOut:
    """Ingest a job link, canonicalize, deduplicate, and fetch JD if needed (R14, R15)."""
    result = await ingest_link(db, current_user.id, body)
    if not result.get("is_repeat") and not body.text:
        try:
            fetch_res = await fetch_job_description(str(body.url))
            if fetch_res.status == "ok" and fetch_res.text:
                p_stmt = select(Posting).where(Posting.id == uuid.UUID(result["posting_id"]))
                p_res = await db.execute(p_stmt)
                posting_obj = p_res.scalar_one_or_none()
                if posting_obj:
                    await update_posting_jd(db, posting_obj, fetch_res.text, raw_data=fetch_res.data)
        except Exception:
            pass
    return LinkOut(**result)


@router.get("/postings", response_model=list[PostingOut])
async def list_postings_endpoint(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> list[PostingOut]:
    """List job postings for current user."""
    postings = await get_user_postings(db, current_user.id)
    return [PostingOut.model_validate(p) for p in postings]


# ---------------------------------------------------------------------------
# Applications & Pipeline (R16, R17)
# ---------------------------------------------------------------------------


@router.get("/applications", response_model=list[ApplicationOut])
async def list_applications_endpoint(
    status_filter: Optional[str] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> list[ApplicationOut]:
    """List applications for current user, optionally filtered by status."""
    stmt = (
        select(Application, Posting)
        .join(Posting, Application.posting_id == Posting.id)
        .where(Application.user_id == current_user.id)
    )
    if status_filter:
        stmt = stmt.where(Application.status == status_filter)
    stmt = stmt.order_by(Application.created_at.desc())
    res = await db.execute(stmt)

    out = []
    for app_row, post_row in res.all():
        out.append(
            ApplicationOut(
                id=app_row.id,
                posting_id=app_row.posting_id,
                status=app_row.status,
                block_reason=app_row.block_reason,
                apply_mode_at_decision=app_row.apply_mode_at_decision,
                rewrite_level=app_row.rewrite_level,
                fit_score=app_row.fit_score or post_row.fit_score,
                document_id=app_row.document_id,
                package_sha256=app_row.package_sha256,
                submitted_at=app_row.submitted_at,
                version=app_row.version,
                created_at=app_row.created_at,
                posting=PostingOut.model_validate(post_row),
            )
        )
    return out


@router.get("/applications/{id}", response_model=ApplicationDetailOut)
async def get_application_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationDetailOut:
    """Get full application package detail with events and answers."""
    stmt = (
        select(Application, Posting)
        .join(Posting, Application.posting_id == Posting.id)
        .where(Application.id == id, Application.user_id == current_user.id)
    )
    res = await db.execute(stmt)
    row = res.first()
    if not row:
        raise HTTPException(status_code=404, detail="Application not found")
    app_row, post_row = row

    ev_stmt = (
        select(ApplicationEvent)
        .where(ApplicationEvent.application_id == id)
        .order_by(ApplicationEvent.created_at.asc())
    )
    ev_res = await db.execute(ev_stmt)
    events = [
        {
            "id": e.id,
            "event_type": e.event_type,
            "from_status": e.from_status,
            "to_status": e.to_status,
            "actor": e.actor,
            "reason_code": e.reason_code,
            "details": e.details or {},
            "created_at": e.created_at.isoformat() if e.created_at else None,
        }
        for e in ev_res.scalars().all()
    ]

    return ApplicationDetailOut(
        id=app_row.id,
        posting_id=app_row.posting_id,
        status=app_row.status,
        block_reason=app_row.block_reason,
        apply_mode_at_decision=app_row.apply_mode_at_decision,
        rewrite_level=app_row.rewrite_level,
        fit_score=app_row.fit_score or post_row.fit_score,
        document_id=app_row.document_id,
        package_sha256=app_row.package_sha256,
        submitted_at=app_row.submitted_at,
        version=app_row.version,
        created_at=app_row.created_at,
        posting=PostingOut.model_validate(post_row),
        answers_plan=app_row.answers_plan,
        unverified_claims=app_row.unverified_claims,
        confirmation=app_row.confirmation,
        notes=app_row.notes,
        events=events,
    )


@router.post("/applications/{id}/tailor", response_model=ApplicationDetailOut)
async def tailor_application_endpoint(
    id: uuid.UUID,
    body: Optional[TailorIn] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationDetailOut:
    """Prepare tailored package and advance application to ready_for_review (R12, R18)."""
    rw_level = body.rewrite_level if body else None
    await tailor_application_package(db, current_user.id, id, rewrite_level=rw_level)
    return await get_application_endpoint(id, current_user, db)


@router.post("/applications/{id}/approve", response_model=ApplicationOut)
async def approve_application_endpoint(
    id: uuid.UUID,
    body: ApproveIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationOut:
    """Approve application review package and advance to awaiting_submission (R17)."""
    app_obj = await approve_application(
        db,
        current_user.id,
        id,
        package_sha256=body.package_sha256,
        accepted_claims=body.accepted_claims,
    )
    p_stmt = select(Posting).where(Posting.id == app_obj.posting_id)
    p_res = await db.execute(p_stmt)
    post_obj = p_res.scalar_one_or_none()
    return ApplicationOut(
        id=app_obj.id,
        posting_id=app_obj.posting_id,
        status=app_obj.status,
        block_reason=app_obj.block_reason,
        apply_mode_at_decision=app_obj.apply_mode_at_decision,
        rewrite_level=app_obj.rewrite_level,
        fit_score=app_obj.fit_score or (post_obj.fit_score if post_obj else None),
        document_id=app_obj.document_id,
        package_sha256=app_obj.package_sha256,
        submitted_at=app_obj.submitted_at,
        version=app_obj.version,
        created_at=app_obj.created_at,
        posting=PostingOut.model_validate(post_obj) if post_obj else None,
    )


@router.post("/applications/{id}/applied", response_model=ApplicationOut)
async def mark_applied_endpoint(
    id: uuid.UUID,
    confirmation: Optional[dict[str, Any]] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationOut:
    """Record manual submission ('I applied' -> submitted) (R17)."""
    app_obj = await mark_applied(db, current_user.id, id, confirmation_data=confirmation)
    p_stmt = select(Posting).where(Posting.id == app_obj.posting_id)
    p_res = await db.execute(p_stmt)
    post_obj = p_res.scalar_one_or_none()
    return ApplicationOut(
        id=app_obj.id,
        posting_id=app_obj.posting_id,
        status=app_obj.status,
        block_reason=app_obj.block_reason,
        apply_mode_at_decision=app_obj.apply_mode_at_decision,
        rewrite_level=app_obj.rewrite_level,
        fit_score=app_obj.fit_score or (post_obj.fit_score if post_obj else None),
        document_id=app_obj.document_id,
        package_sha256=app_obj.package_sha256,
        submitted_at=app_obj.submitted_at,
        version=app_obj.version,
        created_at=app_obj.created_at,
        posting=PostingOut.model_validate(post_obj) if post_obj else None,
    )


@router.post("/applications/{id}/outcome", response_model=ApplicationOut)
async def record_outcome_endpoint(
    id: uuid.UUID,
    body: OutcomeIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationOut:
    """Record manual outcome (responded, interviewing, offer, rejected, withdrawn)."""
    app_obj = await record_outcome(db, current_user.id, id, body.outcome, notes=body.notes)
    p_stmt = select(Posting).where(Posting.id == app_obj.posting_id)
    p_res = await db.execute(p_stmt)
    post_obj = p_res.scalar_one_or_none()
    return ApplicationOut(
        id=app_obj.id,
        posting_id=app_obj.posting_id,
        status=app_obj.status,
        block_reason=app_obj.block_reason,
        apply_mode_at_decision=app_obj.apply_mode_at_decision,
        rewrite_level=app_obj.rewrite_level,
        fit_score=app_obj.fit_score or (post_obj.fit_score if post_obj else None),
        document_id=app_obj.document_id,
        package_sha256=app_obj.package_sha256,
        submitted_at=app_obj.submitted_at,
        version=app_obj.version,
        created_at=app_obj.created_at,
        posting=PostingOut.model_validate(post_obj) if post_obj else None,
    )


@router.post("/applications/{id}/skip", response_model=ApplicationOut)
async def skip_application_endpoint(
    id: uuid.UUID,
    body: Optional[SkipIn] = None,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
) -> ApplicationOut:
    """Skip an application before submission."""
    reason = body.reason if body else "user_skipped"
    app_obj = await skip_application(db, current_user.id, id, reason=reason)
    p_stmt = select(Posting).where(Posting.id == app_obj.posting_id)
    p_res = await db.execute(p_stmt)
    post_obj = p_res.scalar_one_or_none()
    return ApplicationOut(
        id=app_obj.id,
        posting_id=app_obj.posting_id,
        status=app_obj.status,
        block_reason=app_obj.block_reason,
        apply_mode_at_decision=app_obj.apply_mode_at_decision,
        rewrite_level=app_obj.rewrite_level,
        fit_score=app_obj.fit_score or (post_obj.fit_score if post_obj else None),
        document_id=app_obj.document_id,
        package_sha256=app_obj.package_sha256,
        submitted_at=app_obj.submitted_at,
        version=app_obj.version,
        created_at=app_obj.created_at,
        posting=PostingOut.model_validate(post_obj) if post_obj else None,
    )


# ---------------------------------------------------------------------------
# Metrics (R25)
# ---------------------------------------------------------------------------


@router.get("/metrics", response_model=MetricsOut)
async def get_metrics_endpoint(
    days: int = 30,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Get user funnel and response rates by segment for dashboard (R25)."""
    metrics = await get_user_metrics(db, current_user.id, days=days)
    return MetricsOut(**metrics)


# ---------------------------------------------------------------------------
# Mail & Suggestions (R22, R23)
# ---------------------------------------------------------------------------


@router.get("/mail", response_model=MailConnectionOut)
async def get_mail_status(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Get status of user's connected mailbox (R22)."""
    stmt = select(MailConnection).where(MailConnection.user_id == current_user.id)
    res = await db.execute(stmt)
    conn = res.scalar_one_or_none()
    if not conn:
        raise HTTPException(status_code=404, detail="No mail connection found")
    return MailConnectionOut.model_validate(conn)


@router.delete("/mail")
async def disconnect_mail_endpoint(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Disconnect user mailbox, retire secrets, and revoke token at provider (R22)."""
    await disconnect_mail(db, current_user.id)
    return {"status": "disconnected"}


@router.post("/mail/google/start", response_model=MailGoogleStartOut)
async def start_google_oauth(
    request: Request,
    response: Response,
    current_user: User = Depends(require_superuser),
):
    """Initiate Gmail OAuth connection flow with 10-minute state cookie (R22)."""
    redirect_uri = f"{str(request.base_url).rstrip('/')}/api/hunter/mail/oauth/google/callback"
    state, auth_url = generate_google_oauth_start(current_user.id, redirect_uri)
    response.set_cookie(
        key="hunter_oauth_state",
        value=state,
        max_age=600,
        httponly=True,
        secure=True,
        samesite="lax",
        path="/api/hunter/mail/oauth/google/callback",
    )
    return MailGoogleStartOut(auth_url=auth_url, state=state)


@router.get("/mail/oauth/google/callback", name="google_oauth_callback")
async def google_oauth_callback(
    request: Request,
    state: str,
    code: str,
    db: AsyncSession = Depends(get_db),
):
    """Google OAuth callback.

    Documented Exception: No bearer token. Validates state cookie + query param, exchanges
    code for tokens, verifies id_token email matches user's account or profile email, and seals
    refresh token (R22).
    """
    cookie_state = request.cookies.get("hunter_oauth_state")
    if not cookie_state:
        raise HTTPException(status_code=400, detail="Missing OAuth state cookie")

    user_id = validate_google_state(cookie_state, state)
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=400, detail="User not found")

    redirect_uri = f"{str(request.base_url).rstrip('/')}/api/hunter/mail/oauth/google/callback"
    token_data = await exchange_google_code(code, redirect_uri)
    await complete_google_connect(db, user, token_data)

    response = RedirectResponse(url="/hunter.html#mail_connected", status_code=302)
    response.delete_cookie("hunter_oauth_state", path="/api/hunter/mail/oauth/google/callback")
    return response


@router.post("/mail/imap", response_model=MailConnectionOut)
async def connect_imap_endpoint(
    body: MailImapIn,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Connect an IMAP mailbox with read-only validation and sealed credentials (R22)."""
    conn = await connect_imap(
        session=db,
        user=current_user,
        address=body.address,
        imap_host=body.imap_host,
        imap_port=body.imap_port,
        app_password=body.app_password,
    )
    return MailConnectionOut.model_validate(conn)


@router.post("/mail/forward", response_model=MailConnectionOut)
async def connect_forward_endpoint(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Generate and configure deterministic inbound forwarding mailbox (R22)."""
    conn = await connect_forward_only(db, current_user)
    return MailConnectionOut.model_validate(conn)


@router.get("/mail/messages", response_model=list[MailMessageOut])
async def list_mail_messages(
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """List ingested email messages for the current user (R23)."""
    stmt = (
        select(MailMessage)
        .where(MailMessage.user_id == current_user.id)
        .order_by(MailMessage.received_at.desc())
        .limit(50)
    )
    res = await db.execute(stmt)
    messages = list(res.scalars().all())
    return [MailMessageOut.model_validate(m) for m in messages]


@router.get("/suggestions", response_model=list[StatusSuggestionOut])
async def list_suggestions_endpoint(
    status: Optional[str] = "pending",
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """List status suggestions awaiting user review (R23)."""
    suggestions = await list_suggestions(db, current_user.id, status=status)
    return [StatusSuggestionOut(**s) for s in suggestions]


@router.post("/suggestions/{id}/approve")
async def approve_suggestion_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Approve a status suggestion, applying the state transition via CAS (R23)."""
    sugg = await approve_suggestion(db, current_user.id, id)
    return {"status": "approved", "suggestion_id": str(sugg.id)}


@router.post("/suggestions/{id}/decline")
async def decline_suggestion_endpoint(
    id: uuid.UUID,
    current_user: User = Depends(require_superuser),
    db: AsyncSession = Depends(get_db),
):
    """Decline a status suggestion without transitioning the application (R23)."""
    sugg = await decline_suggestion(db, current_user.id, id)
    return {"status": "declined", "suggestion_id": str(sugg.id)}

