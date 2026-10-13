"""Workday's candidate portal (R70-R74). **Experimental.**

Unlike the three form vendors, a Workday application needs an account on the
employer's tenant (`{tenant}.wdN.myworkdayjobs.com`, or
`wdN.myworkdaysite.com/recruiting/{tenant}/{site}`), so this module holds the
pieces the account jobs (`jobs.py`) share with the apply run:

- `sign_in` - one login attempt (R72). Credentials are asked for only after
  the page's origin is the tenant's, the origin is re-checked immediately
  before **each** credential is typed, only the main frame is ever typed into,
  and the outcome is reported with `portal_login_result` on every path once
  the attempt is spent. A CAPTCHA, an MFA or one-time-code prompt, or an error
  is a failed attempt; nothing is solved, bypassed or waited out.
- `create_account` and `verify_link` (R70, R71): the consent box is ticked
  only when its normalised text hash is reviewed (`portal_consent`).
- `read_candidate_home` (R74): at most 100 rows of title, requisition id and
  status text.
- `WorkdayAdapter` (R73): the posting -> sign in -> the stage walk by
  `data-automation-id`, every field through `resolve_fields` with the form
  engine's helpers, special-category stages answered only from saved answers
  else the decline option, an unknown stage `Manual('form_changed')`, and the
  final submit by the engine's R67 path.

The guard's allowed hosts are the tenant host plus the declared asset hosts
(`hosts_for`), never every tenant. Every selector, page path and stage id here
models Workday's public candidate UI as it is known today; none was run
against a live tenant, which is why the vendor is off behind two switches.
Nothing here logs a credential, a code, a link, a label or page text.
"""

import asyncio
import re
from typing import Any, Awaitable, Callable, Iterable, Optional
from urllib.parse import urlsplit

from server.hunter_worker import portal_consent
from server.hunter_worker.adapters.base import Manual, NeedsInput, Outcome, Retry, RunContext, StopJob
from server.hunter_worker.adapters.form import (
    ATTESTATION,
    CONSENT,
    EEO,
    FILE,
    RESOLVE_BATCH,
    FormAdapter,
    FormTooLarge,
    ScanConfig,
    SubmitRequest,
    any_visible,
    apply_fill,
    checked_document,
    enumerate_fields,
    form_schema_sha256,
    plan_fill,
    upload_document,
)
from server.hunter_worker.broker_client import BrokerError
from server.services.hunter import executors

SUFFIXES = executors.PORTAL_HOST_SUFFIXES["workday"]
APPLY_HOSTS = frozenset("*" + suffix for suffix in SUFFIXES)
# Workday's static content; declared, never discovered.
ASSET_HOSTS = frozenset({"*.myworkdaycdn.com"})

POLL_SECONDS = 0.25
SIGN_IN_WAIT_SECONDS = 20.0
MAX_STAGES = 12
HOME_ROWS = 100
CELL_LIMIT = 200

# --- selectors (modelled, see the module docstring) ------------------------------------
SIGN_IN_FORM = "[data-automation-id='signInContent']"
CREATE_FORM = "[data-automation-id='createAccountContent']"
EMAIL = "[data-automation-id='email']"
PASSWORD = "[data-automation-id='password']"
VERIFY_PASSWORD = "[data-automation-id='verifyPassword']"
SIGN_IN_SUBMIT = "[data-automation-id='signInSubmitButton']"
CREATE_LINK = "[data-automation-id='createAccountLink']"
CREATE_CHECKBOX = "[data-automation-id='createAccountCheckbox']"
CREATE_SUBMIT = "[data-automation-id='createAccountSubmitButton']"
CREATED = ("[data-automation-id='verifyEmailMessage']",)
LOGIN_ERRORS = ("[data-automation-id='errorMessage']", "[data-automation-id='signInError']")
# A second factor or a mailed one-time code: the bot stops (the intent's non-goals).
MFA = (
    "[data-automation-id='mfaContent']", "[data-automation-id='verificationCode']",
    "input[autocomplete='one-time-code']",
)
CAPTCHA = (
    "iframe[src*='/recaptcha/']:not([src*='size=invisible'])", "iframe[title*='recaptcha challenge' i]",
    "iframe[src*='hcaptcha.com']:not([src*='invisible'])", "iframe[src*='challenges.cloudflare.com']",
    "[data-automation-id='captcha']",
)
POSTING = "[data-automation-id='jobPostingHeader']"
CLOSED = ("[data-automation-id='jobPostingNotAvailable']",)
REQUISITION = "[data-automation-id='requisitionId']"
STAGE = "[data-automation-id^='applyFlow'][data-automation-id$='Page']"
NEXT = "[data-automation-id='bottom-navigation-next-button']"
ERRORS = ("[data-automation-id='errorBanner']", "[data-automation-id='errorMessage']")
VERIFIED = "[data-automation-id='accountVerified']"
HOME = "[data-automation-id='candidateHome']"
HOME_ROW = "[data-automation-id='applicationRow']"

