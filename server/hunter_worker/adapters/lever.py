"""Lever's hosted application form (R64, R66).

The form lives at `jobs.lever.co/{site}/{posting}/apply`: `resume`, `name`,
`email`, `phone`, `org`, `urls[...]`, `cards[...]` custom questions inside
`.application-question` blocks (a card's label is the block's
`.application-label`, not a `<label>`), the `eeo[...]` survey, and hCaptcha.

The selectors here model the public form as it is known today. They were
written against fixtures that approximate it, not against a live posting;
the spike is where an operator checks them before automation is enabled.
"""

import re

from server.hunter_worker.adapters.form import FormAdapter, ScanConfig, SubmitRequest

APPLY_HOSTS = frozenset({"jobs.lever.co", "jobs.eu.lever.co"})
ASSET_HOSTS: frozenset = frozenset()
HCAPTCHA_HOSTS = frozenset({"hcaptcha.com", "*.hcaptcha.com"})
_APPLY_PATH = re.compile(r"/apply/?$")


class LeverAdapter(FormAdapter):
    vendor = "lever"
    apply_hosts = APPLY_HOSTS
    asset_hosts = ASSET_HOSTS
    captcha_hosts = HCAPTCHA_HOSTS

    scan = ScanConfig(
        root="form#application-form, form[action$='/apply']",
        question=".application-question",
        question_label=".application-label",
        eeo=(".eeo-section", "[name^='eeo[']"),
        resume=("input[type=file][name='resume']",),
    )
    ready_selector = "form#application-form, form[action$='/apply']"
    closed_selectors = (".posting-closed", ".error-page")
    closed_text = re.compile(r"couldn't find anything here|no longer accepting applications|posting (is )?closed", re.I)
    captcha_selectors = (
        "iframe[src*='hcaptcha.com']:not([src*='invisible'])",
        "iframe[src*='/recaptcha/']:not([src*='size=invisible'])",
        "iframe[src*='challenges.cloudflare.com']",
    )
    submit_selectors = ("#btn-submit", "form#application-form button[type='submit']", "button[type='submit']")
    submit_requests = (SubmitRequest(re.compile(r"^/[^/]+/[0-9a-f-]{36}/apply/?$")),)
    validation_selectors = (".application-error", ".error-message", "[aria-invalid='true']")
    confirmation_path = re.compile(r"/thanks/?$")
    confirmation_selectors = (".application-confirmation", "main", "body")
    confirmation_text = re.compile(r"application submitted|thank(s| you) for applying", re.I)

    def form_url(self, apply_url: str) -> str:
        base, _, query = apply_url.partition("?")
        if _APPLY_PATH.search(base):
            return apply_url
        return base.rstrip("/") + "/apply" + (f"?{query}" if query else "")


ADAPTER = LeverAdapter()
