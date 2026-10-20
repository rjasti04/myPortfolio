"""The generic candidate-portal driver (R97, R98). **Experimental.**

Workday's module (`workday.py`) is the model and stays as it is; this one
holds the same pieces parametrised by a `PortalProfile`, so that iCIMS,
SuccessFactors, Taleo, Oracle Recruiting Cloud and MyGreenhouse each declare
only their selectors, page paths and tenant shape:

- `PortalDriver.sign_in` - one login attempt (R72). Credentials are asked for
  only after the page's origin is the tenant's, the origin is re-checked
  immediately before **each** credential is typed, only the main frame is ever
  typed into, and the outcome is reported with `portal_login_result` exactly
  once on every path after the attempt is spent. A CAPTCHA, a second factor
  or an error is a failed attempt; nothing is solved, bypassed or waited out.
  For an `email_code` vendor (R98) the login email is typed, the form sent,
  and the one code the portal mails is read through the broker's
  `mail_code('otp', host)` - every 5 s up to `HUNTER_CODE_WAIT_SECONDS`, the
  job's heartbeat running meanwhile - and typed once. No code in time, a
  rejected code, a password prompt or a second factor after the code fails
  the attempt; no second code is ever asked for.
- `create_account` and `verify_link` (R70, R71): a consent box is ticked only
  when its normalised text hash is reviewed (`portal_consent`).
- `read_candidate_home` (R74, R99): at most 100 rows of the profile's cells.
- `PortalAdapter` (R73, R97): the posting -> sign in -> the stage walk, every
  field through `resolve_fields` with the form engine's helpers,
  special-category stages answered only from saved answers else the decline
  option, an unknown stage `Manual('form_changed')`, the requisition id to
  `portal_job_ref`, and the final submit by the engine's journaled R67 path.

The guard's allowed hosts for a job are the tenant host plus the vendor's
declared asset hosts (`hosts_for_tenant`), never every tenant. Each vendor
module's selectors model that vendor's public candidate UI as documented;
none was run against a live tenant. Nothing here logs a credential, a code,
a link, a label or page text.
"""

import asyncio
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Iterable, Optional, Pattern
from urllib.parse import urlsplit

