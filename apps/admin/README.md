# Admin (React)

The new admin page, served at `/admin/` (ADR-039). The deploy builds it and stages it
as `dist/admin/`. The old `frontend/admin.html` is gone, and its addresses lead here. What
is there: section 4 of [the original spec](../../.claude/specs/2026-12-24-admin-react.md)
and its look in [the Instrument spec](../../.claude/specs/2026-12-29-admin-instrument.md).

```bash
npm ci
npm run dev               # http://localhost:5176/admin/
npm run build             # dist/
npm run preview           # the built page on http://localhost:4176/admin/
npm run typecheck && npm run lint && npm test
npm run test:dist         # the built page: policy and files
npm run check:budget && npm run check:boundaries
npm run test:e2e          # Playwright, on the built page
npm run test:visual       # Playwright screenshots & visual invariants (24 views)
```

Set `CHROMIUM_PATH` for the last two where Playwright's own browser is not installed.
Change dependencies with npm 11 (`npx npm@11 install`): Node 22's own npm crashes on
Vitest's optional peers. `npm ci` works with both.

## How it fits together

The R-numbers here and in the code are the original spec's.

- **`src/app/session.tsx`** asks `/auth/me` before anything else (R6). All that the page
  shows, the window and the notices included, is one part with its own store of answers.
  When the session ends or changes, that part is thrown away whole (R7).
- **`src/app/Gate.tsx`** is what shows before that: a line of text while a stored session is
  checked, and the front door (`src/ui/FrontDoor.tsx`, three bars) for everybody else.
  `SignIn.tsx` on it asks for the password and the code, and leaves the page's address alone,
  so a sign-in ends on the tab that was asked for. What each answer leads to is
  `shared/auth/sign-in.ts`'s. "Forgot your password?" opens the main site's own form at
  `/#forgot-password`.
- **`src/app/App.tsx`** gives each tab its path (`/admin/visitors`) and leads the old
  page's addresses (`admin.html#visitors`, `#logs?…`) to it. A tab the account may not open
  goes to the first it may, and is never requested (R11, R12).
- **`src/app/window.tsx`** holds the window Overview and Visitors share (R13). It is in each
  of their queries' keys, so only the latest window's answers paint.
- **`src/api/`** has the requests. `client.ts` turns a failure into a sentence and tells a
  refusal (the gate asks again) from a lost connection (the page stays). `queries.ts` keys
  every query by its tab, which is how the header's "Updated" and Refresh find them.
- **`src/domain/`** has the rules without React: permissions, labels, the window, addresses,
  number and time formats. The words are the old page's, word for word.
- **`src/ui/`** has the parts tabs are built from, and **`src/tabs/`** one folder per tab,
  loaded when it is first opened.

## The design — Instrument

The look of the main site (ADR-040), for a tool: a dotted grey ground, solid cards with one
hairline round them, black ink and one loud colour. What a screen is held to:

1. A card holds no card. Its title, its count and its controls share one line (`ui/Panel.tsx`).
2. Orange means here, now or press: the open tab, the picked choice, the main action, the
   busiest day, what is live. A solid fill is for one thing at a time; what is merely on is a
   tint. A switch that is on is solid, and so is the picked reporting window. Data is ink and
   greys.
3. A state is a dot and its word (`ui/Tag.tsx`). Only one that needs attention is coloured text.
4. A mark never stands alone where a word fits, and an icon button has a name and a tooltip.
5. Sentence case, 14 px text, nothing under 12 px.

The tabs run across the top from 1024 px. Below that all of them are in the bar at the foot of
the page, and a table wider than its card scrolls under its first column. Every colour is a
token in `src/styles/tokens.css`, in a light and a dark set with the contrast each was measured
at, and named in Tailwind by `src/styles/app.css`; no other file writes a colour.

| Token | Tailwind | For |
| :--- | :--- | :--- |
| `--canvas`, `--dot`, `--surface`, `--sunken`, `--hover` | `bg-canvas` … | The ground and its dots, a card, a table's head, a hovered row |
| `--line`, `--edge` | `border-line`, `border-edge` | A hairline between parts; the border of a control (3:1) |
| `--fg`, `--fg-soft` | `text-fg` … | Text, and quieter text (both 4.5:1) |
| `--accent`, `--accent-strong`, `--accent-fg`, `--accent-tint`, `--on-accent` | `bg-accent` … | Orange: its fill, hovered fill, text, tint, and the ink on it |
| `--good`, `--warn`, `--bad`, with `--warn-tint` and `--bad-strong`, `-fg`, `-tint` | `text-warn` … | States only; `--on-bad` is the ink on a red button |
| `--bar`, `--series-1` … `--series-4` | `bg-bar` … | Chart marks |
| `--scrim`, `--lift`, `--card-shadow` | `shadow-lift` … | What lies over the page |

The Traffic card wears the dark set in both themes: it sets `data-theme="dark"` on itself. The
typeface is the site's own **Geist**, one variable latin file under `src/assets/fonts/`, with
tabular figures throughout; addresses, stacks and log lines are in the system's fixed-width
font. Nothing moves under `prefers-reduced-motion`.

## Rules

- Nothing the page shows is written to web storage or to the address: only the theme
  (`theme`, the site's own key) and the session are stored (R8).
- No inline script and no `<style>` element: the policy refuses them. Radix's menu would add
  one, so `react-style-singleton` is replaced by `src/lib/no-style-element.ts`.
- Visitor-typed text and log lines are React text. ESLint refuses every HTML sink.
