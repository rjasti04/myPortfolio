"""Deterministic first-pass classification of a failed CI job.

The category decides what the orchestrator may do, so it is computed here from
the failed step and the log, never by a model: a transient failure is rerun and
never "fixed", a security finding is never handed to an agent, and everything
else goes to the remediation agent with this diagnosis as its starting point.
The agent may refine the root cause; it cannot change the category's policy.
"""

from __future__ import annotations

import enum
import re
from dataclasses import dataclass


class Category(str, enum.Enum):
    APP_CODE = "application_code_defect"
    TEST = "test_failure"
    LINT = "lint_or_format"
    TYPECHECK = "type_check"
    DEPENDENCY = "dependency_or_build"
    CONFIG = "configuration_or_environment"
    INFRA = "infrastructure_transient"
    SECURITY = "security_finding"
    FLAKY = "flaky_test"
    UNKNOWN = "unclassified"


# Rerun, never edit code.
RETRYABLE = {Category.INFRA, Category.FLAKY}
# Never handed to an agent: a human decides.
BLOCKING = {Category.SECURITY}


def _rx(*patterns: str, flags: int = re.IGNORECASE | re.MULTILINE) -> list[re.Pattern]:
    return [re.compile(p, flags) for p in patterns]


RUNNER_FAILURE = _rx(
    r"The runner has received a shutdown signal",
    r"lost communication with the server",
    r"The hosted runner encountered an error",
    r"The job was not acquired by Runner",
    r"No space left on device",
    r"runner .* did not (connect|respond)",
)
NETWORK = _rx(
    r"\bE(TIMEDOUT|CONNRESET|AI_AGAIN|NOTFOUND|CONNREFUSED|PIPE)\b",
    r"socket hang up",
    r"network (timeout|error)|npm (ERR!|error) network",
    r"Could not resolve host",
    r"Temporary failure in name resolution",
    r"Connection (timed out|reset by peer|refused)",
    r"\b(502|503|504)\b.*(Bad Gateway|Service Unavailable|Gateway Time-?out)",
    r"HTTP(?: Error)? (502|503|504)\b",
    r"Read ?timed ?out|ReadTimeoutError|ConnectTimeoutError",
    r"TLS handshake timeout",
    r"toomanyrequests|secondary rate limit|API rate limit exceeded",
    r"RemoteDisconnected|IncompleteRead|Max retries exceeded with url",
    r"getaddrinfo",
    r"fetch failed",
)
SECURITY = _rx(
    r"\bleaks found\b",
    r"Found \d+ known vulnerabilit",
    r"\d+ (high|critical) severity vulnerabilit",
    r'"severity":\s*"(high|critical)"',
    r"\bGHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}\b",
    r"\bCVE-\d{4}-\d{4,}\b",
)
LINT = _rx(
    r"✖ \d+ problems?",
    r"^\s*\d+:\d+\s+(error|warning)\s+.+\s+[\w@/-]+$",
    r"^\S+\.py:\d+:\d+: [A-Z]{1,4}\d{3,4}\b",
    r"^[A-Z]{1,4}\d{3,4} .+\n\s*-->",
    r"Found \d+ errors?\.",
    r"\b(eslint|stylelint|prettier|ruff|flake8|pylint|black)\b.*(error|fail|problem|would reformat)",
    r"Code style issues found",
    r"would reformat",
)
TYPECHECK = _rx(
    r"error TS\d{4}:",
    r"\bmypy\b.*\berror\b|: error: .*\[(arg-type|attr-defined|assignment|return-value|name-defined|union-attr)\]",
    r"\bpyright\b.*\berror",
    r"Incompatible types in",
)
TEST = _rx(
    r"^FAILED \S+",
    r"=+ .*\b\d+ failed\b",
    r"\bAssertionError\b",
    r"^not ok \d+",
    r"^# fail [1-9]\d*",
    r"^\s*✖ failing tests",
    r"ERROR collecting",
    r"^FAIL: \w+",
    r"^Ran \d+ tests? in .*\n+FAILED",
)
FLAKY = _rx(
    r"\bflaky\b",
    r"\bTimeoutError\b",
    r"timed out after \d+",
    r"database is locked",
    r"Event loop is closed",
    r"Address already in use",
    r"deadlock detected",
    r"Test timeout of \d+ms exceeded",
)
EXCEPTION = _rx(
    r"\b(TypeError|AttributeError|NameError|KeyError|ValueError|ZeroDivisionError|IndexError|"
    r"UnboundLocalError|ReferenceError|RangeError|ImportError|ModuleNotFoundError)\b"
)
DEPENDENCY = _rx(
    r"\bERESOLVE\b|npm (ERR!|error) code E(NOTARGET|INTEGRITY|404|NOVERSIONS)",
    r"can only install packages when your package\.json and package-lock\.json",
    r"Cannot find (module|package) ['\"]",
    r"ModuleNotFoundError: No module named",
    r"Could not find a version that satisfies",
    r"No matching distribution found",
    r"THESE PACKAGES DO NOT MATCH THE HASHES",
    r"Hashes are required in --require-hashes mode",
    r"ResolutionImpossible",
    r"Build failed with \d+ errors?",
    r"✘ \[ERROR\]",
    r"subprocess-exited-with-error",
)
CONFIG = _rx(
    r"\bCSP\b.*hash|check_csp_hashes",
    r"check_docs|Documentation counts?",
    r"Agent configuration check failed",
    r"expected exactly one migration head",
    r"Target database is not up to date|New upgrade operations detected|alembic",
    r"KeyError: '[A-Z][A-Z0-9_]{2,}'",
    r"environment variable .* (is not set|missing)|is not set",
    r"Resource not accessible by integration",
    r"generated region|--check",
    r"actionlint|shellcheck",
)

