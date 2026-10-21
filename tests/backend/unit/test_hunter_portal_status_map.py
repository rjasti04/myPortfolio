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


# --- per-vendor phrases (R100) ---------------------------------------------------------------


@pytest.mark.parametrize("vendor, text, state", [
    ("icims", "No longer under consideration", "rejected"), ("icims", "Position Filled", "rejected"),
    ("icims", "Phone Screen", "interviewing"), ("icims", "Withdrawn by candidate", "withdrawn"),
    ("taleo", "Not selected", "rejected"), ("taleo", "Selected for Interview", "interviewing"),
    ("successfactors", "Withdrawn by candidate", "withdrawn"), ("successfactors", "Disqualified", "rejected"),
    ("successfactors", "Offer Approved", "offer"),
    ("oracle", "Offer accepted", "offer"), ("oracle", "Not Selected", "rejected"),
    ("mygreenhouse", "Rejected", "rejected"), ("mygreenhouse", "Interviewing", "interviewing"),
    # A vendor's own wording never hides the shared table.
    ("taleo", "Offer", "offer"), ("icims", "Withdrawn", "withdrawn"),
])
def test_each_vendors_own_phrases(vendor, text, state):
    assert to_state(text, vendor) == state


@pytest.mark.parametrize("vendor, text", [
    ("icims", "Application under review"), ("successfactors", "Forwarded to Hiring Manager"),
    ("taleo", "Submission received"), ("oracle", "Application complete"), ("mygreenhouse", "Under review"),
    # Another vendor's phrase is not this one's.
    ("workday", "Withdrawn by candidate"), ("workday", "Offer accepted"),
])
def test_a_vendor_phrase_that_means_no_change(vendor, text):
    assert to_state(text, vendor) is None


@pytest.mark.parametrize("text, state", [
    # The broker maps MyGreenhouse's rows with no vendor (R99): the one-argument call.
    ("Application submitted", None), ("Under review", None), ("In review", None),
    ("Interviewing", "interviewing"), ("Offer", "offer"), ("Rejected", "rejected"), ("Not selected", "rejected"),
    ("No longer under consideration", "rejected"), ("Withdrawn", "withdrawn"),
])
def test_mygreenhouse_phrases_map_with_no_vendor(text, state):
    assert to_state(text) == state
    assert to_state(text, None) == state


def test_every_vendor_target_is_an_application_status():
    from server.hunter_worker.portal_status import VENDOR_STATUS_MAPS
    from server.services.hunter import portal_vendors

    assert set(VENDOR_STATUS_MAPS) == set(portal_vendors.CONSENTABLE)
    for phrases in VENDOR_STATUS_MAPS.values():
        assert {state for state in phrases.values() if state is not None} <= {
            "interviewing", "offer", "rejected", "withdrawn",
        }