from server.hunter_worker import portal_consent
from server.hunter_worker.adapters import workday
from server.hunter_worker.adapters.base import Manual, NeedsInput, Outcome, Retry, RunContext, StopJob
from server.hunter_worker.adapters.form import (
    ATTESTATION,
    CODE_POLL_SECONDS,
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
from server.services.hunter import portal_vendors

POLL_SECONDS = 0.25
SIGN_IN_WAIT_SECONDS = 20.0
MAX_STAGES = 12
HOME_ROWS = 100
CELL_LIMIT = 200
URL_LIMIT = 2048
# R65: a portal job may take 600 s (sign-in plus the stages), as Workday's.
JOB_TIMEOUT_SECONDS = 600.0

# A challenge a person would have to solve; an invisible widget's badge is not one.
CAPTCHA = (
    "iframe[src*='/recaptcha/']:not([src*='size=invisible'])", "iframe[title*='recaptcha challenge' i]",
    "iframe[src*='hcaptcha.com']:not([src*='invisible'])", "iframe[src*='challenges.cloudflare.com']",
)
VERIFIED_TEXT = re.compile(r"(account|email|e-mail) (address )?(has been )?(verified|confirmed|activated)", re.I)
CONFIRMATION_TEXT = re.compile(r"application (has been )?(submitted|received)|thank you for (applying|your application)", re.I)

_ROWS = """([row, limit, cells]) => Array.from(document.querySelectorAll(row)).slice(0, limit).map((el) => {
  const out = {};
  for (const [key, sel, attr] of cells) {
    const node = el.querySelector(sel);
    out[key] = !node ? "" : attr ? String(node[attr] || node.getAttribute(attr) || "")
      : node.textContent.replace(/\\s+/g, " ").trim();
  }
  return out;
})"""


def _none(_value: Any) -> None:
    return None


def _same(value: str) -> str:
    return value


@dataclass(frozen=True)
class PortalProfile:
    """One vendor's selectors, flags and page shape. Every selector is modelled
    from the vendor's public candidate UI (see each vendor module)."""

    vendor: str
    # From the registry when left empty: `password` or `email_code`.
    auth: str = ""
    # Sign-in. `password` is None for an email-code vendor.
    sign_in_form: str = "form"
    email: str = "input[type='email']"
    password: Optional[str] = None
    sign_in_submit: str = "button[type='submit']"
    # Account creation (vendors with `creates_accounts`).
    create_link: Optional[str] = None
    create_form: Optional[str] = None
    create_email: Optional[str] = None
    create_password: Optional[str] = None
    create_verify_password: Optional[str] = None
    create_checkbox: Optional[str] = None
    create_submit: Optional[str] = None
    created: tuple[str, ...] = ()
    verified: tuple[str, ...] = ()
    verified_text: Pattern = VERIFIED_TEXT
    login_errors: tuple[str, ...] = ()
    # A second factor (or, for a password vendor, any one-time-code prompt): the bot stops.
    mfa: tuple[str, ...] = ()
    # For an email-code vendor: a password field where the code should be.
    password_prompt: tuple[str, ...] = ()
    captcha: tuple[str, ...] = CAPTCHA
    # The posting.
    posting: str = ""
    closed: tuple[str, ...] = ()
    closed_text: Optional[Pattern] = None
    requisition: Optional[str] = None
    # The apply flow: the stage container, the attribute naming each stage, the
    # stage map (attribute value -> stage), and the special-category stages.
    stage: str = ""
    stage_attr: str = ""
    stages: dict[str, str] = field(default_factory=dict)
    special_stages: frozenset = frozenset()
    review_stage: str = "review"
    question: str = ""
    question_label: str = "label, legend"
    identity_names: dict[str, str] = field(default_factory=dict)
    resume_inputs: tuple[str, ...] = ("input[type=file]",)
    next: str = ""
    # The review stage's own submit button; `next` when the vendor reuses it.
    submit: Optional[str] = None
    stage_errors: tuple[str, ...] = ()
    confirmation: tuple[str, ...] = ()
    confirmation_text: Pattern = CONFIRMATION_TEXT
    submit_path: Pattern = re.compile(r"^$")
    # The candidate home: its container, one row, and `(key, selector, attribute)`
    # per cell (an empty attribute reads the text).
    home: str = ""
    home_row: str = ""
    home_cells: tuple[tuple[str, str, str], ...] = ()
    # The mailed sign-in code (R98).
    code_input: Optional[str] = None
    code_submit: Optional[str] = None
    # Hosts and pages.
    asset_hosts: frozenset = frozenset()
    account_base: Callable[[dict], Optional[str]] = _none
    login_url: Callable[[str], str] = _same
    home_url: Callable[[str], str] = _same
    flow_url: Callable[[str], str] = _same
    requisition_from_url: Callable[[str], Optional[str]] = _none
    job_timeout_seconds: float = JOB_TIMEOUT_SECONDS

    def __post_init__(self):
        if not self.auth:
            object.__setattr__(self, "auth", portal_vendors.VENDORS[self.vendor].auth)


async def _wait_for(page: Any, selectors: Iterable[str], timeout_ms: int) -> None:
    selectors = [selector for selector in selectors if selector]
    if selectors:
        await workday._wait_for(page, selectors, timeout_ms)


class PortalDriver:
    """`workday.py`'s module functions, bound to one profile: the interface
    `drivers.driver_for` hands `jobs.py` and `PortalAdapter` uses."""

    def __init__(self, profile: PortalProfile):
        self.profile = profile
        self.vendor = profile.vendor
        self.entry = portal_vendors.VENDORS[profile.vendor]
        self._rule = re.compile(self.entry.host_rule)
        self.email_code = profile.auth == portal_vendors.EMAIL_CODE
        self.creates_accounts = self.entry.creates_accounts
        self.verify_by_mail = self.entry.verify_by_mail
        # MyGreenhouse's rows are matched by the broker, API-side (R99).
        self.status_via_broker = profile.vendor == portal_vendors.MYGREENHOUSE
        self.job_timeout_seconds = profile.job_timeout_seconds
        self.home_markers = (profile.home,)
        self.create_fields = ("email", "password") + (("verify_password",) if profile.create_verify_password else ())

    # --- hosts and URLs ------------------------------------------------------------------

    def is_tenant_host(self, host: Optional[str]) -> bool:
        host = (host or "").lower().rstrip(".")
        return bool(host) and self._rule.fullmatch(host) is not None

    def tenant_host(self, url: Optional[str]) -> Optional[str]:
        """The tenant host of an `https` URL of this vendor's (Oracle: with its path marker), else None."""
        return portal_vendors.apply_host(url) if portal_vendors.vendor_for_url(url) == self.vendor else None

    @staticmethod
    def tenant_origin(host: str) -> str:
        return workday.tenant_origin(host)

    @staticmethod
    def origin_of(url: Optional[str]) -> Optional[str]:
        return workday.origin_of(url)

    def hosts_for_tenant(self, host: str) -> frozenset:
        """What the guard allows for one tenant's job: its host and the vendor's assets."""
        return frozenset({host.lower()}) | self.profile.asset_hosts

    def account_base(self, account: dict) -> Optional[str]:
        """The site root for a `portal_accounts` row, on the row's own tenant host."""
        host = (account.get("tenant_host") or self.entry.single_host or "").lower()
        if not self.is_tenant_host(host):
            return None
        base = self.profile.account_base({**account, "tenant_host": host})
        return base if base and workday.origin_of(base) == self.tenant_origin(host) else None

    def login_url(self, base: str) -> str:
        return self.profile.login_url(base)

    # --- page helpers --------------------------------------------------------------------

    async def captcha_visible(self, page: Any) -> bool:
        return await any_visible(page, self.profile.captcha, min_size=30)

    async def _settled(self, page: Any, signed_in: Iterable[str], wait_seconds: float,
                       walls: Iterable[str] = ()) -> Optional[str]:
        profile, walls = self.profile, tuple(walls)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + wait_seconds
        while True:
            if await any_visible(page, signed_in):
                return None
            if await self.captcha_visible(page):
                return "captcha_present"
            if await any_visible(page, profile.mfa + walls):
                return "login_wall"
            if await any_visible(page, profile.login_errors):
                return "portal_login_failed"
            if loop.time() >= deadline:
                return "portal_login_failed"
            await asyncio.sleep(POLL_SECONDS)

    async def _code_prompt(self, page: Any, signed_in: Iterable[str], wait_seconds: float) -> Optional[str]:
        """After the email is sent: `"code"` once the code field shows, None if
        the portal signed in without one, else a reason code."""
        profile = self.profile
        loop = asyncio.get_running_loop()
        deadline = loop.time() + wait_seconds
        while True:
            if await any_visible(page, (profile.code_input,)):
                return "code"
            if await any_visible(page, signed_in):
                return None
            if await self.captcha_visible(page):
                return "captcha_present"
            if await any_visible(page, profile.mfa + profile.password_prompt):
                return "login_wall"
            if await any_visible(page, profile.login_errors) or loop.time() >= deadline:
                return "portal_login_failed"
            await asyncio.sleep(POLL_SECONDS)

    @staticmethod
    async def _await_code(mail_code: Callable[..., Awaitable[dict]], host: Optional[str], wait_seconds: float,
                          poll_seconds: float, log: Any) -> Optional[str]:
        """The one code mailed for this attempt, polled through the broker (R98)."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max(1.0, float(wait_seconds))
        while True:
            try:
                reply = await mail_code("otp", host)
            except BrokerError as exc:
                if exc.stop:
                    raise StopJob(exc.code) from None
                if log is not None:
                    log.info("hunter_worker_code_refused code=%s", exc.code)
                return None
            value = (reply or {}).get("value") if (reply or {}).get("found") else None
            if isinstance(value, str) and value:
                return value
            if loop.time() + poll_seconds > deadline:
                return None
            await asyncio.sleep(poll_seconds)

    # --- sign-in (R72, R98) --------------------------------------------------------------

    async def sign_in(
        self,
        page: Any,
        origin: str,
        credentials: Callable[[], Awaitable[dict]],
        report: Callable[[bool], Awaitable[Any]],
        *,
        signed_in: Iterable[str],
        ready_timeout_ms: int = 15_000,
        wait_seconds: float = SIGN_IN_WAIT_SECONDS,
        log: Any = None,
        mail_code: Optional[Callable[..., Awaitable[dict]]] = None,
        code_wait_seconds: float = 240,
        code_poll_seconds: float = CODE_POLL_SECONDS,
    ) -> Optional[str]:
        """One login (R72, R98). None when signed in, else a reason code.

        Before the credentials are asked for, nothing is spent: a CAPTCHA, a
        second-factor page, a sign-in form outside the main frame or a page off
        the tenant's origin ends it with no attempt. After, the attempt is spent
        and `report(ok)` runs exactly once, whatever happens."""
        profile, signed_in = self.profile, tuple(signed_in)
        await _wait_for(page, (profile.sign_in_form, *signed_in, *profile.mfa), ready_timeout_ms)
        if await self.captcha_visible(page):
            return "captcha_present"
        if await any_visible(page, profile.mfa):
            return "login_wall"
        if not await workday.same_origin(page, origin):
            if log is not None:
                log.warning("hunter_worker_origin_refused step=sign_in")
            return "login_wall"
        form = profile.sign_in_form
        if self.email_code:
            if mail_code is None or not profile.code_input or await any_visible(page, profile.password_prompt):
                return "login_wall"
            wanted = f"{form} {profile.email}"
        else:
            wanted = f"{form} {profile.password}"
        if not await page.main_frame.locator(wanted).count():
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
            if self.email_code:
                login, password = secret.get("login_email") or secret.get("username"), None
            else:
                login, password = secret.get("username") or secret.get("login_email"), secret.get("password")
            secret = None
            typed = await workday.fill_credential(page, f"{form} {profile.email}", login, origin)
            if not self.email_code:
                typed = typed and await workday.fill_credential(page, f"{form} {profile.password}", password, origin)
            login = password = None
            if not typed:
                if log is not None:
                    log.warning("hunter_worker_origin_refused step=credential")
                return "login_wall"
            button = page.main_frame.locator(f"{form} {profile.sign_in_submit}").first
            if not await button.count() or not await workday.same_origin(page, origin):
                return "login_wall"
            await button.click()
            if self.email_code:
                result = await self._by_code(
                    page, origin, signed_in, mail_code, code_wait_seconds, code_poll_seconds, wait_seconds, log,
                )
            else:
                result = await self._settled(page, signed_in, wait_seconds)
            ok = result is None
            return result
        finally:
            await report(ok)

    async def _by_code(self, page: Any, origin: str, signed_in: tuple, mail_code: Callable[..., Awaitable[dict]],
                       code_wait_seconds: float, code_poll_seconds: float, wait_seconds: float,
                       log: Any) -> Optional[str]:
        """R98, once the email is sent: the code prompt, the one mailed code, typed once."""
        profile = self.profile
        prompt = await self._code_prompt(page, signed_in, wait_seconds)
        if prompt != "code":
            return prompt
        code = await self._await_code(mail_code, _host(origin), code_wait_seconds, code_poll_seconds, log)
        if code is None:
            if log is not None:
                log.info("hunter_worker_code_missing")
            return "portal_login_failed"
        typed = await workday.fill_credential(page, profile.code_input, code, origin)
        code = None
        if not typed:
            return "login_wall"
        button = page.main_frame.locator(profile.code_submit).first if profile.code_submit else None
        if button is None or not await button.count() or not await workday.same_origin(page, origin):
            return "login_wall"
        await button.click()
        # A second factor or a password prompt after the code is still a failure.
        return await self._settled(page, signed_in, wait_seconds, profile.password_prompt)

    # --- account creation and verification (R70, R71) -----------------------------------

    async def create_account(
        self,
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
        """`workday.create_account` for this profile: `(reason, consent_sha256)`,
        credentials asked for only once the consent text is known to be
        reviewed, and `journal(consent_sha256)` immediately before the click."""
        profile = self.profile
        if not self.creates_accounts or not profile.create_form or not profile.create_submit:
            return "adapter_not_available", None
        create_form = profile.create_form
        await page.goto(self.login_url(base), wait_until="domcontentloaded")
        await _wait_for(page, (profile.sign_in_form, create_form, profile.create_link), ready_timeout_ms)
        if await self.captcha_visible(page):
            return "captcha_present", None
        if not await workday.same_origin(page, origin):
            return "login_wall", None
        if not await any_visible(page, (create_form,)):
            link = page.main_frame.locator(profile.create_link).first if profile.create_link else None
            if link is None or not await link.count():
                return "form_changed", None
            await link.click()
            await _wait_for(page, (create_form,), ready_timeout_ms)
        form = page.main_frame.locator(create_form).first
        if not await form.count() or not await form.is_visible():
            return "form_changed", None
        if await self.captcha_visible(page):
            return "captcha_present", None

        consent_hash = None
        checkbox = page.main_frame.locator(f"{create_form} {profile.create_checkbox}").first \
            if profile.create_checkbox else None
        if checkbox is not None and await checkbox.count():
            text = await workday._label_of(checkbox)
            consent_hash = portal_consent.consent_sha256(text)
            if not portal_consent.allowed(text, consent_hashes):
                return "consent_text_unrecognised", consent_hash

        secret = await credentials()
        secret = secret if isinstance(secret, dict) else {}
        login = secret.get("username") or secret.get("login_email")
        password = secret.get("password")
        secret = None
        typed = await workday.fill_credential(page, f"{create_form} {profile.create_email}", login, origin)
        typed = typed and await workday.fill_credential(
            page, f"{create_form} {profile.create_password}", password, origin
        )
        if profile.create_verify_password:
            typed = typed and await workday.fill_credential(
                page, f"{create_form} {profile.create_verify_password}", password, origin
            )
        login = password = None
        if not typed:
            return "login_wall", consent_hash
        if consent_hash is not None:
            await checkbox.check()
        button = page.main_frame.locator(f"{create_form} {profile.create_submit}").first
        if not await button.count() or not await workday.same_origin(page, origin):
            return "login_wall", consent_hash
        if journal is not None:
            await journal(consent_hash)
        await button.click()
        result = await self._settled(page, profile.created, wait_seconds)
        if result == "portal_login_failed":
            if not await any_visible(page, profile.login_errors):
                # No marker either way: journaled before the click, so the account waits for
                # its verification (or its first sign-in) rather than being given up on.
                return None, consent_hash
            result = "form_validation"
        return result, consent_hash

    async def verify_link(self, page: Any, origin: str, link: str, *, ready_timeout_ms: int = 15_000) -> bool:
        """Open a mailed verification link on the tenant's own origin (R71)."""
        if workday.origin_of(link) != origin or not self.profile.verified:
            return False
        response = await page.goto(link, wait_until="domcontentloaded")
        if getattr(response, "status", 200) >= 400 or not await workday.same_origin(page, origin):
            return False
        await _wait_for(page, self.profile.verified, ready_timeout_ms)
        marker = await workday.first_visible(page, self.profile.verified)
        if marker is None:
            return False
        try:
            return bool(self.profile.verified_text.search(await marker.inner_text()))
        except Exception:  # noqa: BLE001 - navigated away: not confirmed
            return False

    # --- the candidate home (R74, R99) ---------------------------------------------------

    async def read_candidate_home(self, page: Any, base: str, *, ready_timeout_ms: int = 15_000) -> Optional[list[dict]]:
        """At most 100 rows of the profile's cells, None when the page is not there.
        An empty cell is left out, except `status`."""
        profile = self.profile
        if not await any_visible(page, (profile.home,)):
            await page.goto(profile.home_url(base), wait_until="domcontentloaded")
            await _wait_for(page, (profile.home,), ready_timeout_ms)
        if not await any_visible(page, (profile.home,)) or not self.is_tenant_host(_host(page.url)):
            return None
        cells = [list(cell) for cell in profile.home_cells]
        rows = await page.main_frame.evaluate(_ROWS, [f"{profile.home} {profile.home_row}", HOME_ROWS, cells])
        out = []
        for row in (rows or [])[:HOME_ROWS]:
            if not isinstance(row, dict):
                continue
            kept = {}
            for key, _selector, _attr in profile.home_cells:
                value = str(row.get(key) or "")[: URL_LIMIT if key == "url" else CELL_LIMIT]
                if value or key == "status":
                    kept[key] = value
            out.append(kept)
        return out


def _host(url: Optional[str]) -> Optional[str]:
    try:
        return (urlsplit(url or "").hostname or "").lower() or None
    except ValueError:
        return None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# --- the apply run -----------------------------------------------------------------------


class PortalAdapter(FormAdapter):
    """`WorkdayAdapter`'s run for one profile (R73, R97)."""

    # No post-submit code on these portals; a code at sign-in is R98's or a second factor.
    code_selectors = ()
    # Only the dedicated element, after the submit request, is proof.
    confirmation_needs_request = True
    confirmation_hint_selectors = ("[role='dialog']", "main")

    def __init__(self, profile: PortalProfile, **kwargs):
        super().__init__(**kwargs)
        self.profile = profile
        self.driver = PortalDriver(profile)
        self.vendor = profile.vendor
        self.apply_hosts = frozenset("*" + suffix for suffix in self.driver.entry.host_suffixes)
        self.asset_hosts = frozenset(profile.asset_hosts)
        self.hosts = frozenset(self.apply_hosts | self.asset_hosts)
        self.job_timeout_seconds = profile.job_timeout_seconds
        self.closed_selectors = profile.closed
        self.closed_text = profile.closed_text
        self.captcha_selectors = profile.captcha
        self.submit_requests = (SubmitRequest(profile.submit_path),)
        self.validation_selectors = profile.stage_errors + ("[aria-invalid='true']",)
        self.confirmation_selectors = profile.confirmation
        self.confirmation_text = profile.confirmation_text

    def hosts_for(self, apply_url: Optional[str]) -> frozenset:
        host = self.driver.tenant_host(apply_url)
        return self.driver.hosts_for_tenant(host) if host else frozenset()

    async def captcha_visible(self, page: Any) -> bool:
        return await self.driver.captcha_visible(page)

    async def confirmation(self, page: Any) -> Optional[str]:
        if not self.driver.is_tenant_host(_host(page.url)):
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
        """The main frame is on one of this vendor's tenant hosts (the guard already limits the job to one)."""
        parts = urlsplit(getattr(page, "url", None) or "")
        return parts.scheme == "https" and parts.port in (None, 443) and self.driver.is_tenant_host(parts.hostname)

    def is_submit(self, method: str, host: str, path: str) -> bool:
        return self.driver.is_tenant_host(host) and any(
            method == rule.method and rule.path.search(path) for rule in self.submit_requests
        )

    async def run(self, ctx: RunContext) -> Outcome:
        profile, driver = self.profile, self.driver
        host = driver.tenant_host(ctx.apply_url)
        if host is None or ctx.portal_credentials is None or ctx.portal_login_result is None:
            return Manual("adapter_not_available")
        origin = driver.tenant_origin(host)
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
        await _wait_for(page, (profile.posting, *profile.closed), self.ready_timeout_ms)
        if await self.is_closed(page):
            return Manual("posting_closed")
        if await self.captcha_visible(page):
            return Manual("captcha_present")
        if not await any_visible(page, (profile.posting,)):
            return Manual("form_changed")

        ref = await self.requisition_id(page) or profile.requisition_from_url(ctx.apply_url)
        if ref and ctx.record_job_ref is not None:
            await ctx.record_job_ref(ref[:CELL_LIMIT])

        await page.goto(profile.flow_url(ctx.apply_url), wait_until="domcontentloaded")
        reason = await driver.sign_in(
            page, origin,
            lambda: ctx.portal_credentials("login", origin),
            ctx.portal_login_result,
            signed_in=(profile.stage,), ready_timeout_ms=self.ready_timeout_ms, log=ctx.log,
            mail_code=ctx.mail_code, code_wait_seconds=ctx.code_wait_seconds, code_poll_seconds=self.code_poll_seconds,
        )
        if reason is not None:
            return Manual(reason)
        return await self.walk(ctx)

    async def requisition_id(self, page: Any) -> Optional[str]:
        if not self.profile.requisition:
            return None
        marker = await workday.first_visible(page, (self.profile.requisition,))
        if marker is None:
            return None
        try:
            words = (await marker.inner_text()).split()
        except Exception:  # noqa: BLE001 - gone: fall back to the URL
            return None
        return words[-1][:CELL_LIMIT] if words else None

    async def current_stage(self, page: Any) -> Optional[str]:
        await _wait_for(page, (self.profile.stage,), self.ready_timeout_ms)
        stage = await workday.first_visible(page, (self.profile.stage,))
        if stage is None:
            return None
        return await stage.get_attribute(self.profile.stage_attr)

    async def advance(self, page: Any, stage: str) -> Optional[Outcome]:
        """Next: None once the next stage shows."""
        profile = self.profile
        button = await workday.first_visible(page, (profile.next,))
        if button is None or not self.on_apply_host(page):
            return Manual("form_changed")
        await button.click()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.ready_timeout_ms / 1000
        while True:
            current = await workday.first_visible(page, (profile.stage,))
            if current is not None and await current.get_attribute(profile.stage_attr) != stage:
                return None
            if await self.captcha_visible(page):
                return Manual("captcha_present")
            if await any_visible(page, profile.stage_errors):
                return Manual("form_validation")
            if loop.time() >= deadline:
                return Retry("page_timeout")
            await asyncio.sleep(POLL_SECONDS)

    async def walk(self, ctx: RunContext) -> Outcome:
        profile = self.profile
        page = ctx.page
        document = checked_document(await ctx.document())
        fields_profile = await ctx.profile_fields()
        every_field: list = []
        answers = 0
        for _ in range(MAX_STAGES):
            stage = await self.current_stage(page)
            if stage is None:
                if await self.captcha_visible(page):
                    return Manual("captcha_present")
                return Manual("login_wall" if await any_visible(page, profile.mfa) else "form_changed")
            if stage not in profile.stages:
                return Manual("form_changed")
            if await self.captcha_visible(page):
                return Manual("captcha_present")
            if profile.stages[stage] == profile.review_stage:
                break
            scan = ScanConfig(root=f"{profile.stage}[{profile.stage_attr}='{stage}']", question=profile.question,
                              question_label=profile.question_label, resume=profile.resume_inputs)
            try:
                fields = await enumerate_fields(page, scan)
            except FormTooLarge:
                return Manual("form_changed")
            if profile.stages[stage] in profile.special_stages:
                for form_field in fields:
                    if form_field.type not in (CONSENT, ATTESTATION, FILE):
                        form_field.type = EEO
            plan = await plan_fill(fields, fields_profile, ctx.resolve_fields, profile.identity_names)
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

        button = await workday.first_visible(page, (profile.submit or profile.next,))
        if button is None or not self.on_apply_host(page):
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
