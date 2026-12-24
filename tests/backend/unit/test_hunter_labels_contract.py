"""The Hunter app has a human label for every code the server sends (spec R36).

The app (`apps/hunter/`, ADR-039) shows a status, a block reason, a provider or an
error through `apps/hunter/src/domain/labels.ts` and the `MESSAGES` map in
`src/api/messages.ts`. A code missing from them falls back to `humanize()`, which
prints the code itself - "Jd text required", "Gmail oauth" - the defect
Revision 2 set out to remove. The server's own constants and raise sites are
the source of truth here, so a status or an error code that ships without a
label fails this test instead of reaching the screen.

The maps were ported from the old page (`frontend/js/hunter/`, removed in spec
2026-12-24 step 3), which this test held to the server until then.
"""

import re
from pathlib import Path

import pytest

from server.models.hunter._base import (
    APPLICATION_STATUSES,
    APPLY_MODES,
    BOARD_ORIGINS,
    EMPLOYER_MATCH_STATES,
    TARGETS,
)
from server.models.hunter.mail import MAIL_CLASSES, MAIL_PROVIDERS
from server.models.hunter.vault import PORTAL_STATES
from server.services.hunter.lifecycle import INACTIVE
from server.services.hunter.postings import POSTING_SOURCES, POSTING_VIAS
from server.services.hunter.states import EVENT_TYPES
from server.services.hunter.tailor import FALLBACK_REASONS

ROOT = Path(__file__).resolve().parents[3]
APP = ROOT / "apps/hunter/src"
LABELS = (APP / "domain/labels.ts").read_text(encoding="utf-8")
API = (APP / "api/messages.ts").read_text(encoding="utf-8")
SERVICES = ROOT / "server/services/hunter"
RAISE_SITES = [*sorted((ROOT / "server/routes").glob("hunter*_routes.py")), *sorted(SERVICES.glob("*.py"))]


def source(name: str) -> str:
    return (SERVICES / name).read_text(encoding="utf-8")


def js_keys(text: str, name: str) -> set[str]:
    """The top-level keys of `export const NAME = { ... };`, a type annotation allowed."""
    match = re.search(rf"^export const {name}\b[^=\n]*= \{{\n(.*?)\n\}};", text, re.S | re.M)
    assert match, f"{name} is not exported as an object literal"
    return set(re.findall(r'^  "?([A-Za-z0-9_]+)"?\s*:', match.group(1), re.M))


def raised_codes() -> set[str]:
    """Every literal error code a Hunter route or service raises."""
    codes = set()
    for path in RAISE_SITES:
        text = path.read_text(encoding="utf-8")
        codes |= set(re.findall(r'\b(?:conflict|unavailable|unprocessable|too_many)\("([a-z0-9_]+)"\)', text))
        codes |= set(re.findall(r'\bcoded\([^,()]+,\s*"([a-z0-9_]+)"\)', text))
        codes |= set(re.findall(r'detail="([a-z0-9_]+)"', text))
    # The shared codes `common.py` names as constants and raises by name.
    codes |= set(re.findall(r'^[A-Z_]+ = "([a-z0-9_]+)"$', source("common.py"), re.M))
    return codes


def test_the_scan_finds_the_codes_it_is_meant_to():
    """Guards the regexes: an empty or tiny scan would pass everything."""
    codes = raised_codes()
    assert {"no_master_resume", "not_a_master", "document_in_use", "parse_failed",
            "imap_login_failed", "step_up_required", "file_too_large"} <= codes
    assert len(codes) > 30


def test_every_error_code_the_server_raises_has_a_message():
    missing = raised_codes() - js_keys(API, "MESSAGES")
    assert not missing, f"messages.ts MESSAGES lacks {sorted(missing)}"


@pytest.mark.parametrize("name, server_values", [
    ("STATUSES", APPLICATION_STATUSES),
    ("APPLY_MODES", APPLY_MODES),
    ("VENDORS", TARGETS),
    ("MAIL_PROVIDERS", MAIL_PROVIDERS),
    ("MAIL_CLASSES", MAIL_CLASSES),
    ("REWRITE_LEVELS", ("0", "1", "2", "3")),
    ("ANSWER_MODES", ("saved", "ask", "decline")),
    ("PAUSE_REASONS", (INACTIVE,)),
    ("PORTAL_STATES", PORTAL_STATES),
    ("POSTING_SOURCES", POSTING_SOURCES),
    ("POSTING_VIAS", POSTING_VIAS),
    ("EMPLOYER_MATCH_STATES", EMPLOYER_MATCH_STATES),
    ("BOARD_ORIGINS", BOARD_ORIGINS),
    ("FALLBACK_REASONS", FALLBACK_REASONS),
    ("FLAG_KINDS", ("number", "technology", "skill_placement", "scope_verb")),
    ("CLAIM_REASONS", ("no_source", "not_in_source", "cross_section_source")),
])
def test_every_server_enum_value_has_a_label(name, server_values):
    missing = set(server_values) - js_keys(LABELS, name)
    assert not missing, f"labels.ts {name} lacks {sorted(missing)}"


def test_every_mail_connection_state_has_a_label():
    states = re.search(r'in_list\("state", \(([^)]*)\)\)', (ROOT / "server/models/hunter/mail.py").read_text())
    assert states, "the mail connection state constraint moved"
    server = set(re.findall(r'"([a-z_]+)"', states.group(1)))
    assert {"pending", "active", "error", "revoked"} <= server
    assert not server - js_keys(LABELS, "MAIL_STATES")


def test_every_oauth_return_reason_has_a_message():
    server = set(re.findall(r'_back\("error", "([a-z_]+)"\)', source("mail_connect.py")))
    assert len(server) == 8
    assert not server - js_keys(LABELS, "OAUTH_REASONS")


