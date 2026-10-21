"""Oracle Taleo career sections (R97). **Experimental.**

A career site is `{tenant}.taleo.net/careersection/{section}/...`: one account
per host plus career section (`taleo:{host}:{section}`; the row's
`site_path`). Postings are `jobdetail.ftl?job=...`, the apply flow
`jobapply.ftl?job=...`, and the candidate's submissions `mysubmissions.ftl`.
The worker creates the account (R70), which is active at once: Taleo sends
no verification mail.

Every selector and page here models Taleo's public candidate UI as
documented; none was run against a live tenant.
"""

import re
from typing import Optional
from urllib.parse import parse_qs, quote, urlsplit

from server.hunter_worker.adapters.portal import PortalAdapter, PortalProfile

_SECTION = re.compile(r"^/careersection/([A-Za-z0-9_.-]{1,60})/")


def account_base(account: dict) -> Optional[str]:
    host = (account.get("tenant_host") or "").lower()
    section = (account.get("site_path") or "").strip("/")
    return f"https://{host}/careersection/{quote(section, safe='')}" if host and section else None


def flow_url(apply_url: str) -> str:
    parts = urlsplit(apply_url)
    path = parts.path.replace("/jobdetail.ftl", "/jobapply.ftl")
    return f"https://{parts.hostname}{path}" + (f"?{parts.query}" if parts.query else "")


def requisition_from_url(url: str) -> Optional[str]:
    values = parse_qs(urlsplit(url).query).get("job") or [""]
    return values[0] if re.fullmatch(r"[A-Za-z0-9-]{1,40}", values[0]) else None


def section_of(url: str) -> Optional[str]:
    found = _SECTION.match(urlsplit(url).path)
    return found.group(1) if found else None


PROFILE = PortalProfile(
    vendor="taleo",
    sign_in_form="form#ftlform-login",
    email="input[name='dialogTemplate-dialogForm-login-name1']",
    password="input[name='dialogTemplate-dialogForm-login-password']",
    sign_in_submit="button#dialogTemplate-dialogForm-login-defaultCmd",
    create_link="a#dialogTemplate-dialogForm-login-register",
    create_form="form#ftlform-register",
    create_email="input[name='email']",
    create_password="input[name='password']",
    create_verify_password="input[name='passwordConfirm']",
    create_checkbox="input[name='legalAgreement']",
    create_submit="button#ftlform-register-submit",
    created=("#accountCreatedMessage",),
    login_errors=(".errorMessage",),
    mfa=("#twoStepVerification", "input[autocomplete='one-time-code']"),
    posting="#requisitionDescriptionInterface",
    closed=("#jobNoLongerAvailable",),
    closed_text=re.compile(r"(job|position) (is )?no longer (available|accepting applications)", re.I),
    requisition="#requisitionNumber",
    stage="div[data-taleo-page]",
    stage_attr="data-taleo-page",
    stages={
        "personalInfo": "personal_information", "attachments": "resume", "questionnaire": "questionnaire",
        "diversity": "diversity", "review": "review",
    },
    special_stages=frozenset({"diversity"}),
    question=".editablesection-field",
    resume_inputs=("input[type=file][name='attachment']",),
    next="button#et-ef-content-ftf-saveContinueCmdBottom",
    submit="button#et-ef-content-ftf-submitCmdBottom",
    stage_errors=(".errorMessage",),
    confirmation=("#thankYouMessage",),
    submit_path=re.compile(r"^/careersection/[^/]+/jobapply/submit$"),
    home="#mySubmissions",
    home_row="tr.submission",
    home_cells=(("title", "td.title", ""), ("ref", "td.reqNumber", ""), ("status", "td.status", "")),
    asset_hosts=frozenset(),
    account_base=account_base,
    login_url=lambda base: base + "/login.ftl",
    home_url=lambda base: base + "/mysubmissions.ftl",
    flow_url=flow_url,
    requisition_from_url=requisition_from_url,
)

ADAPTER = PortalAdapter(PROFILE)
