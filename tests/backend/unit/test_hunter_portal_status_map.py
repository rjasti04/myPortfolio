"""Workday's Candidate Home statuses -> application statuses (R74), and the
consent normalisation the account and apply runs hash (R70, R73)."""

import pytest

from server.hunter_worker import config, portal_consent
from server.hunter_worker.portal_status import PORTAL_STATUS_MAP, to_state
from server.models.hunter.application import APPLICATION_STATUSES


@pytest.mark.parametrize("text, state", [
    ("Interview", "interviewing"), ("Interview Scheduled", "interviewing"), ("  INTERVIEWING ", "interviewing"),
    ("Offer", "offer"), ("Offer Extended", "offer"),
    ("Not Selected", "rejected"), ("Unsuccessful", "rejected"), ("Rejected", "rejected"), ("Declined", "rejected"),
    ("not-selected", "rejected"), ("No longer under consideration", "rejected"),
    ("Withdrawn", "withdrawn"), ("Application Withdrawn", "withdrawn"),
])
def test_statuses_that_change_something(text, state):
    assert to_state(text) == state


@pytest.mark.parametrize("text", [
    "Submitted", "Application Received", "Received", "In Review", "Under Consideration", "Under Review",
    # Exact phrases only: never a substring free-for-all.
    "Pre-Interview Assessment Declined", "Offer letter template", "Interview feedback pending review",
    "Withdrawn by recruiter, reopened", "", None, "Something new",
])
def test_everything_else_changes_nothing(text):
    assert to_state(text) is None


def test_every_target_is_an_application_status():
    targets = {state for state in PORTAL_STATUS_MAP.values() if state is not None}
    assert targets == {"interviewing", "offer", "rejected", "withdrawn"}
    assert targets <= set(APPLICATION_STATUSES)


def test_consent_normalisation_absorbs_rendering_not_wording():
    text = "Yes, I have read and consent to the Terms and Conditions."
    digest = portal_consent.consent_sha256(text)
    for variant in ("yes I have read and consent to the terms and conditions",
                    "Yes,\u00a0I have read  and consent to the\nTerms and Conditions.",
                    "ＹＥＳ, I have read and consent to the Terms and Conditions!"):
        assert portal_consent.consent_sha256(variant) == digest, variant
    assert portal_consent.consent_sha256("Yes, I have read and consent to the Terms.") != digest


def test_the_shipped_allowlist_is_empty_and_fails_closed():
    assert portal_consent.KNOWN_CONSENT_SHA256 == frozenset()
    assert not portal_consent.allowed("I agree to the terms.")
    assert not portal_consent.allowed("", {portal_consent.consent_sha256("")})
    digest = portal_consent.consent_sha256("I agree to the terms.")
    assert portal_consent.allowed("I agree to the terms.", {digest})


def test_the_operator_extends_the_allowlist_through_the_environment():
    digest = portal_consent.consent_sha256("I agree to the terms.")
    loaded = config.load({"DATABASE_URL": "sqlite+aiosqlite://", "HUNTER_PORTAL_CONSENT_SHA256": f" {digest.upper()} ,"})
    assert loaded.portal_consent_sha256 == frozenset({digest})
    assert loaded.portal_status_interval_hours == 12
    with pytest.raises(RuntimeError):
        config.load({"DATABASE_URL": "sqlite+aiosqlite://", "HUNTER_PORTAL_CONSENT_SHA256": "not-a-hash"})
    hours = config.load({"DATABASE_URL": "sqlite+aiosqlite://", "HUNTER_PORTAL_STATUS_INTERVAL_HOURS": "6"})
    assert hours.portal_status_interval_hours == 6