# The standard stages, by the container's automation id.
STAGES = {
    "applyFlowMyInfoPage": "my_information",
    "applyFlowMyExpPage": "my_experience",
    "applyFlowPrimaryQuestionsPage": "application_questions",
    "applyFlowSecondaryQuestionsPage": "application_questions",
    "applyFlowVoluntaryDisclosuresPage": "voluntary_disclosures",
    "applyFlowSelfIdentifyPage": "self_identify",
    "applyFlowReviewPage": "review",
}
# Stages whose questions are special-category: saved answer or decline (R73).
SPECIAL_STAGES = frozenset({"voluntary_disclosures", "self_identify"})
IDENTITY_NAMES = {
    "legalNameSection_firstName": "first_name", "legalNameSection_lastName": "last_name", "email": "email",
    "phone-number": "phone", "addressSection_city": "city", "addressSection_postalCode": "postal_code",
}
RESUME_INPUTS = ("input[type=file][data-automation-id='file-upload-input-ref']",)

_REQUISITION = re.compile(r"_([A-Za-z0-9][A-Za-z0-9-]{1,40})$")
_LOCALE = re.compile(r"^[a-z]{2}-[A-Z]{2}$")
_VERIFIED_TEXT = re.compile(r"(account|email) (has been )?(verified|confirmed|activated)", re.I)

_LABEL_OF = """(el) => {
  const clean = (t) => (t || "").replace(/\\s+/g, " ").trim();
  const ids = el.getAttribute("aria-labelledby");
  if (ids) {
    const text = clean(ids.split(/\\s+/).map((id) => (document.getElementById(id) || {}).textContent || "").join(" "));
    if (text) return text;
  }
  if (el.labels && el.labels.length) return clean(el.labels[0].textContent);
  return clean(el.getAttribute("aria-label"));
}"""
_ROWS = """([row, limit]) => Array.from(document.querySelectorAll(row)).slice(0, limit).map((el) => {
  const cell = (id) => { const n = el.querySelector(`[data-automation-id='${id}']`); return n ? n.textContent.replace(/\\s+/g, " ").trim() : ""; };
  return { title: cell("jobTitle"), ref: cell("requisitionId"), status: cell("applicationStatus") };
})"""


# --- hosts and URLs ----------------------------------------------------------------------


