"""Which paths are high-risk, which are security-sensitive, and what is code or a test.

The one list for every hook that asks: workflow-gate.py and plan-before-edit.py
here, and .agents/hooks/stop_gate.py for Antigravity. Each used to hold its own,
and they had drifted: the Antigravity gate knew `server/config/` and not
`.claude/settings.json`, and neither knew TypeScript. scripts/check_agent_config.py
fails when one of the three stops importing this module or defines a list again.

Pure functions over repository-relative POSIX paths. No Git, no subprocess, no
third-party import: a hook may run before anything is installed.
"""

from __future__ import annotations

import re
from pathlib import PurePosixPath

# Areas AGENTS.md §2 puts in the COMPLEX column whatever tier was stated. A path
# ending in "/" is a directory; anything else is one file.
HIGH_RISK = [
    ("server/models/", "data model"),
    ("server/alembic/", "schema migration"),
    ("server/db/", "database access"),
    ("server/auth/", "authentication/authorization"),
    ("server/config/", "server settings"),
    ("server/quant_worker/", "Quant worker"),
    (".github/workflows/", "CI/CD"),
    ("scripts/pr_autopilot/", "PR Autopilot"),
    (".claude/hooks/", "agent guardrails"),
    (".claude/settings.json", "agent guardrails"),
    (".agents/hooks/", "agent guardrails"),
    (".agents/hooks.json", "agent guardrails"),
]

