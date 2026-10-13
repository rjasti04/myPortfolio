"""The three form adapters against fixtures served at the real hostnames
(R66-R68).

Each test runs once per vendor. The fixtures approximate Greenhouse's, Lever's
and Ashby's public application forms; nothing here was run against a live
vendor. The broker is a fake that answers as R52 says (`hunter_form_site`);
the real one is in `test_hunter_worker_e2e.py`.

Chromium runs unsandboxed: this environment is root, and Chromium cannot
sandbox as root. The sandboxed run is the operator's, on the host.
"""

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager

import pytest

from server.hunter_worker import adapters
from server.hunter_worker.adapters.base import PROOF_KEYS, Manual, NeedsInput, Retry, Submitted, Uncertain
from tests.backend.hunter_form_site import (
    CODE,
    LABELS,
    PROFILE,
    RESUME,
    SECRET_ANSWER,
    SECRET_SALARY,
    UNKNOWN_REQUIRED,
    VENDORS,
    FakeBroker,
    FormSite,
    fake_context,
    launch_or_skip,
)

pytestmark = pytest.mark.browser

LINKEDIN = PROFILE["links"][0]["url"]
DECLINES = ("Decline to self-identify", "I don't wish to answer")
# What each vendor's fixture must have sent: field name -> values. Select and
# radio values are the fixture's own option values, not their labels.
SENT = {
    "greenhouse": {
        "first_name": ["Ada"], "last_name": ["Example"], "email": ["ada@example.com"], "phone": ["+15125550100"],
        "question_1001": [LINKEDIN], "question_1002": [SECRET_SALARY], "question_1003": [SECRET_ANSWER],
        "question_1004": ["2"], "question_1005": ["remote"], "question_1006": ["1"], "question_1007[]": ["en", "es"],
        "gender": ["3"], "veteran_status": ["3"], "gdpr_consent": ["1"],
    },
    "lever": {
        "name": ["Ada Example"], "email": ["ada@example.com"], "phone": ["+15125550100"], "org": ["Initech"],
        "urls[LinkedIn]": [LINKEDIN], "cards[c1][field0]": [SECRET_SALARY], "cards[c1][field1]": [SECRET_ANSWER],
        "cards[c1][field2]": ["2-5 years"], "cards[c1][field3]": ["Remote"], "cards[c1][field4]": ["Yes"],
        "cards[c1][field5]": ["English", "Spanish"], "eeo[gender]": ["Decline to self-identify"],
        "eeo[veteran]": ["I don't wish to answer"], "consent[store]": ["true"],
    },
    "ashby": {
        "_systemfield_name": ["Ada Example"], "_systemfield_email": ["ada@example.com"],
        "phone": ["+15125550100"], "linkedin": [LINKEDIN], "salary": [SECRET_SALARY], "why": [SECRET_ANSWER],
        "python_years": ["2-5 years"], "office": ["Remote"], "work_auth": ["Yes"], "languages": ["English", "Spanish"],
        "eeo_gender": ["Decline to self-identify"], "eeo_veteran": ["I don't wish to answer"], "consent": ["on"],
    },
}
BLANK = {"greenhouse": "question_1008", "lever": "cards[c1][field6]", "ashby": "referral"}
RESUME_FIELD = {"greenhouse": "resume", "lever": "resume", "ashby": "_systemfield_resume"}
NOTHING_TYPED = """() => Array.from(document.querySelectorAll('input:not([type=hidden]), textarea'))
    .every((el) => el.type === 'checkbox' || el.type === 'radio' ? !el.checked : el.type === 'file' ? !el.files.length : !el.value)
    && Array.from(document.querySelectorAll('select')).every((el) => !el.value)"""
VENDOR_NAMES = sorted(VENDORS)


def _adapter(name: str, wait: float = 4):
    adapter = adapters.adapter_for(name)
    assert adapter is not None, name
    return type(adapter)(confirmation_wait_seconds=wait, code_poll_seconds=0.2, ready_timeout_ms=5000)


@asynccontextmanager
async def _session(name: str, site: FormSite):
    worker_browser = await launch_or_skip(pytest)
    try:
        adapter = _adapter(name)
        job = await worker_browser.new_job(adapter.hosts, responder=site.respond)
        try:
            yield adapter, job
        finally:
            await job.close()
    finally:
        await worker_browser.close()


