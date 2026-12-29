---
name: frontend-module
description: Use when editing frontend/ JS or CSS: vanilla ES modules, no third-party asset origins, design tokens, lint/test/build.
---

# Frontend Module & Architecture Standards

When authoring or refactoring frontend code in `frontend/`:

## 1. Architectural Invariants (Non-Negotiable)
- **Vanilla ES Modules Only (ADR-001)**: Do not propose, install, or introduce frameworks (React, Vue, Svelte) or complex build abstractions. The plain ES-module architecture is an intentional portfolio design choice.
- **Zero Third-Party Asset Requests (ADR-016)**:
  - The SPA must load zero third-party scripts, stylesheets, fonts, or images from external origins.
  - Fonts (Geist; Plus Jakarta Sans on the app shelf) and icons (Font Awesome) are self-hosted subsets.
  - Vendored libraries (`DOMPurify`, `marked`) are checked into repo source; do not link to cdnjs, unpkg, or Google Fonts.
  - The sole permitted external network egress is the fallback contact form endpoint (`formsubmit.co`).
  - **Images are CSP-enforced.** `frontend/index.html` ships `img-src 'self'
    data:`, so a third-party image is refused by the browser. Chat backs it in
    `frontend/js/chat.js`: its marked renderer turns a markdown image into a link
    and `DOMPurify` forbids `img`/`image` (`RENDER_SANITIZE_CONFIG`). Widening
    `img-src` would reopen model-chosen image fetches, so don't.

## 2. Style & Design Token Contract
- Modify `frontend/styles.css` (`activity.css` or `chat.css` for a rule only that section uses) using established CSS variables defined in `:root` (`docs/DESIGN.md`).
- Avoid arbitrary hardcoded color hex values; use curated semantic tokens (`--accent-text`, `--bg`, `--text`, etc.). `docs/design-system.md` lists every token and where it is used.
- Maintain responsive fluid layouts across mobile (<480px), tablet (<768px), and desktop.

## 3. Large File Navigation Guidelines
`.claude/rules/navigation.md` carries the file-by-file table, and its line counts,
token estimates and grep yields are recomputed by `scripts/check_docs.py`. Use it
rather than the numbers in any prose copy - including this one.

## 4. Verification Checklist
- [ ] Linters pass: `npm run lint` (ESLint + Stylelint).
- [ ] JSDOM tests pass: `npm test`.
- [ ] Build succeeds: `npm run build` (esbuild emits `dist/`).
- [ ] No new third-party CDN URLs introduced.