STEP_HINTS: list[tuple[re.Pattern, Category]] = [
    (re.compile(r"secret|gitleaks|audit|codeql|trivy|vulnerab", re.I), Category.SECURITY),
    (re.compile(r"\blint|eslint|stylelint|ruff|prettier|format", re.I), Category.LINT),
    (re.compile(r"type.?check|\btsc\b|mypy|pyright", re.I), Category.TYPECHECK),
    (re.compile(r"\btests?\b|pytest|jest|vitest|unittest|spec", re.I), Category.TEST),
    (re.compile(r"install|setup|checkout|cache|download|build|compile|bundle", re.I), Category.DEPENDENCY),
    (re.compile(r"verify|check|validat|migrat|drift|assert|schema", re.I), Category.CONFIG),
]
SETUP_STEP = re.compile(r"install|setup|set up|checkout|cache|download|initiali[sz]e|pull", re.I)


@dataclass
class Diagnosis:
    job: str
    step: str
    category: Category
    evidence: str
    conclusion: str

    def to_dict(self) -> dict:
        return {"job": self.job, "step": self.step, "category": self.category.value,
                "evidence": self.evidence, "conclusion": self.conclusion}


def _first(patterns: list[re.Pattern], text: str) -> str | None:
    for pattern in patterns:
        match = pattern.search(text)
        if match:
            start = text.rfind("\n", 0, match.start()) + 1
            end = text.find("\n", match.end())
            return text[start: end if end != -1 else len(text)].strip()
    return None


def _evidence(line: str | None, log: str) -> str:
    if not line:
        errors = re.findall(r"^##\[error\](.+)$", log, re.MULTILINE)
        line = errors[0] if errors else (log.strip().splitlines() or [""])[-1]
    return " ".join(line.split())[:300]


def classify_job(job: str, step: str, conclusion: str, log: str, *,
                 step_categories: dict[str, str] | None = None,
                 app_paths: list[str] | None = None) -> Diagnosis:
    """Classify one failed job from its failed step name and its log text."""
    log = log or ""
    step = step or ""

    def done(category: Category, line: str | None) -> Diagnosis:
        return Diagnosis(job, step, category, _evidence(line, log), conclusion)

    runner = _first(RUNNER_FAILURE, log)
    if runner:
        return done(Category.INFRA, runner)
    if conclusion in ("cancelled", "timed_out") and not step:
        return done(Category.INFRA, f"job {conclusion} before any step failed")

    network = _first(NETWORK, log)
    security = _first(SECURITY, log)
    lint = _first(LINT, log)
    typecheck = _first(TYPECHECK, log)
    test = _first(TEST, log)
    dependency = _first(DEPENDENCY, log)
    config = _first(CONFIG, log)

    def refine_test(line: str | None) -> Diagnosis:
        flaky = _first(FLAKY, log)
        if flaky:
            return done(Category.FLAKY, flaky)
        exception = _first(EXCEPTION, log)
        prefixes = tuple(app_paths or ())
        if exception and prefixes and any(
            re.search(rf"(File \"|at |\()[^\n\"]*{re.escape(p)}", log) for p in prefixes
        ):
            return done(Category.APP_CODE, exception)
        return done(Category.TEST, line or test)

    explicit = (step_categories or {}).get(step)
    if explicit:
        category = Category(explicit)
        # A security or dependency step that could not reach its registry is
        # not a finding: rerun it.
        if category in (Category.SECURITY, Category.DEPENDENCY) and network and not (
            security if category is Category.SECURITY else dependency
        ):
            return done(Category.INFRA, network)
        if category in (Category.TEST, Category.APP_CODE):
            return refine_test(test)
        evidence = {Category.SECURITY: security, Category.LINT: lint, Category.TYPECHECK: typecheck,
                    Category.DEPENDENCY: dependency, Category.CONFIG: config}.get(category)
        return done(category, evidence)

    if security:
        return done(Category.SECURITY, security)
    if SETUP_STEP.search(step):
        return done(Category.INFRA, network) if network else done(Category.DEPENDENCY, dependency)
    if network and not (lint or typecheck or test):
        return done(Category.INFRA, network)
    if conclusion in ("cancelled", "timed_out"):
        return done(Category.INFRA, f"step '{step}' {conclusion}")
    if lint:
        return done(Category.LINT, lint)
    if typecheck:
        return done(Category.TYPECHECK, typecheck)
    if test:
        return refine_test(test)
    if dependency:
        return done(Category.DEPENDENCY, dependency)
    if config:
        return done(Category.CONFIG, config)
    for pattern, category in STEP_HINTS:
        if pattern.search(step):
            if category is Category.TEST:
                return refine_test(None)
            return done(category, None)
    return done(Category.UNKNOWN, None)


def log_excerpt(log: str, max_lines: int = 160, max_chars: int = 12_000) -> str:
    """The part of a job log that explains the failure.

    Timestamps are stripped. The excerpt runs from the last `##[group]Run`
    before the first `##[error]` to that error, keeping its tail.
    """
    lines = [re.sub(r"^\d{4}-\d\d-\d\dT[\d:.]+Z ", "", line) for line in (log or "").splitlines()]
    error_at = next((i for i, line in enumerate(lines) if line.startswith("##[error]")), len(lines) - 1)
    start = 0
    for i in range(error_at, -1, -1):
        if lines[i].startswith("##[group]Run "):
            start = i
            break
    chunk = lines[start: error_at + 1][-max_lines:]
    text = "\n".join(chunk)
    return text[-max_chars:]