def is_tenant_host(host: Optional[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    return any(host.endswith(suffix) and len(host) > len(suffix) for suffix in SUFFIXES)


def tenant_host(url: Optional[str]) -> Optional[str]:
    """The Workday tenant host of an `https` URL, else None."""
    return executors.apply_host(url) if executors.portal_vendor(url) == "workday" else None


def tenant_origin(host: str) -> str:
    return f"https://{host.lower()}"


def origin_of(url: Optional[str]) -> Optional[str]:
    host = executors.apply_host(url)
    return tenant_origin(host) if host else None


def hosts_for_tenant(host: str) -> frozenset:
    """What the guard allows for one tenant's job: its host and the assets."""
    return frozenset({host.lower()}) | ASSET_HOSTS


def site_base(url: str) -> Optional[str]:
    """The career site's root on its tenant: `https://host[/locale]/site` or
    `https://host/recruiting/tenant/site`."""
    host = tenant_host(url)
    if host is None:
        return None
    segments = [segment for segment in urlsplit(url).path.split("/") if segment]
    if host.endswith(".myworkdaysite.com"):
        if len(segments) < 3 or segments[0] != "recruiting":
            return None
        kept = segments[:3]
    else:
        kept = []
        for segment in segments:
            kept.append(segment)
            if not _LOCALE.match(segment):
                break
        if not kept or _LOCALE.match(kept[-1]):
            return None
    return tenant_origin(host) + "/" + "/".join(kept)


def account_base(account: dict) -> Optional[str]:
    """The site root for a `portal_accounts` row (its login URL when that is on
    the tenant's own host, else the tenant host and site path)."""
    host = (account.get("tenant_host") or "").lower()
    if not is_tenant_host(host):
        return None
    login_url = account.get("login_url")
    if login_url and tenant_host(login_url) == host:
        base = site_base(login_url)
        if base:
            return base
    site = (account.get("site_path") or "").strip("/")
    if not site:
        return None
    if host.endswith(".myworkdaysite.com"):
        tenant = (account.get("tenant_id") or "").strip("/")
        return f"{tenant_origin(host)}/recruiting/{tenant}/{site}" if tenant else None
    return f"{tenant_origin(host)}/{site}"


def requisition_from_url(url: str) -> Optional[str]:
    segments = [segment for segment in urlsplit(url).path.split("/") if segment]
    found = _REQUISITION.search(segments[-1]) if segments else None
    return found.group(1) if found else None


# --- page helpers ------------------------------------------------------------------------


async def first_visible(page: Any, selectors: Iterable[str]) -> Any:
    for selector in selectors:
        try:
            locator = page.locator(selector)
            for index in range(min(await locator.count(), 10)):
                if await locator.nth(index).is_visible():
                    return locator.nth(index)
        except Exception:  # noqa: BLE001 - a page mid-navigation has nothing to show yet
            continue
    return None


async def captcha_visible(page: Any) -> bool:
    return await any_visible(page, CAPTCHA, min_size=30)


async def same_origin(page: Any, origin: str) -> bool:
    """Whether the page's main frame is on `origin` now - by its URL and by
    what the document itself says, so a navigation in flight fails it."""
    if origin_of(page.url) != origin:
        return False
    try:
        live = await page.main_frame.evaluate("() => window.location.origin")
    except Exception:  # noqa: BLE001 - navigating: not ours to type into
        return False
    return live == origin


async def fill_credential(page: Any, selector: str, value: str, origin: str) -> bool:
    """Type one credential into the main frame, after re-checking the origin
    (R72). False - and nothing typed - when the page is not the tenant's or
    the field is not in the main frame."""
    if not isinstance(value, str) or not value or not await same_origin(page, origin):
        return False
    field = page.main_frame.locator(selector).first
    if not await field.count():
        return False
    await field.fill(value)
    return True


async def _wait_for(page: Any, selectors: Iterable[str], timeout_ms: int) -> None:
    try:
        await page.wait_for_selector(", ".join(selectors), state="visible", timeout=timeout_ms)
    except Exception:  # noqa: BLE001 - absent: the caller decides what that means
        pass


async def _signed_in(page: Any, signed_in: Iterable[str], wait_seconds: float) -> Optional[str]:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait_seconds
    while True:
        if await any_visible(page, signed_in):
            return None
        if await captcha_visible(page):
            return "captcha_present"
        if await any_visible(page, MFA):
            return "login_wall"
        if await any_visible(page, LOGIN_ERRORS):
            return "portal_login_failed"
        if loop.time() >= deadline:
            return "portal_login_failed"
        await asyncio.sleep(POLL_SECONDS)


async def sign_in(
    page: Any,
    origin: str,
    credentials: Callable[[], Awaitable[dict]],
    report: Callable[[bool], Awaitable[Any]],
    *,
    signed_in: Iterable[str],
    ready_timeout_ms: int = 15_000,
    wait_seconds: float = SIGN_IN_WAIT_SECONDS,
    log: Any = None,
) -> Optional[str]:
    """One login (R72). None when signed in, else a reason code.

    Before the credentials are asked for, nothing is spent: a CAPTCHA, a
    second-factor page, a sign-in form outside the main frame or a page off
    the tenant's origin ends it with no attempt. After, the attempt is spent
    and `report(ok)` runs exactly once, whatever happens.
    """
    signed_in = tuple(signed_in)
    await _wait_for(page, (SIGN_IN_FORM, *signed_in, *MFA), ready_timeout_ms)
    if await captcha_visible(page):
        return "captcha_present"
    if await any_visible(page, MFA):
        return "login_wall"
    if not await same_origin(page, origin):
        if log is not None:
            log.warning("hunter_worker_origin_refused step=sign_in")
        return "login_wall"
    if not await page.main_frame.locator(f"{SIGN_IN_FORM} {PASSWORD}").count():
        # No sign-in form in the main frame (an embedded one is never typed into).
        return "login_wall"
    try:
        secret = await credentials()
    except BrokerError as exc:
        if exc.stop:
            raise StopJob(exc.code) from None
        if log is not None:
            log.info("hunter_worker_login_refused code=%s", exc.code)
        return "portal_login_failed"
    ok = False
    try:
        secret = secret if isinstance(secret, dict) else {}
        login = secret.get("username") or secret.get("login_email")
        typed = await fill_credential(page, f"{SIGN_IN_FORM} {EMAIL}", login, origin)
        typed = typed and await fill_credential(page, f"{SIGN_IN_FORM} {PASSWORD}", secret.get("password"), origin)
        secret = None
        if not typed:
            if log is not None:
                log.warning("hunter_worker_origin_refused step=credential")
            return "login_wall"
        button = page.main_frame.locator(f"{SIGN_IN_FORM} {SIGN_IN_SUBMIT}").first
        if not await button.count() or not await same_origin(page, origin):
            return "login_wall"
        await button.click()
        result = await _signed_in(page, signed_in, wait_seconds)
        ok = result is None
        return result
    finally:
        await report(ok)


async def _label_of(locator: Any) -> str:
    try:
        return await locator.evaluate(_LABEL_OF)
    except Exception:  # noqa: BLE001 - detached: no text, so no consent
        return ""


async def create_account(
    page: Any,
    origin: str,
    base: str,
    credentials: Callable[[], Awaitable[dict]],
    consent_hashes: Iterable[str],
    *,
    journal: Optional[Callable[[Optional[str]], Awaitable[Any]]] = None,
    ready_timeout_ms: int = 15_000,
    wait_seconds: float = SIGN_IN_WAIT_SECONDS,
) -> tuple[Optional[str], Optional[str]]:
    """Fill the tenant's create-account form (R70). `(reason, consent_sha256)`:
    reason None means the tenant accepted it and asked for email verification.
    Credentials are asked for only after the consent text is known to be
    reviewed, so an unrecognised text releases nothing.

    `journal(consent_sha256)` runs immediately before the click, like an
    application's click journal: from then on the account may exist on the
    tenant, so the generated password must be recoverable whatever the page
    does next (the API promotes it on this call). An outcome nobody saw leaves
    the account waiting for its verification mail, which settles it."""
    await page.goto(base + "/login", wait_until="domcontentloaded")
    await _wait_for(page, (SIGN_IN_FORM, CREATE_FORM, CREATE_LINK), ready_timeout_ms)
    if await captcha_visible(page):
        return "captcha_present", None
    if not await same_origin(page, origin):
        return "login_wall", None
    if not await any_visible(page, (CREATE_FORM,)):
        link = page.main_frame.locator(CREATE_LINK).first
        if not await link.count():
            return "form_changed", None
        await link.click()
        await _wait_for(page, (CREATE_FORM,), ready_timeout_ms)
    form = page.main_frame.locator(CREATE_FORM).first
    if not await form.count() or not await form.is_visible():
        return "form_changed", None
    if await captcha_visible(page):
        return "captcha_present", None

    consent_hash = None
    checkbox = page.main_frame.locator(f"{CREATE_FORM} {CREATE_CHECKBOX}").first
    if await checkbox.count():
        text = await _label_of(checkbox)
        consent_hash = portal_consent.consent_sha256(text)
        if not portal_consent.allowed(text, consent_hashes):
            return "consent_text_unrecognised", consent_hash

    secret = await credentials()
    secret = secret if isinstance(secret, dict) else {}
    login = secret.get("username") or secret.get("login_email")
    typed = await fill_credential(page, f"{CREATE_FORM} {EMAIL}", login, origin)
    typed = typed and await fill_credential(page, f"{CREATE_FORM} {PASSWORD}", secret.get("password"), origin)
    typed = typed and await fill_credential(page, f"{CREATE_FORM} {VERIFY_PASSWORD}", secret.get("password"), origin)
    secret = None
    if not typed:
        return "login_wall", consent_hash
    if consent_hash is not None:
        await checkbox.check()
    button = page.main_frame.locator(f"{CREATE_FORM} {CREATE_SUBMIT}").first
    if not await button.count() or not await same_origin(page, origin):
        return "login_wall", consent_hash
    if journal is not None:
        await journal(consent_hash)
    await button.click()
    result = await _signed_in(page, CREATED, wait_seconds)
    if result == "portal_login_failed":
        if not await any_visible(page, LOGIN_ERRORS):
            # No marker either way before the deadline: the tenant may well have created the
            # account. It was journaled before the click, so it waits for its verification mail
            # (or the 24 h timeout) rather than being given up on.
            return None, consent_hash
        result = "form_validation"
    return result, consent_hash


async def verify_link(page: Any, origin: str, link: str, *, ready_timeout_ms: int = 15_000) -> bool:
    """Open a mailed verification link on the tenant's own origin (R71)."""
    if origin_of(link) != origin:
        return False
    response = await page.goto(link, wait_until="domcontentloaded")
    if getattr(response, "status", 200) >= 400 or not await same_origin(page, origin):
        return False
    await _wait_for(page, (VERIFIED,), ready_timeout_ms)
    marker = await first_visible(page, (VERIFIED,))
    if marker is None:
        return False
    try:
        return bool(_VERIFIED_TEXT.search(await marker.inner_text()))
    except Exception:  # noqa: BLE001 - navigated away: not confirmed
        return False


async def read_candidate_home(page: Any, base: str, *, ready_timeout_ms: int = 15_000) -> Optional[list[dict]]:
    """Candidate Home's applications (R74): at most 100 rows of title,
    requisition id and status text. None when the page is not there."""
    if not await any_visible(page, (HOME,)):
        await page.goto(base + "/userHome", wait_until="domcontentloaded")
        await _wait_for(page, (HOME,), ready_timeout_ms)
    if not await any_visible(page, (HOME,)) or not is_tenant_host(urlsplit(page.url).hostname):
        return None
    rows = await page.main_frame.evaluate(_ROWS, [f"{HOME} {HOME_ROW}", HOME_ROWS])
    return [
        {key: str(row.get(key) or "")[:CELL_LIMIT] for key in ("title", "ref", "status")}
        for row in (rows or [])[:HOME_ROWS] if isinstance(row, dict)
    ]


# --- the apply run -----------------------------------------------------------------------


class WorkdayAdapter(FormAdapter):
    vendor = "workday"
    apply_hosts = APPLY_HOSTS
    asset_hosts = ASSET_HOSTS
    # R65: a Workday job may take 600 s (sign-in plus six stages).
    job_timeout_seconds = 600.0

    closed_selectors = CLOSED
    closed_text = re.compile(r"(job|posting) (is )?no longer (available|accepting applications)", re.I)
    captcha_selectors = CAPTCHA
    submit_requests = (SubmitRequest(re.compile(r"^/wday/cxs/.+/submit$")),)
    validation_selectors = ERRORS + ("[aria-invalid='true']",)
    # Only the dedicated element: a review stage or a dialog can say "thank you for
    # applying" in its own copy. With it, the submit request must be in the log.
    confirmation_selectors = ("[data-automation-id='applicationSubmitted']",)
    confirmation_text = re.compile(r"application (has been )?submitted|thank you for applying", re.I)
    confirmation_needs_request = True
    # Workday asks for no post-submit code; a mailed code at sign-in is MFA and stops.
    code_selectors = ()
    # Where success copy may appear on a tenant that does not use the dedicated element. It never makes
    # a run `Submitted`; it only stops "not sent" being said while the page reads like a success.
    confirmation_hint_selectors = ("[role='dialog']", "main")

    @staticmethod
    def hosts_for(apply_url: Optional[str]) -> frozenset:
        host = tenant_host(apply_url)
        return hosts_for_tenant(host) if host else frozenset()

    async def confirmation(self, page: Any) -> Optional[str]:
        if not is_tenant_host(urlsplit(page.url or "").hostname):
            return None
        for selector in self.confirmation_selectors:
            try:
                locator = page.locator(selector).first
                if await locator.count() and await locator.is_visible():
                    text = re.sub(r"\s+", " ", await locator.inner_text()).strip()
                    if self.confirmation_text.search(text):
                        return text
            except Exception:  # noqa: BLE001 - navigating
                continue
        return None

    def on_apply_host(self, page: Any) -> bool:
        """The main frame is on a Workday tenant host (the guard already limits the job to its one tenant)."""
        parts = urlsplit(getattr(page, "url", None) or "")
        return parts.scheme == "https" and parts.port in (None, 443) and is_tenant_host(parts.hostname)

    def is_submit(self, method: str, host: str, path: str) -> bool:
        return is_tenant_host(host) and any(
            method == rule.method and rule.path.search(path) for rule in self.submit_requests
        )

    async def run(self, ctx: RunContext) -> Outcome:
        host = tenant_host(ctx.apply_url)
        if host is None or ctx.portal_credentials is None or ctx.portal_login_result is None:
            return Manual("adapter_not_available")
        origin = tenant_origin(host)
        page = ctx.page
        try:
            response = await page.goto(ctx.apply_url, wait_until="domcontentloaded")
        except Exception:
            if getattr(ctx.browser_job, "navigation_limit_hit", False):
                return Retry("navigation_blocked")
            raise
        status = getattr(response, "status", None)
        if status in (404, 410):
            return Manual("posting_closed")
        if isinstance(status, int) and status >= 500:
            return Retry("page_timeout")
        if getattr(ctx.browser_job, "navigation_limit_hit", False):
            return Retry("navigation_blocked")
        await _wait_for(page, (POSTING, *CLOSED), self.ready_timeout_ms)
        if await self.is_closed(page):
            return Manual("posting_closed")
        if await captcha_visible(page):
            return Manual("captcha_present")
        if not await any_visible(page, (POSTING,)):
            return Manual("form_changed")

        ref = await self.requisition_id(page) or requisition_from_url(ctx.apply_url)
        if ref and ctx.record_job_ref is not None:
            await ctx.record_job_ref(ref)

        # "Apply Manually": the flow's own URL under the posting.
        await page.goto(ctx.apply_url.split("?", 1)[0].rstrip("/") + "/apply/applyManually",
                        wait_until="domcontentloaded")
        reason = await sign_in(
            page, origin,
            lambda: ctx.portal_credentials("login", origin),
            ctx.portal_login_result,
            signed_in=(STAGE,), ready_timeout_ms=self.ready_timeout_ms, log=ctx.log,
        )
        if reason is not None:
            return Manual(reason)
        return await self.walk(ctx)

    async def requisition_id(self, page: Any) -> Optional[str]:
        marker = await first_visible(page, (REQUISITION,))
        if marker is None:
            return None
        try:
            words = (await marker.inner_text()).split()
        except Exception:  # noqa: BLE001 - gone: fall back to the URL
            return None
        return words[-1][:CELL_LIMIT] if words else None

    async def current_stage(self, page: Any) -> Optional[str]:
        await _wait_for(page, (STAGE,), self.ready_timeout_ms)
        stage = await first_visible(page, (STAGE,))
        if stage is None:
            return None
        return await stage.get_attribute("data-automation-id")

    async def advance(self, page: Any, stage: str) -> Optional[Outcome]:
        """Save and Continue: None once the next stage shows."""
        button = await first_visible(page, (NEXT,))
        if button is None or not self.on_apply_host(page):
            return Manual("form_changed")
        await button.click()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.ready_timeout_ms / 1000
        while True:
            current = await first_visible(page, (STAGE,))
            if current is not None and await current.get_attribute("data-automation-id") != stage:
                return None
            if await captcha_visible(page):
                return Manual("captcha_present")
            if await any_visible(page, ERRORS):
                return Manual("form_validation")
            if loop.time() >= deadline:
                return Retry("page_timeout")
            await asyncio.sleep(POLL_SECONDS)

    async def walk(self, ctx: RunContext) -> Outcome:
        page = ctx.page
        document = checked_document(await ctx.document())
        profile = await ctx.profile_fields()
        every_field: list = []
        answers = 0
        for _ in range(MAX_STAGES):
            stage = await self.current_stage(page)
            if stage is None:
                if await captcha_visible(page):
                    return Manual("captcha_present")
                return Manual("login_wall" if await any_visible(page, MFA) else "form_changed")
            if stage not in STAGES:
                return Manual("form_changed")
            if await captcha_visible(page):
                return Manual("captcha_present")
            if STAGES[stage] == "review":
                break
            scan = ScanConfig(root=f"[data-automation-id='{stage}']", question="[data-automation-id^='formField']",
                              question_label="label, legend", resume=RESUME_INPUTS)
            try:
                fields = await enumerate_fields(page, scan)
            except FormTooLarge:
                return Manual("form_changed")
            if STAGES[stage] in SPECIAL_STAGES:
                for form_field in fields:
                    if form_field.type not in (CONSENT, ATTESTATION, FILE):
                        form_field.type = EEO
            plan = await plan_fill(fields, profile, ctx.resolve_fields, IDENTITY_NAMES)
            if plan.questions:
                return NeedsInput(plan.questions[:RESOLVE_BATCH])
            if plan.unfillable:
                return Manual("form_changed")
            fills = []
            for fill in plan.fills:
                if fill.field.type in (CONSENT, ATTESTATION) and fill.tick and not portal_consent.allowed(
                    fill.field.label, ctx.consent_sha256
                ):
                    # A saved answer is not enough: the text itself must be reviewed (R73).
                    if fill.field.required:
                        return Manual("consent_text_unrecognised")
                    answers -= 1
                    continue
                fills.append(fill)
            if not self.on_apply_host(page):
                return Manual("form_changed")
            await apply_fill(page, fills)
            if plan.resume is not None:
                await upload_document(page, plan.resume, document)
            every_field.extend(fields)
            answers += plan.answers_count
            moved = await self.advance(page, stage)
            if moved is not None:
                return moved
        else:
            return Manual("form_changed")

        button = await first_visible(page, (NEXT,))
        if button is None:
            return Manual("form_changed")
        proof = {
            "method": "auto", "adapter": self.vendor, "resume_sha256": document.sha256,
            "form_schema_sha256": form_schema_sha256(every_field), "answers_count": max(answers, 0),
        }
        before = self.submit_count(ctx.browser_job)
        await ctx.prepare_click()
        proof["clicked_at"] = _now_iso()
        await button.click()
        return await self.outcome(ctx, before, proof)


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


ADAPTER = WorkdayAdapter()
