---
trigger: glob
globs: "apps/**,shared/**"
description: "The four-application migration (ADR-039): what may go in shared/ and apps/."
paths:
  - apps/**
  - shared/**
---

# Four-Application Migration

`docs/MIGRATION.md` has the audit, the phases and what waits for approval. The
requirements are `.claude/specs/2026-12-22-four-app-architecture.md`.

- **Production serves `frontend/`** until the owner approves a cutover. Adding an
  app to `deploy.yml`, or removing a file from `frontend/`, is that cutover.
- **`shared/` is framework-free TypeScript**: no React, CSS, UI or npm package, and
  no import from an app or `frontend/`. A module goes there only when two apps must
  not differ on it. Imports are relative and carry `.ts`; use only syntax Node can
  strip (no `enum`, no parameter properties).
- **The session contract is frozen**: `rj_access_token`, `rj_refresh_token`, the
  `rj-auth-refresh` Web Lock and the `auth-changed` event are shared with
  `frontend/` and `quant/`. `shared/tests/` compares them.
- **An app never imports another app, `quant/` or JavaScript from `frontend/`.**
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
- A new difference from the live page goes in
  `apps/portfolio/tests/built/parity.test.ts` with its reason. A test or script that
  opens a page must refuse requests to other hosts: with no local API both pages call
  production.
