# The app shelf (React)

The seven pages of the portfolio's Apps section (ADR-041): `/arcade`, `/cron`, `/crypto`,
`/diff`, `/json`, `/ucl` and `/worldcup`. Each app is a page of its own at the address it
always had. What each page does, and what it kept and dropped of the page before it, is in
[the spec](../../.claude/specs/2026-12-30-apps-shelf-react.md), whose R-numbers the code uses.

```bash
npm ci
npm run dev               # http://localhost:5177/cron.html
npm run build             # dist/, every page written out as HTML
npm run preview           # the built pages on http://localhost:4177/cron
npm run typecheck && npm run lint && npm test
npm run test:dist         # the built pages: policy, metadata and files
npm run check:budget && npm run check:boundaries
npm run test:e2e          # Playwright, on the built pages
```

Set `CHROMIUM_PATH` for the last one where Playwright's own browser is not installed. The
deploy copies `dist/` over the portfolio's build and refuses a file name both hold.

## How it fits together

- **`src/engines/`** is what computes: cron, regular expressions, digests, tokens, time,
  JSON and its neighbours, comparing texts, and the rules of both bracket predictors.
  Plain TypeScript that knows nothing of React or the page (`tsconfig.engines.json` compiles
  it without the DOM's element types).
- **`src/games/`** is the Arcade: six games that draw on a canvas, and the cabinet that runs
  one of them. It imports nothing outside itself, React included.
- **`src/apps/<app>/`** is one page: its parts, its state and its `theme.css`. An app never
  imports another.
- **`src/code/`** is the field code is typed into and the view it is shown in, for JSON and Diff.
- **`src/bracket/`** is what the two predictors share on the page: the picks and their history,
  the list that can be reordered, one tie as a card, and the picture that can be saved.
- **`src/shell/`** is the frame they share: header, views, help sheet, the menu of apps,
  notes, copying, theme, links and storage.
- **`src/prerender.tsx`** writes each page out as a first visit. In the browser React takes
  it over, then reads the link and what was stored; what depends on the clock or the time
  zone is drawn after that.
- **`src/worker/shelf-sw.js`** keeps a page for offline use. Each page registers it for its
  own address: the page from the network first, its files from the cache first.
- **`*.worker.ts`** runs what cannot be interrupted, such as a visitor's own pattern, off the
  page (`src/apps/cron/useSearch.ts` ends it after a second). Its name begins with its page's,
  as in `cron-search.worker.ts`: the browser asks the offline worker only for files in its scope.
- **`public/shelf/theme.js`** runs before the first paint. It sets the theme, and holds the
  written-out page back when a link or a stored value is about to change it.

## Rules

- The policy is `connect-src 'none'`. No request leaves a page. What is typed into
  Crypto is never stored or put into a link; a JSON document or the sides of a comparison are
  stored only when the visitor asks, and never put into a link.
- No `style` attribute, inline script, raw HTML or `eval`. A drawing is SVG attributes.
- Only `react` and `react-dom` reach a visitor. A page's budget: 110 KiB of script, 14 of
  CSS, 60 of fonts, 16 of HTML and 110 of pictures, gzipped (fonts as they are).
- A link or a stored value of the old page keeps its meaning: `tests/carry-over/` holds
  those taken from the old code.
- Text is 4.5:1 and a control's edge 3:1 in both themes, a target is 24 px and 44 px on a
  touch screen, and nothing moves under `prefers-reduced-motion`.

## Adding an app

1. `<app>.html` at the top, with its metadata, policy and an entry in `src/entries/`.
2. `src/apps/<app>/` with its `theme.css`, and its engine with its tests.
3. Its view in `src/prerender.tsx`, and in `e2e/support.ts` for the checks every page passes.
4. Its line in `src/shell/apps.ts`, its tile on the Apps page (`frontend/index.html` and
   `apps/portfolio/src/content/apps.tsx`), its card in `scripts/social-previews/`, and its
   name in the deploy's list of required pages and in `frontend/sw.js`.
