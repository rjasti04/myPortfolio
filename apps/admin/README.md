# Admin (React)

The new admin page, served at `/admin/` (ADR-039). The deploy builds it and stages it
as `dist/admin/`; the old `frontend/admin.html` still ships, and its address leads here,
until its removal pull request. What is there and what is still to come: section 4 of
[the spec](../../.claude/specs/2026-12-24-admin-react.md).

```bash
npm ci
npm run dev               # http://localhost:5176/admin/
npm run build             # dist/
npm run preview           # the built page on http://localhost:4176/admin/
npm run typecheck && npm run lint && npm test
npm run test:dist         # the built page: policy and files
npm run check:budget && npm run check:boundaries
npm run test:e2e          # Playwright, on the built page
```

Set `CHROMIUM_PATH` for the last one where Playwright's own browser is not installed.
Change dependencies with npm 11 (`npx npm@11 install`): Node 22's own npm crashes on
Vitest's optional peers. `npm ci` works with both.

## How it fits together

- **`src/app/session.tsx`** asks `/auth/me` before anything else (R6). All that the page
  shows, the window and the notices included, is one part with its own store of answers.
  When the session ends or changes, that part is thrown away whole (R7).
- **`src/app/App.tsx`** gives each tab its path (`/admin/visitors`) and leads the live
  page's addresses (`admin.html#visitors`, `#logs?…`) to it. A tab the account may not open
  goes to the first it may, and is never requested (R11, R12).
- **`src/app/window.tsx`** holds the window Overview and Visitors share (R13). It is in each
  of their queries' keys, so only the latest window's answers paint.
- **`src/api/`** has the requests. `client.ts` turns a failure into a sentence and tells a
  refusal (the gate asks again) from a lost connection (the page stays). `queries.ts` keys
  every query by its tab, which is how the header's "Updated" and Refresh find them.
- **`src/domain/`** has the rules without React: permissions, labels, the window, addresses,
  number and time formats. The words are the live page's, word for word.
- **`src/ui/`** has the parts tabs are built from, and **`src/tabs/`** one folder per tab,
  loaded when it is first opened.

## The design

An operator console: dense, quiet, built for reading figures and scanning tables. Its own,
not Hunter's and not the site's. Every colour is a token in `src/styles/tokens.css`, in a
light and a dark set, and named in Tailwind by `src/styles/app.css`; no other file writes a
colour (R24).

| Token | Tailwind | For |
| :--- | :--- | :--- |
| `--canvas`, `--surface`, `--sunken`, `--hover` | `bg-canvas` … | The page, a panel on it, a well in a panel, a row under the pointer |
| `--line`, `--edge` | `border-line`, `border-edge` | A hairline between parts; the border of a control (3:1) |
| `--fg`, `--fg-soft`, `--fg-faint` | `text-fg` … | Text, quieter text, the quietest (all 4.5:1) |
| `--accent`, `--accent-strong`, `--accent-fg`, `--accent-tint`, `--on-accent` | `bg-accent` … | The one accent: the open tab, focus, the main action |
| `--good`, `--warn`, `--bad` with `-fg` and `-tint` (and `--bad-strong`) | `text-good-fg` … | Status only, never the accent |
| `--series-1` … `--series-4` | `bg-series-1` … | Chart data, the accent first |
| `--scrim`, `--lift` | `bg-scrim`, `shadow-lift` | Under and around a dialog, sheet or menu |
| `--raise` | `shadow-raise` | The small shadow: a switch's thumb, a chart's tooltip |

Type is the system UI stack (nothing to download) on a compact scale of 12, 13, 14, 16, 20
and 26 px, with tabular numerals throughout. Radii are 3, 5 and 8 px. Nothing moves but
focus and the sheet, and nothing does under `prefers-reduced-motion`.

## Rules

- Nothing the page shows is written to web storage or to the address: only the theme
  (`theme`, the site's own key) and the session are stored (R8).
- No inline script and no `<style>` element: the policy refuses them. Radix's menu would add
  one, so `react-style-singleton` is replaced by `src/lib/no-style-element.ts`.
- Visitor-typed text and log lines are React text. ESLint refuses every HTML sink.
