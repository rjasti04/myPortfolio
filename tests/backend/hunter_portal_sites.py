"""The Phase-3 portal fixtures, served at real-looking tenant hosts (R97-R99).

`PortalSite` answers every request the job's guard lets through from
`tests/backend/fixtures/hunter_portals/<vendor>/`: the posting, the apply flow
(sign-in, then the stages), the account sign-in and create-account page, the
verification landing (SuccessFactors) and the candidate home, plus the JSON
endpoints the shared fixture script (`portal.js`) posts to. Each vendor's pages
use the selectors its adapter module declares, modelled from that vendor's
public candidate UI; none was captured from, or checked against, a live
tenant.

`PortalBroker` extends `WorkdayBroker` (the S22 contract) with S27's Phase-3
behaviour: an email-code account's `portal_credentials` has no password but
still spends the attempt, `portal_account_created` moves a vendor without mail
verification straight to `active`, `mail_code('otp')` answers only inside a
spent attempt, and `portal_status_rows` records MyGreenhouse's rows.
"""

import html
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional
from urllib.parse import parse_qsl, urlsplit

from server.hunter_worker import drivers
from server.hunter_worker.broker_client import BrokerError
from tests.backend.hunter_workday_site import EMAIL, PASSWORD, WorkdayBroker

FIXTURES = Path(__file__).parent / "fixtures" / "hunter_portals"
STATIC = "/fixture-static/portal.js"
CODE = "482913"
CONSENT = "I have read and accept the Candidate Privacy Policy and the Terms of Use."
AGREEMENT = "I certify that the information in this application is true and complete."
RECAPTCHA = (
    '<div id="captcha"><iframe title="reCAPTCHA" width="304" height="78" '
    'src="https://www.google.com/recaptcha/api2/anchor?k=fixture&amp;size=normal"></iframe></div>'
)


@dataclass(frozen=True)
class Layout:
    """One vendor's tenant: hosts, the posting, the account row's columns and the fixture endpoints."""

    vendor: str
    host: str
    apply_url: Optional[str]
    account: dict
    api: str
    submit_path: Optional[str] = None
    requisition: Optional[str] = None
    verify_link: Optional[str] = None
    stage_ids: tuple = ()

    @property
    def origin(self) -> str:
        return f"https://{self.host}"

    @property
    def driver(self):
        return drivers.driver_for(self.vendor)

    @property
    def base(self) -> str:
        return self.driver.account_base(self.account)

    @property
    def flow_url(self) -> Optional[str]:
        return self.driver.profile.flow_url(self.apply_url) if self.apply_url else None

    @property
    def login_url(self) -> str:
        return self.driver.login_url(self.base)

    @property
    def home_url(self) -> str:
        return self.driver.profile.home_url(self.base)


def _account(host: str, **values) -> dict:
    return {"tenant_host": host, "site_path": None, "tenant_id": None, "login_url": None,
            "company_name": "Acme Robotics", **values}


LAYOUTS: dict[str, Layout] = {
    "icims": Layout(
        "icims", "careers-acme.icims.com", "https://careers-acme.icims.com/jobs/12345/software-engineer/job",
        _account("careers-acme.icims.com"), "/jobs/fixture-api",
        submit_path="/jobs/12345/software-engineer/apply/submit", requisition="12345",
        stage_ids=("contact", "resume", "questions", "eeo"),
    ),
    "successfactors": Layout(
        "successfactors", "career5.successfactors.com",
        "https://career5.successfactors.com/career?company=acmecorp&career_job_req_id=4711&career_ns=job_listing",
        _account("career5.successfactors.com", tenant_id="acmecorp"), "/career/xhr",
        submit_path="/career/xhr/submitApplication", requisition="4711",
        verify_link="https://career5.successfactors.com/career?company=acmecorp&career_ns=activate&token=VERIFY-4471",
        stage_ids=("profile", "attachments", "questions", "eeo"),
    ),
    "taleo": Layout(
        "taleo", "acme.taleo.net", "https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123",
        _account("acme.taleo.net", site_path="ex"), "/careersection/ex/fixture-api",
        submit_path="/careersection/ex/jobapply/submit", requisition="2400123",
        stage_ids=("personalInfo", "attachments", "questionnaire", "diversity"),
    ),
    "oracle": Layout(
        "oracle", "eeho.fa.us2.oraclecloud.com",
        "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/98765",
        _account("eeho.fa.us2.oraclecloud.com", site_path="CX_1", tenant_id="eeho"),
        "/hcmRestApi/resources/latest/fixture",
        submit_path="/hcmRestApi/resources/latest/recruitingCEJobApplications", requisition="98765",
        stage_ids=("contactInfo", "experience", "questions", "diversity"),
    ),
    "mygreenhouse": Layout(
        "mygreenhouse", "my.greenhouse.io", None, _account("my.greenhouse.io", company_name=None), "/fixture-api",
    ),
}
HOME_ROWS = [
    ("Software Engineer", "R-1", "Interview"),
    ("Data Engineer", "R-2", "Not Selected"),
]
MYGREENHOUSE_ROWS = [
    {"company": "Acme Robotics", "title": "Software Engineer", "status": "Interviewing",
     "url": "https://job-boards.greenhouse.io/acme/jobs/4012345"},
    {"company": "Initech", "title": "Platform Engineer", "status": "Application submitted"},
]


