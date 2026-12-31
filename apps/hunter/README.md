# Hunter (React)

Hunter, served at `/hunter/` (ADR-039). The deploy builds it and stages it as
`dist/hunter/`. It replaced the old page, `frontend/hunter.html`, which has been removed;
the old address still leads here. What was built: section 4 of
[the spec](../../.claude/specs/2026-12-23-hunter-react.md).

```bash
npm ci
npm run dev               # http://localhost:5175/hunter/
npm run build             # dist/
npm run preview           # the built page on http://localhost:4175/hunter/
npm run typecheck && npm run lint && npm test
npm run test:dist         # the built page: policy and files
npm run check:budget && npm run check:boundaries
npm run test:e2e          # Playwright, on the built page
```

Set `CHROMIUM_PATH` for the last one where Playwright's own browser is not installed.
Change dependencies with npm 11: Node 22's own npm crashes on Vitest's optional peers.
`npm ci` works with both.

A dev or preview page logs in to the API on this machine, or uses the session that is in its
own origin's storage. With no such API it asks production, which refuses other origins.

## How it fits together

- **`src/app/session.tsx`** asks `/auth/me` before anything else. All that Hunter shows is
  one part of the page with its own store of answers. When the session ends or changes,
  that part is thrown away whole: no list, filter, notice or late answer of one account
  can reach the next.
- **`src/app/Gate.tsx`** is what shows before that: a line of text while a stored session is
  checked, and the park sign (`src/ui/Trailhead.tsx`) for everybody else. `LogIn.tsx` on it
  asks for the password and the code, and leaves the page's address alone, so a log-in ends
  where the reader was going. What each answer leads to is `shared/auth/sign-in.ts`'s.
  "Forgot your password?" opens the main site's own form at `/#forgot-password`. The scene
  is two SVG files, which only somebody at the gate loads.
- **`src/api/`** has every request. `client.ts` turns a failure into a sentence, and tells
  a refusal (the gate asks again who this is) from a lost connection (the page stays).
- **`src/domain/`** has the rules without React: labels, filters, sorting, what is believed
  of a link from another site. The labels and error sentences were ported from the old page,
  word for word. A backend test holds them to the server's codes.
- **`src/ui/`** has the parts that pages are built from, and **`src/pages/`** one folder per
  page, loaded when it is first opened.
- **`src/styles/app.css`** has the design's tokens for light and dark. Green is for the
  frame and for actions. Orange means one thing: this waits for you.
- **`src/pages/job/`** is one job. `src/api/steps.ts` has the steps the server takes for it,
  each with the version that was on screen, and `src/domain/detail.ts` says which one the
  job waits for. The page shows what a step answers.
- **`src/lib/keep-focus.ts`** keeps the keyboard's place where rows and buttons go away.
- **`src/lib/draft.ts`** keeps what was typed when a page is left. In memory only: it ends
  with the session.
- **`tests/unit/page.tsx`** opens the whole app with a stand-in API, so most tests act on
  the page as a user does. **`e2e/support.ts`** cuts the browser off from the network.

## Rules

- Nothing Hunter shows is written to web storage or to the address: `private.test.tsx`.
- No inline script and no `<style>` element: the policy refuses them, and the browser tests
  fail on any console error.
- A control names what it acts on ("Skip Data Engineer"), not only what it does.
