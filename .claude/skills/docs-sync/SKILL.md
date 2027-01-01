---
name: docs-sync
description: "Use before the gates when a change alters an API contract, schema, setting, module, script, test suite, workflow, agent configuration or the repo layout: which document to update, and how."
---

# Keeping the Documentation in Step

The main session updates the documents itself, in the same change: it already holds the
diff. `docs-implementer` is for a rewrite too large for that: a new document, a
restructure, or an audit of several whole documents.

Edit only what the change made wrong. Add no note that records the fix.

## 1. Which Document

| Changed | Update | Check it against |
| :--- | :--- | :--- |
| An endpoint: path, body, response, guard, limit | `docs/API.md`; `docs/SECURITY.md` if the guard changed | `server/routes/`, `tests/backend/integration/test_frontend_api_contract.py` |
| A model, index, migration or grant | `docs/DATABASE.md`; the migration count in `README.md` | `server/models/`, `server/alembic/versions/` |
| A service, package or worker | `docs/BACKEND.md`; `docs/ARCHITECTURE.md` if a tier or a flow changed | `server/` |
| A setting or environment variable | `docs/CONFIGURATION.md` and `.env.example` | `server/config/settings.py`, `server/quant_worker/config.py` |
| An ES module | `docs/JAVASCRIPT.md` | `frontend/js/` |
| The page shell, CSP, service worker or build | `docs/FRONTEND.md` | `frontend/`, `scripts/build.mjs` |
| A design token or UI pattern | `docs/DESIGN.md`, `docs/design-system.md` | `frontend/styles.css` |
| Auth, sessions, rate limits, sanitising | `docs/SECURITY.md` | `server/auth/` |
| A test file or suite | `docs/TESTING.md`. The counts for `tests/tooling/` are edited by hand | the suite's own count |
| A workflow, deploy step or runbook | `docs/OPERATIONS.md`: its job list repeats `ci.yml` | `.github/workflows/` |
| PR Autopilot | `docs/AUTOPILOT.md` | `scripts/pr_autopilot/`, `.github/pr-autopilot.json` |
| Quant's model, templates or refusals | `docs/QUANT.md` | `server/quant_worker/catalog/`, `server/services/quant/` |
| Quant's frontend | `docs/QUANT_FRONTEND.md`, `docs/QUANT_DESIGN.md` | `apps/quant/src/`, `apps/quant/scripts/` |
| Another app, or `shared/` | `docs/MIGRATION.md` and the app's own `README.md` | `apps/` |
| A local command | `docs/COMMANDS.md` | `package.json`, `apps/` |
| The repo layout, an npm script, a helper in `scripts/`, an agent, skill, rule or plugin | `README.md`: the layout trees, "npm scripts", "Maintenance helpers", "How the .claude setup works" | the tree itself |
| A document added or removed | `docs/README.md`, "Documentation index" in `README.md`, `.claude/rules/reference-docs.md` | `docs/` |
| A decision | `docs/ADR.md`, only when the owner made one | — |

`docs/review/`, finished intents and finished specs are history: never edit them.

## 2. How

- Find the section with `grep -n '^#\{2,3\} ' <doc>` and read that slice. Most of these
  documents are too large to read whole (`.claude/rules/reference-docs.md` has the costs).
- Search for the old name or figure across `docs/`, `README.md` and `REVIEW.md` before you
  call it done: the same fact is often in two of them.

## 3. Checks

```bash
python3 scripts/check_docs.py --fix --show-tokens   # counts, grep yields, token estimates
python3 scripts/check_agent_config.py               # paths named in instruction files exist
```

Show the token table in the final response.
