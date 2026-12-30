"""The release ships the redesigned apps at the addresses of the pages they replaced (spec
2026-12-30-apps-shelf-react R19): built from their lock, staged beside the portfolio's pages,
refused when a page is missing or both builds hold a file, and served with a worker that is
never cached."""

import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
PAGES = sorted(page.name for page in (ROOT / "apps/shelf").glob("*.html"))


def _steps(job: str) -> dict[str, str]:
    workflow = yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text(encoding="utf-8"))
    return {step["name"]: step.get("run", "") for step in workflow["jobs"][job]["steps"] if "name" in step}


def test_the_build_installs_and_builds_the_apps_from_their_lock():
    steps = _steps("build")
    assert steps["Install Redesigned Apps Dependencies"].strip() == "npm --prefix apps/shelf ci --no-audit --no-fund"
    assert steps["Build Redesigned Apps"].strip() == "npm --prefix apps/shelf run build"
    names = list(steps)
    assert names.index("Build Redesigned Apps") < names.index("Stage the Release")


@pytest.fixture
def stage(tmp_path):
    """Runs the staging step on made-up builds. `rsync`, which copies the other apps' builds,
    is not on every machine, so a stand-in copies them."""
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/rsync").write_text('#!/bin/bash\nmkdir -p "${@: -1}" && cp -a "${@: -2:1}." "${@: -1}"\n')
    (tmp_path / "bin/rsync").chmod(0o755)
    files = ["dist/index.html", "dist/sw.js", "apps/quant/dist/index.html", "apps/hunter/dist/index.html",
             "apps/admin/dist/index.html", "apps/shelf/dist/cron.html", "apps/shelf/dist/shelf/cron-abcd1234.js"]

    def run(*extra: str) -> subprocess.CompletedProcess[str]:
        for name in (*files, *extra):
            (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp_path / name).write_text(name)
        return subprocess.run(["bash", "-e", "-c", _steps("build")["Stage the Release"]], cwd=tmp_path, text=True,
                              capture_output=True, env={"PATH": f"{tmp_path}/bin:/usr/bin:/bin", "RUNNER_TEMP": str(tmp_path),
                                                        "GITHUB_SHA": "0" * 40})

    run.release = tmp_path / "release"
    return run


def test_the_release_holds_the_apps_beside_the_portfolio(stage):
    result = stage()
    assert result.returncode == 0, result.stdout + result.stderr
    assert (stage.release / "dist/cron.html").read_text() == "apps/shelf/dist/cron.html"
    assert (stage.release / "dist/shelf/cron-abcd1234.js").is_file()
    assert (stage.release / "dist/index.html").read_text() == "dist/index.html"
    listed = (stage.release / "dist.sha256").read_text()
    assert "./cron.html" in listed and "./shelf/cron-abcd1234.js" in listed


def test_a_file_both_builds_hold_is_refused(stage):
    result = stage("dist/cron.html")
    assert result.returncode == 1
    assert "both build: ./cron.html" in result.stdout


def test_a_release_without_one_of_the_pages_is_refused():
    check = _steps("deploy")["Verify Deploy Sources Are Not Empty"]
    required = re.search(r"for file in (.+); do\n\s*test -f \"release/dist/\$file\" \|\| \{.*exit 1; \}", check)
    assert required, "the check was not found"
    assert set(PAGES) | {"shelf-sw.js"} <= set(required[1].split())


def test_the_smoke_test_opens_every_page():
    smoke = _steps("deploy")["Smoke Test the Deployed Site"]
    opened = re.search(r"for app in (.+); do", smoke)[1].split()
    assert {page.removesuffix(".html") for page in PAGES} <= set(opened)


@pytest.mark.parametrize(("name", "is_worker"), [("sw.js", True), ("shelf-sw.js", True), ("theme.js", False)])
def test_no_worker_is_cached(name, is_worker):
    """An old worker would keep an old page until its copy expired."""
    rules = (ROOT / "frontend/.htaccess").read_text(encoding="utf-8")
    block = re.search(r'<FilesMatch "([^"]+)">\n\s*Header set Cache-Control "no-cache, no-store, must-revalidate"', rules)
    assert block, "the rule was not found"
    assert bool(re.search(block[1], name)) is is_worker


@pytest.mark.parametrize(
    ("name", "is_worker"),
    [("cron-search.worker-aB_-1234.js", True), ("cron-abcd1234.js", False), ("shelf-sw.js", False)],
)
def test_a_web_worker_may_ask_for_nothing(name, is_worker):
    """A worker goes by its own response's policy, and this one runs patterns out of links."""
    rules = (ROOT / "frontend/.htaccess").read_text(encoding="utf-8")
    block = re.search(
        r'<FilesMatch "([^"]+)">\n\s*Header always set Content-Security-Policy "default-src \'none\'"', rules
    )
    assert block, "the rule was not found"
    assert bool(re.search(block[1], name)) is is_worker
