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

Gate for `shared/`: `node --test shared/tests/*.test.ts`.
