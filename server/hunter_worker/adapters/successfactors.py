"""SAP SuccessFactors career sites (R97). **Experimental.**

A career site is `careerN.successfactors.com` (or the `sapsf` / `.eu` data
centres) keyed by its `company` query parameter: one account per host plus
company (`successfactors:{host}:{company}`; the row's `tenant_id`). Postings
are `/career?company=...&career_job_req_id=...&career_ns=job_listing`, and the
site's other pages are the same path with another `career_ns`. The worker
creates the account (R70) and opens the activation link the site mails
(R71).

Because the host is shared, every check that binds a page to the tenant -
before each credential, each consent tick, each stage fill, advance and the
final submit, and before a mailed link is opened - also requires the page's
`company` to be the account's (`PortalProfile.tenant_matches`).

Every selector and page here models SuccessFactors' public candidate UI as
documented; none was run against a live tenant.
"""

import re
from typing import Optional
from urllib.parse import parse_qs, quote, urlencode, urlsplit

from server.hunter_worker.adapters.portal import PortalAdapter, PortalProfile


def _query(url: str) -> dict:
    return {key: values[0] for key, values in parse_qs(urlsplit(url).query).items() if values}


def account_base(account: dict) -> Optional[str]:
    host = (account.get("tenant_host") or "").lower()
    company = (account.get("tenant_id") or "").strip()
    return f"https://{host}/career?company={quote(company, safe='')}" if host and company else None


def flow_url(apply_url: str) -> str:
    parts, query = urlsplit(apply_url), _query(apply_url)
    kept = {key: query[key] for key in ("company", "career_job_req_id") if key in query}
    return f"https://{parts.hostname}/career?" + urlencode({**kept, "career_ns": "job_application"})


def requisition_from_url(url: str) -> Optional[str]:
    value = _query(url).get("career_job_req_id", "")
    return value if re.fullmatch(r"[A-Za-z0-9-]{1,40}", value) else None


PROFILE = PortalProfile(
    vendor="successfactors",
    sign_in_form="form#sfLoginForm",
    email="input[name='username']",
    password="input[name='password']",
    sign_in_submit="button#sfLoginButton",
    create_link="a#sfCreateAccountLink",
    create_form="form#sfCreateAccountForm",
    create_email="input[name='email']",
    create_password="input[name='password']",
    create_verify_password="input[name='confirmPassword']",
    create_checkbox="input[name='dataPrivacyConsent']",
    create_submit="button#sfCreateAccountButton",
    created=("#sfActivationPending",),
    verified=("#sfAccountActivated",),
    login_errors=(".sfMessageError",),
    mfa=("#sfTwoFactorAuth", "input[autocomplete='one-time-code']"),
    posting="#sfJobDetail",
    closed=("#sfJobNotFound",),
    closed_text=re.compile(r"(job|position) (requisition )?(is )?no longer (available|posted)", re.I),
    requisition="#sfJobReqId",
    stage="div[data-sf-step]",
    stage_attr="data-sf-step",
    stages={
        "profile": "profile_information", "attachments": "resume", "questions": "questionnaire",
        "eeo": "equal_employment", "review": "review",
    },
    special_stages=frozenset({"equal_employment"}),
    question=".sfField",
    resume_inputs=("input[type=file][name='resumeUpload']",),
    next="button.sfNextButton",
    submit="button#sfApplyButton",
    stage_errors=(".sfStepError",),
    confirmation=("#sfApplicationConfirmation",),
    submit_path=re.compile(r"^/career/xhr/submitApplication$"),
    home="#sfMyApplications",
    home_row="tr.sfApplicationRow",
    home_cells=(("title", "td.sfJobTitle", ""), ("ref", "td.sfReqId", ""), ("status", "td.sfStatus", "")),
    # The career sites' static content (`rmkcdn`, never a career host by the registry's rule).
    asset_hosts=frozenset({"rmkcdn.successfactors.com"}),
    account_base=account_base,
    login_url=lambda base: base + "&career_ns=login",
    home_url=lambda base: base + "&career_ns=job_application_list",
    flow_url=flow_url,
    requisition_from_url=requisition_from_url,
    # One host serves every customer of a data centre: the tenant is host plus `company` (W2).
    tenant_param="company",
)

ADAPTER = PortalAdapter(PROFILE)
