"""Oracle Recruiting Cloud candidate experience (R97, R98). **Experimental.**

A career site is `{pod}.fa.{region}.oraclecloud.com/hcmUI/CandidateExperience/
{lang}/sites/{site}/...` - the host alone is any Oracle Cloud service, so the
registry's path marker decides. One account per host plus site
(`oracle:{host}:{site}`; the row's `site_path`), made `active` at approval
with no secret: the candidate signs in with an email and the one-time code
the site mails to it (R98), which the worker reads only through the broker's
`mail_code('otp', host)`. Hunter never creates an Oracle account.

Every selector and page here models Oracle's public candidate UI as
documented; none was run against a live tenant.
"""

import re
from typing import Optional
from urllib.parse import quote, urlsplit

from server.hunter_worker.adapters.portal import PortalAdapter, PortalProfile

MARKER = "/hcmUI/CandidateExperience/"
_SITE = re.compile(r"/hcmUI/CandidateExperience/[A-Za-z-]{2,10}/sites/([A-Za-z0-9_-]{1,60})(?:/|$)")
_JOB = re.compile(r"/(?:job|requisitions/preview)/(\d{1,15})(?:/|$)")


def account_base(account: dict) -> Optional[str]:
    host = (account.get("tenant_host") or "").lower()
    site = (account.get("site_path") or "").strip("/")
    return f"https://{host}{MARKER}en/sites/{quote(site, safe='')}" if host and site else None


def flow_url(apply_url: str) -> str:
    parts = urlsplit(apply_url)
    return f"https://{parts.hostname}{parts.path.rstrip('/')}/apply"


def requisition_from_url(url: str) -> Optional[str]:
    found = _JOB.search(urlsplit(url).path)
    return found.group(1) if found else None


def site_of(url: str) -> Optional[str]:
    found = _SITE.search(urlsplit(url).path)
    return found.group(1) if found else None


PROFILE = PortalProfile(
    vendor="oracle",
    sign_in_form="form[data-qa='applyFlowEmailForm']",
    email="input#primary-email-0",
    sign_in_submit="button[data-qa='applyFlowEmailNext']",
    login_errors=(".input-row__validation-message--error", "[data-qa='pinVerificationError']"),
    # A second factor after the code: the bot stops.
    mfa=("[data-qa='twoStepVerification']",),
    password_prompt=("input[type='password']",),
    code_input="input[data-qa='pinCodeInput']",
    code_submit="button[data-qa='pinCodeVerify']",
    posting="[data-qa='jobDetailsHeader']",
    closed=("[data-qa='jobNotAvailable']",),
    closed_text=re.compile(r"(job|position) (is )?no longer (available|accepting applications)", re.I),
    requisition="[data-qa='jobRequisitionId']",
    stage="section[data-qa-step]",
    stage_attr="data-qa-step",
    stages={
        "contactInfo": "contact_information", "experience": "resume", "questions": "application_questions",
        "diversity": "diversity", "esign": "review",
    },
    special_stages=frozenset({"diversity"}),
    question=".apply-flow-field",
    resume_inputs=("input[type=file][name='resume']",),
    next="button[data-qa='applyFlowNext']",
    submit="button[data-qa='applyFlowSubmit']",
    stage_errors=("[data-qa='applyFlowErrors']",),
    confirmation=("[data-qa='applicationConfirmation']",),
    submit_path=re.compile(r"^/hcmRestApi/resources/[^/]+/recruitingCEJobApplications$"),
    home="[data-qa='myApplications']",
    home_row="li[data-qa='applicationItem']",
    home_cells=(("title", "[data-qa='jobTitle']", ""), ("ref", "[data-qa='jobId']", ""),
                ("status", "[data-qa='applicationStatus']", "")),
    # Oracle JET's static content; declared, never discovered.
    asset_hosts=frozenset({"static.oracle.com"}),
    account_base=account_base,
    login_url=lambda base: base + "/my-profile/sign-in",
    home_url=lambda base: base + "/my-profile",
    flow_url=flow_url,
    requisition_from_url=requisition_from_url,
)

ADAPTER = PortalAdapter(PROFILE)
