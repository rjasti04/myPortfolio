"""The release ships the React Admin at /admin/ (integration spec R5, after R1 and R2):
built, staged without the build's manifest, refused when its page or address rules are
missing, and smoke-tested on the live site, the old page's address included: `admin.html` left
the SPA in spec 2026-12-24 step 4, and `/admin.html` must still land on the app."""

from pathlib import Path

import yaml

DEPLOY = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "deploy.yml"


def _steps(job: str) -> dict[str, str]:
    workflow = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))
    return {step["name"]: step.get("run", "") for step in workflow["jobs"][job]["steps"] if "name" in step}


def test_the_build_installs_and_builds_admin_from_its_lock():
    steps = _steps("build")
    assert steps["Install Admin Dependencies"].strip() == "npm --prefix apps/admin ci --no-audit --no-fund"
    assert steps["Build Admin"].strip() == "npm --prefix apps/admin run build"
    names = list(steps)
    assert names.index("Build Admin") < names.index("Stage the Release")


def test_the_release_holds_admin_under_dist_admin_without_the_manifest():
    stage = _steps("build")["Stage the Release"]
    line = 'rsync -a --exclude=.vite apps/admin/dist/ "$release/dist/admin/"'
    assert line in stage
    # After the portfolio's dist/ is copied in, so that nothing replaces it.
    assert stage.index('cp -a dist "$release/dist"') < stage.index(line)


def test_a_release_without_admins_page_or_rules_is_refused():
    check = _steps("deploy")["Verify Deploy Sources Are Not Empty"]
    for path in ("release/dist/admin/index.html", "release/dist/admin/.htaccess"):
        assert f"test -f {path} ||" in check, path
    assert "exit 1" in check


def test_the_smoke_test_reaches_the_app_and_the_old_address_lands_on_it():
    smoke = _steps("deploy")["Smoke Test the Deployed Site"]
    assert '"$SITE_URL/admin/"' in smoke
    assert '"$SITE_URL/admin.html"' in smoke
    assert '"$SITE_URL/admin/" ]' in smoke  # where the old address must land
    assert "--max-redirs 3 --proto-redir =https" in smoke
    # Each of Admin's two checks fails the smoke test, which rolls the deploy back.
    block = smoke[smoke.index('"$SITE_URL/admin/"') : smoke.index("# 7.")]
    assert block.count("failed=1") == 2