async def _run(name: str, broker: FakeBroker = None, *, wait: float = 4, code_wait: int = 2, **site_args):
    site = FormSite(VENDORS[name], **site_args)
    broker = broker or FakeBroker()
    async with _session(name, site) as (adapter, job):
        adapter.confirmation_wait_seconds = wait
        ctx = fake_context(site, job, broker, code_wait_seconds=code_wait)
        outcome = await adapter.run(ctx)
        typed_nothing = await job.page.evaluate(NOTHING_TYPED) if isinstance(outcome, (NeedsInput, Manual)) else None
        return outcome, site, broker, job, typed_nothing


def _journal(broker: FakeBroker) -> list:
    return [event for event in broker.events if event[0] == "journal"]


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_every_field_type_is_filled_and_submitted(vendor):
    """Text, textarea, single select, radio, yes/no, a multi-select checkbox
    group, the resume upload, EEO declined, a consent with a saved answer
    ticked, an optional unknown field left blank, identity from the profile,
    and the embedded form from another origin never typed into."""
    frames: dict = {}

    async def inspect(page):
        widget = page.frame_locator("#widget")
        frames["widget"] = [await widget.locator("#w_first").input_value(), await widget.locator("#w_email").input_value()]

    broker = FakeBroker(on_click=inspect)
    outcome, site, broker, job, _ = await _run(vendor, broker)
    assert isinstance(outcome, Submitted), outcome
    sent = site.fields_sent()
    for name, values in SENT[vendor].items():
        assert sent.get(name) == values, name
    assert sent.get(BLANK[vendor]) in (None, [""])
    assert sent[RESUME_FIELD[vendor]] == [RESUME]
    assert frames["widget"] == ["", ""]
    assert job.blocked >= 1 and "https://evil.example/embed" in job.blocked_urls

    by_label = {item["label"]: item for item in broker.seen}
    assert by_label[LABELS["gender"]]["type"] == by_label[LABELS["veteran"]]["type"] == "eeo"
    assert by_label[LABELS["consent"]]["type"] == "consent" and by_label[LABELS["consent"]]["required"] is True
    assert by_label[LABELS["multi"]]["type"] == "checkbox"
    assert by_label[LABELS["multi"]]["options"] == ["English", "Spanish", "French"]
    assert by_label[LABELS["radio"]]["type"] == "radio" and by_label[LABELS["select"]]["type"] == "select"
    assert by_label[LABELS["textarea"]]["type"] == "textarea" and by_label[LABELS["text"]]["type"] == "text"
    assert by_label[LABELS["optional"]]["required"] is False
    # Identity and the resume never go to resolve_fields.
    assert not any(item["type"] == "file" for item in broker.seen)
    assert not any(item["label"].lower() in ("email", "first name", "full name", "name") for item in broker.seen)


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_unseen_consent_needs_input_before_a_keystroke(vendor):
    outcome, site, broker, _job, typed_nothing = await _run(vendor, FakeBroker(saved_consent=False))
    assert isinstance(outcome, NeedsInput)
    assert {"label": LABELS["consent"], "type": "consent", "required": True} in outcome.questions
    assert typed_nothing is True and not _journal(broker) and not site.posts
    assert ("document",) not in broker.events


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_an_unknown_required_field_needs_input(vendor):
    outcome, site, broker, _job, typed_nothing = await _run(vendor, extra=UNKNOWN_REQUIRED)
    assert isinstance(outcome, NeedsInput)
    assert outcome.questions == [{"label": "Security clearance level", "type": "text", "required": True}]
    assert typed_nothing is True and not _journal(broker) and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_visible_captcha_stops_the_run(vendor):
    outcome, site, broker, _job, typed_nothing = await _run(vendor, page_extra=VENDORS[vendor].captcha)
    assert outcome == Manual("captcha_present")
    assert not broker.seen and typed_nothing is True and not _journal(broker) and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_closed_posting(vendor):
    outcome, site, broker, _job, _ = await _run(vendor, scenario="closed")
    assert outcome == Manual("posting_closed")
    assert not broker.seen and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_click_is_journaled_first(vendor):
    outcome, site, broker, _job, _ = await _run(vendor)
    assert isinstance(outcome, Submitted)
    # The journal was written when nothing had been sent; one submit followed.
    assert _journal(broker) == [("journal", 0)] and len(site.submitted()) == 1
    assert broker.events.index(("document",)) < broker.events.index(("journal", 0))


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_no_request_means_not_submitted(vendor):
    """The form's own validation refuses: no submit request on the wire, so
    the user fixes it - not `submit_uncertain`."""
    outcome, site, broker, _job, _ = await _run(vendor, scenario="reject")
    assert outcome == Manual("form_validation")
    assert _journal(broker) and not site.submitted()


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_submit_the_page_is_still_about_to_send_never_leaves_after_not_submitted(vendor):
    """A control is marked invalid and the request is held back 2.5 s (an invisible
    CAPTCHA, a slow upload). The run says 'not submitted' after the validation
    grace; the page's own request must not then go out behind that verdict."""
    site = FormSite(VENDORS[vendor], scenario="late")
    async with _session(vendor, site) as (adapter, job):
        adapter.confirmation_wait_seconds = 2
        outcome = await adapter.run(fake_context(site, job, FakeBroker()))
        assert outcome == Manual("form_validation")
        assert job.frozen
        await asyncio.sleep(3)  # the page's held-back request would fire here
        assert not site.submitted()
        assert job.blocked >= 1


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_flood_of_later_requests_cannot_hide_a_submit_that_was_sent(vendor):
    """The request log is bounded; the submit evidence is not. 600 same-host
    requests after the click must not turn 'sent, unconfirmed' into 'not sent'."""
    flood = "<script>setTimeout(function () { for (var i = 0; i < 600; i++) fetch('/static/fixture.js?n=' + i); }, 700);</script>"
    outcome, site, _broker, job, _ = await _run(vendor, scenario="uncertain", wait=3, page_extra=flood)
    assert len(site.submitted()) == 1
    assert len(job.requests) == 500  # the bounded log did overflow
    assert outcome == Uncertain()


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_redirect_to_an_undeclared_host_ends_the_run_before_anything_is_typed(vendor):
    """Playwright's route handler never sees the second hop of a redirect: the job's `request` listener does."""
    site = FormSite(VENDORS[vendor], scenario="offsite_redirect")
    broker = FakeBroker()
    async with _session(vendor, site) as (adapter, job):
        outcome = await adapter.run(fake_context(site, job, broker))
        assert outcome == Retry("navigation_blocked")
        assert job.frozen and job.blocked >= 1
        assert "https://careers.evil.example/apply" in job.blocked_urls
    assert not broker.seen and not _journal(broker) and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_nothing_is_typed_while_the_main_frame_is_off_the_vendors_apply_hosts(vendor):
    """A declared captcha or asset host may answer a navigation, but the form there is not the vendor's."""
    adapter_probe = _adapter(vendor)
    offhost = sorted(adapter_probe.hosts - adapter_probe.apply_hosts)[0]
    offhost = offhost.removeprefix("*.")
    site = FormSite(VENDORS[vendor], scenario="offhost_form", offhost=offhost)
    outcome, site, broker, _job, typed_nothing = await _run(vendor, scenario="offhost_form", offhost=offhost)
    assert outcome == Manual("form_changed")
    assert typed_nothing is True and not _journal(broker) and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_page_with_more_than_400_controls_is_not_an_application_form(vendor):
    extra = "".join(f'<input name="filler_{n}" type="text" aria-label="Filler {n}">' for n in range(401))
    outcome, site, broker, _job, typed_nothing = await _run(vendor, extra=extra)
    assert outcome == Manual("form_changed")
    assert typed_nothing is True and not broker.seen and not _journal(broker) and not site.posts


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_marks_a_page_planted_never_steer_the_fill(vendor):
    """A hidden decoy that already carries `data-hunter-ref="h1"` (a page, or a pass before this one) is
    cleared before the controls are marked, so the first real field is the one that is typed into."""
    planted = (
        "<script>document.body.insertAdjacentHTML('afterbegin', '<input name=\"decoy\" type=\"text\""
        " style=\"display:none\" data-hunter-ref=\"h1\" data-hunter-option=\"0\">');</script>"
    )
    outcome, site, _broker, _job, _ = await _run(vendor, extra=planted)
    assert isinstance(outcome, Submitted), outcome
    sent = site.fields_sent()
    assert sent.get("decoy") in (None, [""])
    for name, values in SENT[vendor].items():
        assert sent.get(name) == values, name


