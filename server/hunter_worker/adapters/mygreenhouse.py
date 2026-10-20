"""MyGreenhouse, status only (R99). **Experimental.**

One user-imported account per user on `my.greenhouse.io`
(`mygreenhouse:my.greenhouse.io:`), signed in by the email and the one-time
code MyGreenhouse mails to it (R98, read only through the broker). The
worker reads the "My applications" list - at most 100 rows of company, title,
status text and, when present, the job URL - and hands the rows to the
broker's `portal_status_rows`, which matches them API-side. It never applies,
creates an account, edits or withdraws anything, so this module has a
profile and no `ADAPTER`, and is not in `ADAPTER_MODULES`.

Every selector and page here models MyGreenhouse's public candidate UI as
documented; none was run against a live account.
"""

from typing import Optional

from server.hunter_worker.adapters.portal import PortalProfile
from server.services.hunter import portal_vendors

HOST = portal_vendors.VENDORS[portal_vendors.MYGREENHOUSE].single_host


def account_base(account: dict) -> Optional[str]:
    return f"https://{HOST}"


PROFILE = PortalProfile(
    vendor=portal_vendors.MYGREENHOUSE,
    sign_in_form="form#sign-in-form",
    email="input[name='email']",
    sign_in_submit="button[data-test='sign-in-submit']",
    login_errors=("[data-test='sign-in-error']",),
    mfa=("[data-test='two-factor']",),
    password_prompt=("input[type='password']",),
    code_input="input[name='security_code']",
    code_submit="button[data-test='security-code-submit']",
    home="[data-test='my-applications']",
    home_row="[data-test='application-card']",
    home_cells=(
        ("company", "[data-test='company-name']", ""), ("title", "[data-test='job-title']", ""),
        ("status", "[data-test='application-status']", ""), ("url", "a[data-test='job-link']", "href"),
    ),
    account_base=account_base,
    login_url=lambda base: base + "/users/sign_in",
    home_url=lambda base: base + "/applications",
)
