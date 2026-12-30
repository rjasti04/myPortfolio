---
trigger: glob
globs: "apps/**,shared/**"
description: "The four-application migration (ADR-039): what may go in shared/ and apps/."
paths:
  - apps/**
  - shared/**
---

# Four-Application Migration

`docs/MIGRATION.md` has the audit, the phases and what waits for approval. Hunter's
requirements are `.claude/specs/2026-12-23-hunter-react.md`, Admin's
`.claude/specs/2026-12-24-admin-react.md`. The Portfolio's conversion was dropped
on 2026-12-23: do not extend `apps/portfolio/`.

`apps/quant/` is Quant (ADR-038), already shipped at `/quant/` and governed by
`.claude/rules/quant-frontend.md`. Its cutover and `shared/` rules below do not apply to it; the session contract does.

`apps/shelf/` is the redesigned app shelf (ADR-041,
`.claude/specs/2026-12-30-apps-shelf-react.md`): one page an app, at the old page's
address. The owner approved its releases with the spec. Its engines (`src/engines/`) know
nothing of React, and its pages send nothing over the network and use no `style` attribute.

- **Production serves `frontend/`** until the owner approves a cutover. Adding an
  app to `deploy.yml`, or removing a file from `frontend/`, is that cutover.
- **`shared/` is framework-free TypeScript**: no React, CSS, UI or npm package, and
  no import from an app or `frontend/`. A module goes there only when two apps must
  not differ on it. Imports are relative and carry `.ts`; use only syntax Node can
  strip (no `enum`, no parameter properties).
- **The session contract is frozen**: `rj_access_token`, `rj_refresh_token`, the
  `rj-auth-refresh` Web Lock and the `auth-changed` event are shared with
  `frontend/` and every app under `apps/`, Quant included. `shared/tests/` compares them.
- **An app never imports another app or JavaScript from `frontend/`.**
- **Porting a module**: read the live one and its test, keep its storage keys, event
  names and wording, and port the test with it. The live version is the reference;
  a difference in behaviour is a bug unless the spec names it.

## Gates

- `shared/`: `node --test shared/tests/*.test.ts`, no install needed.
- `apps/portfolio/`, and `shared/` too, which it type-checks and lints:
  `npm --prefix apps/portfolio run <script>` for `typecheck`, `lint`, `test`,
  `build`, then on the built page `test:dist`, `check:budget`, `check:boundaries`,
  `test:e2e` and `test:visual`. On a cloud session prefix the last two with
  `CHROMIUM_PATH=/opt/pw-browsers/chromium`.
- `apps/hunter/`: the same scripts without `test:visual`. Its labels, error sentences
  and API calls are held by `tests/backend/unit/test_hunter_labels_contract.py`
  and `tests/backend/integration/test_frontend_api_contract.py`.
- `apps/admin/`: the same as `apps/hunter/` plus `test:visual`, with
  `tests/backend/unit/test_admin_app_labels_contract.py` and the same API contract test.
- `apps/shelf/`: the same scripts as `apps/hunter/`.
  `frontend/tests/app-shared.test.js` holds its list of apps to the portfolio's, and
  `scripts/tests/build.test.js` its pages to the sitemap.
- A test or script that opens a page must refuse requests to other hosts: with no
  local API every page calls production.
