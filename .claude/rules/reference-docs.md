---
trigger: glob
globs: "docs/**/*.md, frontend/**, server/**, scripts/**"
description: "Token cost of each doc and the heading-map recipe for reading one section."
paths:
  - docs/**/*.md
  - frontend/**
  - server/**
  - scripts/**
---

# Reference Docs - Read Only When Relevant

Do not preload these. Each entry states its trigger. If you know the task but
not the document, use the task index in `docs/README.md` — it chains the reads
in order ("add or change an API endpoint" -> `API.md` -> `BACKEND.md` ->
`SECURITY.md#checklist-for-changes`). The table below is for budgeting the read
once you know which doc you want.

**These docs are also too big to read whole.** Together they are ~425,000
tokens, and every one is cleanly sectioned. Get the heading map first, then
pull only the section you need:

```bash
grep -n '^#\{2,3\} ' docs/JAVASCRIPT.md   # 108 headings, ~1,000 tokens
sed -n '284,298p' docs/JAVASCRIPT.md      # just the module you are touching
```

That turns a 35,000-token read into roughly 1,000. Use it by default; read a
whole doc only when you genuinely need all of it.

| Doc | ~Tokens | Read it before... | Jump to a section with |
| :--- | ---: | :--- | :--- |
| `docs/ARCHITECTURE.md` | ~13,500 | you need the repo map, the request lifecycle, or how the tiers interact | `grep -n '^#\{2,3\} '` (25 headings) |
| `docs/API.md` | ~41,000 | adding or modifying a FastAPI route, or calling one from the client | `grep -n '^### ' docs/API.md` (54 endpoint sections) |
| `docs/BACKEND.md` | ~42,000 | changing anything under `server/` - it is the package-by-package reference | `grep -n '^#\{2,3\} '` (46 headings) |
| `docs/DATABASE.md` | ~23,500 | changing a model, an index, or writing a migration | `grep -n '^#\{2,3\} '` (28 headings) |
| `docs/JAVASCRIPT.md` | ~35,000 | adding or refactoring a frontend ES module | `grep -n '^### ' docs/JAVASCRIPT.md` (91 module sections) |
| `docs/FRONTEND.md` | ~18,500 | touching `index.html`, the CSS, the service worker, the fonts, or the build | `grep -n '^#\{2,3\} '` (23 headings) |
| `docs/DESIGN.md` | ~6,000 | adding a colour, a size, a duration or an easing to the stylesheet - it is the token contract, not the plumbing | `grep -n '^#\{2,3\} '` (13 headings) |
| `docs/CONFIGURATION.md` | ~14,500 | adding or interpreting an environment variable | `grep -n '^## '` (19 headings), or just grep the variable name |
| `docs/SECURITY.md` | ~42,500 | touching auth, session tokens, rate limits, the CSP, or any user-controlled output - it ends with a pre-merge checklist | `grep -n '^## '` (23 headings) |
| `docs/OPERATIONS.md` | ~39,500 | changing CI/CD, diagnosing a deploy, or running a manual procedure | `grep -n '^#\{2,3\} '` (71 headings) |
| `docs/TESTING.md` | ~69,000 | writing tests, or checking whether something is actually covered | `grep -n '^#\{2,3\} '` (25 headings) |
| `docs/QUANT.md` | ~11,500 | configuring a Quant deployment or explaining what a strategy template does | `grep -n '^#\{2,3\} '` (18 headings) |
| `docs/QUANT_DESIGN.md` | ~2,500 | styling or designing UI/charts in `apps/quant/` (`--q-*` tokens, Radix primitives, ECharts, WCAG 2.2 AA) | `grep -n '^#\{2,3\} '` (6 headings) |
| `docs/QUANT_FRONTEND.md` | ~3,500 | changing `apps/quant/` routes, auth/step-up, wire adapters, CSP, bundle budgets, or `dist/quant/` cutover | `grep -n '^#\{2,3\} '` (6 headings) |
| `docs/AUTOPILOT.md` | ~6,500 | setting up, operating or recovering PR Autopilot, or changing its policy or workflows | `grep -n '^#\{2,3\} '` (13 headings) |
| `docs/MIGRATION.md` | ~5,000 | touching `apps/` or `shared/`, or planning what the four-app migration does next (ADR-039) | `grep -n '^#\{2,3\} '` (18 headings) |
| `docs/ADR.md` | ~27,000 | you want to know why a decision was made and whether it still holds | Read the status table at the top (lines 1-58) first, then `sed -n` the one ADR you need |
| `docs/ECC.md` | ~3,000 | you are adding, upgrading or removing a vendored Everything Claude Code skill, or want to know why the rest of ECC was refused | `grep -n '^## '` (6 headings) |
| `docs/COMMANDS.md` | ~2,500 | you need local development commands for running services, seeding data, or migrations | Small enough to read whole |
| `docs/README.md` | ~1,500 | you want the doc index and a task-to-document map | Small enough to read whole |
| `README.md` | ~14,500 | you need setup, the quick start, or the canonical local commands — it is authoritative for those, and the stack summary in `AGENTS.md` is only a faster orientation | Small enough to read whole |