def test_every_block_reason_has_a_label():
    text = source("applications.py")
    server = set(re.findall(r'_block\(db, application, "([a-z_]+)"\)', text))
    server |= set(re.findall(r'block_reason="([a-z_]+)"', text))
    server |= {"ai_budget_exhausted", "ai_busy"}  # chosen by exception type
    assert "jd_text_required" in server
    assert not server - js_keys(LABELS, "BLOCK_REASONS")


def test_every_employer_match_block_reason_has_a_label():
    """The employer match skips a LinkedIn application whose job is already on
    the board from the employer's site (spec 2026-10-28, R12, R22)."""
    text = source("employer_match.py")
    server = set(re.findall(r'^DUPLICATE_POSTING = "([a-z_]+)"$', text, re.M))
    server |= set(re.findall(r'block_reason="([a-z_]+)"', text))
    assert server == {"duplicate_posting"}
    assert not server - js_keys(LABELS, "BLOCK_REASONS")


def test_every_delete_blocker_has_a_label():
    body = source("documents.py").split("def delete_blocker", 1)[1].split("\ndef ", 1)[0]
    server = set(re.findall(r'return "([a-z_]+)"', body))
    assert server == {"kept_as_record", "has_kept_copies"}
    assert not server - js_keys(LABELS, "DELETE_BLOCKED")


def test_every_tailored_copy_state_has_a_label():
    states = re.search(r"state: Optional\[Literal\[([^\]]*)\]\]", (ROOT / "server/schemas/hunter.py").read_text())
    assert states, "DocumentListItem.state is no longer an Optional[Literal[...]]"
    server = set(re.findall(r'"([a-z_]+)"', states.group(1)))
    assert server == {"draft", "approved", "sent"}
    assert not server - js_keys(LABELS, "COPY_STATES")


# Hunter Phase 2's codes registry (spec Revision 3, "Codes registry"). Every
# one is labelled before the step that raises it lands, so the scans above
# stay green while S16-S22 add the raise sites.
REGISTRY_BLOCK_REASONS = {
    "consent_expired", "company_cap", "attempts_exhausted", "captcha_present", "posting_closed",
    "form_changed", "form_question_unanswered", "form_validation", "verification_timeout",
    "portal_login_failed", "portal_account_pending", "consent_text_unrecognised", "login_wall",
    "adapter_error", "page_timeout", "navigation_blocked", "confirmation_missing", "ghost_suspected",
    "salary_below_min", "salary_missing", "package_changed", "document_mismatch",
}
REGISTRY_ERROR_CODES = {
    "profile_incomplete", "no_active_resume", "terms_not_acknowledged", "not_scheduled", "not_uncertain",
    "move_not_allowed", "poll_too_soon", "microsoft_not_configured", "portal_automation_disabled",
    "portal_consent_required", "bot_access_disabled", "worker_unavailable", "lease_invalid", "paused",
    "not_staff", "code_host_mismatch", "export_limit",
}


def test_the_phase_2_registry_has_labels():
    assert not REGISTRY_BLOCK_REASONS - js_keys(LABELS, "BLOCK_REASONS")
    assert not REGISTRY_ERROR_CODES - js_keys(API, "MESSAGES")
    assert not {"user", "auto_anomaly"} - js_keys(LABELS, "PAUSE_REASONS")


def test_every_event_type_has_a_label():
    assert not set(EVENT_TYPES) - js_keys(LABELS, "EVENT_TYPES")


# Folded in from `test_hunter_app_labels_contract.py`, which held the app's maps to the old
# page's word for word until the page was removed (spec 2026-12-24, step 3, R9). The keys are
# held to the server above; what that file checked besides is held here to the values the
# page had, written down: no map the page exported has been dropped, and MESSAGES still words
# every code the page did.
PORTED_MAPS = {
    "AI_KEY_ERRORS", "ANSWER_MODES", "ANSWER_SOURCES", "APPLY_MODES", "BLOCK_REASONS", "BOARD_ATS",
    "BOARD_COLUMNS", "BOARD_COLUMN_OF", "BOARD_ORIGINS", "BOARD_REGIONS", "CLAIM_REASONS",
    "CONSENT_STATES", "COPY_STATES", "DELETE_BLOCKED", "DISCOVERY_ERRORS", "EMPLOYER_MATCH_STATES",
    "EVENT_TYPES", "EXPERIMENT_STATES", "FALLBACK_REASONS", "FLAG_KINDS", "LANGUAGES", "LINKEDIN_TONES",
    "MAIL_CLASSES", "MAIL_PROVIDERS", "MAIL_STATES", "OAUTH_REASONS", "PAUSE_REASONS", "PORTAL_STATES",
    "POSTING_SOURCES", "POSTING_VIAS", "RETARGET_ACTIONS", "RETARGET_EVIDENCE", "RETARGET_RULES",
    "REWRITE_LEVELS", "SPONSOR_MATCHES", "SPONSOR_SOURCES", "STATUSES", "VENDORS", "WORKER_STATES",
    "WORKPLACE_TYPES",
}


def test_the_app_exports_every_map_the_old_page_did():
    exported = set(re.findall(r"^export const ([A-Z_]+)\b[^=\n]*= [{\[]$", LABELS, re.M))
    assert len(PORTED_MAPS) == 40
    assert not PORTED_MAPS - exported, f"labels.ts no longer exports {sorted(PORTED_MAPS - exported)}"


def test_messages_still_words_every_code_the_old_page_did():
    """The page's MESSAGES had 93 entries; fewer means a sentence went missing, falling back to
    `humanize()`, even where no raise site names the code literally."""
    assert len(js_keys(API, "MESSAGES")) >= 93
