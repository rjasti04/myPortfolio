"""Ashby's hosted application form (R64, R66).

The form is the posting's `/application` tab on `jobs.ashbyhq.com`: system
fields `_systemfield_name`, `_systemfield_email` and `_systemfield_resume`,
custom questions in `.ashby-application-form-field-entry` blocks, an
optional EEOC survey, and reCAPTCHA. It submits through the GraphQL endpoint
and confirms in place, without a navigation, so the confirmation is read
from the success container only.

The selectors here model the public form as it is known today. They were
written against fixtures that approximate it, not against a live posting;
the spike is where an operator checks them before automation is enabled.
"""

import re

from server.hunter_worker.adapters.form import FormAdapter, ScanConfig, SubmitRequest

APPLY_HOSTS = frozenset({"jobs.ashbyhq.com"})
ASSET_HOSTS = frozenset({"cdn.ashbyprd.com"})
RECAPTCHA_HOSTS = frozenset({"www.google.com", "www.gstatic.com", "www.recaptcha.net"})
_APPLICATION_PATH = re.compile(r"/application/?$")


class AshbyAdapter(FormAdapter):
    vendor = "ashby"
    apply_hosts = APPLY_HOSTS
    asset_hosts = ASSET_HOSTS
    captcha_hosts = RECAPTCHA_HOSTS

    scan = ScanConfig(
        root=".ashby-application-form-container",
        question=".ashby-application-form-field-entry",
        question_label=".ashby-application-form-question-title",
        eeo=(".ashby-eeoc-survey",),
        resume=("input[type=file]#_systemfield_resume", "input[type=file][name='_systemfield_resume']"),
    )
    ready_selector = ".ashby-application-form-container"
    identity_names = {"_systemfield_name": "full_name", "_systemfield_email": "email", "_systemfield_phone": "phone"}
    closed_selectors = (".ashby-job-posting-not-found",)
    closed_text = re.compile(r"job not found|no longer accepting applications", re.I)
    captcha_selectors = (
        "iframe[src*='/recaptcha/']:not([src*='size=invisible'])",
        "iframe[title*='recaptcha challenge' i]",
        "iframe[src*='hcaptcha.com']:not([src*='invisible'])",
        "iframe[src*='challenges.cloudflare.com']",
    )
    submit_selectors = (".ashby-application-form-submit-button", "button[type='submit']")
    submit_requests = (SubmitRequest(re.compile(r"^/api/non-user-graphql/?$")),)
    validation_selectors = (".ashby-application-form-field-error", ".ashby-application-form-error", "[aria-invalid='true']")
    confirmation_path = None
    confirmation_selectors = (".ashby-application-form-success-container",)
    confirmation_text = re.compile(r"thank you for applying|application (was |has been )?(successfully )?submitted", re.I)

    def form_url(self, apply_url: str) -> str:
        base, _, query = apply_url.partition("?")
        if _APPLICATION_PATH.search(base):
            return apply_url
        return base.rstrip("/") + "/application" + (f"?{query}" if query else "")


ADAPTER = AshbyAdapter()
