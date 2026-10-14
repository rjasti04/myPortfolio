"""The vendor form fixtures, served at the real hostnames (R66).

`FormSite` answers every request the job's guard lets through - the form, its
script, the submit and code endpoints, the confirmation, the captcha and
widget frames - from `tests/backend/fixtures/hunter_forms/`, so an adapter
runs unchanged and nothing leaves the machine. The fixtures approximate each
vendor's public form; none was captured from, or checked against, a live one.

`fake_context` is a `RunContext` over a fake broker that answers the way the
real one does (R52): plan answers by label, `decline` with the form's own
decline option for an `eeo` field, `consent_unseen` for a consent with no
saved answer, `missing` (+ `optional`) for the rest.
"""

import hashlib
import json
import os
import re
import uuid
from dataclasses import dataclass, field
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import urlsplit

from server.hunter_worker import browser
from server.hunter_worker.adapters.base import RunContext
from server.hunter_worker.store import Document

FIXTURES = Path(__file__).parent / "fixtures" / "hunter_forms"
SECRET_ANSWER = "SECRET-ANSWER-7731"
SECRET_SALARY = "SECRET-SALARY-151k"
CODE = "48213977"
RESUME = b"%PDF-1.4 tailored resume for the fixture"

LABELS = {
    "text": "What are your salary expectations?",
    "textarea": "Why do you want to work here?",
    "select": "How many years of Python experience do you have?",
    "radio": "Which office would you prefer?",
    "yesno": "Are you legally authorized to work in the United States?",
    "multi": "Which languages do you speak?",
    "optional": "How did you hear about us?",
    "gender": "Gender",
    "veteran": "Veteran status",
    "consent": "I agree to the processing of my personal data as described in the privacy notice.",
}
ANSWERS = {
    LABELS["text"]: SECRET_SALARY,
    LABELS["textarea"]: SECRET_ANSWER,
    LABELS["select"]: "2-5 years",
    LABELS["radio"]: "Remote",
    LABELS["yesno"]: "Yes",
    LABELS["multi"]: ["English", "Spanish"],
}
PROFILE = {
    "first_name": "Ada", "middle_name": None, "last_name": "Example", "preferred_name": None,
    "email": "ada@example.com", "phone": "+15125550100", "city": None, "region": None, "postal_code": None,
    "country": None, "links": [{"label": "LinkedIn", "url": "https://www.linkedin.com/in/ada-example"}],
    "current_employer": "Initech", "current_title": "Engineer",
}
UNKNOWN_REQUIRED = (
    '<div class="field"><label for="q_clearance">Security clearance level *</label>'
    '<input id="q_clearance" name="question_9999" type="text" required></div>'
)
RECAPTCHA = (
    '<div id="captcha"><iframe title="reCAPTCHA" width="304" height="78" '
    'src="https://www.google.com/recaptcha/api2/anchor?k=fixture&amp;size=normal"></iframe></div>'
)
HCAPTCHA = (
    '<div class="h-captcha"><iframe title="Widget containing checkbox for hCaptcha security challenge" '
    'width="303" height="78" src="https://newassets.hcaptcha.com/captcha/v1/fixture/static/hcaptcha.html'
    '#frame=checkbox"></iframe></div>'
)


@dataclass(frozen=True)
class Vendor:
    name: str
    host: str
    apply_url: str
    form_path: str
    submit_path: str
    submit_url: str
    code_path: str
    widget_url: str
    captcha: str
    closed_status: int = 200
    confirmation_path: Optional[str] = None  # None: confirmed in place


GH_JOB = "/acme/jobs/4012345"
LEVER_JOB = "/acme/0f1e2d3c-4b5a-4978-8a9b-0c1d2e3f4a5b"
ASHBY_JOB = "/acme/1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7a8b"
VENDORS = {
    "greenhouse": Vendor(
        "greenhouse", "job-boards.greenhouse.io", f"https://job-boards.greenhouse.io{GH_JOB}", GH_JOB, GH_JOB, GH_JOB,
        f"{GH_JOB}/security_code", "https://boards.greenhouse.io/embed/widget", RECAPTCHA,
        confirmation_path=f"{GH_JOB}/confirmation",
    ),
    "lever": Vendor(
        "lever", "jobs.lever.co", f"https://jobs.lever.co{LEVER_JOB}", f"{LEVER_JOB}/apply", f"{LEVER_JOB}/apply",
        f"{LEVER_JOB}/apply", f"{LEVER_JOB}/apply/verify", "https://jobs.eu.lever.co/embed/widget", HCAPTCHA,
        closed_status=404, confirmation_path=f"{LEVER_JOB}/thanks",
    ),
    "ashby": Vendor(
        "ashby", "jobs.ashbyhq.com", f"https://jobs.ashbyhq.com{ASHBY_JOB}", f"{ASHBY_JOB}/application",
        "/api/non-user-graphql", "/api/non-user-graphql?op=ApiSubmitSingleApplicationFormAction",
        "/api/non-user-graphql/verify", "https://cdn.ashbyprd.com/embed/widget.html", RECAPTCHA,
    ),
}


