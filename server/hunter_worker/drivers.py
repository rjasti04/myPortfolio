"""One interface over every portal vendor's account pieces (R97).

`jobs.py` runs `account_create`, `account_verify` and `status_check` for any
registry vendor through `driver_for(vendor)`, so it names no vendor itself:

- Workday's driver delegates to `adapters/workday.py`'s module functions,
  unchanged (R97 keeps that module as it is), so a Workday job behaves exactly
  as in Phase 2.
- Every other vendor's is a `portal.PortalDriver` bound to the vendor module's
  `PROFILE`.

A driver exposes `is_tenant_host`, `tenant_origin`, `origin_of`,
`hosts_for_tenant`, `account_base`, `login_url`, `sign_in`, `create_account`,
`verify_link` and `read_candidate_home` with `workday.py`'s signatures (plus
`sign_in`'s R98 keywords, which Workday ignores), and the flags the jobs
branch on: `email_code`, `creates_accounts`, `verify_by_mail`,
`status_via_broker`, `job_timeout_seconds`, `home_markers`, `create_fields`.
Imports are lazy, as the adapter registry's, so a broken vendor module stops
only that vendor's jobs.
"""

import importlib
from typing import Any, Awaitable, Callable, Iterable, Optional

from server.hunter_worker import browser as browser_module
from server.hunter_worker.adapters import workday
from server.services.hunter import portal_vendors

# Registry vendors other than Workday whose module declares a `PROFILE`.
PROFILE_MODULES: dict[str, str] = {
    name: f"server.hunter_worker.adapters.{name}" for name in portal_vendors.CONSENTABLE if name != "workday"
}


class WorkdayDriver:
    """`workday.py`'s functions behind the driver interface, behaviour unchanged."""

    vendor = "workday"
    email_code = False
    creates_accounts = True
    verify_by_mail = True
    status_via_broker = False
    job_timeout_seconds = float(browser_module.WORKDAY_JOB_TIMEOUT_SECONDS)
    home_markers = (workday.HOME,)
    create_fields = ("email", "password", "verify_password")

    is_tenant_host = staticmethod(workday.is_tenant_host)
    tenant_origin = staticmethod(workday.tenant_origin)
    origin_of = staticmethod(workday.origin_of)
    hosts_for_tenant = staticmethod(workday.hosts_for_tenant)
    account_base = staticmethod(workday.account_base)
    create_account = staticmethod(workday.create_account)
    verify_link = staticmethod(workday.verify_link)
    read_candidate_home = staticmethod(workday.read_candidate_home)

    @staticmethod
    def login_url(base: str) -> str:
        return base + "/login"

    @staticmethod
    async def sign_in(
        page: Any, origin: str, credentials: Callable[[], Awaitable[dict]], report: Callable[[bool], Awaitable[Any]],
        *, signed_in: Iterable[str], mail_code: Any = None, code_wait_seconds: Any = None,
        code_poll_seconds: Any = None, **kwargs,
    ) -> Optional[str]:
        # Workday signs in by password; a mailed code there is a second factor and stops.
        return await workday.sign_in(page, origin, credentials, report, signed_in=signed_in, **kwargs)


WORKDAY = WorkdayDriver()
_CACHE: dict[str, Any] = {}


def driver_for(vendor: Optional[str]) -> Optional[Any]:
    """The account driver for a registry vendor, or None (unknown vendor, or a
    vendor module not written yet)."""
    if vendor == "workday":
        return WORKDAY
    module_name = PROFILE_MODULES.get(vendor or "")
    if module_name is None:
        return None
    if vendor not in _CACHE:
        try:
            module = importlib.import_module(module_name)
        except ModuleNotFoundError as exc:
            if exc.name == module_name:
                return None
            raise
        profile = getattr(module, "PROFILE", None)
        if profile is None:
            return None
        from server.hunter_worker.adapters.portal import PortalDriver

        _CACHE[vendor] = PortalDriver(profile)
    return _CACHE[vendor]
