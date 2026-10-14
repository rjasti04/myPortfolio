"""The Workday fixtures, served at a real-looking tenant host (R70-R74).

`WorkdaySite` answers every request the job's guard lets through from
`tests/backend/fixtures/hunter_forms/workday/`: the posting, the apply flow
(sign-in, then the stages), the sign-in and create-account page, the
verification landing and Candidate Home, plus the CXS-style JSON endpoints the
fixture script posts to. The pages approximate Workday's public candidate UI
by its `data-automation-id`s; none was captured from, or checked against, a
live tenant.

`WorkdayBroker` is a fake of the broker's Workday contract (R52, R70-R72) as
the S22 brief states it: origin-checked credentials, one login attempt that
must be reported, and `mail_code` returning a queued link.
"""

import html
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlsplit

from server.hunter_worker.broker_client import BrokerError
from tests.backend.hunter_form_site import FakeBroker

FIXTURES = Path(__file__).parent / "fixtures" / "hunter_forms" / "workday"
HOST = "acme.wd5.myworkdayjobs.com"
OTHER_HOST = "acmee.wd1.myworkdayjobs.com"
ORIGIN = f"https://{HOST}"
SITE = "/en-US/External"
BASE = ORIGIN + SITE
JOB_PATH = f"{SITE}/job/Austin-TX/Software-Engineer_R-12345"
APPLY_URL = ORIGIN + JOB_PATH
FLOW_PATH = JOB_PATH + "/apply/applyManually"
API = "/wday/cxs/acme/External"
SUBMIT_PATH = API + "/applyManually/submit"
REQUISITION = "R-12345"
EMAIL = "ada.portal@example.com"
PASSWORD = "PORTAL-PASSWORD-9931-xyz"
VERIFY_PATH = f"{SITE}/activate/0b5f7c1e"
VERIFY_LINK = ORIGIN + VERIFY_PATH + "?token=VERIFY-TOKEN-4471"
CONSENT = (
    "Yes, I have read and consent to the Terms and Conditions and the Candidate Privacy Statement."
)
AGREEMENT = "I have read and agree to the application terms and conditions."
UNKNOWN_STAGE = (
    '<template data-stage="applyFlowAssessmentPage"><section data-automation-id="applyFlowAssessmentPage">'
    '<h2>Assessment</h2><div data-automation-id="formField-q"><label for="aq">Describe a project*</label>'
    '<textarea id="aq" name="aq" required></textarea></div>'
    '<div data-automation-id="errorBanner" hidden>Errors Found</div>'
    '<button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button>'
    '</section></template>'
)
RECAPTCHA = (
    '<div id="captcha"><iframe title="reCAPTCHA" width="304" height="78" '
    'src="https://www.google.com/recaptcha/api2/anchor?k=fixture&amp;size=normal"></iframe></div>'
)
HOME_ROWS = [
    ("Software Engineer", REQUISITION, "Interview"),
    ("Data Engineer", "R-20001", "Not Selected"),
    ("Platform Engineer", "R-30003", "Under Consideration"),
    ("Site Reliability Engineer", "R-40004", "Offer Extended"),
]
# The review stage's own copy, which reads like a confirmation but is not one.
REVIEW_COPY = " Thank you for applying to Acme. Your application submitted so far is saved as a draft."
ANSWERS = {
    "How Did You Hear About Us?": "Job Board",
    "Why do you want to work here?": "SECRET-ANSWER-7731",
    "Are you legally authorized to work in the United States?": "Yes",
    "What are your salary expectations?": "SECRET-SALARY-151k",
}


