"""The release ships the React Hunter at /hunter/ (integration spec R1, R2): built, staged
without the build's manifest, refused when its page or address rules are missing, and
smoke-tested on the live site, the old page's address included."""

from pathlib import Path

import yaml

DEPLOY = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "deploy.yml"


def _steps(job: str) -> dict[str, str]:
    workflow = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))
    return {step["name"]: step.get("run", "") for step in workflow["jobs"][job]["steps"] if "name" in step}


def test_the_build_installs_and_builds_hunter_from_its_lock():
    steps = _steps("build")
    assert steps["Install Hunter Dependencies"].strip() == "npm --prefix apps/hunter ci --no-audit --no-fund"
    assert steps["Build Hunter"].strip() == "npm --prefix apps/hunter run build"
    names = list(steps)
    assert names.index("Build Hunter") < names.index("Stage the Release")


def test_the_release_holds_hunter_under_dist_hunter_without_the_manifest():
    stage = _steps("build")["Stage the Release"]
    line = 'rsync -a --exclude=.vite apps/hunter/dist/ "$release/dist/hunter/"'
    assert line in stage
    # After the portfolio's dist/ is copied in, so that nothing replaces it.
    assert stage.index('cp -a dist "$release/dist"') < stage.index(line)


def test_a_release_without_hunters_page_or_rules_is_refused():
    check = _steps("deploy")["Verify Deploy Sources Are Not Empty"]
    for path in ("release/dist/hunter/index.html", "release/dist/hunter/.htaccess"):
        assert f"test -f {path} ||" in check, path
    assert "exit 1" in check


def test_the_smoke_test_reaches_the_app_and_the_old_address_lands_on_it():
    smoke = _steps("deploy")["Smoke Test the Deployed Site"]
    assert '"$SITE_URL/hunter/"' in smoke
    assert '"$SITE_URL/hunter.html"' in smoke
    assert '"$SITE_URL/hunter/" ]' in smoke  # where the old address must land
    assert "--max-redirs 3 --proto-redir =https" in smoke
    assert smoke.count("failed=1") >= 2
