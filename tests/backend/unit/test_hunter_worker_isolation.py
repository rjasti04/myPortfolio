"""The worker cannot reach the API's credentials (R48, R53, R65)."""

import ast
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from server.hunter_worker import adapters, config
from server.services.hunter import executors

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "server" / "hunter_worker"
MODULES = sorted(
    "server." + ".".join(path.relative_to(ROOT / "server").with_suffix("").parts)
    for path in PACKAGE.rglob("*.py")
)
FORBIDDEN_MODULES = (
    "boto3", "botocore", "server.config.settings", "server.services.hunter.vault_crypto",
    "server.services.bedrock_service",
)
ALLOWED_PREFIXES = (
    "sqlalchemy", "asyncpg", "playwright", "server.db.database", "server.models.hunter", "server.config.env",
    "server.services.hunter.states", "server.services.hunter.pace", "server.services.hunter.executors",
    "server.services.hunter.broker_protocol", "server.services.hunter.portal_vendors", "server.hunter_worker",
)
SHARED_PACKAGE = {"server.services.hunter": {"states", "pace", "executors", "broker_protocol", "portal_vendors"}}
SECRET_MODELS = {"HunterAnswer", "HunterPortalSecret", "HunterMailSecret", "HunterMailCode", "HunterMailMessage"}


def _env(**extra) -> dict:
    return {"DATABASE_URL": "sqlite+aiosqlite:///:memory:", "PATH": os.environ.get("PATH", ""), **extra}


def test_importing_the_worker_loads_no_credential_code():
    script = (
        "import importlib, json, sys\n"
        f"for name in {MODULES!r}:\n"
        "    importlib.import_module(name)\n"
        f"print(json.dumps(sorted(m for m in {FORBIDDEN_MODULES!r} if m in sys.modules)))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], cwd=ROOT, env=_env(), capture_output=True, text=True, timeout=120
    )
    assert result.returncode == 0, result.stderr[-2000:]
    assert json.loads(result.stdout.strip().splitlines()[-1]) == []