def _read(*parts: str) -> str:
    return (FIXTURES.joinpath(*parts)).read_text(encoding="utf-8")


@dataclass
class FormSite:
    """One vendor's fixture site for one test.

    `scenario`: `success`, `uncertain` (the submit answers 500), `code` (the
    submit asks for an emailed code), `closed`, `reject` (the form's own
    validation refuses, so nothing is sent), `late` (the page marks a control
    invalid and sends the submit 2.5 s after the click), `offsite_redirect` (the form URL answers a 302 to an
    undeclared host) or `offhost_form` (the form is served from `offhost`, a declared non-apply host)."""

    vendor: Vendor
    scenario: str = "success"
    extra: str = ""
    page_extra: str = ""
    posts: list = field(default_factory=list)
    offhost: str = ""

    def form_attrs(self) -> str:
        if self.scenario == "reject":
            return "data-fixture-reject"
        return "data-fixture-late=2500" if self.scenario == "late" else ""

    def render_form(self) -> str:
        return (
            _read(self.vendor.name, "form.html")
            .replace("{{SUBMIT_URL}}", self.vendor.submit_url)
            .replace("{{FORM_ATTRS}}", self.form_attrs())
            .replace("{{EXTRA}}", self.extra)
            .replace("{{PAGE_EXTRA}}", self.page_extra)
            .replace("{{WIDGET_URL}}", self.vendor.widget_url)
        )

    def _confirmed(self) -> dict:
        if self.vendor.confirmation_path:
            return {"next": self.vendor.confirmation_path}
        return {"html": _read(self.vendor.name, "confirmation.html")}

    def submitted(self) -> list[bytes]:
        return [body for path, body, _type in self.posts if path == self.vendor.submit_path]

    def fields_sent(self) -> dict[str, list]:
        """The last submit's multipart fields: name -> [str or bytes]."""
        sent = [(body, kind) for path, body, kind in self.posts if path == self.vendor.submit_path]
        body, kind = sent[-1]
        message = BytesParser(policy=default).parsebytes(f"Content-Type: {kind}\r\n\r\n".encode() + body)
        fields: dict[str, list] = {}
        for part in message.iter_parts():
            name = part.get_param("name", header="content-disposition")
            payload = part.get_payload(decode=True)
            value = payload if part.get_filename() else payload.decode("utf-8")
            fields.setdefault(name, []).append(value)
        return fields

    async def respond(self, route: Any, request: Any) -> bool:
        parts = urlsplit(request.url)
        host, path, method = (parts.hostname or "").lower(), parts.path, request.method
        vendor = self.vendor
        html, status, body = "text/html", 200, ""
        if request.url.split("#", 1)[0] == vendor.widget_url:
            body = _read("widget.html")
        elif method == "GET" and path == "/form" and host == self.offhost and self.scenario == "offhost_form":
            body = self.render_form()
        elif host != vendor.host:
            body = "<!doctype html><title>frame</title>"
        elif path == "/static/fixture.js":
            html, body = "application/javascript", _read("fixture.js")
        elif method == "GET" and path == vendor.form_path and self.scenario == "offsite_redirect":
            # A real HTTP redirect to a host nobody declared. Playwright's route handler never sees the
            # second hop, so only the job's `request` listener can catch it.
            await route.fulfill(status=302, headers={"Location": "https://careers.evil.example/apply"}, body="")
            return True
        elif method == "GET" and path == vendor.form_path and self.scenario == "offhost_form":
            # The form page sends the browser to a declared non-apply host (a captcha or asset host).
            body = f'<!doctype html><title>x</title><script>location.replace("https://{self.offhost}/form")</script>'
        elif method == "GET" and path == vendor.form_path:
            if self.scenario == "closed":
                status, body = vendor.closed_status, _read(vendor.name, "closed.html")
            else:
                body = self.render_form()
        elif method == "POST" and path == vendor.submit_path:
            self.posts.append((path, request.post_data_buffer or b"", request.headers.get("content-type", "")))
            html = "application/json"
            if self.scenario == "uncertain":
                status, body = 500, "{}"
            elif self.scenario == "code":
                code_form = _read("code.html").replace("{{CODE_URL}}", vendor.code_path)
                body = json.dumps({"html": code_form})
            else:
                body = json.dumps(self._confirmed())
        elif method == "POST" and path == vendor.code_path:
            sent = request.post_data_buffer or b""
            self.posts.append((path, sent, request.headers.get("content-type", "")))
            html, body = "application/json", json.dumps(self._confirmed() if CODE.encode() in sent else {})
        elif method == "GET" and path == vendor.confirmation_path:
            body = _read(vendor.name, "confirmation.html")
        else:
            status, body = 404, "<!doctype html><title>Not found</title>"
        await route.fulfill(status=status, content_type=html, body=body)
        return True


