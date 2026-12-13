"""`/api/hunter/*` - Hunter, the job-application copilot (ADR-027, spec §2.1).

Every route on `router` requires `require_hunter` - the admin, or a superuser
granted the Hunter permission (ADR-037) - set once on the router so a route
added later cannot ship without it; the role and the permission are resolved
from the live database row on every request (ADR-026). Handlers that need the user declare
the same dependency again, which FastAPI resolves once per request.

`callback_router` carries the two exceptions, the Gmail and Microsoft OAuth
callbacks: the provider's redirect brings no bearer token, so each is bound to
the browser that started the flow by a transaction cookie, a single-use state,
the PKCE verifier and the account's own address
(`services/hunter/mail_connect.py`).

Every query is scoped to the caller's `user_id`; another user's id is a 404.
"""

import asyncio
from datetime import date
from typing import Optional
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_session_jti, require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter import (
    AnswerIn,
    AnswerOut,
    AnswersOut,
    ApplicationDetailOut,
    ApplicationsOut,
    AppliedIn,
    ApproveIn,
    CatalogOut,
    CatalogQuestion,
    DocumentOut,
    DocumentsOut,
    DocumentUpdateIn,
    EmployerSwitchIn,
    EnrichIn,
    EnrichOut,
    FetchJdOut,
    ForwardOut,
    GoogleStartOut,
    ImapIn,
    LinkIn,
    LinkOut,
    MailMessagesOut,
    MailStatusOut,
    MicrosoftStartOut,
    MetricsOut,
    OutcomeIn,
    OutreachDrafts,
    PortalAccountCreatedOut,
    PostingsOut,
    PortalAccountIn,
    PortalAccountsOut,
    RevealOut,
    RotateIn,
    ProfileIn,
    ProfileOut,
    SearchIn,
    SearchOut,
    SearchPatch,
    SearchesOut,
    SetupOut,
    SkipIn,
    BulkSkipIn,
    BulkSkipOut,
    StepUpIn,
    StepUpOut,
    SuggestionOut,
    SuggestionsOut,
    TailorIn,
    TargetTitleUpdateIn,
)
from server.models.hunter._base import APPLICATION_STATUSES
from server.services.hunter import answers as answers_service
from server.services.hunter import applications as applications_service
from server.services.hunter import catalog
from server.services.hunter import documents as documents_service
from server.services.hunter import enrichment as enrichment_service
from server.services.hunter import mail_connect, mail_sync
from server.services.hunter import metrics as metrics_service
from server.services.hunter import postings as postings_service
from server.services.hunter import profile as profile_service
from server.services.hunter import searches as searches_service
from server.services.hunter import setup as setup_service
from server.services.hunter import step_up as step_up_service
from server.services.hunter import suggestions as suggestions_service
from server.services.hunter import vault as vault_service
from server.services.hunter.step_up import require_step_up

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])
callback_router = APIRouter(prefix="/hunter", tags=["Hunter"])


def _no_store(response: Response) -> None:
    """Responses that carry a secret must not be kept by any cache."""
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


# --- step-up and vault (R20, R21) ---------------------------------------------------


