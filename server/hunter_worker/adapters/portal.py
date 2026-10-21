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
  when its normalised text hash is reviewed (`portal_consent`) - read again,
  with the origin and tenant, immediately before the tick, since the page's
  script runs while the credentials are typed. An application stage's
  agreements are filled last, each re-scanned the same way first.
- `read_candidate_home` (R74, R99): at most 100 rows of the profile's cells,
  each URL cut to scheme, host, path and its job id, and no more rows than fit
  one broker frame.

Where one host serves many tenants (SuccessFactors' `company`), the profile's
`tenant_param` binds every check to the account's tenant as well as the
origin: before each credential, the submit, each consent tick, each stage
fill, advance and the final submit, and before a mailed link is opened.
- `PortalAdapter` (R73, R97): the posting -> sign in -> the stage walk, every
  field through `resolve_fields` with the form engine's helpers,
  special-category stages answered only from saved answers else the decline
  option, an unknown stage `Manual('form_changed')`, the requisition id to
  `portal_job_ref`, and the final submit by the engine's journaled R67 path.

The guard's allowed hosts for a job are the tenant host plus the vendor's
declared asset hosts (`hosts_for_tenant`), never every tenant: an adapter's
own `hosts` is empty, and the runner refuses a portal job without `hosts_for`. Each vendor
module's selectors model that vendor's public candidate UI as documented;
none was run against a live tenant. Nothing here logs a credential, a code,
a link, a label or page text.
"""

import asyncio
import json
import re
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Iterable, Optional, Pattern
from urllib.parse import parse_qs, urlencode, urlsplit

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
from server.services.hunter import broker_protocol, portal_vendors

POLL_SECONDS = 0.25
SIGN_IN_WAIT_SECONDS = 20.0
MAX_STAGES = 12
HOME_ROWS = 100
CELL_LIMIT = 200
URL_LIMIT = 512
# The query values a job URL keeps (MyGreenhouse's links carry `gh_jid`); the rest is dropped.
URL_QUERY_KEYS = ("gh_jid", "job_id")
# The rows must fit one broker frame with room for the request around them (W1).
ROWS_BUDGET_BYTES = broker_protocol.MAX_FRAME_BYTES - 8192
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


def _query_values(url: Optional[str], key: str) -> list[str]:
    try:
        return parse_qs(urlsplit(url or "").query, keep_blank_values=True).get(key, [])
    except ValueError:
        return []


def short_url(value: Any) -> str:
    """A row's job URL as scheme, host, path and its `gh_jid`/`job_id` value only,
    at most `URL_LIMIT` characters; "" when it is not an http(s) URL."""
    try:
        parts = urlsplit(str(value or "").strip())
        host = parts.hostname
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https") or not host:
        return ""
    query = parse_qs(parts.query)
    kept = {key: query[key][0] for key in URL_QUERY_KEYS if query.get(key)}
    url = f"{parts.scheme}://{host}{parts.path}" + (f"?{urlencode(kept)}" if kept else "")
    return url[:URL_LIMIT]


def _json_size(value: Any) -> int:
    """The UTF-8 size `broker_protocol.encode_frame` gives `value`."""
    return len(json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8"))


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
    # The query parameter that, with the host, names the tenant (SuccessFactors:
    # `company`, one host serving every customer of a data centre). None: the host alone.
    tenant_param: Optional[str] = None

    def __post_init__(self):
        if not self.auth:
            object.__setattr__(self, "auth", portal_vendors.VENDORS[self.vendor].auth)

    def tenant_of(self, url: Optional[str]) -> Optional[str]:
        """The tenant a URL names by `tenant_param` (exactly one non-empty value), else None."""
        if not self.tenant_param:
            return None
        values = _query_values(url, self.tenant_param)
        value = values[0].strip() if len(values) == 1 else ""
        return value or None

    def tenant_matches(self, page_url: Optional[str], tenant: Optional[str]) -> bool:
        """Whether `page_url` is on `tenant` beyond its host (W2). Always true for a
        vendor whose host is the tenant; otherwise the URL's `tenant_param` must
        equal `tenant`, case-insensitively, and no tenant is never a match."""
        if not self.tenant_param:
            return True
        value = self.tenant_of(page_url)
        wanted = (tenant or "").strip()
        return bool(value) and bool(wanted) and value.casefold() == wanted.casefold()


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
        # `jobs.py` passes these methods the account's `tenant_id` (Workday's module takes none).
        self.binds_tenant = True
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

    async def on_tenant(self, page: Any, origin: str, tenant: Optional[str]) -> bool:
        """`workday.same_origin` plus the profile's tenant beyond the host (W2), by the
        page's URL and by what the document itself says."""
        if not await workday.same_origin(page, origin):
            return False
        if not self.profile.tenant_param:
            return True
        if not self.profile.tenant_matches(page.url, tenant):
            return False
        try:
            live = await page.main_frame.evaluate("() => window.location.href")
        except Exception:  # noqa: BLE001 - navigating: not ours to type into
            return False
        return self.profile.tenant_matches(live, tenant)

    async def _fill(self, page: Any, selector: str, value: Any, origin: str, tenant: Optional[str]) -> bool:
        """`workday.fill_credential` after the tenant is re-checked too."""
        if not await self.on_tenant(page, origin, tenant):
            return False
        return await workday.fill_credential(page, selector, value, origin)

    async def _wall(self, page: Any) -> Optional[str]:
        """A CAPTCHA, a second factor or a password prompt: what stops a code being typed (W4)."""
        if await self.captcha_visible(page):
            return "captcha_present"
        if await any_visible(page, self.profile.mfa + self.profile.password_prompt):
            return "login_wall"
        return None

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
            # A CAPTCHA or a second factor beside the code field wins: the code is never typed (W4).
            wall = await self._wall(page)
            if wall is not None:
                return wall
            if await any_visible(page, (profile.code_input,)):
                # Both may have arrived between the two checks: the wall is looked for again.
                return await self._wall(page) or "code"
            if await any_visible(page, signed_in):
                return None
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
        tenant: Optional[str] = None,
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
        if not await self.on_tenant(page, origin, tenant):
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
            typed = await self._fill(page, f"{form} {profile.email}", login, origin, tenant)
            if not self.email_code:
                typed = typed and await self._fill(page, f"{form} {profile.password}", password, origin, tenant)
            login = password = None
            if not typed:
                if log is not None:
                    log.warning("hunter_worker_origin_refused step=credential")
                return "login_wall"
            button = page.main_frame.locator(f"{form} {profile.sign_in_submit}").first
            if not await button.count() or not await self.on_tenant(page, origin, tenant):
                return "login_wall"
            await button.click()
            if self.email_code:
                result = await self._by_code(
                    page, origin, signed_in, mail_code, code_wait_seconds, code_poll_seconds, wait_seconds, log,
                    tenant,
                )
            else:
                result = await self._settled(page, signed_in, wait_seconds)
            ok = result is None
            return result
        finally:
            await report(ok)

    async def _by_code(self, page: Any, origin: str, signed_in: tuple, mail_code: Callable[..., Awaitable[dict]],
                       code_wait_seconds: float, code_poll_seconds: float, wait_seconds: float,
                       log: Any, tenant: Optional[str] = None) -> Optional[str]:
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
        # The page may have changed while the code was awaited: the same check, again (W4).
        wall = await self._wall(page)
        if wall is not None:
            return wall
        typed = await self._fill(page, profile.code_input, code, origin, tenant)
        code = None
        if not typed:
            return "login_wall"
        button = page.main_frame.locator(profile.code_submit).first if profile.code_submit else None
        if button is None or not await button.count() or not await self.on_tenant(page, origin, tenant):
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
        tenant: Optional[str] = None,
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
        if not await self.on_tenant(page, origin, tenant):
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
        typed = await self._fill(page, f"{create_form} {profile.create_email}", login, origin, tenant)
        typed = typed and await self._fill(page, f"{create_form} {profile.create_password}", password, origin, tenant)
        if profile.create_verify_password:
            typed = typed and await self._fill(
                page, f"{create_form} {profile.create_verify_password}", password, origin, tenant
            )
        login = password = None
        if not typed:
            return "login_wall", consent_hash
        if consent_hash is not None:
            # The page's script ran while the credentials were typed: the text agreed to is
            # the text read now, on the tenant, or nothing is ticked (W3).
            text = await workday._label_of(checkbox)
            if (portal_consent.consent_sha256(text) != consent_hash or not portal_consent.allowed(text, consent_hashes)
                    or not await self.on_tenant(page, origin, tenant)):
                return "consent_text_unrecognised", consent_hash
            await checkbox.check()
        button = page.main_frame.locator(f"{create_form} {profile.create_submit}").first
        if not await button.count() or not await self.on_tenant(page, origin, tenant):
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

    async def verify_link(self, page: Any, origin: str, link: str, *, ready_timeout_ms: int = 15_000,
                          tenant: Optional[str] = None) -> bool:
        """Open a mailed verification link on the tenant's own origin (R71) - and, where
        the host serves many tenants, the account's own tenant (W2)."""
        if workday.origin_of(link) != origin or not self.profile.verified:
            return False
        if not self.profile.tenant_matches(link, tenant):
            return False
        response = await page.goto(link, wait_until="domcontentloaded")
        if getattr(response, "status", 200) >= 400 or not await self.on_tenant(page, origin, tenant):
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
        """At most 100 rows of the profile's cells, None when the page is not there
        (or is another tenant's). An empty cell is left out, except `status`; a
        `url` is shortened by `short_url`, and rows stop before their JSON would
        pass `ROWS_BUDGET_BYTES`, so the broker frame they travel in always fits (W1)."""
        profile = self.profile
        if not await any_visible(page, (profile.home,)):
            await page.goto(profile.home_url(base), wait_until="domcontentloaded")
            await _wait_for(page, (profile.home,), ready_timeout_ms)
        if not await any_visible(page, (profile.home,)) or not self.is_tenant_host(_host(page.url)):
            return None
        if not profile.tenant_matches(page.url, profile.tenant_of(base)):
            return None
        cells = [list(cell) for cell in profile.home_cells]
        rows = await page.main_frame.evaluate(_ROWS, [f"{profile.home} {profile.home_row}", HOME_ROWS, cells])
        out: list[dict] = []
        size = 2  # "[]"
        for row in (rows or [])[:HOME_ROWS]:
            if not isinstance(row, dict):
                continue
            kept = {}
            for key, _selector, _attr in profile.home_cells:
                value = short_url(row.get(key)) if key == "url" else str(row.get(key) or "")[:CELL_LIMIT]
                if value or key == "status":
                    kept[key] = value
            size += _json_size(kept) + (1 if out else 0)
            if size > ROWS_BUDGET_BYTES:
                break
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
        # No vendor-wide allowlist (W6): `hosts_for` is the only source of a job's
        # hosts - its tenant plus the declared assets - and the runner refuses a
        # portal job without it. Every host check here is the registry's rule.
        self.apply_hosts = self.hosts = frozenset()
        self.asset_hosts = frozenset(profile.asset_hosts)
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

    def on_tenant(self, page: Any, tenant: Optional[str]) -> bool:
        """`on_apply_host` and, where the host serves many tenants, the apply URL's own (W2)."""
        return self.on_apply_host(page) and self.profile.tenant_matches(getattr(page, "url", None), tenant)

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
        tenant = profile.tenant_of(ctx.apply_url)
        if profile.tenant_param and tenant is None:
            return Manual("adapter_not_available")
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
            tenant=tenant,
        )
        if reason is not None:
            return Manual(reason)
        return await self.walk(ctx, tenant)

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

    async def advance(self, page: Any, stage: str, tenant: Optional[str] = None) -> Optional[Outcome]:
        """Next: None once the next stage shows."""
        profile = self.profile
        button = await workday.first_visible(page, (profile.next,))
        if button is None or not self.on_tenant(page, tenant):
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

    async def _recheck(self, page: Any, scan: ScanConfig, fill: Any, consents: Iterable[str],
                       tenant: Optional[str]) -> Any:
        """An agreement's fill re-planned on the page as it is now (W3), or None when
        the page left the tenant, the control moved, or its text changed or is
        not reviewed. The scan re-marks every control, so the fill gets the new mark."""
        if not self.on_tenant(page, tenant):
            return None
        try:
            fields = await enumerate_fields(page, scan)
        except FormTooLarge:
            return None
        old = fill.field
        now = next((item for item in fields if item.ref == old.ref), None)
        if now is None or (now.name, now.kind, now.type, now.label, now.options) != (
            old.name, old.kind, old.type, old.label, old.options
        ):
            return None
        if fill.tick and not portal_consent.allowed(now.label, consents):
            return None
        return replace(fill, field=now)

    async def walk(self, ctx: RunContext, tenant: Optional[str] = None) -> Outcome:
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
            fills, agreements = [], []
            for fill in plan.fills:
                if fill.field.type in (CONSENT, ATTESTATION) and fill.tick and not portal_consent.allowed(
                    fill.field.label, ctx.consent_sha256
                ):
                    # A saved answer is not enough: the text itself must be reviewed (R73).
                    if fill.field.required:
                        return Manual("consent_text_unrecognised")
                    answers -= 1
                    continue
                (agreements if fill.field.type in (CONSENT, ATTESTATION) else fills).append(fill)
            if not self.on_tenant(page, tenant):
                return Manual("form_changed")
            await apply_fill(page, fills)
            if plan.resume is not None:
                if not self.on_tenant(page, tenant):
                    return Manual("form_changed")
                await upload_document(page, plan.resume, document)
            # Agreements last, each re-read on the page immediately before it is ticked (W3).
            for fill in agreements:
                fresh = await self._recheck(page, scan, fill, ctx.consent_sha256, tenant)
                if fresh is None:
                    return Manual("form_changed")
                await apply_fill(page, [fresh])
            every_field.extend(fields)
            answers += plan.answers_count
            moved = await self.advance(page, stage, tenant)
            if moved is not None:
                return moved
        else:
            return Manual("form_changed")

        button = await workday.first_visible(page, (profile.submit or profile.next,))
        if button is None or not self.on_tenant(page, tenant):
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
