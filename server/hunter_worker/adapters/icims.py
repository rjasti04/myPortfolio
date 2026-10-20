"""iCIMS candidate portals (R97). **Experimental.**

A career site is `careers-{company}.icims.com` (any single label under
`icims.com` except iCIMS's own sites, `portal_vendors`). Postings are
`/jobs/{id}/{slug}/job`; the apply flow, the sign-in and the candidate
dashboard are the same host's pages, which iCIMS normally frames with
`?in_iframe=1` - the worker opens that URL itself, so the form is the main
frame it may type into. One account per host (`icims:{host}:`), created by the
worker (R70) and active at once: iCIMS sends no verification mail.

Every selector and path here models iCIMS's public candidate UI as
documented; none was run against a live tenant.
"""

import re
from typing import Optional
from urllib.parse import urlsplit

from server.hunter_worker.adapters.portal import PortalAdapter, PortalProfile

_JOB = re.compile(r"^/jobs/(\d{1,12})(?:/|$)")


def account_base(account: dict) -> Optional[str]:
    host = (account.get("tenant_host") or "").lower()
    return f"https://{host}" if host else None


def flow_url(apply_url: str) -> str:
    parts = urlsplit(apply_url)
    path = re.sub(r"/job/?$", "", parts.path.rstrip("/"))
    return f"https://{parts.hostname}{path}/login?in_iframe=1"


def requisition_from_url(url: str) -> Optional[str]:
    found = _JOB.match(urlsplit(url).path)
    return found.group(1) if found else None


PROFILE = PortalProfile(
    vendor="icims",
    sign_in_form="#iCIMS_LoginForm",
    email="input[name='email']",
    password="input[name='password']",
    sign_in_submit="button#iCIMS_LoginSubmit",
    create_link="a#iCIMS_CreateAccountLink",
    create_form="#iCIMS_CreateAccountForm",
    create_email="input[name='email']",
    create_password="input[name='password']",
    create_verify_password="input[name='passwordConfirm']",
    create_checkbox="input[name='privacyConsent']",
    create_submit="button#iCIMS_CreateAccountSubmit",
    created=("#iCIMS_AccountCreated",),
    login_errors=(".iCIMS_ErrorMessage",),
    mfa=("#iCIMS_TwoFactor", "input[autocomplete='one-time-code']"),
    posting=".iCIMS_JobHeaderGroup",
    closed=(".iCIMS_JobNotAvailable",),
    closed_text=re.compile(r"(job|position) (is )?no longer (available|open)", re.I),
    requisition="#iCIMS_JobRequisitionId",
    stage="section[data-icims-step]",
    stage_attr="data-icims-step",
    stages={
        "contact": "contact_information", "resume": "resume", "questions": "screening_questions",
        "eeo": "voluntary_disclosures", "review": "review",
    },
    special_stages=frozenset({"voluntary_disclosures"}),
    question=".iCIMS_FieldRow",
    resume_inputs=("input[type=file][name='resume']",),
    next="button.iCIMS_NextButton",
    submit="button#iCIMS_SubmitApplication",
    stage_errors=(".iCIMS_StepError",),
    confirmation=("#iCIMS_ApplicationConfirmation",),
    submit_path=re.compile(r"^/jobs/\d+/[^/]+/apply/submit$"),
    home="#iCIMS_CandidateDashboard",
    home_row="tr.iCIMS_ApplicationRow",
    home_cells=(("title", "td.iCIMS_JobTitle", ""), ("ref", "td.iCIMS_JobId", ""), ("status", "td.iCIMS_Status", "")),
    # iCIMS's static content; declared, never discovered (and never a tenant: `cdn` is excluded).
    asset_hosts=frozenset({"cdn.icims.com"}),
    account_base=account_base,
    login_url=lambda base: base + "/jobs/login?in_iframe=1",
    home_url=lambda base: base + "/jobs/candidate/dashboard?in_iframe=1",
    flow_url=flow_url,
    requisition_from_url=requisition_from_url,
)

ADAPTER = PortalAdapter(PROFILE)