def _read(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


@dataclass
class WorkdaySite:
    """One tenant's fixture site for one test.

    `scenario`: `success`, `unknown_stage`, `mfa` (sign-in asks for a code),
    `login_captcha` (sign-in shows a CAPTCHA), `bad_password`, `captcha` (the
    posting shows one), `redirect` (the sign-in page moves to another tenant),
    `iframe_login` (the sign-in form is only in a cross-origin frame),
    `uncertain` (the submit answers 500), `review_copy` (as `uncertain`, and the
    review stage's own copy reads like a confirmation), `create_silent` (the
    account is created and the page shows no marker either way), `create_error`
    (the tenant refuses the new account), `dedicated_no_request` and
    `dialog_no_request` (the review stage claims success, in the dedicated element
    or in a dialog, without sending anything)."""

    scenario: str = "success"
    consent: str = CONSENT
    agreement: str = AGREEMENT
    password: str = PASSWORD
    home_rows: list = field(default_factory=lambda: list(HOME_ROWS))
    posts: list = field(default_factory=list)
    logins: list = field(default_factory=list)

    def sign_in(self) -> str:
        return "" if self.scenario == "iframe_login" else _read("signin.html")

    def extra(self) -> str:
        if self.scenario == "redirect":
            return f'<script>location.replace("https://{OTHER_HOST}" + location.pathname);</script>'
        if self.scenario == "iframe_login":
            return '<iframe width="420" height="320" src="https://evil.example/login"></iframe>'
        return ""

    def render_apply(self, host: str) -> str:
        stages = (
            _read("stages.html")
            .replace("{{UNKNOWN}}", UNKNOWN_STAGE if self.scenario == "unknown_stage" else "")
            .replace("{{QUESTION_EXTRA}}", "")
            .replace("{{REVIEW_COPY}}", REVIEW_COPY if self.scenario == "review_copy" else "")
            .replace("{{AGREEMENT}}", html.escape(self.agreement))
        )
        mode = self.scenario if self.scenario in ("dedicated_no_request", "dialog_no_request") else ""
        return (
            _read("apply.html").replace("{{SUBMIT_MODE}}", mode).replace("{{SIGN_IN}}", self.sign_in())
            .replace("{{EXTRA}}", self.extra() if host == HOST else "").replace("{{STAGES}}", stages)
        )

    def render_login(self, host: str) -> str:
        return (
            _read("login.html").replace("{{SIGN_IN}}", self.sign_in())
            .replace("{{EXTRA}}", self.extra() if host == HOST else "")
            .replace("{{CONSENT}}", html.escape(self.consent))
        )

    def render_home(self) -> str:
        rows = "".join(
            '<tr data-automation-id="applicationRow">'
            f'<td data-automation-id="jobTitle">{html.escape(title)}</td>'
            f'<td data-automation-id="requisitionId">{html.escape(ref)}</td>'
            f'<td data-automation-id="applicationStatus">{html.escape(status)}</td></tr>'
            for title, ref, status in self.home_rows
        )
        return _read("home.html").replace("{{ROWS}}", rows)

    def posted(self, path: str) -> list[dict]:
        return [json.loads(body or b"{}") for _host, p, body in self.posts if p == path]

    def _login(self, data: dict) -> dict:
        self.logins.append(data)
        if self.scenario == "mfa":
            return {"mfa": True}
        if self.scenario == "login_captcha":
            return {"captcha": True}
        ok = data.get("email") == EMAIL and data.get("password") == self.password
        return {"ok": True} if ok and self.scenario != "bad_password" else {"error": True}

    async def respond(self, route: Any, request: Any) -> bool:
        parts = urlsplit(request.url)
        host, path, method = (parts.hostname or "").lower(), parts.path, request.method
        content_type, status, body = "text/html", 200, ""
        if host == "evil.example":
            body = (
                "<!doctype html><title>Sign In</title><body><div data-automation-id='signInContent'>"
                "<input data-automation-id='email'><input data-automation-id='password' type='password'>"
                "<button data-automation-id='signInSubmitButton'>Sign In</button></div></body>"
            )
        elif host not in (HOST, OTHER_HOST):
            body = "<!doctype html><title>frame</title>"
        elif path == "/static/workday.js":
            content_type, body = "application/javascript", _read("workday.js")
        elif method == "POST" and path.startswith(API):
            sent = request.post_data_buffer or b""
            self.posts.append((host, path, sent))
            content_type = "application/json"
            data = json.loads(sent or b"{}")
            if path == API + "/login":
                body = json.dumps(self._login(data))
            elif path == API + "/createAccount":
                if self.scenario == "create_silent":
                    body = json.dumps({"ok": True, "silent": True})
                elif self.scenario == "create_error":
                    body = json.dumps({"ok": False})
                else:
                    body = json.dumps({"ok": bool(data.get("email")) and bool(data.get("password"))})
            elif path == SUBMIT_PATH:
                status, body = (
                    (500, "{}") if self.scenario in ("uncertain", "review_copy") else (200, json.dumps({"ok": True}))
                )
            else:
                body = json.dumps({"ok": True})
        elif method == "GET" and path == JOB_PATH:
            body = _read("posting.html").replace("{{EXTRA}}", RECAPTCHA if self.scenario == "captcha" else "")
        elif method == "GET" and path == FLOW_PATH:
            body = self.render_apply(host)
        elif method == "GET" and path.endswith("/login"):
            body = self.render_login(host)
        elif method == "GET" and path.endswith("/userHome"):
            body = self.render_home()
        elif method == "GET" and path == VERIFY_PATH:
            body = _read("verify.html")
        else:
            status, body = 404, "<!doctype html><title>Not found</title>"
        await route.fulfill(status=status, content_type=content_type, body=body)
        return True


class WorkdayBrowser:
    """A `WorkdayBrowser` whose jobs are answered by a `WorkdaySite`; a test
    may widen the guard's hosts (`extra_hosts`) to let a hostile page load."""

    def __init__(self, worker_browser: Any, site: WorkdaySite, extra_hosts: frozenset = frozenset()):
        self._browser = worker_browser
        self._site = site
        self.extra_hosts = extra_hosts
        self.jobs: list = []

    def is_connected(self) -> bool:
        return self._browser.is_connected()

    async def new_job(self, hosts, responder=None):
        job = await self._browser.new_job(frozenset(hosts) | self.extra_hosts, responder=self._site.respond)
        self.jobs.append(job)
        return job

    async def close(self) -> None:
        await self._browser.close()


@dataclass
class WorkdayBroker(FakeBroker):
    """The broker's Workday ops for one account, as the brief's contract says."""

    tenant_host: str = HOST
    state: str = "pending_creation"
    bot_access: bool = True
    failures: int = 0
    links: list = field(default_factory=list)
    calls: list = field(default_factory=list)
    login_results: list = field(default_factory=list)
    details_used: Optional[dict] = None

    def __post_init__(self):
        self.answers = dict(ANSWERS)

    async def portal_credentials(self, subject, token, purpose, origin) -> dict:
        self.calls.append(("portal_credentials", purpose, origin))
        if origin != f"https://{self.tenant_host}":
            raise BrokerError("origin_mismatch")
        if not self.bot_access:
            raise BrokerError("bot_access_disabled")
        if purpose == "login":
            if self.state != "active" or self.failures:
                raise BrokerError("login_blocked")
            self.failures += 1  # spent before the reply (R72)
        elif self.state != "pending_creation":
            raise BrokerError("lease_invalid")
        return {"login_email": EMAIL, "username": None, "password": PASSWORD}

    async def portal_login_result(self, subject, token, ok) -> dict:
        self.login_results.append(bool(ok))
        if ok:
            self.failures = 0
        else:
            self.bot_access, self.state = False, "needs_attention"
        return {"state": self.state}

    async def portal_account_created(self, subject, token, details_used) -> dict:
        self.calls.append(("portal_account_created",))
        self.details_used = details_used
        self.state = "awaiting_verification"
        return {"state": self.state}

    async def portal_account_verified(self, subject, token) -> dict:
        self.calls.append(("portal_account_verified",))
        self.state = "active"
        return {"state": self.state}

    async def mail_code(self, *args) -> dict:
        # The adapter's ctx calls `(kind, origin_host)`; an account job adds
        # `(subject, token)` in front, as the real client does.
        kind, origin_host = args[-2], args[-1]
        self.calls.append(("mail_code", kind, origin_host))
        if self.links:
            return {"found": True, "kind": "verify_link", "value": self.links.pop(0)}
        return {"found": False}

    async def profile_fields(self, subject=None, token=None) -> dict:
        from tests.backend.hunter_form_site import PROFILE

        return dict(PROFILE)

    async def resolve_fields(self, subject, token, fields) -> list[dict]:
        return await self.resolve(fields)

    async def ping(self, *args) -> None:
        return None