# Code `security-reviewer` reads before the work is done (AGENTS.md §2): what
# decides who may do what, holds a session or a secret or keeps one out of the logs,
# decides where a request may go, sends an order, limits an anonymous caller, sets the
# CSP, or guards the agents and the automation. A new server module that signs or
# encrypts, makes a token, opens a stored credential, or checks a password, a session or
# a step-up has to be here (tests/tooling/test_workflow_gate.py); nothing finds the other
# kinds. PR Autopilot needs the owner's approval for every entry
# (tests/tooling/test_pr_autopilot_guard.py).
SECURITY_SENSITIVE = (
    # API: sign-in, passwords, sessions, permissions, the mail that carries a sign-in
    # or reset link, the anonymous chat with its limits, the anonymous seeding that only
    # an environment check holds back, the Bedrock clients, and what the logs leave out
    "server/main.py",
    "server/auth/",
    "server/middlewares/",
    "server/config/",
    "server/db/",
    "server/controllers/event_controller.py",
    "server/controllers/session_controller.py",
    "server/routes/admin_routes.py",
    "server/routes/auth_routes.py",
    "server/routes/chat_routes.py",
    "server/routes/dev_routes.py",
    "server/routes/session_routes.py",
    "server/services/auth_service.py",
    "server/services/bedrock_service.py",
    "server/services/hibp_service.py",
    "server/services/log_service.py",
    "server/services/notification_service.py",
    "server/services/recovery_codes.py",
    "server/services/seeder.py",
    # Hunter: the secret broker and vault, whatever opens a mail, AI or portal
    # credential or a sealed answer, whatever asks for a step-up, what an approval covers,
    # the guard on outgoing requests, and the worker, whose browser types the passwords in
    "server/routes/hunter_ai_routes.py",
    "server/routes/hunter_automation_routes.py",
    "server/routes/hunter_routes.py",
    "server/services/hunter/ai_keys.py",
    "server/services/hunter/answers.py",
    "server/services/hunter/applications.py",
    "server/services/hunter/broker.py",
    "server/services/hunter/broker_protocol.py",
    "server/services/hunter/budget.py",
    "server/services/hunter/documents.py",
    "server/services/hunter/fetch.py",
    "server/services/hunter/job_search_api.py",
    "server/services/hunter/mail_auth.py",
    "server/services/hunter/mail_connect.py",
    "server/services/hunter/mail_sync.py",
    "server/services/hunter/portal_accounts.py",
    "server/services/hunter/profile.py",
    "server/services/hunter/searches.py",
    "server/services/hunter/step_up.py",
    "server/services/hunter/vault.py",
    "server/services/hunter/vault_crypto.py",
    "server/hunter_worker/",
    # Quant: who may trade and raise a limit, the worker's environment and data key, the
    # order path, and the browser's session code, policy and boundaries
    "server/routes/quant_routes.py",
    "server/services/quant/deployments.py",
    "server/services/quant/limits.py",
    "server/quant_worker/broker/",
    "server/quant_worker/child.py",
    "server/quant_worker/config.py",
    "server/quant_worker/cycle/execution.py",
    "server/quant_worker/cycle/orders.py",
    "server/quant_worker/data/fetch.py",
    "server/quant_worker/guard.py",
    "apps/quant/public/.htaccess",
    "apps/quant/scripts/check-boundaries.mjs",
    "apps/quant/eslint.config.js",
    "apps/quant/src/api/auth.ts",
    "apps/quant/src/auth/",
    "apps/quant/vite.config.ts",
    # Every app's session code, and the client that addresses and reads its requests (ADR-039)
    "shared/api-client/",
    "shared/auth/",
    # The React Portfolio: its build writes and checks the page's policy, its boundary
    # check keeps the apps apart, and it serves the live page's response headers. Its
    # service worker sees every request on the origin, and its account dialog takes the
    # passwords, codes and mailed links. The confirmation dialog asks before an account is
    # signed in by a link or a session is ended. Two modules keep mailed tokens out of the
    # statistics, which the analytics code sends. The chat turns what a model says into page
    # content, and keeps one account's chats from the next person. Activity shows what
    # visitors' events hold. The tests that hold the policy, the chat persona and the
    # network that tests may reach count too
    "apps/portfolio/e2e/support.ts",
    "apps/portfolio/playwright.config.ts",
    "apps/portfolio/public/.htaccess",
    "apps/portfolio/scripts/",
    "apps/portfolio/service-worker/",
    "apps/portfolio/src/app/ConfirmDialog.tsx",
    "apps/portfolio/src/app/confirm.ts",
    "apps/portfolio/src/app/errors.ts",
    "apps/portfolio/src/features/account/",
    "apps/portfolio/src/features/analytics/",
    "apps/portfolio/src/features/chat/",
    "apps/portfolio/src/lib/private.ts",
    "apps/portfolio/src/sections/activity/",
    "apps/portfolio/src/sections/ai/",
    "apps/portfolio/tests/built/",
    "apps/portfolio/tests/unit/setup.ts",
    "apps/portfolio/vite.config.ts",
    "apps/portfolio/vitest.config.ts",
    # The new Hunter: the gate that decides who sees the page and drops one account's jobs
    # before the next, and the client that tells a refusal from a failure. Links come in
    # from other sites through the inbox and the share code, and AddJob draws the one
    # javascript: address. App keeps everything an account has seen inside the gate, and
    # the drafts are part of that. The changes and the export stop a download that is no
    # longer theirs, and FollowUps checks a link the server sent. The job page says what an
    # approval covers, and shows private answers. The tests hold all that. Its lint rules
    # refuse raw HTML. The rest is as for the Portfolio
    "apps/hunter/e2e/support.ts",
    "apps/hunter/eslint.config.js",
    "apps/hunter/playwright.config.ts",
    "apps/hunter/public/",
    "apps/hunter/scripts/",
    "apps/hunter/src/api/",
    "apps/hunter/src/app/AddJob.tsx",
    "apps/hunter/src/app/App.tsx",
    "apps/hunter/src/app/Gate.tsx",
    "apps/hunter/src/app/inbox.ts",
    "apps/hunter/src/app/session.tsx",
    "apps/hunter/src/domain/detail.ts",
    "apps/hunter/src/domain/export.ts",
    "apps/hunter/src/domain/share.ts",
    "apps/hunter/src/lib/draft.ts",
    "apps/hunter/src/pages/job/",
    "apps/hunter/src/pages/today/FollowUps.tsx",
    "apps/hunter/tests/",
    "apps/hunter/vite.config.ts",
    "apps/hunter/vitest.config.ts",
    # The new Admin page: all of it but its design system (`src/styles/`, `src/ui/`, which
    # only draws the text it is given, held by the lint rules) and README. Every tab shows or
    # changes what only the admin or a granted superuser may see: visitor addresses, accounts
    # and their permissions, visitor-typed messages and the reply link, log lines, and the
    # colours every visitor wears. The gate and the tabs by permission decide who sees
    # which, and the client tells a refusal from a failure. Its lint rules refuse raw HTML
    "apps/admin/e2e/support.ts",
    "apps/admin/eslint.config.js",
    "apps/admin/playwright.config.ts",
    "apps/admin/public/",
    "apps/admin/scripts/",
    "apps/admin/src/api/",
    "apps/admin/src/app/",
    "apps/admin/src/domain/",
    "apps/admin/src/lib/",
    "apps/admin/src/main.tsx",
    "apps/admin/src/tabs/",
    "apps/admin/tests/",
    "apps/admin/vite.config.ts",
    "apps/admin/vitest.config.ts",
    # The redesigned apps (ADR-041): what builds, checks and prerenders them, the offline
    # worker, the code that reads and writes the address and storage, the time limit on a linked
    # pattern and the verdict on a token. Their pages show what a visitor pasted; React escapes
    # it, and the lint rules refuse raw HTML and `eval`. Jwt.tsx holds the public example that
    # .gitleaksignore exempts by line.
    "apps/shelf/e2e/support.ts",
    "apps/shelf/eslint.config.js",
    "apps/shelf/playwright.config.ts",
    "apps/shelf/public/",
    "apps/shelf/scripts/",
    "apps/shelf/src/apps/arcade/state.ts",
    "apps/shelf/src/apps/cron/cron-search.worker.ts",
    "apps/shelf/src/apps/cron/state.ts",
    "apps/shelf/src/apps/cron/useSearch.ts",
    "apps/shelf/src/apps/crypto/Jwt.tsx",
    "apps/shelf/src/apps/crypto/state.ts",
    "apps/shelf/src/apps/crypto/typed.ts",
    "apps/shelf/src/apps/diff/state.ts",
    "apps/shelf/src/apps/json/state.ts",
    "apps/shelf/src/bracket/useBracket.ts",
    "apps/shelf/src/engines/bracket/bracket.ts",
    "apps/shelf/src/engines/crypto/jwt.ts",
    "apps/shelf/src/engines/crypto/share.ts",
    "apps/shelf/src/engines/json/query.ts",
    "apps/shelf/src/engines/json/recipe.ts",
    "apps/shelf/src/engines/json/share.ts",
    "apps/shelf/src/games/scores.ts",
    "apps/shelf/src/prerender.tsx",
    "apps/shelf/src/shell/address.ts",
    "apps/shelf/src/shell/offline.ts",
    "apps/shelf/src/shell/storage.ts",
    "apps/shelf/src/worker/",
    "apps/shelf/tests/",
    "apps/shelf/vite.config.ts",
    "apps/shelf/vitest.config.ts",
    # The SPA's session code, response headers and cross-origin allowlist
    "frontend/.htaccess",
    "frontend/js/auth.js",
    "frontend/js/auth-ui.js",
    "frontend/js/auth-loader.js",
    "frontend/sw.js",
    "scripts/check_csp_hashes.py",
    # The SPA modules that sanitise, escape or check outside text before it reaches the page
    "frontend/js/activity-charts.js",
    "frontend/js/activity.js",
    "frontend/js/admin-ui.js",
    "frontend/js/chat.js",
    "frontend/js/chat-libraries.js",
    "frontend/js/confirm-dialog.js",
    "frontend/js/syntax-highlighter.js",
    "frontend/js/utils.js",
    # Automation that can merge or deploy, the agents' own guards, and what a review has to
    # refuse. readonly-bash.py reads in .claude/agents/ which agents it holds.
    ".github/workflows/",
    ".github/pr-autopilot.json",
    "scripts/pr_autopilot/",
    ".gitleaks.toml",
    ".gitleaksignore",
    "scripts/check_agent_config.py",
    ".claude/agents/",
    ".claude/hooks/",
    ".claude/settings.json",
    ".agents/hooks/",
    ".agents/hooks.json",
    "REVIEW.md",
)

