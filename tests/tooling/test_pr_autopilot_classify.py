"""Failure classification (scripts/pr_autopilot/classify.py).

The category is policy: infrastructure and flaky failures are rerun and never
"fixed", security findings are never handed to an agent. So it is computed from
the failed step and the log by fixed rules, and pinned here per category with
log lines in the shape each tool really prints. Spec R5.
"""

from __future__ import annotations

import pytest
from autopilot_support import ROOT  # noqa: F401 - puts scripts/ on sys.path
from pr_autopilot.classify import RETRYABLE, Category, classify_job, log_excerpt

APP = ["server/", "frontend/"]


@pytest.mark.parametrize("step, log, expected", [
    ("Run JavaScript & CSS Linters", "/w/frontend/js/chat.js\n  12:5  error  'x' is defined but never used  no-unused-vars\n\n✖ 1 problem",
     Category.LINT),
    ("Lint Backend (ruff)", "server/routes/chat.py:10:1: F401 [*] `os` imported but unused\nFound 1 error.", Category.LINT),
    ("Typecheck", "src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.", Category.TYPECHECK),
    ("Run Backend Pytest Suite", "FAILED tests/backend/test_chat.py::test_reply - AssertionError: assert 1 == 2\n"
     "==== 1 failed, 200 passed in 30s ====", Category.TEST),
    ("Run Backend Pytest Suite", 'Traceback (most recent call last):\n  File "/w/server/services/chat.py", line 4, in reply\n'
     "TypeError: unsupported operand\nFAILED tests/backend/test_chat.py::test_reply", Category.APP_CODE),
    ("Run Backend Pytest Suite", "FAILED tests/backend/test_kafka.py::test_flush - TimeoutError: timed out after 5s", Category.FLAKY),
    ("Install Dependencies", "npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve dependency tree", Category.DEPENDENCY),
    ("Install Dependencies", "npm error network request failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org",
     Category.INFRA),
    ("Install Pinned Backend & Test Dependencies", "ERROR: THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE.",
     Category.DEPENDENCY),
    ("Scan the Tree", "11:02AM WRN leaks found: 2", Category.SECURITY),
    ("Audit Python Dependencies", "Found 1 known vulnerability in 1 package\nurllib3 2.0.0 GHSA-v845-jxx5-vc9f", Category.SECURITY),
    ("Verify CSP Inline-Script Hashes", "check_csp_hashes: inline script 2 hash mismatch", Category.CONFIG),
    ("Run Agent Config Validator", "Agent configuration check failed: unlisted skill", Category.CONFIG),
    ("Anything", "##[error]The runner has received a shutdown signal.", Category.INFRA),
    ("Run Backend Pytest Suite", "Error: The operation was canceled.\nlost communication with the server", Category.INFRA),
    ("Mystery step", "something odd happened", Category.UNKNOWN),
])
def test_categories(step, log, expected):
    assert classify_job("job", step, "failure", log, app_paths=APP).category == expected


def test_explicit_step_category_wins_over_the_log():
    found = classify_job("Frontend Lint & Tests", "Verify CSP Inline-Script Hashes", "failure", "mismatch",
                         step_categories={"Verify CSP Inline-Script Hashes": "security_finding"})
    assert found.category == Category.SECURITY


def test_a_security_step_that_could_not_reach_its_registry_is_transient():
    log = "pip-audit: ConnectTimeoutError while fetching advisories\nMax retries exceeded with url"
    found = classify_job("Backend", "Audit Python Dependencies", "failure", log,
                         step_categories={"Audit Python Dependencies": "security_finding"})
    assert found.category == Category.INFRA


def test_a_real_finding_is_never_transient():
    log = "Could not resolve host: once\nFound 2 known vulnerabilities in 1 package"
    found = classify_job("Backend", "Audit Python Dependencies", "failure", log,
                         step_categories={"Audit Python Dependencies": "security_finding"})
    assert found.category == Category.SECURITY
    assert found.category not in RETRYABLE


def test_job_cancelled_before_any_step_is_infrastructure():
    assert classify_job("job", "", "cancelled", "").category == Category.INFRA


def test_evidence_is_the_matching_line():
    found = classify_job("job", "Lint Backend (ruff)", "failure", "noise\nserver/a.py:1:1: F401 unused\nmore")
    assert found.evidence == "server/a.py:1:1: F401 unused"
    assert found.to_dict()["category"] == "lint_or_format"


def test_log_excerpt_keeps_the_failing_step_only():
    log = "\n".join([
        "2026-12-11T10:00:00.0000000Z ##[group]Run npm ci",
        "2026-12-11T10:00:01.0000000Z installed",
        "2026-12-11T10:00:02.0000000Z ##[group]Run npm test",
        "2026-12-11T10:00:03.0000000Z not ok 3 - renders",
        "2026-12-11T10:00:04.0000000Z ##[error]Process completed with exit code 1.",
        "2026-12-11T10:00:05.0000000Z Post job cleanup.",
    ])
    excerpt = log_excerpt(log)
    assert excerpt.startswith("##[group]Run npm test")
    assert excerpt.endswith("##[error]Process completed with exit code 1.")
    assert "npm ci" not in excerpt and "cleanup" not in excerpt and "2026-12-11T" not in excerpt
