"""R3-R5: the Quant worker cannot reach the API's credentials, the API never loads
the worker's numerics, and only one worker runs at a time."""

import ast
import asyncio
import json
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from sqlalchemy import delete, select

from server.db.database import get_db
from server.main import app
from server.models.quant import QuantAlert, QuantJob, QuantWorkerHeartbeat
from server.quant_worker import config, guard

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "server" / "quant_worker"
WORKER_FORBIDDEN_MODULES = ("server.config.settings", "boto3", "botocore")
NUMERICS = ("numpy", "polars", "duckdb")
SQLITE = "sqlite+aiosqlite:///:memory:"

# R4: what `server/quant_worker/**` may import, besides the standard library.
# pydantic: the templates' parameter schemas (R17); it loads neither settings nor boto3.
ALLOWED_THIRD_PARTY = ("sqlalchemy", "asyncpg", "httpx", "polars", "duckdb", "numpy", "pydantic")
ALLOWED_SERVER_MODULES = (
    "server.db.database", "server.db.schemas", "server.db.types", "server.db.quant_worker_grants",
    "server.config.env",
)
ALLOWED_SERVER_PACKAGES = ("server.models.quant", "server.quant_worker")
# `from server.db import quant_worker_grants` names a module through its parent.
PARENT_PACKAGES = ("server", "server.db", "server.config", "server.models")
# Read directly from the environment only here; everything else is handed its settings.
ENVIRON_READERS = {"config.py", "guard.py", "__main__.py"}

# R3, one case per forbidden family; the value must never be echoed.
SECRET_VALUE = "value-must-not-leak"
REFUSED = {
    "jwt": "JWT_SECRET",
    "aws_static_key": "AWS_ACCESS_KEY_ID",
    "aws_secret_key": "AWS_SECRET_ACCESS_KEY",
    "aws_session_token": "AWS_SESSION_TOKEN",
    "aws_bedrock_api_key": "AWS_BEARER_TOKEN_BEDROCK",
    "aws_profile": "AWS_PROFILE",
    "aws_container_credentials": "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "aws_container_token": "AWS_CONTAINER_AUTHORIZATION_TOKEN",
    "aws_web_identity": "AWS_WEB_IDENTITY_TOKEN_FILE",
    "aws_credentials_file": "AWS_SHARED_CREDENTIALS_FILE",
    "hunter_kms_key": "HUNTER_PORTAL_KMS_KEY_ID",
    "hunter_kms_key_plain": "HUNTER_KMS_KEY_ID",
    "smtp_password": "SMTP_PASSWORD",
    "hunter_job_search_key": "HUNTER_JOB_SEARCH_API_KEY",
    "google_oauth_client_secret": "GOOGLE_OAUTH_CLIENT_SECRET",
    "microsoft_oauth_client_secret": "MICROSOFT_OAUTH_CLIENT_SECRET",
}


