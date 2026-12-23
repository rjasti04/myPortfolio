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
npm run test:visual       # pixel comparison of the built page with the live one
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
- **`service-worker/`** becomes `/sw.js`, the address of the live worker, so that it
  takes over from that one. The build gives it the list of files a first load asks
  for, and a cache name that changes with any of them.
- **`src/lib/track.ts`** takes what the owner's statistics record, from any part and
  at any time. The code that sends it, `src/features/analytics/`, loads after the page
  shows.
- **`tests/unit/setup.ts`** keeps every unit test off the network, and
  `e2e/support.ts` every browser test: where no local API answers, the page asks
  production.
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
- **A part that could not load without a network** is asked for again as soon as
  there is one. The live page waits until the visitor uses it.
- **What is recorded of an address** has no query string and no token of a mailed
  link. The live page can record such a token, for one when the link is opened in a
  tab that already shows the site.
- **The events a closing page sends** count towards the 64 KiB the browser allows such
  requests together, until they are answered. The live page does not count them, so
  one the visitor comes back to can ask for more, and is refused.
- **The contact form** names what is missing next to each field when Send is pressed,
  and focuses the first. The live page has that too, but the browser's own check
  stops the form before it can show.
- **The contact form's hidden `_next` field** is not there. The live page adds it for
  browsers that run its script but have no `fetch`, and none of those can run this app.
- **The command palette** puts the command that is named before those that only
  mention the word. On the live page "ai" and Enter runs `help`. The page behind it is
  out of reach while it is open.
- **Ctrl+C in the terminal's prompt** copies what is selected there. The live one
  drops the line.
- **A dialog** takes the focus each time it opens. On the live page the résumé preview
  never does, nor does the question before something final from the second time on:
  they are still hidden when the script tries.
- **After signing out** from the account menu the header works at once. On the live
  page its other buttons stay dimmed, and the next click only wakes them.
- **Closing the account dialog** empties its passwords and codes, and signing in or out
  empties all of its forms. The live page keeps a password that was typed for signing
  in with a second step, or for a change that was given up, and the next person at that
  screen can have it shown.
- **When the server ends a session** under an open account panel, the sign-in panel
  takes its place and says so. The live page leaves the panel open and filled in. A
  token refresh that was still out at sign-out no longer signs the visitor in again.
- **New recovery codes** that arrive after their panel was closed open it again. On the
  live page they are lost, and the server sends them only once.
- **An account panel** starts fresh each time. The live page keeps some errors and
  buttons of the last visit. An answer that comes after the visitor left the panel is
  dropped, and the timer that closes a panel after its good news closes only that one.
- **An older mailed link** has its token in the query string. That leaves the address
  bar at once, and on the live page only after the answer of the server or the visitor.
- **`stats` in the terminal** prints the final numbers. The live one reads them off
  the page, and gets unfinished ones while they count up.
- **A chat message over the token limit** stays in the field when Enter is pressed. The
  live page sends it, though its Send button is off.
- **Whose chat it is** is stored with the first question, not with the reply. On the live
  page a question can stay behind after signing out, if the page was closed or reloaded
  before the reply came. A list of saved chats that arrives after another account signed
  in is dropped, where the live page gives the titles to that account. The same goes for
  the messages of a saved chat that an older page stored without its account.
- **A saved chat takes no question** before its messages are here. The live page sends the
  question alone, and the server then keeps that in place of the whole chat. A tab that has
  only the title no longer takes the messages out of another tab either.
- **A saved chat** that comes up because the open one was deleted loads its messages, and
  "Try again" shows that it is loading. The live page can say "Loading this chat…" for
  ever, and keeps the old error on show.
- **Two notes in the chat**: that the server could not delete the chats is shown, where
  the live page hides it with the empty AI page, and the one about free messages goes away
  on signing in.
- **When the free messages are used up** while the chat widget is closed, only the sign-in
  dialog opens. The live page opens the widget on top of it, which leaves it out of reach.
  A reply without a word opens a closed widget, as every other failure does on both.
- **Renaming a chat** ends with Escape without saving. The live page saves, and on a phone
  closes the list of chats as well. After renaming or deleting, the focus stays in the
  list, and a menu that a click elsewhere closed no longer counts as open.
- **A reply in the chat** holds what Markdown makes and a little plain HTML. Of anything else
  the text stays. On the live page a reply can hold video, audio, SVG and table backgrounds,
  and only the browser's policy keeps them from asking other hosts for files. It can also
  hold a label for one of the page's own buttons, and a click on its words presses that
  button: the one to sign out, for example.
- **A bar selected in Activity's timeline** keeps its events. The live page remembers the
  bar's number, and the bars move on with the time, so its list can say that nothing matches.
- **The keyboard focus in Activity** stays after Refresh, "Clear all", "Retry" and the last
  page of a list. The live page loses it.
- **Refresh in Activity** also starts a visit where none could be started before, and "Retry"
  on a card keeps the "Updated" time.
- **The calendar in Activity** is a dialog like the others and stays inside the window. It
  offers no range over 365 days, which the server refuses.
- **"Clear all" in Activity** also drops a search that was only just typed. On the live page
  that one still takes effect.
- **A part of the App activity report that is denied** (401 or 403) says that it did not load,
  with "Retry". The live page empties the whole tab without a word.
- **The App activity report** is public, and asked for without the visitor's sign-in token.
  The live page sends the token along.
- **What Activity tells a screen reader** is right: the calendar's days by their full date,
  the events as one list, and the latency as the whole round trip, which it is. On a phone
  the row of stages also scrolls with the keyboard.

Two differences are no corrections. When a section's code throws, React takes the section
away, and a line in its place asks to reload. The live page keeps the text. And on
`localhost`, the contact form waits until it is known whether a local API answers, where
the live page sends to `localhost:8000` even if that check is still running.