class FixtureBrowser:
    """A `WorkerBrowser` whose jobs are answered by a `FormSite` - the
    runner's `browser_factory` in the end-to-end test."""

    def __init__(self, worker_browser: Any, site: FormSite):
        self._browser = worker_browser
        self._site = site

    def is_connected(self) -> bool:
        return self._browser.is_connected()

    async def new_job(self, hosts, responder=None):
        return await self._browser.new_job(hosts, responder=self._site.respond)

    async def close(self) -> None:
        await self._browser.close()


async def launch_or_skip(pytest):
    """A launched Chromium, or a skip saying why. With HUNTER_REQUIRE_BROWSER set
    (CI) a missing or unlaunchable browser fails instead, so these tests cannot
    silently drop out of a run."""
    unavailable = pytest.fail if os.environ.get("HUNTER_REQUIRE_BROWSER") else pytest.skip
    executable = browser.find_executable()
    if executable is None:
        unavailable("no Chromium executable (HUNTER_BROWSER_EXECUTABLE or /opt/pw-browsers/chromium)")
    try:
        # Unsandboxed: this environment is root, and Chromium cannot sandbox
        # as root. The sandboxed run is the operator's (the spike).
        return await browser.launch(sandbox=False, executable=executable)
    except Exception as exc:  # noqa: BLE001 - the message says why
        unavailable(f"Chromium cannot launch here: {type(exc).__name__}")


def document(content: bytes = RESUME) -> Document:
    return Document(uuid.uuid4(), content, hashlib.sha256(content).hexdigest(), "application/pdf", "resume.pdf", True)


def _fold(text: str) -> str:
    return re.sub(r"[^\w]+", " ", text.casefold()).strip()


@dataclass
class FakeBroker:
    answers: dict = field(default_factory=lambda: dict(ANSWERS))
    saved_consent: bool = True
    codes: list = field(default_factory=list)
    seen: list = field(default_factory=list)
    events: list = field(default_factory=list)
    on_click: Optional[Callable[[Any], Awaitable[None]]] = None

    async def resolve(self, fields: list[dict]) -> list[dict]:
        assert len(fields) <= 120
        self.seen.extend(fields)
        answers = {_fold(label): value for label, value in self.answers.items()}
        replies = []
        for item in fields:
            label, options = item["label"], item.get("options") or []
            if item.get("type") in ("consent", "attestation"):
                reply = {"status": "value", "value": "Yes"} if self.saved_consent else {"status": "consent_unseen"}
            elif item.get("type") in ("eeo", "special"):
                declines = [o for o in options if re.search(r"decline|not wish|don't wish", o, re.I)]
                reply = {"status": "decline", "value": declines[0]} if declines else {"status": "decline"}
            elif _fold(label) in answers:
                reply = {"status": "value", "value": answers[_fold(label)]}
            else:
                reply = {"status": "missing"} if item.get("required") else {"status": "missing", "optional": True}
            replies.append({"ref": item["ref"], **reply})
        return replies

    async def mail_code(self, kind=None, origin_host=None) -> dict:
        self.events.append(("mail_code", kind, origin_host))
        return self.codes.pop(0) if self.codes else {"found": False}


def fake_context(site: FormSite, job: Any, broker: FakeBroker, *, code_wait_seconds: int = 2) -> RunContext:
    doc = document()

    async def profile_fields():
        return dict(PROFILE)

    async def get_document():
        broker.events.append(("document",))
        return doc

    async def prepare_click():
        # The journal: what had been sent when the click was recorded.
        broker.events.append(("journal", len(site.submitted())))
        if broker.on_click is not None:
            await broker.on_click(job.page)

    return RunContext(
        apply_url=site.vendor.apply_url, page=job.page, browser_job=job, vendor=site.vendor.name,
        profile_fields=profile_fields, resolve_fields=broker.resolve, document=get_document,
        prepare_click=prepare_click, mail_code=broker.mail_code, code_wait_seconds=code_wait_seconds,
        extra={"document": doc},
    )