@router.post("/step-up", response_model=StepUpOut)
async def step_up(
    data: StepUpIn,
    request: Request,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    return await step_up_service.grant_step_up(db, user, data, sid, request)


@router.get("/vault/accounts", response_model=PortalAccountsOut)
async def list_vault_accounts(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await vault_service.list_accounts(db, user)


@router.post("/vault/accounts", response_model=PortalAccountCreatedOut, status_code=status.HTTP_201_CREATED)
async def create_vault_account(
    data: PortalAccountIn,
    request: Request,
    response: Response,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """`mode="import"` spends a step-up (the service checks it); generating does not."""
    _no_store(response)
    return await vault_service.create_account(db, user, data, request, sid=sid)


@router.post("/vault/accounts/{account_id}/reveal", response_model=RevealOut)
async def reveal_vault_secret(
    account_id: UUID,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_step_up("reveal")),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await vault_service.reveal(db, user, account_id, request, background_tasks)


@router.post("/vault/accounts/{account_id}/rotate", response_model=PortalAccountCreatedOut)
async def rotate_vault_secret(
    account_id: UUID,
    data: RotateIn,
    request: Request,
    response: Response,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """`mode="import"` spends a step-up (the service checks it); generating does not."""
    _no_store(response)
    return await vault_service.rotate(db, user, account_id, data, request, sid=sid)


@router.post("/vault/export")
async def export_vault(
    request: Request,
    background_tasks: BackgroundTasks,
    user: User = Depends(require_step_up("export")),
    db: AsyncSession = Depends(get_db),
):
    body = await vault_service.export_csv(db, user, request, background_tasks)
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="hunter-vault.csv"',
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
        },
        background=background_tasks,
    )


@router.delete("/vault/accounts/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
async def forget_vault_account(
    account_id: UUID,
    request: Request,
    user: User = Depends(require_step_up("forget")),
    db: AsyncSession = Depends(get_db),
):
    await vault_service.forget(db, user, account_id, request)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- profile, catalog and answers (R10, R11) -----------------------------------------


# The profile carries contact details and the answers carry decrypted
# special-category values, so neither response may be kept by a cache.


@router.get("/setup", response_model=SetupOut)
async def get_setup(
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await setup_service.get_setup(db, user)


@router.get("/profile", response_model=ProfileOut)
async def get_profile(response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    _no_store(response)
    return profile_service.to_out(await profile_service.get_or_create(db, user))


@router.put("/profile", response_model=ProfileOut)
async def put_profile(
    data: ProfileIn,
    request: Request,
    response: Response,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """Turning an automatic mode on spends a step-up (the service checks it,
    R60); every other change does not."""
    _no_store(response)
    return await profile_service.update(db, user, data, sid=sid, request=request)


@router.get("/catalog", response_model=CatalogOut)
async def get_catalog(
    regions: Optional[str] = Query(default=None, max_length=200),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    """Questions for the given regions (comma-separated codes); without the
    parameter, the profile's own regions; with neither, every question."""
    if regions is None:
        codes = list((await profile_service.get_or_create(db, user)).regions or [])
    else:
        codes = [code for code in regions.split(",") if code.strip()][:20]
    questions = catalog.for_regions(codes)
    # The same region-filtered core set the setup checklist and the plan use.
    core_keys = set(answers_service.core_keys_for(codes))
    return CatalogOut(
        version=catalog.load()["version"],
        count=len(questions),
        regions=catalog.normalise_regions(codes),
        questions=[CatalogQuestion(**question, core=question["key"] in core_keys) for question in questions],
    )


@router.get("/answers", response_model=AnswersOut)
async def list_answers(response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    _no_store(response)
    return await answers_service.list_answers(db, user)


@router.put("/answers/{question_key}", response_model=AnswerOut)
async def put_answer(
    data: AnswerIn,
    response: Response,
    question_key: str = Path(min_length=1, max_length=120, pattern=r"^[a-z0-9][a-z0-9_:.-]{0,119}$"),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await answers_service.put_answer(db, user, question_key, data)


# --- documents (R8, R9) ----------------------------------------------------------------


@router.post("/documents", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
async def upload_document(
    file: UploadFile = File(...),
    label: Optional[str] = Form(default=None, max_length=120),
    activate: bool = Form(default=False),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await documents_service.upload(db, user, file, label, activate)


@router.get("/documents", response_model=DocumentsOut)
async def list_documents(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await documents_service.list_documents(db, user)


@router.get("/documents/{document_id}/file")
async def download_document(
    document_id: UUID,
    format: Optional[str] = Query(default=None, pattern=r"^(?i:pdf|docx)$"),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    document = await documents_service.owned(db, user.id, document_id)
    content = document.content
    mime = document.mime
    filename = document.filename

    if format and document.structured:
        from server.services.hunter import render
        from server.services.hunter.documents import ResumeStructure
        struct = ResumeStructure.model_validate(document.structured)
        base_name = filename.rsplit(".", 1)[0]
        fmt = format.lower().strip()
        if fmt == "pdf" and document.mime != "application/pdf":
            content = await asyncio.to_thread(render.render_pdf, struct)
            mime = "application/pdf"
            filename = f"{base_name}.pdf"
        elif fmt == "docx" and document.mime != documents_service.DOCX_MIME:
            content = await asyncio.to_thread(render.render_docx, struct)
            mime = documents_service.DOCX_MIME
            filename = f"{base_name}.docx"

    return Response(
        content=content,
        media_type=mime,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.patch("/documents/{document_id}/target-title", response_model=DocumentOut)
async def update_target_title(
    data: TargetTitleUpdateIn,
    document_id: UUID,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await documents_service.update_target_title(db, user, document_id, data.target_title)


@router.patch("/documents/{document_id}", response_model=DocumentOut)
async def rename_document(
    data: DocumentUpdateIn,
    document_id: UUID,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await documents_service.rename(db, user, document_id, data.label)


@router.post("/documents/{document_id}/activate", response_model=DocumentOut)
async def activate_document(
    document_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await documents_service.activate(db, user, document_id)


@router.post("/documents/{document_id}/parse", response_model=DocumentOut)
async def parse_document(
    document_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    document = await documents_service.owned(db, user.id, document_id)
    if document.kind != "master_resume":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="not_a_master")
    await documents_service.ensure_parsed(db, user, document)
    return documents_service.to_out(document)


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    await documents_service.delete(db, user, document_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- saved searches ----------------------------------------------------------------------


@router.get("/searches", response_model=SearchesOut)
async def list_searches(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await searches_service.list_searches(db, user)


@router.post("/searches", response_model=SearchOut, status_code=status.HTTP_201_CREATED)
async def create_search(
    data: SearchIn,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """An automatic `apply_mode_override` spends an `enable_auto_mode` step-up."""
    return await searches_service.create(db, user, data, sid=sid)


@router.patch("/searches/{search_id}", response_model=SearchOut)
async def patch_search(
    search_id: UUID,
    data: SearchPatch,
    user: User = Depends(require_hunter),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    """Turning an automatic override on spends an `enable_auto_mode` step-up."""
    return await searches_service.patch(db, user, search_id, data, sid=sid)


@router.delete("/searches/{search_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_search(search_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    await searches_service.remove(db, user, search_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- intake, postings and applications (R14-R18) ----------------------------------------


@router.post("/links", response_model=LinkOut, status_code=status.HTTP_201_CREATED)
async def submit_link(
    data: LinkIn, response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """201 for a new posting; 200 with the existing application's status for a
    link Hunter already has."""
    result, created = await postings_service.ingest(db, user, data)
    if not created:
        response.status_code = status.HTTP_200_OK
    return result


@router.get("/postings", response_model=PostingsOut)
async def list_postings(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await postings_service.list_postings(db, user)


@router.get("/applications", response_model=ApplicationsOut)
async def list_applications(
    status_filter: Optional[str] = Query(default=None, alias="status", max_length=24),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    if status_filter is not None and status_filter not in APPLICATION_STATUSES:
        raise HTTPException(status_code=422, detail="unknown_status")
    return await applications_service.list_applications(db, user, status_filter)


@router.get("/applications/{application_id}", response_model=ApplicationDetailOut)
async def get_application(
    application_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.detail(db, user, application_id)


@router.post("/applications/{application_id}/tailor", response_model=ApplicationDetailOut)
async def tailor_application(
    application_id: UUID, data: TailorIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.tailor_application(db, user, application_id, data)


@router.post("/applications/{application_id}/outreach", response_model=OutreachDrafts)
async def generate_outreach(
    application_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Generates or regenerates the 3 multi-channel outreach drafts for an application."""
    return await applications_service.generate_application_outreach(db, user, application_id)


@router.post("/applications/{application_id}/approve", response_model=ApplicationDetailOut)
async def approve_application(
    application_id: UUID, data: ApproveIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.approve(db, user, application_id, data)


@router.post("/applications/{application_id}/employer-switch", response_model=ApplicationDetailOut)
async def employer_switch(
    application_id: UUID, data: EmployerSwitchIn, user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    """Spec 2026-10-28, R14: a late LinkedIn or Indeed application onto the
    employer's own posting the match found; 409 `invalid_transition` otherwise."""
    return await applications_service.employer_switch(db, user, application_id, data)


@router.post("/applications/{application_id}/applied", response_model=ApplicationDetailOut)
async def mark_applied(
    application_id: UUID, data: AppliedIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.mark_applied(db, user, application_id, data)


@router.post("/applications/{application_id}/outcome", response_model=ApplicationDetailOut)
async def record_outcome(
    application_id: UUID, data: OutcomeIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.record_outcome(db, user, application_id, data)


@router.post("/applications/{application_id}/skip", response_model=ApplicationDetailOut)
async def skip_application(
    application_id: UUID, data: SkipIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.skip(db, user, application_id, data)


@router.post("/applications/bulk-skip", response_model=BulkSkipOut)
async def bulk_skip_applications(
    data: BulkSkipIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await applications_service.bulk_skip(db, user, data)


@router.post("/applications/{application_id}/fetch-jd", response_model=FetchJdOut)
async def fetch_job_description(
    application_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Re-attempts fetching the job description for a stalled application."""
    return await applications_service.fetch_job_description(db, user, application_id)


@router.post("/enrich", response_model=EnrichOut)
async def enrich_jobs(
    data: Optional[EnrichIn] = None,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    app_id = data.application_id if data else None
    limit = data.limit if data else None
    return await enrichment_service.enrich_batch(db, user, app_id=app_id, limit=limit)


# --- mail (R22-R24) -------------------------------------------------------------------------


@router.get("/mail", response_model=MailStatusOut)
async def mail_status(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await mail_connect.get_status(db, user)


@router.delete("/mail", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_mail(request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    await mail_connect.disconnect(db, user.id, reason="user", request=request)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/mail/google/start", response_model=GoogleStartOut)
async def start_google_oauth(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    response.headers["Cache-Control"] = "no-store"
    return await mail_connect.google_start(db, user, response)


@callback_router.get("/mail/oauth/google/callback", include_in_schema=True)
async def google_oauth_callback(
    request: Request,
    code: Optional[str] = Query(default=None, max_length=2048),
    state: Optional[str] = Query(default=None, max_length=256),
    error: Optional[str] = Query(default=None, max_length=256),
    db: AsyncSession = Depends(get_db),
):
    """The one Hunter route without a bearer token (spec §5): bound to the
    browser that started the flow by its transaction cookie, the single-use
    state and the account's own verified address."""
    return await mail_connect.google_callback(db, request, code, state, error)


@router.post("/mail/imap", response_model=MailStatusOut)
async def connect_imap(
    data: ImapIn, request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await mail_connect.connect_imap(db, user, data, request)


@router.post("/mail/forward", response_model=ForwardOut, status_code=status.HTTP_201_CREATED)
async def issue_forward_address(
    request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await mail_connect.issue_forward(db, user, request)


@router.get("/mail/messages", response_model=MailMessagesOut)
async def list_mail_messages(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await mail_sync.list_messages(db, user)


@router.get("/suggestions", response_model=SuggestionsOut)
async def list_suggestions(user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await suggestions_service.list_suggestions(db, user)


@router.post("/suggestions/{suggestion_id}/approve", response_model=SuggestionOut)
async def approve_suggestion(
    suggestion_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await suggestions_service.approve(db, user, suggestion_id)


@router.post("/suggestions/{suggestion_id}/decline", response_model=SuggestionOut)
async def decline_suggestion(
    suggestion_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await suggestions_service.decline(db, user, suggestion_id)


# --- metrics (R25) ------------------------------------------------------------------------------


@router.get("/metrics", response_model=MetricsOut)
async def get_metrics(
    days: int = Query(default=30, ge=1, le=365),
    start_date: Optional[date] = Query(default=None),
    end_date: Optional[date] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await metrics_service.metrics(
        db, user, days=days, start_date=start_date, end_date=end_date
    )


# --- Microsoft Graph mail (R75) --------------------------------------------------------------


@router.post("/mail/microsoft/start", response_model=MicrosoftStartOut)
async def start_microsoft_oauth(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    response.headers["Cache-Control"] = "no-store"
    return await mail_connect.microsoft_start(db, user, response)


@callback_router.get("/mail/oauth/microsoft/callback", include_in_schema=True)
async def microsoft_oauth_callback(
    request: Request,
    code: Optional[str] = Query(default=None, max_length=4096),
    state: Optional[str] = Query(default=None, max_length=256),
    error: Optional[str] = Query(default=None, max_length=256),
    db: AsyncSession = Depends(get_db),
):
    """The second Hunter route without a bearer token (spec §2.1a): bound to
    the browser that started the flow by its transaction cookie, the
    single-use state, the PKCE verifier and the account's own address."""
    return await mail_connect.microsoft_callback(db, request, code, state, error)