def _imports(path: Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                continue
            for alias in node.names:
                yield f"{node.module}.{alias.name}" if node.module in SHARED_PACKAGE else node.module


def test_the_package_imports_only_what_r48_allows():
    stdlib = set(sys.stdlib_module_names)
    for path in PACKAGE.rglob("*.py"):
        for name in _imports(path):
            top = name.split(".", 1)[0]
            if top in stdlib or top == "__future__":
                continue
            if name in ("server.services.hunter", "server.hunter_worker"):
                continue
            assert name.startswith(ALLOWED_PREFIXES), f"{path.name} imports {name}"
            assert not name.startswith(FORBIDDEN_MODULES), f"{path.name} imports {name}"


def test_no_secret_models():
    for path in PACKAGE.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        names = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                names.add(node.id)
            elif isinstance(node, ast.Attribute):
                names.add(node.attr)
            elif isinstance(node, ast.alias):
                names.add(node.name.rsplit(".", 1)[-1])
        assert not names & SECRET_MODELS, f"{path.name} names {names & SECRET_MODELS}"


@pytest.mark.parametrize("variable", [*config.FORBIDDEN_VARIABLES, "HUNTER_ANSWERS_KMS_KEY_ID", "HUNTER_FOO_KMS_KEY_ID"])
def test_the_worker_refuses_a_credential_in_its_environment(variable):
    result = subprocess.run(
        [sys.executable, "-m", "server.hunter_worker"], cwd=ROOT, env=_env(**{variable: "value-must-not-leak"}),
        capture_output=True, text=True, timeout=60,
    )
    assert result.returncode == config.EXIT_FORBIDDEN_ENV == 78
    assert variable in result.stderr and "value-must-not-leak" not in result.stderr + result.stdout


def test_the_keyword_search_key_is_forbidden():
    """Spec 2026-10-28, R36: the RapidAPI key is the API's alone, so the
    parametrized refusal above covers it; this keeps it on the list."""
    assert "HUNTER_JOB_SEARCH_API_KEY" in config.FORBIDDEN_VARIABLES


def test_the_worker_reads_only_r48_variables():
    assert set(config.READS) == {
        "DATABASE_URL", "HUNTER_BROKER_SOCKET", "HUNTER_WORKER_ID", "HUNTER_WORKER_POLL_SECONDS",
        "HUNTER_LEASE_SECONDS", "HUNTER_CODE_WAIT_SECONDS", "HUNTER_CONSENT_MAX_AGE_DAYS", "HUNTER_MAX_ATTEMPTS",
        "HUNTER_PORTAL_AUTOMATION_ENABLED", "HUNTER_BROWSER_EXECUTABLE",
        # Workday (R70, R74): reviewed consent hashes and the status-check interval.
        "HUNTER_PORTAL_CONSENT_SHA256", "HUNTER_PORTAL_STATUS_INTERVAL_HOURS", "HUNTER_SHUTDOWN_GRACE_SECONDS",
    }
    known = set(config.READS) | set(config.FORBIDDEN_VARIABLES)
    for path in PACKAGE.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                value = node.value
                if value.isupper() and (value.startswith("HUNTER_") or value == "DATABASE_URL") and " " not in value:
                    assert value in known, f"{path.name} names {value}"


def test_the_sandbox_is_never_turned_off_by_the_worker():
    for name in ("runner.py", "__main__.py"):
        source = (PACKAGE / name).read_text(encoding="utf-8")
        assert "sandbox=False" not in source and "--no-sandbox" not in source
    for path in PACKAGE.rglob("*.py"):
        assert "--no-sandbox" not in path.read_text(encoding="utf-8")


def test_the_adapter_registry_matches_the_executors_table():
    # The form vendors plus the one portal vendor (Workday, R73).
    assert set(adapters.ADAPTER_MODULES) == executors.FORM_VENDORS | set(executors.PORTAL_HOST_SUFFIXES)
    for vendor in adapters.ADAPTER_MODULES:
        adapter = adapters.adapter_for(vendor)
        if adapter is not None:
            hosts = {host for host, owner in executors.FORM_HOSTS.items() if owner == vendor}
            assert adapter.vendor == vendor and hosts <= set(adapter.hosts)
    assert adapters.adapter_for("linkedin") is None and adapters.adapter_for(None) is None


class _Session:
    """Just enough of an AsyncSession for `db.confinement_problem`: a dialect and two scalar answers."""

    def __init__(self, dialect, answers):
        self._dialect, self._answers = dialect, list(answers)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def get_bind(self):
        return type("Bind", (), {"dialect": type("Dialect", (), {"name": self._dialect})()})()

    async def scalar(self, _statement):
        return self._answers.pop(0)


def _problem(dialect, *answers):
    import asyncio

    from server.hunter_worker import db

    return asyncio.run(db.confinement_problem(lambda: _Session(dialect, answers)))


def test_the_worker_refuses_a_database_role_the_guards_do_not_bind():
    assert _problem("postgresql", config.DB_ROLE, 0) is None
    assert "'rj_api'" in _problem("postgresql", "rj_api")  # the API's own role: no guard would fire
    assert "member of another role" in _problem("postgresql", config.DB_ROLE, 1)  # it could SET ROLE out of them
    assert _problem("sqlite") is None  # SQLite has neither roles nor this attack


def test_the_main_module_checks_the_role_before_it_starts_a_runner():
    source = (PACKAGE / "__main__.py").read_text(encoding="utf-8")
    assert source.index("confinement_problem") < source.index("Runner(")


def test_every_portal_vendor_has_a_driver_and_only_applying_ones_an_adapter():
    """R97: each applying vendor's module exists and declares its `ADAPTER`; MyGreenhouse
    is status-only - a driver for its account jobs, no apply adapter."""
    from server.hunter_worker import drivers
    from server.services.hunter import portal_vendors

    for vendor in portal_vendors.APPLYING:
        adapter = adapters.adapter_for(vendor)
        assert adapter is not None and adapter.vendor == vendor
        assert adapter.job_timeout_seconds == 600.0
    for vendor in portal_vendors.CONSENTABLE:
        driver = drivers.driver_for(vendor)
        assert driver is not None and driver.vendor == vendor
        assert driver.email_code == portal_vendors.signs_in_by_mail(vendor)
    assert "mygreenhouse" not in adapters.ADAPTER_MODULES and adapters.adapter_for("mygreenhouse") is None
    assert drivers.driver_for("linkedin") is None and drivers.driver_for(None) is None


def test_a_portal_job_allows_its_tenant_and_declared_assets_only():
    """S39/W6: no portal adapter carries a vendor-wide wildcard allowlist; `hosts_for` is the
    only source of a portal job's hosts, and without it (or with nothing from it) there is no job."""
    import asyncio

    from server.hunter_worker.adapters.portal import PortalAdapter
    from server.hunter_worker.browser import WorkerBrowser
    from server.hunter_worker.runner import Runner
    from server.services.hunter import portal_vendors

    urls = {
        "icims": "https://careers-acme.icims.com/jobs/12345/software-engineer/job",
        "successfactors": "https://career5.successfactors.com/career?company=acmecorp&career_job_req_id=4711",
        "taleo": "https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123",
        "oracle": "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/98765",
    }
    # Workday's class keeps its Phase-2 suffix list for its own `on_apply_host`; its jobs too take `hosts_for`.
    for vendor in portal_vendors.APPLYING:
        adapter = adapters.adapter_for(vendor)
        assert getattr(adapter, "hosts_for", None) is not None
        if not isinstance(adapter, PortalAdapter):
            continue
        assert not any(host.startswith("*.") for host in adapter.hosts | adapter.apply_hosts)
        assert adapter.hosts == adapter.apply_hosts == frozenset()
        host = portal_vendors.apply_host(urls[vendor])
        assert Runner.job_hosts(adapter, vendor, urls[vendor]) == frozenset({host}) | adapter.profile.asset_hosts
        assert Runner.job_hosts(adapter, vendor, "https://evil.example/job/1") == frozenset()

    class NoHostsFor:
        hosts = frozenset({"*.icims.com"})

    assert Runner.job_hosts(NoHostsFor(), "icims", urls["icims"]) == frozenset()
    # A form vendor keeps its declared hosts.
    greenhouse = adapters.adapter_for("greenhouse")
    assert Runner.job_hosts(greenhouse, "greenhouse", "https://boards.greenhouse.io/acme/jobs/1") == greenhouse.hosts
    # And the browser never opens a job without an allowlist.
    for hosts in (frozenset(), frozenset({"*."})):
        with pytest.raises(ValueError):
            asyncio.run(WorkerBrowser(None, None, True).new_job(hosts))