def _env(**extra) -> dict:
    """An environment built from nothing: the pytest process itself holds JWT_SECRET (conftest)."""
    return {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1", **extra}


def _worker(*argv, env, timeout=60):
    return subprocess.run(
        [sys.executable, "-m", "server.quant_worker", *argv], cwd=ROOT, env=env, capture_output=True, text=True,
        timeout=timeout,
    )


def _last_json(result):
    assert result.returncode == 0, result.stderr[-2000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


# --- R3 ---------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("case", sorted(REFUSED))
def test_refuses_api_secrets(case):
    variable = REFUSED[case]
    result = _worker(env=_env(**{variable: SECRET_VALUE, "QUANT_DATABASE_URL": SQLITE}))
    assert result.returncode == guard.EXIT_FORBIDDEN_ENV == 78
    assert variable in result.stderr
    assert SECRET_VALUE not in result.stderr + result.stdout


def test_every_forbidden_variable_has_a_case():
    families = set(REFUSED.values())
    assert {
        "JWT_SECRET", "SMTP_PASSWORD", "HUNTER_JOB_SEARCH_API_KEY", "AWS_BEARER_TOKEN_BEDROCK",
        "GOOGLE_OAUTH_CLIENT_SECRET", "MICROSOFT_OAUTH_CLIENT_SECRET",
    } <= families
    for name in guard.FORBIDDEN_VARIABLES:
        assert name in families or name.startswith("AWS_"), name
    assert guard.FORBIDDEN_PATTERN.match("HUNTER_PORTAL_KMS_KEY_ID")
    assert not guard.FORBIDDEN_PATTERN.match("QUANT_KMS_KEY_ID")


@pytest.mark.parametrize("argv", [[], ["run"], ["ingest", "--daily"], ["--help"],
                                  ["cycle", "--kind", "post_close", "--date", "2026-11-30", "--dry-run"]])
def test_every_subcommand_refuses_before_touching_the_database(argv):
    """The refusal comes first for every subcommand, before any database module is imported."""
    script = (
        "import json, runpy, sys\n"
        f"sys.argv = ['server.quant_worker', *{argv!r}]\n"
        "try:\n"
        "    runpy.run_module('server.quant_worker', run_name='__main__')\n"
        "    code = 0\n"
        "except SystemExit as exc:\n"
        "    code = exc.code\n"
        "loaded = sorted(m for m in sys.modules if m.startswith(('sqlalchemy', 'asyncpg', 'server.db', 'server.models')))\n"
        "print(json.dumps({'code': code, 'loaded': loaded}))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], cwd=ROOT, env=_env(JWT_SECRET=SECRET_VALUE, QUANT_DATABASE_URL=SQLITE),
        capture_output=True, text=True, timeout=60,
    )
    outcome = _last_json(result)
    assert outcome == {"code": 78, "loaded": []}
    assert "JWT_SECRET" in result.stderr and SECRET_VALUE not in result.stderr + result.stdout


def test_a_clean_environment_is_not_refused():
    result = _worker("--help", env=_env(QUANT_DATABASE_URL=SQLITE))
    assert result.returncode == 0, result.stderr[-2000:]
    assert "refusing" not in result.stderr
    assert guard.forbidden_credentials({}) == []
    # Empty values are not credentials; the worker's own keys are not the API's.
    assert guard.forbidden_credentials({
        "JWT_SECRET": " ", "AWS_REGION": "us-east-1", "QUANT_ALPACA_SECRET_KEY": "k", "NASDAQ_DATA_LINK_API_KEY": "k",
    }) == []


def test_the_configuration_is_validated_and_never_shows_a_secret():
    cfg = config.load({
        "QUANT_DATABASE_URL": "postgresql://quant_worker:pw-secret@db/rj?sslmode=require",
        "NASDAQ_DATA_LINK_API_KEY": "ndl-secret", "QUANT_ALPACA_SECRET_KEY": "alpaca-secret",
        "QUANT_INGEST_AT": "19:05", "QUANT_MAX_GROSS": "25000", "QUANT_WORKER_ID": "w" * 300,
    })
    assert cfg.database_url == "postgresql+asyncpg://quant_worker:pw-secret@db/rj?ssl=require"
    assert cfg.ingest_at.hour == 19 and cfg.ingest_at.minute == 5 and len(cfg.worker_id) == 128
    assert str(cfg.max_gross) == "25000" and cfg.max_order_notional is None
    assert cfg.heartbeat_seconds == 15 and str(cfg.data_dir) == "/var/lib/quant"  # R119
    assert (cfg.job_memory_mb, cfg.light_job_memory_mb, cfg.max_heavy_jobs) == (1536, 256, 1)  # R117, R118
    shown = repr(cfg)
    assert "pw-secret" not in shown and "ndl-secret" not in shown and "alpaca-secret" not in shown
    environ = {"DATABASE_URL": "postgresql+asyncpg://api:full@db/rj"}
    config.bind_orm_database_url(cfg, environ)
    assert environ["DATABASE_URL"] == cfg.database_url
    for bad in ({}, {"QUANT_DATABASE_URL": SQLITE, "QUANT_MAX_ORDER_NOTIONAL": "-5"},
                {"QUANT_DATABASE_URL": SQLITE, "QUANT_MAX_DAILY_NOTIONAL": "NaN"},
                {"QUANT_DATABASE_URL": SQLITE, "QUANT_INGEST_AT": "6pm"},
                {"QUANT_DATABASE_URL": SQLITE, "QUANT_WORKER_POLL_SECONDS": "0"}):
        with pytest.raises(RuntimeError):
            config.load(bad)


def test_a_bad_configuration_is_refused_with_78_and_names_no_value():
    result = _worker(env=_env(QUANT_DATABASE_URL=SQLITE, QUANT_MAX_GROSS="minus-secret"))
    assert result.returncode == 78 and "QUANT_MAX_GROSS" in result.stderr and "minus-secret" not in result.stderr


def test_the_worker_refuses_a_database_other_than_postgresql():
    result = _worker(env=_env(QUANT_DATABASE_URL=SQLITE))
    assert result.returncode == 78 and "PostgreSQL" in result.stderr


# --- R4 ---------------------------------------------------------------------------------------------------------


def test_import_isolation():
    # (a) Every module of the worker, data layer included once it lands, in a scrubbed environment.
    worker_script = (
        "import importlib, json, pkgutil, sys\n"
        "from server.quant_worker import config\n"
        "config.bind_orm_database_url(config.load())\n"
        "import server.quant_worker as package\n"
        "def fail(name):\n"
        "    raise ImportError(name)\n"
        "names = ['server.quant_worker']\n"
        "for info in pkgutil.walk_packages(package.__path__, 'server.quant_worker.', onerror=fail):\n"
        "    importlib.import_module(info.name)\n"
        "    names.append(info.name)\n"
        f"print(json.dumps({{'names': names, 'loaded': sorted(m for m in {WORKER_FORBIDDEN_MODULES!r} if m in sys.modules)}}))\n"
    )
    outcome = _last_json(subprocess.run(
        [sys.executable, "-c", worker_script], cwd=ROOT, env=_env(QUANT_DATABASE_URL=SQLITE),
        capture_output=True, text=True, timeout=120,
    ))
    assert outcome["loaded"] == []
    assert {"server.quant_worker.jobs", "server.quant_worker.db", "server.quant_worker.__main__"} <= set(
        outcome["names"]
    )

    # (b) The API, as the test suite configures it, loads neither Polars nor DuckDB. NumPy is
    # allowed: fpdf2 loads it when installed (owner decision, R4 / ADR-035).
    api_script = (
        "import json, sys\n"
        "import server.main\n"
        "print(json.dumps(sorted(m for m in ('polars', 'duckdb') if m in sys.modules)))\n"
    )
    api_env = _env(
        TESTING="true", DATABASE_URL=SQLITE, AWS_REGION="us-east-1", DEFAULT_MODEL_ID="dummy-model-id",
        JWT_SECRET="test-only-jwt-secret-not-for-any-real-deployment", IP_GEOLOCATION_ENABLED="false",
    )
    assert _last_json(subprocess.run(
        [sys.executable, "-c", api_script], cwd=ROOT, env=api_env, capture_output=True, text=True, timeout=120,
    )) == []


def _python_files(*roots: Path):
    for root in roots:
        for path in root.rglob("*.py"):
            parts = set(path.relative_to(ROOT).parts)
            if parts & {".venv", "node_modules", "__pycache__"}:
                continue
            yield path


def _absolute(path: Path, node: ast.ImportFrom) -> str:
    """`from .x import y` resolved against the file's own package."""
    if not node.level:
        return node.module or ""
    # A module's package is its directory, `__init__.py` included.
    package = list(path.relative_to(ROOT).with_suffix("").parts)[:-1]
    base = package[: len(package) - (node.level - 1)]
    return ".".join(base + ([node.module] if node.module else []))


def _imports(path: Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
        elif isinstance(node, ast.ImportFrom):
            module = _absolute(path, node)
            if module in PARENT_PACKAGES:
                for alias in node.names:
                    yield f"{module}.{alias.name}"
            else:
                yield module


# Predates Quant: an offline image tool the owner runs by hand to regenerate the landing
# portrait's assets (README "Scripts"). Never imported by the API or the worker, never deployed
# as a process. Named here so any other script importing a numerics library still fails.
NUMERICS_EXEMPT = {"scripts/generate_profile_cutout.py": {"numpy"}}


def test_no_numerics_import_outside_the_worker():
    offenders = []
    for path in _python_files(ROOT / "server", ROOT / "scripts"):
        if PACKAGE in path.parents:
            continue
        exempt = NUMERICS_EXEMPT.get(path.relative_to(ROOT).as_posix(), set())
        for name in _imports(path):
            top = name.split(".", 1)[0]
            if top in NUMERICS and top not in exempt:
                offenders.append(f"{path.relative_to(ROOT)} imports {name}")
    assert offenders == []


def test_the_worker_imports_only_what_r4_allows():
    stdlib = set(sys.stdlib_module_names) | {"__future__"}
    offenders = []
    for path in _python_files(PACKAGE):
        for name in _imports(path):
            top = name.split(".", 1)[0]
            if top in stdlib or top in ALLOWED_THIRD_PARTY:
                continue
            if name in ALLOWED_SERVER_MODULES or any(
                name == package or name.startswith(package + ".") for package in ALLOWED_SERVER_PACKAGES
            ):
                continue
            offenders.append(f"{path.relative_to(ROOT)} imports {name}")
    assert offenders == []


# R4, the other direction: the API reaches into the worker for these pure modules only, so it
# never loads the numerics, a broker or the worker's database code. Their parent packages
# appear when imported as `from server.quant_worker.catalog import registry`.
API_WORKER_MODULES = frozenset({
    "server.quant_worker.catalog.base", "server.quant_worker.catalog.params",
    "server.quant_worker.catalog.registry", "server.quant_worker.catalog.preregistration",
    "server.quant_worker.alloc.policy", "server.quant_worker.data.calendar",
    # R141: the trial family key, so the API names the holdout a family used with the worker's own key.
    "server.quant_worker.catalog.family",
})
API_WORKER_PARENTS = frozenset({
    "server.quant_worker", "server.quant_worker.catalog", "server.quant_worker.alloc", "server.quant_worker.data",
})


def _module_path(name: str):
    """The file behind a dotted `server.*` name, or None when it is not a module."""
    base = ROOT.joinpath(*name.split("."))
    for candidate in (base.with_suffix(".py"), base / "__init__.py"):
        if candidate.is_file():
            return candidate
    return None


def _resolved_imports(path: Path):
    """Every module a file imports, `from package import module` resolved to the module itself,
    plus any constant name handed to `importlib.import_module` or `__import__`."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
        elif isinstance(node, ast.ImportFrom):
            module = _absolute(path, node)
            for alias in node.names:
                child = f"{module}.{alias.name}"
                yield child if module.startswith("server") and _module_path(child) is not None else module
        elif isinstance(node, ast.Call) and node.args and isinstance(node.args[0], ast.Constant) \
                and isinstance(node.args[0].value, str):
            func = node.func
            called = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", None)
            if called in ("import_module", "__import__"):
                yield node.args[0].value


def test_the_api_imports_only_the_pure_worker_modules():
    api_files = [*_python_files(ROOT / "server" / "services" / "quant"), ROOT / "server" / "routes" / "quant_routes.py",
                 ROOT / "server" / "schemas" / "quant.py"]
    allowed = API_WORKER_MODULES | API_WORKER_PARENTS
    seen, offenders = set(), []
    for path in api_files:
        for name in _resolved_imports(path):
            if name == "server.quant_worker" or name.startswith("server.quant_worker."):
                seen.add(name)
                if name not in allowed:
                    offenders.append(f"{path.relative_to(ROOT)} imports {name}")
    assert offenders == []
    assert seen & API_WORKER_MODULES, "the scan found none of the API's worker imports: it is looking in the wrong place"

    # ...and each of those modules, with the package `__init__`s Python runs to reach them, imports
    # only the standard library, Pydantic and one another.
    stdlib = set(sys.stdlib_module_names) | {"__future__"}
    for name in sorted(allowed):
        path = _module_path(name)
        assert path is not None, name
        for imported in _resolved_imports(path):
            top = imported.split(".", 1)[0]
            if top in stdlib or top == "pydantic" or imported in allowed:
                continue
            offenders.append(f"{name} imports {imported}")
    assert offenders == []


def test_the_worker_reads_only_its_variables():
    assert set(config.READS) == {
        "QUANT_DATABASE_URL", "QUANT_DATA_DIR", "QUANT_WORKER_ID", "QUANT_WORKER_POLL_SECONDS",
        "QUANT_HEARTBEAT_SECONDS", "QUANT_INGEST_AT", "NASDAQ_DATA_LINK_API_KEY", "QUANT_ALPACA_KEY_ID",
        "QUANT_ALPACA_SECRET_KEY", "QUANT_PAPER_TRADING_ENABLED", "QUANT_MAX_ORDER_NOTIONAL",
        "QUANT_MAX_DAILY_NOTIONAL", "QUANT_MAX_GROSS", "QUANT_JOB_MEMORY_MB", "QUANT_LIGHT_JOB_MEMORY_MB",
        "QUANT_MAX_HEAVY_JOBS",
    }
    known = set(config.READS) | set(guard.FORBIDDEN_VARIABLES) | {config.ORM_DATABASE_URL}
    prefixes = ("QUANT_", "NASDAQ_", "AWS_", "HUNTER_", "JWT_", "SMTP_", "ALPACA_", "APCA_")
    for path in _python_files(PACKAGE):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                value = node.value
                if " " not in value and value.isupper() and (value.startswith(prefixes) or value == "DATABASE_URL"):
                    assert value in known or guard.FORBIDDEN_PATTERN.match(value), f"{path.name} names {value}"
            if path.name not in ENVIRON_READERS and isinstance(node, ast.Attribute) and isinstance(
                node.value, ast.Name
            ) and node.value.id == "os":
                assert node.attr not in ("environ", "getenv", "putenv"), f"{path.name} reads the environment"


# --- R5 ---------------------------------------------------------------------------------------------------------


class _Session:
    """Just enough of an AsyncSession for `db.confinement_problem`."""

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
    from server.quant_worker import db

    return asyncio.run(db.confinement_problem(lambda: _Session(dialect, answers)))


def test_the_worker_refuses_a_database_role_the_guards_do_not_bind():
    assert _problem("postgresql", "quant_worker", 0, []) is None
    assert "'rj_api'" in _problem("postgresql", "rj_api")
    assert "member of another role" in _problem("postgresql", "quant_worker", 1)
    assert _problem("sqlite") is None


@pytest.mark.parametrize("held", [
    ["SUPERUSER"], ["BYPASSRLS"], ["CREATEROLE"], ["CREATEDB"], ["REPLICATION"],
    ["CREATE on the database"], ["CREATE on schema quant"], ["CREATE on schema public"],
    ["CREATEDB", "CREATE on schema public"],
])
def test_the_worker_refuses_a_role_with_powers_or_create(held):
    problem = _problem("postgresql", "quant_worker", 0, held)
    assert problem is not None and all(label in problem for label in held)


def test_the_privilege_probe_names_every_attribute_and_create():
    from server.quant_worker import db

    sql = str(db._PRIVILEGE_PROBLEMS)
    for needle in ("rolsuper", "rolbypassrls", "rolcreaterole", "rolcreatedb", "rolreplication",
                   "has_database_privilege(current_user, current_database(), 'CREATE')",
                   "n.nspname IN ('quant', 'public')", "has_schema_privilege(current_user, n.oid, 'CREATE')"):
        assert needle in sql, needle


def test_a_confinement_refusal_exits_78():
    source = (PACKAGE / "__main__.py").read_text(encoding="utf-8")
    run = source[source.index("async def run("):]
    block = run[run.index("confinement_problem"):run.index("lock.acquire()")]
    assert "EXIT_FORBIDDEN_ENV" in block


def test_the_loop_checks_the_role_before_it_takes_the_lock():
    source = (PACKAGE / "__main__.py").read_text(encoding="utf-8")
    run = source[source.index("async def run("):]
    assert run.index("confinement_problem") < run.index("lock.acquire()") < run.index("claim_next")


class FakeLock:
    def __init__(self, acquire=True, alive=True):
        self._acquire, self._alive = acquire, alive
        self.calls = []

    async def acquire(self):
        self.calls.append("acquire")
        return self._acquire

    async def alive(self):
        self.calls.append("alive")
        return self._alive

    async def release(self):
        self.calls.append("release")


def _factory():
    return asynccontextmanager(app.dependency_overrides[get_db])


async def _clean(factory):
    async with factory() as session:
        for model in (QuantWorkerHeartbeat, QuantJob, QuantAlert):
            await session.execute(delete(model))
        await session.commit()


@pytest.mark.asyncio
async def test_second_worker_exits(setup_db):
    from server.quant_worker import __main__ as worker
    from server.quant_worker import jobs

    factory = _factory()
    await _clean(factory)
    async with factory() as session:
        await jobs.enqueue(session, "ingest", {"mode": "daily"})
        await session.commit()
    ran = []

    async def handler(job):
        ran.append(job.id)

    lock = FakeLock(acquire=False)
    cfg = config.WorkerConfig(database_url=SQLITE, worker_id="second-worker", poll_seconds=0.01)
    try:
        code = await worker.run(cfg, factory, lock=lock, handlers={"ingest": handler})
        assert code == guard.EXIT_SECOND_INSTANCE == 75
        assert code not in (0, guard.EXIT_FORBIDDEN_ENV)
        assert ran == [] and lock.calls == ["acquire"]
        async with factory() as session:
            assert (await session.scalars(select(QuantJob.status))).all() == ["queued"]
            assert (await session.scalars(select(QuantWorkerHeartbeat))).all() == []
            alert = (await session.scalars(select(QuantAlert))).one()
            assert (alert.incident_key, alert.severity, alert.source) == ("worker:second_instance", "P1", "worker")
            assert alert.detail["worker_id"] == "second-worker" and alert.email_count == 0
        # A second refusal bumps the open incident rather than opening another.
        assert await worker.run(cfg, factory, lock=FakeLock(acquire=False), handlers={}) == 75
        async with factory() as session:
            alert = (await session.scalars(select(QuantAlert))).one()
            assert alert.occurrences == 2
    finally:
        await _clean(factory)


@pytest.mark.asyncio
async def test_worker_alerts_stay_in_the_worker_key_namespace(setup_db):
    """The alert guard refuses `quant_worker` any key outside `worker:` (the API's
    watcher owns the rest); `raise_alert` refuses one before reaching it."""
    from server.quant_worker import db as worker_db

    assert worker_db.SECOND_INSTANCE_INCIDENT.startswith(worker_db.WORKER_INCIDENT_PREFIX)
    factory = _factory()
    await _clean(factory)
    try:
        async with factory() as session:
            with pytest.raises(ValueError, match="worker:"):
                await worker_db.raise_alert(
                    session, incident_key="heartbeat:stale", severity="P1", kind="drill", title="drill"
                )
            assert (await session.scalars(select(QuantAlert))).all() == []
    finally:
        await _clean(factory)


@pytest.mark.asyncio
async def test_a_lost_lock_stops_the_worker(setup_db):
    from server.quant_worker import __main__ as worker

    factory = _factory()
    await _clean(factory)
    lock = FakeLock(alive=False)
    cfg = config.WorkerConfig(database_url=SQLITE, worker_id="lost-lock", poll_seconds=0.01)
    try:
        code = await worker.run(cfg, factory, lock=lock, handlers={})
        assert code == guard.EXIT_LOCK_LOST == 69
        assert lock.calls == ["acquire", "alive", "release"]
    finally:
        await _clean(factory)


@pytest.mark.parametrize("value, on", [
    ("true", True), ("TRUE", True), (" True ", True),
    ("1", False), ("yes", False), ("on", False), ("false", False), ("", False), (None, False),
])
def test_flag_parser_is_shared(monkeypatch, value, on):
    """R101: the API and the worker read QUANT_PAPER_TRADING_ENABLED with one parser, so they cannot disagree."""
    from server.config import settings
    from server.config.env import flag_value

    assert flag_value(value) is on
    environ = {"QUANT_DATABASE_URL": "postgresql+asyncpg://quant_worker@localhost/app"}
    if value is not None:
        environ["QUANT_PAPER_TRADING_ENABLED"] = value
        monkeypatch.setenv("QUANT_PAPER_TRADING_ENABLED", value)
    else:
        monkeypatch.delenv("QUANT_PAPER_TRADING_ENABLED", raising=False)
    assert config.load(environ).paper_trading_enabled is on
    assert settings._env_flag("QUANT_PAPER_TRADING_ENABLED") is on
