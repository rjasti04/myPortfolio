# Portfolio (React)

The React version of the site at `/` (ADR-039). It is built and tested in CI and
**not deployed**: production serves `frontend/` until the owner approves the
cutover. What is ported and what is left: [`docs/MIGRATION.md`](../../docs/MIGRATION.md).

```bash
npm ci
npm run dev               # http://localhost:5174
npm run build             # dist/, prerendered
npm run preview           # the built page on http://localhost:4174
npm run typecheck && npm run lint && npm test
npm run test:dist         # the built page against frontend/index.html
npm run check:budget && npm run check:boundaries
npm run test:e2e          # Playwright, on the built page
node scripts/visual-parity.mjs   # pixel comparison with the live page
```

Set `CHROMIUM_PATH` for the last two where Playwright's own browser is not
installed. With Node 22's npm, `npm install` crashes on Vitest's optional peers:
change dependencies with npm 11. `npm ci` works with both.

## How it fits together

- **`index.html`** is the page's fixed part: metadata, the security policy and its
  three pinned inline scripts, copied from the live page byte for byte. Prettier
  leaves it alone, because reformatting would break the pins.
- **`npm run build`** writes React's markup into that page, so it reads the same
  before, during and without JavaScript. In the browser React takes over that
  markup; each section and dialog loads its own code after the page shows.
- **`src/content/`** is the text, `src/sections/` one folder per section,
  `src/features/` what several sections use, `src/app/` the shell.
- **`@site`** points at `frontend/`: until the cutover the app reads the live
  stylesheets, fonts and images in place, so the two cannot drift. Scripts from
  there are refused by `check:boundaries`.
- **`src/theme-bootstrap.ts`** becomes a plain script that paints the visitor's
  palette before the first paint. It shares its code with the theme panel, so the
  two cannot disagree.
- **`tests/built/parity.test.ts`** compares the built page with the live one,
  element by element. A difference is listed there with its reason, or it fails.

## Where it differs from the live page on purpose

The live page is the reference for behaviour. These are corrections:

- **Back to `/`** shows Home. The live page keeps the section that was open.
- **The palette's hex field** takes a six-digit code typed by hand. The live one
  expands the first three digits at once and then has no room for the rest. Left
  empty, it shows the colour again.
- **The theme button** always switches what is on screen. The live one moves on from
  the stored mode, so a press does nothing after a change in another tab, or where
  the browser blocks storage. There, applied colours also last until the page is
  closed instead of until the next change between light and dark.
- **The desktop navigation** stays readable to screen readers after moving between
  sections. The live page hides it from them.
- **An experience group** opens at the first press. On the live page the press
  focuses the heading, which opens the group, and then closes it again. Reaching a
  heading with the Tab key opens its group on both.
- **The name on Home** stays when it already shows. On a slow load the stylesheet
  shows it after 1.5 seconds, and the live page then blanks it to roll it in.
- **The skills carousel** has a pause button, which the live stylesheet hides by
  mistake. It is as tall as its tallest card, where the live one cuts a card off
  when About is not the first section opened, and grows each time the page is
  resized. Its cards stay visible when the window widens again.
- **The résumé preview** takes its "taking longer than usual" note away once the
  file has come.
- **What is already on screen** when the reveals start stays there. They start later
  than on the live page, and hiding it to fade it back in would be a flash.