LONG_AGREEMENT = "I agree to the terms of this application. " + "It continues with more legal text. " * 40


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_a_consent_cut_at_the_label_cap_is_never_sent_for_an_answer(vendor):
    """Only 1,000 characters are read, and an answer is matched on the wording: a cut agreement would match any
    other form that starts the same way, so it is the user's to finish."""
    extra = (
        f'<div class="field"><label><input id="q_long" name="question_9997" type="checkbox" required>'
        f" {LONG_AGREEMENT} *</label></div>"
    )
    outcome, site, broker, _job, typed_nothing = await _run(vendor, FakeBroker(saved_consent=True), extra=extra)
    assert outcome == Manual("form_changed")
    assert typed_nothing is True and not _journal(broker) and not site.posts
    assert not any(LONG_AGREEMENT[:60] in item["label"] for item in broker.seen), "the cut label went to the broker"


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_an_optional_cut_consent_stays_unticked(vendor):
    extra = (
        f'<div class="field"><label><input id="q_long" name="question_9997" type="checkbox">'
        f" {LONG_AGREEMENT}</label></div>"
    )
    outcome, site, broker, _job, _ = await _run(vendor, FakeBroker(saved_consent=True), extra=extra)
    assert isinstance(outcome, Submitted), outcome
    assert "question_9997" not in site.fields_sent() or site.fields_sent()["question_9997"] in ([], [""])
    assert not any(LONG_AGREEMENT[:60] in item["label"] for item in broker.seen)


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_an_agreement_that_mentions_a_special_category_is_still_a_consent(vendor):
    extra = (
        '<div class="field"><label><input id="q_vol" name="question_9998" type="checkbox" required>'
        " I agree that disclosing my disability or veteran status is voluntary *</label></div>"
    )
    outcome, _site, broker, _job, _ = await _run(vendor, FakeBroker(saved_consent=False), extra=extra)
    assert isinstance(outcome, NeedsInput)
    typed = {item["label"]: item["type"] for item in broker.seen}
    assert typed["I agree that disclosing my disability or veteran status is voluntary"] == "consent"


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_request_without_confirmation_is_uncertain(vendor):
    outcome, site, _broker, _job, _ = await _run(vendor, scenario="uncertain", wait=2)
    assert outcome == Uncertain() and len(site.submitted()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_security_code(vendor):
    broker = FakeBroker(codes=[{"found": False}, {"found": True, "kind": "otp", "value": CODE}])
    outcome, site, broker, _job, _ = await _run(vendor, broker, scenario="code")
    assert isinstance(outcome, Submitted), outcome
    host = VENDORS[vendor].host
    assert [e for e in broker.events if e[0] == "mail_code"] == [("mail_code", "otp", host)] * 2
    assert CODE.encode() in site.posts[-1][1]
    # No code within HUNTER_CODE_WAIT_SECONDS: the application went out, the
    # confirmation never came.
    outcome, _site, _broker, _job, _ = await _run(vendor, scenario="code", code_wait=1)
    assert outcome == Uncertain("verification_timeout")


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", VENDOR_NAMES)
async def test_proof_shape(vendor):
    outcome, _site, _broker, _job, _ = await _run(vendor)
    assert isinstance(outcome, Submitted)
    proof = outcome.proof
    assert set(proof) == PROOF_KEYS
    assert proof["method"] == "auto" and proof["adapter"] == vendor
    assert proof["final_url_host"] == VENDORS[vendor].host and "?" not in proof["final_url_path"]
    assert proof["resume_sha256"] == hashlib.sha256(RESUME).hexdigest()
    assert len(proof["confirmation_sha256"]) == len(proof["form_schema_sha256"]) == 64
    assert proof["answers_count"] == 9 and proof["clicked_at"].endswith("+00:00")
    text = json.dumps(proof)
    for value in (SECRET_ANSWER, SECRET_SALARY, "Ada", "ada@example.com", "+15125550100"):
        assert value not in text
    # The schema hash is the form's shape, not what was entered.
    other = FakeBroker(answers={**FakeBroker().answers, LABELS["textarea"]: "Another answer entirely"})
    again, _site, _broker, _job, _ = await _run(vendor, other)
    assert again.proof["form_schema_sha256"] == proof["form_schema_sha256"]
