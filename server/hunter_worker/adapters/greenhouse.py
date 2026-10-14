"""Greenhouse's hosted application form (R64, R66).

The job-boards page carries the form under the posting itself
(`/{board}/jobs/{id}`): `first_name`, `last_name`, `email`, `phone`, a resume
file input, `question_*` custom fields and an optional voluntary-disclosure
section (gender, race, veteran and disability status). It is protected by
invisible reCAPTCHA, whose badge is not a challenge; a visible checkbox or
image challenge is, and stops the run.

The selectors here model the public form as it is known today. They were
written against fixtures that approximate it, not against a live board; the
spike is where an operator checks them before automation is enabled.
"""

import re

from server.hunter_worker.adapters.form import FormAdapter, ScanConfig, SubmitRequest

APPLY_HOSTS = frozenset({
    "boards.greenhouse.io", "job-boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io",
})
# Static assets and the boards API the form posts its uploads through.
ASSET_HOSTS = frozenset({"boards.cdn.greenhouse.io", "job-boards.cdn.greenhouse.io", "boards-api.greenhouse.io"})
RECAPTCHA_HOSTS = frozenset({"www.google.com", "www.gstatic.com", "www.recaptcha.net"})


class GreenhouseAdapter(FormAdapter):
    vendor = "greenhouse"
    apply_hosts = APPLY_HOSTS
    asset_hosts = ASSET_HOSTS
    captcha_hosts = RECAPTCHA_HOSTS

    scan = ScanConfig(
        root="#application-form, form#application_form, form[action*='job_app']",
        question=".field, .select, .checkbox",
        question_label="label, .label",
        eeo=("#demographic-questions", "#eeoc_fields", ".demographic-section", "[id^='job_application_demographic']"),
        resume=("input[type=file]#resume", "input[type=file][name='resume']", "input[type=file][id*='resume']"),
    )
    ready_selector = "#application-form, form#application_form, form[action*='job_app']"
    identity_names = {"job_application[first_name]": "first_name", "job_application[last_name]": "last_name",
                      "job_application[email]": "email", "job_application[phone]": "phone"}
    closed_selectors = (".flash-error", "#flash_error", "[data-testid='job-not-found']")
    closed_text = re.compile(r"no longer (open|accepting applications)|job you are looking for is no longer", re.I)
    captcha_selectors = (
        "iframe[src*='/recaptcha/']:not([src*='size=invisible'])",
        "iframe[title*='recaptcha challenge' i]",
        "iframe[src*='hcaptcha.com']:not([src*='invisible'])",
        "iframe[src*='challenges.cloudflare.com']",
    )
    submit_selectors = (
        "#application-form button[type='submit']", "form#application_form button[type='submit']",
        "#submit_app", "button[type='submit']",
    )
    submit_requests = (
        # The job-boards app posts to the posting's own path; the legacy
        # embed posts to `/embed/job_app`; both are on the apply hosts.
        SubmitRequest(re.compile(r"^/[^/]+/jobs/\d+/?$")),
        SubmitRequest(re.compile(r"^/embed/job_app")),
        SubmitRequest(re.compile(r"^/v1/boards/[^/]+/jobs/\d+"), hosts=frozenset({"boards-api.greenhouse.io"})),
    )
    validation_selectors = (
        ".helper-text--error", "#error_explanation", ".field-error", "[aria-invalid='true']",
    )
    confirmation_path = re.compile(r"/confirmation/?$")
    confirmation_selectors = ("#application_confirmation", ".application-confirmation", "main", "body")
    confirmation_text = re.compile(r"thank you for applying|application (has been )?(submitted|received)", re.I)
    # A single code input. Some boards split the code over one box per
    # character; that variant is not modelled and ends `submit_uncertain`.
    code_selectors = ("input[name='security_code']", "input[autocomplete='one-time-code']")
    code_submit_selectors = ("#security-code-form button[type='submit']", "button[type='submit']")


ADAPTER = GreenhouseAdapter()
