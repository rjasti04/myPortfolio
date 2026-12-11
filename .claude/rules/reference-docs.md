---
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

**These docs are also too big to read whole.** Together they are ~416,000
tokens, and every one is cleanly sectioned. Get the heading map first, then
pull only the section you need:

```bash
grep -n '^#\{2,3\} ' docs/JAVASCRIPT.md   # 155 headings, ~1,500 tokens
sed -n '284,298p' docs/JAVASCRIPT.md      # just the module you are touching
```

That turns a 63,000-token read into roughly 1,500. Use it by default; read a
whole doc only when you genuinely need all of it.

| Doc | ~Tokens | Read it before... | Jump to a section with |
| :--- | ---: | :--- | :--- |
| `docs/ARCHITECTURE.md` | ~12,000 | you need the repo map, the request lifecycle, or how the tiers interact | `grep -n '^#\{2,3\} '` (20 headings) |
| `docs/API.md` | ~39,500 | adding or modifying a FastAPI route, or calling one from the client | `grep -n '^### ' docs/API.md` (56 endpoint sections) |
| `docs/BACKEND.md` | ~38,000 | changing anything under `server/` - it is the package-by-package reference | `grep -n '^#\{2,3\} '` (45 headings) |
| `docs/DATABASE.md` | ~22,500 | changing a model, an index, or writing a migration | `grep -n '^#\{2,3\} '` (28 headings) |
| `docs/JAVASCRIPT.md` | ~63,000 | adding or refactoring a frontend ES module | `grep -n '^### ' docs/JAVASCRIPT.md` (138 module sections) |
| `docs/FRONTEND.md` | ~19,500 | touching `index.html`, the CSS, the service worker, the fonts, or the build | `grep -n '^#\{2,3\} '` (23 headings) |
| `docs/DESIGN.md` | ~6,000 | adding a colour, a size, a duration or an easing to the stylesheet - it is the token contract, not the plumbing | `grep -n '^#\{2,3\} '` (13 headings) |
| `docs/CONFIGURATION.md` | ~14,000 | adding or interpreting an environment variable | `grep -n '^## '` (19 headings), or just grep the variable name |
| `docs/SECURITY.md` | ~38,500 | touching auth, session tokens, rate limits, the CSP, or any user-controlled output - it ends with a pre-merge checklist | `grep -n '^## '` (21 headings) |
| `docs/OPERATIONS.md` | ~35,500 | changing CI/CD, diagnosing a deploy, or running a manual procedure | `grep -n '^#\{2,3\} '` (65 headings) |
| `docs/TESTING.md` | ~63,500 | writing tests, or checking whether something is actually covered | `grep -n '^#\{2,3\} '` (20 headings) |
| `docs/QUANT.md` | ~9,500 | configuring a Quant deployment or explaining what a strategy template does | `grep -n '^#\{2,3\} '` (18 headings) |
| `docs/quant-deployments.md` | ~9,000 | filling in a step of the `/quant.html` deployment wizard, or choosing a template's starting values | `grep -n '^#\{2,3\} '` (63 headings) |
| `docs/design-system.md` | ~17,000 | you need where a token or pattern is used, or a known styling defect by its ID (`BTN-2`, `FRM-1`) | `grep -n '^#\{2,3\} '` (29 headings) |
| `docs/ADR.md` | ~21,500 | you want to know why a decision was made and whether it still holds | Read the status table at the top (lines 1-55) first, then `sed -n` the one ADR you need |
| `docs/ECC.md` | ~3,000 | you are adding, upgrading or removing a vendored Everything Claude Code skill, or want to know why the rest of ECC was refused | `grep -n '^## '` (6 headings) |
| `docs/COMMANDS.md` | ~2,500 | you need local development commands for running services, seeding data, or migrations | Small enough to read whole |
| `docs/README.md` | ~1,500 | you want the doc index and a task-to-document map | Small enough to read whole |
| `README.md` | ~12,500 | you need setup, the quick start, or the canonical local commands — it is authoritative for those, and the stack summary in `AGENTS.md` is only a faster orientation | Small enough to read whole |