PLAN_DIRS = (".claude/intents/", ".claude/specs/")

CODE_SUFFIXES = {".py", ".js", ".mjs", ".cjs", ".sh", ".ts", ".tsx", ".jsx"}
VENDORED = ("frontend/vendor/",)
TEST_DIRS = ("tests/", "frontend/tests/", "scripts/tests/", "apps/quant/src/test/", "apps/quant/e2e/", "shared/tests/",
             "apps/portfolio/tests/", "apps/portfolio/e2e/", "apps/hunter/tests/", "apps/hunter/e2e/",
             "apps/admin/tests/", "apps/admin/e2e/", "apps/shelf/tests/", "apps/shelf/e2e/")
TEST_SUFFIXES = (".test.js", ".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx")

# A page's own policy. The page counts as sensitive only as far as this tag: most
# edits to index.html come after it.
CSP_META = re.compile(
    r"<meta\b[^>]*\bhttp-equiv\s*=\s*[\"']?Content-Security-Policy\b[^>]*>", re.IGNORECASE)


def _under(path: str, entry: str) -> bool:
    return path.startswith(entry) if entry.endswith("/") else path == entry


def is_test(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return (path.startswith(TEST_DIRS) or "/tests/" in path
            or (name.startswith("test_") and name.endswith(".py")) or name.endswith(TEST_SUFFIXES))


def is_code(path: str) -> bool:
    return (PurePosixPath(path).suffix in CODE_SUFFIXES and not is_test(path)
            and not path.startswith(VENDORED))


def risky_areas(paths: set[str]) -> list[str]:
    """The high-risk areas these paths touch, each named once, in list order."""
    areas: list[str] = []
    for entry, label in HIGH_RISK:
        if label not in areas and any(_under(p, entry) for p in paths):
            areas.append(label)
    return areas


def cross_layer(paths: set[str]) -> list[str]:
    """The frontends whose code changed together with server code. AGENTS.md §2 calls
    that COMPLEX however few lines it is."""
    if not any(p.startswith("server/") and is_code(p) for p in paths):
        return []
    return [label for frontend, label in (("frontend/", "frontend + backend code"),
                                          ("apps/quant/", "Quant frontend + backend code"),
                                          ("apps/", "app + backend code"))
            if any(p.startswith(frontend) and is_code(p)
                   and not (frontend == "apps/" and p.startswith("apps/quant/")) for p in paths)]


def is_plan(path: str) -> bool:
    return path.startswith(PLAN_DIRS) and not path.endswith(".gitkeep")


def is_security_sensitive(path: str) -> bool:
    return any(_under(path, entry) for entry in SECURITY_SENSITIVE)


def may_carry_policy(path: str) -> bool:
    """A page that can declare its own Content Security Policy."""
    return (path in ("apps/quant/index.html", "apps/portfolio/index.html", "apps/hunter/index.html",
                     "apps/admin/index.html")
            or (path.startswith(("frontend/", "apps/shelf/")) and path.endswith(".html")))


def csp_policy(text: str) -> str:
    """A page from its start through its last Content Security Policy tag; "" when none.

    Not the tag alone. A browser ignores the tag inside a comment or the body, and it
    does not govern a script that stands above it, so each of those switches the
    policy off without changing a character of it.
    """
    tags = list(CSP_META.finditer(text))
    return text[:tags[-1].end()] if tags else ""