def _read(vendor: str, name: str) -> str:
    return (FIXTURES / vendor / name).read_text(encoding="utf-8")


def _matches(url: Optional[str], host: str, path: str, query: dict) -> bool:
    if not url:
        return False
    target = urlsplit(url)
    if (target.hostname or "").lower() != host or target.path != path:
        return False
    return set(parse_qsl(target.query)) <= set(query.items())


@dataclass
class PortalSite:
    """One vendor tenant's fixture site for one test.

    `scenario`: `success`, `unknown_stage`, `captcha` (the posting shows one),
    `login_captcha`, `mfa` (a second factor after the password), `bad_password`,
    `iframe_login` (the sign-in form only in a cross-origin frame), and for the
    email-code vendors `code_rejected`, `code_mfa` (a second factor after the
    code) and `password_prompt` (a password where the code should be)."""

    vendor: str
    scenario: str = "success"
    consent: str = CONSENT
    agreement: str = AGREEMENT
    home_rows: list = field(default_factory=lambda: list(HOME_ROWS))
    posts: list = field(default_factory=list)
    logins: list = field(default_factory=list)
    codes: list = field(default_factory=list)

    @property
    def layout(self) -> Layout:
        return LAYOUTS[self.vendor]

    def posted(self, suffix: str) -> list[dict]:
        return [json.loads(body or b"{}") for _host, path, body in self.posts if path.endswith(suffix)]

    def submitted(self) -> list:
        return [entry for entry in self.posts if entry[1] == self.layout.submit_path]

    def _config(self) -> str:
        site = json.loads(_read(self.vendor, "site.json"))
        config = {**site["config"], "api": self.layout.api, "submit": self.layout.submit_path or "",
                  "home": self.layout.home_url}
        return json.dumps(config).replace("</", "<\\/")

    def _page(self, title: str, content: str, *, stages: str = "", extra: str = "") -> str:
        return (
            f"<!doctype html><html><head><title>{title}</title></head><body><main id=\"app\">{content}</main>"
            f"{extra}{stages}<script id=\"portal-config\" type=\"application/json\">{self._config()}</script>"
            f"<script src=\"{STATIC}\"></script></body></html>"
        )

    def _sign_in(self) -> str:
        return "" if self.scenario == "iframe_login" else _read(self.vendor, "signin.html")

    def _extra(self) -> str:
        if self.scenario == "iframe_login":
            return '<iframe width="420" height="320" src="https://evil.example/login"></iframe>'
        return ""

    def render_flow(self) -> str:
        stages = (
            _read(self.vendor, "stages.html")
            .replace("{{UNKNOWN}}", _read(self.vendor, "unknown_stage.html") if self.scenario == "unknown_stage" else "")
            .replace("{{AGREEMENT}}", html.escape(self.agreement))
        )
        return self._page("Apply", self._sign_in(), stages=stages, extra=self._extra())

    def render_login(self) -> str:
        create = ""
        if (FIXTURES / self.vendor / "create.html").exists():
            create = _read(self.vendor, "create.html").replace("{{CONSENT}}", html.escape(self.consent))
        return self._page("Sign In", self._sign_in() + create, extra=self._extra())

    def render_home(self) -> str:
        row = json.loads(_read(self.vendor, "site.json"))["row"]
        if self.vendor == "mygreenhouse":
            rows = "".join(
                row.format(
                    company=html.escape(item["company"]), title=html.escape(item["title"]),
                    status=html.escape(item["status"]),
                    link=(f'<a data-test="job-link" href="{html.escape(item["url"])}">View job</a>'
                          if item.get("url") else ""),
                )
                for item in MYGREENHOUSE_ROWS
            )
        else:
            rows = "".join(
                row.format(title=html.escape(title), ref=html.escape(ref), status=html.escape(status))
                for title, ref, status in self.home_rows
            )
        return self._page("My applications", _read(self.vendor, "home.html").replace("{{ROWS}}", rows))

    def _login(self, data: dict) -> dict:
        self.logins.append(data)
        if self.scenario == "login_captcha":
            return {"captcha": True}
        if self.layout.driver.email_code:
            if data.get("email") != EMAIL:
                return {"error": True}
            return {"password": True} if self.scenario == "password_prompt" else {"code": True}
        if self.scenario == "mfa":
            return {"mfa": True}
        ok = data.get("email") == EMAIL and data.get("password") == PASSWORD
        return {"ok": True} if ok and self.scenario != "bad_password" else {"error": True}

    def _code(self, data: dict) -> dict:
        self.codes.append(data.get("code"))
        if self.scenario == "code_rejected" or data.get("code") != CODE:
            return {"error": True}
        if self.scenario == "code_mfa":
            return {"mfa": True}
        return {"ok": True}

    async def respond(self, route: Any, request: Any) -> bool:
        parts = urlsplit(request.url)
        host, path, method = (parts.hostname or "").lower(), parts.path, request.method
        query = dict(parse_qsl(parts.query))
        layout = self.layout
        content_type, status, body = "text/html", 200, ""
        if host == "evil.example":
            body = (f"<!doctype html><title>Sign In</title><body>{_read(self.vendor, 'signin.html')}</body>")
        elif host != layout.host:
            body = "<!doctype html><title>frame</title>"
        elif path == STATIC:
            content_type, body = "application/javascript", (FIXTURES / "portal.js").read_text(encoding="utf-8")
        elif method == "POST" and (path == layout.submit_path or path.startswith(layout.api + "/")):
            sent = request.post_data_buffer or b""
            self.posts.append((host, path, sent))
            content_type = "application/json"
            data = json.loads(sent or b"{}")
            if path == layout.api + "/login":
                body = json.dumps(self._login(data))
            elif path == layout.api + "/code":
                body = json.dumps(self._code(data))
            elif path == layout.api + "/createAccount":
                body = json.dumps({"ok": bool(data.get("email")) and bool(data.get("password"))})
            else:
                body = json.dumps({"ok": True})
        elif method != "GET":
            status, body = 405, "{}"
        elif _matches(layout.flow_url, host, path, query):
            body = self.render_flow()
        elif _matches(layout.apply_url, host, path, query):
            posting = _read(self.vendor, "posting.html")
            body = self._page("Software Engineer", posting, extra=RECAPTCHA if self.scenario == "captcha" else "")
        elif _matches(layout.login_url, host, path, query):
            body = self.render_login()
        elif _matches(layout.home_url, host, path, query):
            body = self.render_home()
        elif _matches(layout.verify_link, host, path, query):
            body = self._page("Account activated", _read(self.vendor, "verify.html"))
        else:
            status, body = 404, "<!doctype html><title>Not found</title>"
        await route.fulfill(status=status, content_type=content_type, body=body)
        return True


@dataclass
class PortalBroker(WorkdayBroker):
    """The broker's Phase-3 portal ops for one account (S27's handoff)."""

    vendor: str = "icims"
    otps: list = field(default_factory=list)
    status_rows: list = field(default_factory=list)
    spent: bool = False

    def __post_init__(self):
        super().__post_init__()
        self.tenant_host = LAYOUTS[self.vendor].host

    async def portal_credentials(self, subject, token, purpose, origin) -> dict:
        if not drivers.driver_for(self.vendor).email_code:
            reply = await super().portal_credentials(subject, token, purpose, origin)
            self.spent = purpose == "login"
            return reply
        self.calls.append(("portal_credentials", purpose, origin))
        if origin != f"https://{self.tenant_host}":
            raise BrokerError("origin_mismatch")
        if purpose != "login":
            raise BrokerError("not_available")
        if self.state != "active" or self.failures:
            raise BrokerError("login_blocked")
        self.failures += 1  # spent before the reply, password or not (R72, R96)
        self.spent = True
        return {"login_email": EMAIL, "username": None, "password": None}

    async def portal_account_created(self, subject, token, details_used) -> dict:
        await super().portal_account_created(subject, token, details_used)
        if not drivers.driver_for(self.vendor).verify_by_mail:
            self.state = "active"
        return {"state": self.state}

    async def mail_code(self, *args) -> dict:
        kind, origin_host = args[-2], args[-1]
        if kind != "otp":
            return await super().mail_code(*args)
        self.calls.append(("mail_code", kind, origin_host))
        if not self.spent:
            raise BrokerError("not_available")
        if origin_host != self.tenant_host:
            raise BrokerError("code_host_mismatch")
        if self.otps:
            return {"found": True, "kind": "otp", "value": self.otps.pop(0)}
        return {"found": False}

    async def portal_status_rows(self, subject, token, rows) -> dict:
        self.calls.append(("portal_status_rows", len(rows)))
        self.status_rows.extend(rows)
        return {"rows": len(rows), "matched": 1, "suggested": 1}
