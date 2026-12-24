# JavaScript Module Reference

Every ES module under `frontend/js/`, with its real
exports and responsibilities. Modules are plain ES modules with no build-time
syntax; `frontend/` runs directly in a browser.

- [Module graph](#module-graph)
- [Entry points](#entry-points)
- [Core services](#core-services)
- [Feature modules](#feature-modules)
- [The command prompt](#the-command-prompt)
- [UI and interaction](#ui-and-interaction)
- [Visual effects](#visual-effects)
- [Logic Inspector (`/cron` and `/regex`)](#logic-inspector-cron-and-regex)
- [Crypto & Encoders (`/crypto` and `/encode`)](#crypto--encoders-crypto-and-encode)
- [The Hunter browser extension (`extension/hunter/`)](#the-hunter-browser-extension-extensionhunter)
- [Quant (`/quant/`, moved to `quant/`)](#quant-quant-moved-to-quant)
- [Browser storage keys](#browser-storage-keys)
- [Conventions](#conventions)

---

## Module graph

```
  index.html
     ├── vendor/purify.min.js          (classic, defer → global DOMPurify)
     ├── vendor/marked.min.js          (classic, defer → global marked)
     ├── js/app-logic.js               (classic, defer → window.AppLogic)
     ├── js/theme-bootstrap.js         (classic → replays custom palette or site default)
     ├── js/auth-ui.js   ── module entry ──► auth.js ──► analytics.js
     │                                        modal.js, navigation.js
     └── js/main.js      ── module entry ──► navigation, theme, form, animations,
                                             hero-title, tilt, terminal/, analytics,
                                             skills-carousel, ripple, scroll-to-top,
                                             theme-palette, site-theme, error-handler,
                                             resume-pdf
                                               │
                                               ├─ dynamic ─► chat.js       (first AI interaction)
                                               ├─ dynamic ─► activity.js   (first Activity interaction)
                                               └─ dynamic ─► theme-customizer.js (first #palette-toggle click)
```

`analytics.js` is the hub: it owns `API_BASE`, `apiFetch`, the session and its
capability token, and `trackEvent`. Anything talking to the API imports from it.

---

## Entry points

### `main.js` (482 lines)

Wires everything on `DOMContentLoaded` and owns the lazy-loading policy.

- Installs `window.onerror` and `unhandledrejection` handlers that forward to
  `reportClientError`. `preventDefault()` is called **only** for the network
  case it actually handles with a toast — calling it unconditionally suppressed
  every unhandled rejection from the console.
- Eager init, each call wrapped by `boot(name, init)` so one module's failure
  costs its own feature and nothing else. They used to run as a bare sequence
  in one handler, which meant they shared a fate: `initTheme` reading blocked
  storage was enough to skip `initAnimations` four calls later, leaving every
  `.reveal` element at `opacity: 0` — the contact form, both Apps tiles and the
  About cards as blank space. Failures report through `reportClientError`.
  In order: theme, navigation, contact form, hero title, animations, tilt,
  terminal, analytics, skills carousel, ripple, scroll-to-top, site theme, home
  theme shuffle, and both `PullToRefresh` instances — `#ai .ai-content-area` first (it marks
  itself `[data-ptr-scroller]`, which the second one reads), then
  `document.scrollingElement`. Eager because `chat.js` is lazy and a visitor
  landing on `/#ai` can pull before it has loaded.
- Lazy loaders for `chat.js` and `activity.js`, triggered by a click on the
  relevant nav target, by the section gaining `.active` (via `MutationObserver`),
  or by the matching location hash. Each delegated document listener is bound to
  an `AbortController` and removed once its module resolves — otherwise the
  listener runs on every click in the viewport forever. Both go through the
  exported `loadLazyModule(importer, init)`: a deploy deletes the previous
  build's hashed chunks and these are not precached, so a tab on the old build
  404s on the import. That used to be only a `console.warn`. A rejected
  **import** (not a throwing `init`, and not while `navigator.onLine` is false)
  fires `rj:stale-build`, which shows the update banner; `activity.js` fires the
  same event for the owner panel's chunk.
- `wireLazyChatToggle(toggle, loadChat, isReady)` (exported) binds the chat
  button's one-shot loader. The button's own handler is attached by
  `initChat()`, so the click that triggers the import used to land before
  anything could open the widget; once the module resolves this replays that
  first click, unless the chat was already up (the AI page loads it) or the
  import failed.
- The header palette panel is lazy too. `theme-customizer.js` (~58 KB of panel
  UI most visitors never open) is no longer imported statically; the palette
  engine first paint needs stays eager in `theme-palette.js`. The memoised
  `loadThemeCustomizer()` goes through `loadLazyModule`, so a stale chunk raises
  `rj:stale-build` like the others, and a failed load clears the memo so the
  next attempt retries. `pointerenter` or `focus` on `#palette-toggle` prefetches
  it (import only); the first click loads it and initialises it once, through
  `boot`, with `initThemeCustomizer({ openNow: true })`, because
  `navigation.js` has already opened the dropdown on that click. Covered by
  `theme-customizer-lazy.test.js`; `build.test.js` checks the editor ships in a
  lazy chunk and in nothing the service worker precaches.
- Background layer selection: **gone.** `main.js` no longer mounts an animated
  background on any device, so there is no capability gate, no viewport gate and
  no route listener for it, and the two canvas modules that painted it have been
  deleted.
- Service-worker registration, an update check every 30 min and on returning
  to the foreground (`watchServiceWorkerUpdates`, exported), and the update
  banner whose button posts `SKIP_WAITING` and reloads on `controllerchange` -
  or plainly reloads when no worker is waiting. A worker **already waiting**
  when the page loads is offered too: `updatefound` fires only for an install
  during the page's life, so the usual case after a deploy was never offered.
  One banner node for the life of the page, with a dismiss control and its
  listener bound to the element: every `updatefound` used to append another
  banner carrying the same `id`, so `getElementById` found the first and the
  newest banner's Refresh did nothing. Refresh looks the waiting worker up when
  pressed, not when the banner was built: a stale chunk can raise the banner
  before `register()` resolves, and a handler holding that `null` reloaded
  under the old worker while the new one stayed waiting.

### `auth-ui.js` (2,141 lines)

`export const REGISTER_SENT_MESSAGE` — the register panel's success copy, the
same for a new address and one that already has an account.

`export function takeAuthLinkTokens()` — a mailed link's token, once: from
`window.__rjAuthLink`, which the inline pre-boot script fills from the URL
fragment before any module runs, or from the query string for a link mailed
before tokens moved to the fragment.

`export async function initAuthUI()` — one large function owning the entire
account surface: modal tabs (login / register / forgot), password strength
meter and requirement checklist, confirm-password matching, visibility toggles,
2FA enrolment with the QR code and the manage panel that turns it back off,
2FA recovery codes (`showRecoveryCodes` / `clearRecoveryCodes`: the set from
enable or regenerate is shown once in `#2fa-codes` with Copy, a Download `.txt`
built from a `Blob`, and "I've saved these", and is dropped from the DOM and
memory on dismissal, modal close or tab switch - while it is shown, Escape,
swipe-dismiss and the close button ask through `confirmAction` first
(`requestAuthClose`) and the backdrop does nothing; the verify and disable inputs
take a TOTP or a recovery code and check it with `isTwoFactorCode` first; and
the Regenerate form in `#2fa-regen`, password plus TOTP),
active-session list with per-session and
"log out everywhere else" revocation, change password, delete account, magic-link
and reset, verification and magic-link handling (from `takeAuthLinkTokens()`),
and the injected account menu in the header (`setupNavUI`).

The account menu is a disclosure: a `<button id="nav-user-btn">` with
`aria-expanded` and `aria-controls`, opening a panel of ordinary buttons.
Opening moves focus to the first item; Tab walks the items, and ArrowUp,
ArrowDown, Home and End are shortcuts on top. Escape closes the panel and
returns focus to the button, and Tab out of it closes it without moving focus.
Choosing an item closes the panel and focuses the button *before* the item's
`request-*-modal` event fires, so the dialog returns focus there on close. The
button's `aria-label` carries the username and is set with `setAttribute`,
never through the `innerHTML` template. The staff links follow the account's
`permissions` from `/auth/me` (ADR-037): Admin (`#nav-admin-btn`, a link to `/admin/`) for the
`admin` role or a superuser holding `owner_analytics`, `client_errors` or
`visitor_ips`; Hunter (`#nav-hunter-btn`) for `hunter`; Quant (`#nav-quant-btn`,
a link to `/quant.html`) for `quant`, right after Hunter. The check is
`permissions.js`'s `holds`, inlined so the SPA's critical bundle does not import
the staff pages' permission copy, and the template interpolates only constants.
The links are a convenience, not the control: each page asks `/auth/me` again
and the API enforces `require_permission` / `require_admin`.
The public app switcher still does not list Quant.

A magic-link token is never redeemed on arrival. Before `verifyMagicLink`,
`initAuthUI` asks "Finish signing in?" through `confirmAction`: the body names
the account by the token's `hint` claim (`readTokenClaim`), or "the account it
was sent for" when there is none or it cannot be decoded, and adds that the
current session will be replaced when an access token is already stored. "Not
now" removes the token from the address bar and returns, spending nothing and
leaving the stored tokens alone; "Sign in" runs the existing flow, 2FA hand-off
included. This closes login CSRF through a link minted for someone else's
account (`docs/SECURITY.md`, "A magic link asks before it signs in").
`confirmAction` sets the text with `textContent`, so the hint cannot inject
markup.

The modal closes on its close button, Escape, or a backdrop press through
`bindBackdropDismiss`. The backdrop path alone is vetoed while
`authFormIsDirty(modal)` holds: a visible `input` or `textarea` — not hidden,
not in an inactive tab panel, not a button or hidden-type field — whose value
differs from its markup default (`checked` against `defaultChecked` for a
checkbox or radio). A backdrop click is the cheapest way to lose a half-typed
form; Escape and the close button are deliberate and still close.

Loaded as its own esbuild entry so the account UI is available without waiting
for `main.js`.

### `admin.js` (592 lines)

The `/admin` page entry, its own esbuild entry point. `initAdminPage()` is the
role gate: it asks `/auth/me` before requesting or showing anything, shows the
sign-in, denied or error state otherwise, and admits the configured `admin` or
a `superuser` holding one of `ADMIN_PAGE_PERMISSIONS` (`owner_analytics`,
`client_errors`, `visitor_ips`). A superuser holding only Hunter and/or Quant
gets the `#admin-state-empty` state instead of a denial: "Nothing on this page
for your account", with links to Hunter and Quant as held. It re-runs on `auth-changed`, and on a `storage` event
that removes the access token or swaps it for another account's, clearing every
tab first - so signing out here, in another tab, or through a refused refresh
takes the figures with it, while another tab's routine token refresh for the
same account changes nothing. A tab whose own
request is refused sends the page back through the gate once, then shows the
denied state rather than reloading forever.

The page wears a copy of the SPA header (see `admin.html`), whose nav lists the
staff pages instead of the portfolio's sections - Dashboard (`/admin/`, marked
`aria-current="page"`), Hunter and View site - and drives it with
the SPA's modules: `initTheme()`, `initThemeCustomizer()` and
`initHeaderControls()` from `navigation.js`. Only the account menu is rendered
here - Admin Panel, Hunter and Quant as held, Back to portfolio, Logout - with the same disclosure and
keyboard pattern as `auth-ui.js`, because the SPA's menu lives beside dialogs
this page does not carry. It also calls `loadSiteTheme()` (`site-theme.js`), so
the admin page wears the site default theme like the SPA.

Hunter and Quant links follow the permissions (ADR-037): the account menu adds
Hunter for `hunter` and Quant (`#nav-quant-btn`, `/quant.html`) for `quant`, and
`applyRole` reveals the staff nav's Hunter (`#nav-menu-hunter`) and Quant
(`#nav-menu-quant`, `/quant`) links, both `hidden` in the markup, on the same
rule - as `quant.html` does. `clearPrivateContent` hides both
again whenever the gate resets or the account signs out.

Six ARIA tabs (roving tabindex; arrows, Home, End) share one row with the
reporting-window control and a refresh button: Overview for the admin or a
superuser holding `owner_analytics` or `client_errors`, Visitors for
`visitor_ips`, Users, Inbox, Theme and Logs for the admin alone
(`ADMIN_ONLY_TABS`); a superuser never sees an admin-only tab or a tab it holds
nothing for (`allowedTabs()`). The Overview is created with an `includePanel`
that requests the four aggregate panels only with `owner_analytics` and the
errors panel only with `client_errors`. Only `WINDOWED_TABS` are passed the
reporting window - Users, Inbox, Theme and Logs load without one. Each tab loads when
first opened and again only when the window it depends on changes, or when the
refresh button forces it (`loadTab(name, {force})`); the time the open tab last
painted is shown beside that button. Logs' live tail repaints outside
`loadTab`, so its `onUpdate` hook stamps that time itself. The open tab is kept
in the hash with `replaceState`. `tabFromHash()` reads the tab name before any
`?`, so `#logs?service=httpd` opens Logs, and `selectTab()` appends the tab's own
`hashSuffix()` (Logs keeps its filters there) and compares whole hashes, so
switching tabs and back keeps the filters. The API enforces the same boundary on
every route. On a tab that is not windowed (Users, Inbox, Theme, Logs) the window control is concealed, not removed:
`admin-window--concealed` (`visibility: hidden`) plus `inert`, so the row keeps
its width and the tab strip does not jump. The Overview gets
`canOpenVisitors`/`onOpenVisitors`, so its Distinct IPs tile can switch to
Visitors for a role that tab is shown to.

### `admin-ui.js` (470 lines)

DOM helpers shared by the three tabs: `el`, `icon`, `card`, `failureCard`,
`statTile`, `barList`, `dataTable`, `pager`, `searchField`, `selectField`,
`badge`, `timeCell` and date formatting. `barList` is a ranked list - label and
value over a thin bar - with `mono` for identifiers; `pager({compact})` is the
in-card form, a range and two icon buttons. `statTile` takes three optional
extras, so existing callers are unchanged:
`delta` (`{text, trend}`, a comparison line whose `trend` - up, down, flat -
only picks the colour, the text carrying the sign), and `onClick` with `action`,
which make the tile a `<button>` with a chevron and a screen-reader phrase
naming what it does. Everything a visitor could have typed
reaches the document through `textContent`; no admin module uses `innerHTML`.
`dataTable` sets `data-label` on every cell, which `admin.css` prints above
each value once the table reflows into cards below 640px.

### `date-range-picker.js` (431 lines)

`createDateRangePicker({anchor, onApply, onReset, initialRange})` - interactive
popover calendar for custom date range selection across App activity and the Admin
overview. Exports `toIsoDate(d)`, `parseIsoDate(str)` and `formatRangeLabel(start, end)`.
Supports two-click range selection (start, then end with hover preview), month navigation,
disallowing future dates and capping ranges at 365 days. Renders floating under the anchor
on desktop and as an accessible modal sheet with backdrop on screens <= 640px.

### `admin-overview.js` (878 lines)

`createOverview(root, {onDenied, panels, includePanel})` - the Overview tab: headline tiles, an
events-over-time column chart beside a stacked device split, then event mix,
paths, visitors by city, client errors and AI usage from the five
`/admin/analytics/*` routes. `includePanel(key)` is asked on every load, and a
panel it refuses is neither requested nor drawn - `admin.js` passes one that
follows the account's permissions (`owner_analytics` for the aggregates,
`client_errors` for errors); it defaults to every panel. The Visitors by city card (`visitorsByCityCard`) ranks
places by distinct visitors: `placeParts` names a row by its city, else region,
else country, and puts the rest of the place and the session count in the detail;
the header reads "X of Y located", and an `.admin-note` says how many visitors
have no stored location, since only addresses already seen on the Visitors tab
have one. Place names are GeoJS text and go in through `textContent`. The
public twin refuses a window under 7 days with 422; when it does and
`windowDays(window)` (a rolling window's days, or a custom range counted
inclusively) is under `MIN_PLACE_WINDOW_DAYS` (7), the card shows the empty state
"City counts are shown for windows of 7 days or more." rather than a failure
card with Retry. A 422 over a longer window is still a failure. The Client errors card
(`errorsCard`, staff only) lists `GET /admin/analytics/errors`'s groups five to a
page with `pager`: each row (`errorRow`) shows the message (or "(no message)"),
its count, name and path, distinct sessions and last seen, and a `<details>`
"Stack trace" disclosure with the stack head in a `<pre>` ("No stack was
recorded." when empty); the meta line is the window's total. No groups gives the
empty state "No client errors in this window."; a failed fetch gives the usual
failure card with Retry. Every field is visitor-posted text and goes in through
`textContent` only. The card is drawn - and its route fetched - only when the
`panels` passed to `createOverview` carry an `errors` key, which only the admin
`PANELS` do. `panels` swaps the URLs: `app-activity.js` draws
the same report in the SPA from the four `/analytics/app/*` twins, with no
`errors` panel, since that route has no twin. `eventSeries(rows, days, now)` turns the overview's
`daily_events` into one point per day, zero-filling the days the API omits, and
past 90 days sums them into weeks counted back from today so a short week is
never the latest column. The chart is DOM, one tab stop: arrow keys move a
cursor and a live region reads each value; device colours follow the device,
never its rank. Each URL is written out
in full for `test_frontend_api_contract.py`. Only the latest window may paint
(`loadSeq`): a slower 1-year query used to land after a 7-day one and sit under
the pressed 7-day button (C14). A failed panel renders a `role="alert"` card
with Retry, never zeroes - zeroes would report a measurement nobody took
(`docs/review/uiux.md` finding 19). `load()` resolves `false` when every panel
failed, and the KPI tiles' hints then read "Couldn't load" when the overview
panel failed. Any 401/403 clears the tab and calls
`onDenied`. The admin overview URL adds `compare=true` (the public twin never
does), and `formatDelta(current, previous, window)` turns the `previous` block
into the Sessions, Distinct IPs and Events tiles' delta line - "+12% vs previous
30 days", "−5% vs previous period" for a custom range, "No change", or "New"
when the previous window had none; null, so no line, when there is nothing to
compare. Live now has no delta. The Distinct IPs hint reads "All sessions,
signed in or not", and when `canOpenVisitors()` answers true at paint time the
tile is a button calling `onOpenVisitors()`; both default off, so the App
activity mount gets a plain tile. Replaces `owner-analytics.js`; it no longer borrows
`renderPaths`, whose path buttons are selection toggles that mean nothing here.

### `admin-visitors.js` (278 lines)

`createVisitors(root, {onDenied})` - the Visitors tab, for the admin and
superusers holding `visitor_ips`, over `GET /admin/analytics/ip-activity`: per address, its approximate
location (city, region, country as text; "—" when the server has none), first and last
seen, sessions, events and share, sign-ins and devices, with New, Live and Proxy
badges, an IP-prefix search, four sort orders and 25-row pages. Its meta line
says "anonymous sessions only", which is why its total can sit below the
Overview's Distinct IPs (every session). The caveats on
reading the figures sit in a `<details>` above the table, one of them that locations
are approximate, looked up from GeoJS the first time an address appears there, and
that private and proxy addresses have none.

### `admin-users.js` (668 lines)

`createUsers(root, {onDenied})` - the admin-only Users tab over
`GET /admin/users` and `PUT /admin/users/{id}/permissions` (ADR-037). The table
has six columns - Account, Role, Access, Status (with the lock's end), 2FA and
Last sign-in - with search, role, status and Permission filters (each a
`selectField` combobox; Permission adds `permission=` to the request) and
50-row pages. Access is one icon chip per held permission, each with a text
name ("All access" for the admin, "None" for a user). An email truncates to one
line with the full address in `title`.

Each account cell is a button (`aria-controls`, `aria-expanded`) that opens a
side panel (`role="dialog"`, labelled by its heading): name and e-mail; role,
status, superuser since, 2FA, signed-in devices (live refresh-token sessions),
joined and last sign-in; and an "Access" fieldset of five
`input[type=checkbox][role=switch]`, each labelled with the permission's name
and a line on what it exposes (`PERMISSION_INFO`). Opening moves focus into the
panel; Escape or Close returns it to the opener. The admin's row shows every
switch on and disabled ("Set by ADMIN_EMAIL"); an unverified, inactive or
deleted non-superuser shows them disabled with the reason. Such an account that
is still a superuser keeps its switches disabled too and offers only "Revoke
superuser", which sends the empty set, the one set the server accepts for it
(no partial removal that would end in a 409). Otherwise Save stays disabled
until the selection differs from the saved set and reads "Make superuser",
"Revoke superuser" (destructive) or "Save access"; every save asks
`confirmAction()` with the permissions added and removed - Visitor IP activity
named as exposing full IP addresses - and sends the selection in canonical
order. 401/403 lands on the tab's denied state; another failure toasts the
server's `detail` and keeps the edits; success toasts, refreshes the list and
shows the saved state. Closing with unsaved changes asks to discard them. Above
1024 px the panel is a Tier A card beside the table; at `adminSheetViewport`
(`config.js`, ≤ 1024 px) it is a full-screen sheet over a scrim, registered
with `modal.js`'s layer stack (the existing 1200 z-index layer), with the page
behind it inert and the scroll locked.

### `admin-inbox.js` (334 lines)

`createInbox(root, {onDenied})` - the admin-only Inbox tab over
`GET /admin/contact`: what visitors sent through the contact form, newest
first, 50 to a page (`PAGE_SIZE`) with the compact `pager` once there are more.
Returns `{load, clear}`. Each message is a list item: the sender's name (or "No
name given") and address, the received time, a status badge for the
notification email (`sent` "Emailed", `pending` "Sending", `failed` "Email
failed" - the message is stored whichever it is), an "Archived" badge when
archived, and the text in a `<details>` whose summary previews the first 90
characters; which messages are open survives a repaint. Every visitor-typed
field reaches the page through `textContent` only. Actions per row:

- **Reply** - a link built by the exported `replyHref(email)`: a fixed
  `mailto:` scheme with the address and the subject "Re: your message on
  rjasti.com" percent-encoded, so no value can change the scheme or add a
  header.
- **Archive / Unarchive** - `PATCH /admin/contact/{id}` `{archived}`.
- **Delete…** - `confirmAction()` naming the sender, then `DELETE`.

A toolbar's "Show archived" toggle (`aria-pressed`) adds archived rows. After a
change the page reloads, focus returns to the row's control (or the panel when
the row is gone), and an emptied later page steps back to the last real one. A
404 on a change means the row was already gone (another tab, or the retention
purge), so the list repaints instead of erroring; a 401/403 calls `onDenied`.

### `admin-theme.js` (542 lines)

`createTheme(root, {onDenied})` - the admin-only Theme tab (ADR-033): the site
default palette and light/dark mode every visitor wears until they choose their
own. `load()` reads `GET /api/theme` with `cache: "no-store"`, so it never edits a
five-minute-old public copy, and feeds the answer to `applySiteTheme()` so this
browser's cache follows. The card ("Site default theme") holds a mode control - a
custom combobox (System, Light, Dark) over a hidden native `<select>`, built here
because the admin page has no shared select control to borrow - and three colours (primary, secondary, accent), each a hex text field
checked live by `isHexColor` (`aria-invalid` and an error message when it fails)
beside a colour picker that stays in step. A preview of the page's current mode
and three swatches repaint from the derived palette (`getDerivedPalette`); colours
reach CSS only after the hex check, and every string goes in through `textContent`.

**Randomize** rolls a new harmonious palette (`randomPalette`), fills and validates
all three colour fields and pickers, updates the preview, and announces the new
codes to `#admin-theme-status` without saving. **Save** refuses while a colour is invalid (toast, focus on the first bad field),
otherwise sends `PUT /api/admin/theme` with `{mode, primary, secondary, accent}`
lower-cased, marking the button `aria-busy` rather than `disabled`. **Reset to
built-in** goes through `confirmAction()` and sends `DELETE`; a 404 counts as
success. Both announce the outcome through `showToast` and update the local cache
through `applySiteTheme`. A 401 or 403 on any request clears the tab and calls
`onDenied`.

The form's fields (mode and colours, `.admin-theme-fields`) and the preview sit
together in `.admin-theme-editor`, two columns from 1024px with a sticky preview
(`admin.css`). The Save/Randomize/Reset row is followed by the saved-theme
library's **Save as theme** row, and the library's card renders below the editor
card (`createThemeLibrary`, below). `readDraft()` is the shared validation Save and
Save as both use (null, toast and focus on the first bad field when a hex fails);
`loadDraft(preset)` fills mode, hex fields and pickers, repaints the preview and
announces `Loaded "<name>" — Save to publish it.` without sending anything. After
a Save or a Reset the library's "Live" badge is re-marked (`markLive`). Covered by
`frontend/tests/admin-theme.test.js`.

### `admin-theme-library.js` (393 lines)

`createThemeLibrary({getDraft, loadDraft, getPublished, onDenied})` returns
`{node, saveAs, load, clear, markLive}` - the Theme tab's saved themes, over the
`require_admin` routes `/api/admin/theme/presets` (spec 2026-11-03, ADR-033 as
amended). A preset is a draft, never the published default: loading one calls
`loadDraft` to fill the editor and stops there; only the editor's Save writes
`/api/admin/theme`. `admin-theme.js` places `saveAs` (a name field capped at 40
characters, `#admin-theme-preset-name`, and a **Save as theme** button) inside
the editor card and `node` (the "Saved themes" card, `#admin-theme-library`,
meta `N of <limit>`) after it.

`load()` reads the list with `cache: "no-store"`; a failure shows a retry card
and leaves the editor working. Each row shows the name (as `textContent`, full
name in `title`), three swatches, the mode label, a screen-reader colour summary,
a "Live" badge when the preset matches `getPublished()` in mode and all three
colours, and **Load** / **Delete** buttons. **Save as theme** refuses an empty
name inline, takes `getDraft()` (null blocks it, as Save is blocked), and `POST`s;
a `409 preset_exists` asks through `confirmAction()` before a `PUT` to the
returned `preset_id`, and any other 409 (`preset_limit`) toasts the server's
detail. **Delete** confirms destructively, treats 204 and 404 alike, and moves
focus to the next row's Load, else the previous one, else the name field. Buttons
are marked `aria-busy`, never `disabled`; a re-render keeps the focused row's
button focused. `clear()` bumps an epoch so a write still in flight cannot touch
a cleared tab. A 401 or 403 on any call calls `onDenied`. Nothing from the server
reaches markup: names go through `textContent` and `aria-label`, and a colour
reaches `style` only after `isHexColor` (a preset that fails it is dropped by
`parsePreset`). Imports `analytics.js`, `auth.js`, `confirm-dialog.js`,
`utils.js`, `theme-palette.js` and `admin-ui.js`. Covered by
`frontend/tests/admin-theme.test.js`.

### `admin-logs.js` (885 lines)

`createLogs(panel, { onDenied, onUpdate })` returns `{ load, clear, hashSuffix }`:
the admin-only Logs tab over `GET /admin/logs` (`docs/API.md` "Admin logs"), the
Valkey buffer Vector fills from journald and the httpd and Alembic logs.

- **Persistent structure.** The header (title, one **Live tail** toggle with
  `aria-pressed` and a static label, no in-tab refresh) and the toolbar
  (service and level filter groups, the debounced 300 ms search box capped at
  200 characters, the request-id pill, **Reset**) are built once per sign-in and
  never rebuilt, so focus stays in the search box mid-word. Only the rows, the
  summary and the footer repaint, and rows repaint incrementally: live tail
  prepends, "Load older" appends, an expand toggles one drawer.
- **Request sequencing.** Every newest-page request takes the next `seq` and
  aborts the one in flight (`AbortController`); a response under an older
  number - a filter changed, or the tab was cleared - is dropped unpainted.
  `applyFilters()` drops the old cursor so a page is never continued under new
  filters.
- **Live tail.** Polls every 3 s with `after=<newest id>` and prepends what is
  new. It asks for nothing while the panel is hidden behind another tab, the
  document is hidden, or a foreground load is running. Failures keep the rows
  on screen, show a notice and back off (3, 6, 12, then 30 s); `gap: true`
  reloads the newest page. A 401 or 403 switches it off and calls `onDenied`.
- **Holding new entries.** While the owner is reading - the console scrolled
  more than 8 px down, or any drawer open - new entries wait behind an "N new
  entries" button instead of shifting the list; clicking it, or closing the
  last drawer, merges them.
- **Load older.** `before=<next_cursor>` with the current filters, appended
  below. The footer says how far the search reached ("searched the newest N of
  M back to …"), and a filtered miss offers Load older to search further back.
- **1,000-row cap.** The screen holds at most `MAX_ROWS` (1,000); past it the
  oldest rows drop, the paging position goes with them and the footer says to
  reload.
- **Drill-down, summary, copy.** A row with a `request_id` has a filter button
  that narrows to that request and shows a removable pill. The summary bar shows
  the store's status and buffer depth, and turns each service's warning/error
  count over the newest 1,000 entries into a one-click filter. Each row copies
  its line; each drawer (host, request id, `raw` JSON) copies the entry as JSON.
  Outcomes are announced through a `sr-only` status region.
- **Hash filters.** `#logs?service=…&level=…&q=…&rid=…` is read once per
  sign-in (invalid values ignored) and written back with `replaceState` while
  Logs is the open tab; `hashSuffix()` gives `admin.js` the same suffix.
- **States.** Skeleton rows under an already usable toolbar on first paint,
  `aria-busy` on reloads, a retry card naming a failed request, and distinct
  copy for the `error`, `unconfigured` and `empty` store statuses.
- **No markup from log data.** Every message, host, request id and metadata
  string reaches the DOM through `textContent` (`el(...)`), never `innerHTML`.

`onUpdate` fires after every paint, including live-tail ones that bypass
`admin.js`'s `loadTab`, so the page's "Updated" stamp stays current. Covered by
`frontend/tests/admin-logs.test.js`.

### `app-logic.js` (46 lines)

A **classic script**, not a module. Assigns `window.AppLogic` and also exports
via `module.exports` so the Node test runner can `require` it.

| Export | Role |
| :--- | :--- |
| `setActiveSection(target, sections, navLinks)` | Toggle `.active` and manage `aria-current` |
| `getValidHashTarget(hash, getElementById, fallback = "about")` | Resolve a hash to a real section id |

### `theme-bootstrap.js` (112 lines)

Classic script, external so it needs no CSP hash (loaded by `index.html`,
`admin.html` and `privacy.html`). Replays a saved custom palette from
`localStorage.rj_theme_palette` onto `document.body` inline properties before
the modules run, and seeds the `theme-color` meta from that palette's
`--accent-fill` in the same pass — otherwise a saved theme launches on the
shipped amber browser bar until `applyTheme()` runs at DOMContentLoaded, which
is most visible in the installed PWA. It takes the value from the palette
rather than a computed style: this runs before first paint, so there may be
nothing resolved to read. Under `(prefers-contrast: more)` or
`(prefers-contrast: high)`, it calls `document.body.style.removeProperty("--accent-text")`
and skips setting inline `--accent-text` so the stylesheet's high-contrast ink wins (`A11Y-6`).

It also applies the site default theme (ADR-033) cached by `site-theme.js` in
`localStorage.rj_theme_default`, **under** the visitor's own choices. When no
`theme` key exists at all, the cached `mode` sets the `dark-theme` class,
`documentElement.style.colorScheme`, and - on the admin page, which
carries `theme-prepaint.js`'s root attribute - `<html data-theme>`. When no
`rj_theme_palette` exists, the cached palette for the active mode is painted
instead. Both `rj_theme_default` and `rj_theme_palette` are validated before
any CSS property or meta tag is written — raw colours must match `^#[0-9a-fA-F]{6}$`,
every key must belong to `PALETTE_KEYS`, and every value/accent must pass
`safeValue()` (rejecting `:`, `/`, newlines, and unescaped functions). A first visit has no cache and shows the built-in
theme.

---

## Core services

### `config.js` (53 lines)

Media queries, the contact address, and the bridge from the CSS motion scale
into JS. **Does not** hold `API_BASE`.

| Export | Value |
| :--- | :--- |
| `CONTACT_EMAIL` | `inboxtorj@gmail.com` — also hardcoded in `index.html` (mailto links, structured data, connect menu); keep them in sync |
| `prefersReducedMotion` | `(prefers-reduced-motion: reduce)` |
| `prefersDarkScheme` | `(prefers-color-scheme: dark)` |
| `compactViewport` | `(max-width: 1150px)` |
| `adminSheetViewport` | `(max-width: 1024px)` — where the admin Users tab's side panel becomes a full-screen sheet |
| `supportsHover` | `(hover: hover) and (pointer: fine)` |
| `mobileDevice` | `(pointer: coarse) and (max-width: 768px)` — phones only; iPads are 768px+ in portrait and laptops always have a fine pointer |
| `motionMs(name, fallbackMs)` | A `--motion-*` token as milliseconds, e.g. `motionMs("base", 180)`. Reads the computed value off the root element and caches per token; returns the fallback when the property is absent or unparseable, which is the case under jsdom and before the stylesheet applies. Exists so JS animating alongside CSS reads the scale rather than restating it — see ADR-025 |

### `permissions.js` (63 lines)

The five permissions a superuser can hold (ADR-037), the one source for
`admin.js`, `admin-users.js` and `quant/main.js` (`auth-ui.js`
inlines `holds` instead, to keep it out of the SPA's critical bundle). No DOM,
no storage, no request.

| Export | Purpose |
| :--- | :--- |
| `PERMISSIONS` | The five keys in the API's canonical order: `owner_analytics`, `client_errors`, `visitor_ips`, `hunter`, `quant` |
| `PERMISSION_INFO` | Per key: `label`, a one-line `description` of what it exposes, a Font Awesome `glyph` already in the subset, and `sensitive: true` on `visitor_ips` |
| `ADMIN_PAGE_PERMISSIONS` | The three that open something on `/admin` itself (Overview, Visitors) |
| `permissionsOf(user)` | The held set in canonical order: all five for `role: "admin"`, the listed ones for a superuser, `[]` otherwise |
| `holds(user, key)` · `holdsAny(user, keys)` | The page gates' and menus' question. They decide what is offered, never what is allowed - the server's `require_permission` is the control |

### `analytics.js` (718 lines)

API base resolution, session lifecycle, the event queue, and request telemetry.

| Export | Role |
| :--- | :--- |
| `API_BASE` | `let` binding from `getApiBaseUrl()`; reassigned if a localhost health check fails |
| `isApiConfigured()` | Whether a base URL is set at all |
| `apiFetch(url, options)` | `fetch` with `mode: "cors"` and the `X-Session-Token` header attached centrally, so no call site can forget it |
| `ensureSession()` | Start a session if needed; resolves `true` even when tracking is blocked, so chat still works |
| `sessionHeaders()` | `X-Session-ID` + `X-Session-Token` for calls that bypass `apiFetch` — the chat's `authenticatedFetch` requests. `{}` until a session exists |
| `trackEvent(type, data)` | Queue an event; flush at the size threshold |
| `initAnalytics()` | Attach global listeners, restore or start a session |
| `onTelemetry(observer)` | Subscribe to per-request timing samples; returns an unsubscribe function |
| `withSessionToken(url)` | **Identity function.** Kept as the single place that decides how the stream authenticates — it used to append `?session_token=`, which put a bearer credential into access logs and browser history |

**API base resolution** — `localhost`/`127.0.0.1`/`[::1]` →
`http://localhost:8000` (with a `/health` probe that falls back to production);
hostname containing `staging` → `https://staging-api.rjasti.com/api`; origin
containing `www.` → `https://www.rjasti.com/api`; otherwise
`https://rjasti.com/api`.

**Queue** — max 200 events, flushed at 10 queued, on a 2 s timer, on
`visibilitychange` → hidden, and on `pagehide` (with `keepalive`). The two
`keepalive` flushes send only the oldest events that fit
`KEEPALIVE_BUDGET_BYTES` (60 KiB, less whatever a hide flush still has in
flight): Fetch caps the **sum** of in-flight keepalive bodies at 64 KiB, and a
backlog near the cap used to go out as one body the browser refused. A hide
flush leaves its events queued - and persisted - until the answer arrives,
marked so no other flush sends them meanwhile; they used to be wiped as soon as
the request was fired, which lost the persisted queue to a tab hidden offline.
An unload removes what it sends at once, since the page may never see the
answer, and leaves the rest for the next page load. Persisted to
`localStorage` under `rj_event_queue:<session_id>`. Namespacing matters: the
session id lives in `sessionStorage` (per tab) while the queue lives in
`localStorage` (shared), and each queued event carries a baked-in `session_id` —
under one shared key a second tab would restore the first tab's events, flush
them with its own token, and lose the whole batch to a 403. `initAnalytics`
purges foreign and legacy queues before restoring its own.

**Retry policy** — only `5xx` and `429` re-queue (bounded at 200). A `4xx` drops
the batch and logs which event types were lost.

**Auto-tracked events** — `page_view` (start, reload, `hashchange`), `click`
(delegated over `a, button, [data-track]`), `scroll_depth` (25/50/75/90/100 %,
once each, debounced 500 ms). Heartbeat every 60 s, with a `404` clearing the
stale session and starting a fresh one.

**Telemetry** — every bulk flush publishes `{roundTripMs, serverMs, networkMs,
count, reason, ok, at}` to `onTelemetry` subscribers. `serverMs` is parsed from
the `Server-Timing: app;dur=…` header; `networkMs` is the remainder.

### `auth.js` (626 lines)

Token storage and every authenticated call.

| Export | Role |
| :--- | :--- |
| `AUTH_TOKEN_KEY`, `REFRESH_TOKEN_KEY` | `rj_access_token`, `rj_refresh_token` |
| `getAuthToken()`, `setTokens(a, r)`, `clearTokens()` | `localStorage` accessors |
| `getTokenSubject()` | The `sub` (account id) in the stored access token, or `null` - decoded, not verified. It only labels which chat rows in this browser belong to which account; the server still authorises every read |
| `readTokenClaim(token, name)` | A string claim from any JWT's payload, or `null`. It uses the same decoder as `getTokenSubject` and does not verify the token. It is display-only and authorises nothing; `auth-ui.js` uses it to read a magic-link token's `hint` |
| `getErrorMessage(errorData, fallback)` | Normalises FastAPI's string / array `detail` shapes |
| `errorMessageFor(err, fallback)` | The text a form shows for a caught error: a fetch network `TypeError` ("Failed to fetch", "NetworkError…", "Load failed", "Network request failed") becomes "Couldn't reach the server. Check your connection and try again."; otherwise `err.message`, else `fallback`. Every error line in `auth-ui.js` goes through it |
| `loginUser`, `registerUser`, `logoutUser` | Credential flows. `registerUser` returns the server's message and signs **nobody** in — the address has to be confirmed first, and the answer is the same whether or not it already had an account. `logoutUser` sends the refresh token in the body and no bearer, so an expired access token no longer stops the server-side revocation; it ends this device's session only |
| `setup2FA`, `enable2FA(pw, code)`, `disable2FA(pw, code)`, `verify2FA` | TOTP enrolment, teardown and challenge. Enable and disable both re-authenticate with the password. `enable2FA` resolves to `{message, recovery_codes}` - the only time the codes are sent; `disable2FA` and `verify2FA` accept a recovery code in place of the TOTP |
| `regenerateRecoveryCodes(pw, code)` | `POST /auth/2fa/recovery-codes` with the password and a 6-digit TOTP (never a recovery code); resolves to `{recovery_codes}`, the new set. The old set stops working |
| `isTwoFactorCode(value)` | The server's rule for a sign-in or disable code, client-side: six digits, or at most 16 characters that normalise (whitespace and `-` dropped, lowercased, `o`→`0`, `i`/`l`→`1`) to ten Crockford base32 characters. Lets the form refuse a malformed code before it spends the pre-auth token |
| `requestMagicLink`, `verifyMagicLink` | Passwordless sign-in |
| `requestPasswordReset`, `resetPassword`, `changePassword` | Password flows |
| `deleteAccount` | Soft delete |
| `fetchActiveSessions`, `revokeOtherSessions`, `revokeSpecificSession` | Session management |
| `authenticatedFetch(url, options)` | Bearer-attached fetch with a single-flight 401 refresh and retry |
| `isCredentialRejection(status)` | `401`/`403` only — separates a refused credential from an unanswered request |
| `isRejectedResponse(response)` | For responses from `authenticatedFetch`: a `401`/`403` that is **not** one whose refresh failed transiently. Use it rather than the status alone, or a rate-limited refresh signs the visitor out anyway |

`authenticatedFetch` is the important one. The server **rotates** refresh
tokens, so concurrent 401s each sending the same refresh token would have the
first win and the rest told the token was revoked — signing the user out
mid-session, with the last loser also overwriting the winner's new pair. A
module-level `refreshInFlight` promise makes every concurrent 401 share one
refresh, and it is cleared before awaiting callers resume so a later 401 starts
a fresh attempt.

That promise is per tab, and tabs share `localStorage`. Two tabs whose tokens
expired together both spent the same refresh token, and the loser's
`clearTokens()` deleted the pair the winner had just stored, signing out both.
The refresh now runs under a Web Lock (`navigator.locks`, `rj-auth-refresh`).
Each request remembers the refresh token that was stored when it was sent, and
if storage holds a different one by the time the lock is granted, the pair has
already been rotated and its access token is used without another refresh.
Where there is no lock manager, a 401 from `/auth/refresh` re-reads storage
before it is treated as a rejection, which covers the common ordering of that
race but not all of it. Guarded by `frontend/tests/auth-refresh.test.js`.

**Registration does not log anyone in.** `registerUser` used to call
`loginUser` straight after a 201 — correct when registration handed back a
usable account, but `authenticate_user` refuses an unconfirmed address and every
registration creates exactly that, so the login could never succeed. It returned
`403`, `registerUser` rethrew it, and `auth-ui.js` painted "Confirm your email
address" into the register form's **error** slot: no success toast, the dialog
still open, and `"Email already registered"` if the visitor tried again. It also
spent a second request on `/auth/login`, which shares the strict 5-per-minute
auth budget with `/auth/register`, on a call certain to fail. `registerUser` now
returns the server's message, and the register panel paints `#register-success`
with `REGISTER_SENT_MESSAGE` plus the same resend affordance the login panel
offers. That copy does not say "Account created": `/auth/register` answers the
same 202 whether or not the address already had an account (it mails that
address a reminder instead), so the page cannot tell and must not claim. Pinned
by `frontend/tests/auth-register.test.js`, `auth-2fa.test.js` and, server-side,
by `test_a_fresh_registration_cannot_log_in_until_it_is_confirmed`.

**Only a refused credential ends the session.** `refreshAccessTokenOnce()`
returns `{token, rejected}` rather than a bare token, and `clearTokens()` runs
only when `rejected` is set — that is, when `/auth/refresh` answered `401` or
`403`. Every other outcome leaves the stored pair alone: a `429` from the rate
limiter, a `5xx` while the database restarts, a `502` mid-deploy, or a fetch
that never completed. All of those used to be read as "the credential is bad"
and destroyed a refresh token still valid for thirty days server-side. The
symptom was reported as *refreshing the activity page logs me out*: that page
is the chattiest in the app, its repeated loads push the shared per-minute
budget over, and the `429` that came back was indistinguishable from a
rejection. `auth-ui.js` applies the same predicate to its `/auth/me` call on
load. Note that the rate limiter buckets by the direct peer unless
`TRUSTED_PROXY_IPS` names the reverse proxy, so behind Apache the whole site
shares one budget — see `docs/CONFIGURATION.md`.

### `utils.js` (227 lines)

| Export | Role |
| :--- | :--- |
| `escapeHTML(value)` | Escapes `& < > " '` by regex, not by DOM round-trip — six call sites interpolate into double-quoted attributes, and `page_path` reaching `activity-charts.js` is visitor-controlled *and persisted*, so a missed quote was a stored injection |
| `copyText(text)` | Clipboard API with a hidden-textarea fallback |
| `showToast(message, type)` | Toast with a close button, auto-dismissed after 3.2 s — a timer that *holds* while the toast has hover or focus (WCAG 2.2.1). `role="alert"` when `type` is `"error"`, `role="status"` otherwise: the container is already `aria-live="polite"`, so an error announced politely could queue behind other speech and be gone before it was read |
| `debounce(fn, delay)` / `throttle(fn, interval)` | Standard |
| `estimateTokens(text)` | Heuristic token count, weighted for words, punctuation, code fences and URLs |
| `onOnline(cb)` / `onOffline(cb)` / `isNetworkOnline()` | Connectivity observers |

### `error-handler.js` (68 lines)

| Export | Role |
| :--- | :--- |
| `reportClientError(error, context)` | Forward one client error to the analytics pipeline as a `client_error` event |

This module also carried a typed-error layer — `AppError`, `NetworkError`,
`APIError` and `ValidationError` plus `handleError`, `withErrorHandling` and
`retryWithBackoff`. Nothing ever imported any of it; the code that does raise
errors throws plain `Error`s and surfaces them with `showToast`. It was removed
rather than kept as a second, unused way to do what the code already does.

`reportClientError` rides the existing analytics pipeline rather than a
dedicated endpoint — no new surface, no new auth, no new table. It caps at
**10 reports per page load** and deduplicates by `name:message` signature,
because an error inside a render loop would otherwise become the outage. The
reported path is `pathname + hash`, never the query string: that can carry a
reset or magic-link token, and this payload is persisted.

---

## Feature modules

### `chat.js` (2,929 lines, lazy)

`export function initChat({ apiConfigured = isApiConfigured } = {})` — one
large initialiser driving **two surfaces** from the same state: the floating
chat widget and the full-page `#ai` section (importing `navigateToSection` from
`./navigation.js` for `#widget-expand-ai-btn`).

Constants: `MAX_SESSIONS = 50`, `TOKEN_LIMIT = 2000` (warn at 1500, error at
1950), `SUMMARIZE_TOKEN_THRESHOLD = 6000`, `MARKDOWN_PARSE_THROTTLE_MS = 100`,
`FREE_MESSAGE_LIMIT = 6` (**must match `CHAT_FREE_MESSAGE_LIMIT` server-side**).

Internals worth knowing:

| Area | Behaviour |
| :--- | :--- |
| Rendering | `renderBotHTML` (exported for its test) = `finishCodeBlocks(sanitizeReply(marked.parse(text)))`, where `sanitizeReply` runs `DOMPurify.sanitize(…, RENDER_SANITIZE_CONFIG)`: `FORBID_TAGS` is `img`, `image`, `form`, `input`, `button`, `textarea`, `select`, `option` and `style`, and `FORBID_ATTR` is `style`, `hidden` and `id`. A marked renderer turns a markdown image into a link - a reply must not make the page fetch an arbitrary URL, nor draw a working form or a styled overlay (a prompt-injected fake sign-in form). `marked` emits none of them, so normal markdown is unaffected. A DOMPurify `uponSanitizeAttribute` hook, added and removed around this one call (other `DOMPurify.sanitize` callers are untouched), keeps `class` only when every token matches `^(language-\|hljs)`, so a reply cannot borrow the site's own classes to draw a convincing panel. Degrades to escaped text with `<br>` if either global is missing |
| Message actions | `createMessageActions()` serves both surfaces, but the `#ai` page passes it only bot turns: a question there sits a scroll away from an always-visible composer, so Edit and Copy earned nothing beside it. The widget's bubbles still carry both on the visitor's own turns. Thumbs-up / thumbs-down feedback on bot turns is **local-only for the current session**: toggling a thumb updates `active`, `aria-pressed`, `fas`/`far` icon state, an inline `span.msg-feedback-note` (visible text only; the shared announcer speaks it, 20261122-U5) (`"Feedback noted for this session."`), and `#route-announcer` without sending a backend request |
| Code blocks | The custom `marked` renderer emits a bare `<pre><code>`; `renderBotHTML` adds each block's copy button **after** sanitizing, so the sanitizer can forbid `button` outright and no reply can forge one. Only a `<pre>` whose sole element child is one `<code>` gets a button, so a `<pre>` hiding an extra `<code>` cannot make the copy differ from the text on screen. A delegated document listener copies that `pre > code`'s `textContent`. It and the retry listener match only `button.code-copy-btn` / `button.retry-btn`, real buttons the module built, so a reply's `<span class="code-copy-btn">` or `<span class="retry-btn" data-retry-text>` does nothing. Each decorated block's `<code>` is first flattened to its own `textContent`, so a reply's raw block cannot keep elements the browser hides by default (`<rp>`, a closed `<details>`) and make Copy put unseen text on the clipboard. **Highlighting also runs after sanitizing** (`finishCodeBlocks`): the renderer emits `<code class="language-<lang>">` with escaped text, and each block's `<code>` is rebuilt from `highlightCode(code.textContent, lang)`, so the `highlighted-code`, `lang-*` and `token-*` classes only ever come from the module. `lang` is read only from a `language-` class and must match `^[a-z0-9+#-]{0,20}$` - `highlightCode` interpolates it unescaped - or the block stays plain. The catch-path error card (`.chat-error-boundary` with its `button.retry-btn`) is module-built, not a reply, so it goes through `appendMessage(…, { trusted: true })`, which skips `renderBotHTML`; its two interpolations stay `escapeHTML`'d, and it is the only `trusted` caller |
| Highlighting | `syntax-highlighter.js`, not a library |
| Sessions | Up to 50 conversations in `localStorage` (`rj_chat_sessions`, `rj_chat_active_session`), with a sidebar for rename/delete/switch. Each carries `createdAt`/`updatedAt`; rows stored before those shipped fall back to `Number(session.id)`, which is the creation timestamp, so there is no migration |
| History rail | Rows are ordered by `updatedAt` and bucketed into Today / Yesterday / Previous 7 days / Previous 30 days / Older against local midnights, with an empty state for a cleared or unmatched list. The row's title is a real `<button>` — as a bare `<div>` with a click listener the whole history was unreachable by keyboard |
| Restore on load | `initChat()` ends in `restoreActiveSession()` - or, when the active row is an unhydrated server stub, in `openSession()`, because painting a stub draws "Loading this conversation…" and nothing else would ever fetch it. Without it, `loadSessions()` only reached that call through `createNewSession()`, so a returning visitor landed on the empty greeting while the rail listed the thread they had just been reading |
| Thread title | `renderConversationTitle()` writes the active session's title into the `#ai` top bar, hung off `renderSidebar()` and `restoreActiveSession()` rather than off each call site |
| Jump to latest | A scroll listener on `.ai-content-area` toggles `#ai-jump-btn` once the scroller is more than `JUMP_THRESHOLD_PX` clear of the bottom; `scrollToBottom()` re-syncs it, because a turn appended while the reader is scrolled up changes `scrollHeight` without firing a scroll event |
| Streaming | `authenticatedFetch` → `response.body.getReader()`, manual SSE line parsing, throttled markdown re-parse, `AbortController` for stop-generation |
| Stop and busy state | One `AbortController` per turn, created - and the turn marked busy - before the first `await`, and held in a local as well as `currentAbortController` (which `abortGeneration()` nulls before the aborted request rejects). Its signal covers `/chat/summarize` as well as the stream, and each `await` before the stream is a checkpoint. Stop before the headers, before the first token or during the summary ends the turn quietly: no error card, no Retry. The `finally` resets the composer only while this turn still owns it, since after a Stop the next turn may |
| Metrics | The `{"type":"metrics"}` frame is kept **per turn** as well as on `window.lastStreamMetrics`. The per-turn copy is credited to the conversation once the turn produces text, so a later turn moving the global on cannot double-count it; the global stays for console debugging |
| Usage totals | `session.usage` (`inputTokens`, `outputTokens`, `latencyMsTotal`, `timedTurns`) accumulates each turn's metrics frame and renders into the `#ai` top bar as `in / out` and a mean latency. The strip is `hidden` until a turn has actually been measured - on an empty conversation `0 / 0` beside an em dash is the loudest pair on the bar and reports nothing. It lives on the session, so it survives a reload, follows the sidebar's selection and starts at zero on a New Chat; turns that never report a latency (a stopped generation) are left out of the mean rather than counted as 0 ms. Sessions stored before this shipped get the key lazily, with no migration |
| Summarisation | At `SUMMARIZE_TOKEN_THRESHOLD` estimated tokens, everything before the current message is sent to `/chat/summarize` and replaced by the summary |
| Persistence and the cap | `saveSessions()` serialises through a replacer that drops `hydrating` and `loadError` - per-view state; a persisted `hydrating: true` was a spinner no request would clear - and `loadSessions()` strips both from rows an older build saved. Over `MAX_SESSIONS`, unhydrated server stubs are evicted first, oldest first and never the active one, because the next sync lists them straight back while a local conversation may exist nowhere else. **Two tabs:** each tab holds the whole list and used to write it whole, so the last tab to save won and a conversation started in another tab vanished. A save now folds in anything another tab stored since this one last read or wrote the list - a three-way merge: a row one side changed takes that side, a row both changed keeps the later `updatedAt`, an added row stays, a deleted row goes unless the other side has changed it since, and a stub never replaces a transcript - and a `storage` event folds what is stored now - not the event's own value, which can be older than a save made here since - in at once, repainting the rail without writing back, then runs `dropForeignSessions()`, so a tab that missed a sign-out cannot settle an account's rows into a signed-out browser |
| Conversation identity | Each session carries a local `id` (the `localStorage` key, still `Date.now().toString()`) **and** a `conversationId` v4 UUID sent as `conversation_id` on every turn. Without it `save_or_update_conversation` took its create branch each turn and wrote a fresh `ai_conversations` row holding the whole transcript so far - ten turns, ten rows. Two fields rather than one because stored sessions predate UUID ids, and reusing `id` would mean migrating the active-session pointer with them. `backfillConversationIds()` gives old rows one on load |
| Server history | For a signed-in visitor `syncServerHistory()` lists `GET /chat/history` on load and on `auth-changed`, merging server-only conversations into the rail as **stubs** (`remote: true`, `messages: []`). The listing carries summaries only, so `hydrateSession()` fetches `GET /chat/history/{id}` when a stub is opened - by the visitor, or because the chat before it went - a 404 drops it (deleted from another device), and `deleteSession()` also issues `DELETE /chat/history/{id}` or the next sync brings it back. The server stores the transcript a turn sends in place of its own, so a stub takes no question until its messages are here: `refusesQuestion()` leaves the text in the composer and tells a screen reader why, and an answer without `messages` counts as a failed load. On a merge the local copy wins on title and transcript - it is the fuller one - and only `updatedAt` is reconciled. Anonymous visitors keep the pure-`localStorage` path; `POST /chat` stays deliberately anonymous |
| One account's rows | A row is tagged `ownerId` (the token's `sub`) when `syncServerHistory()` lists it or matches it, and when a turn is sent signed in. `dropForeignSessions()` runs at load and first thing on `auth-changed`: signed out, it drops every tagged row and every untagged stub (a server row from before tagging); signed in, it drops rows tagged with another account. `rj_chat_sessions` used to keep every transcript fetched from an account, so the next person on the browser saw them, and another account inherited their conversation ids. Anonymous rows carry no owner and stay. A sign-out in another tab fires no `auth-changed` here, which is why an opened stub still says "Sign in to load this conversation." |
| Clearing all history | **Delete all** was browser-only: it emptied `sessions` and `rj_chat_sessions` and left every `ai_conversations` row alone, so the next `syncServerHistory()` re-listed the whole account and the history reappeared. `deleteAllRemoteConversations()` now issues one `DELETE /chat/history` after the local clear. One request, not a loop over the rail: the listing is capped at 100 and `saveSessions()` truncates at `MAX_SESSIONS`, so anything older than the newest 50 is not in `sessions` to delete. A failed request paints a `renderTranscriptNotice()` alert rather than reporting a history that will come back as cleared, and a signed-out visitor calls nothing |
| Transcript states | A conversation arriving from the server and one that failed to arrive are both distinct from an empty one. `renderTranscriptNotice()` paints a `role="status"` spinner or a `role="alert"` error with a retry into **both** surfaces, so neither reports a failure as emptiness - the defect `activity.js` was audited for in `docs/review/uiux.md` finding 19 |
| Auth | A `401` while signed out dispatches `request-login-modal` rather than showing a raw error |
| Voice | Separate `SpeechRecognition` instances per input — a shared singleton had both mic buttons overwriting each other's `onresult` and routing transcripts to the wrong field. Buttons are hidden entirely when unsupported. Both composers are wired by one `setupVoiceInput()`: the mic opens a `.voice-bar` over the composer (cancel, an animated waveform sized to the row, stop, send), and every run ends in `onend` with an intent — `insert` writes the transcript to the field, `send` writes it and calls `requestSubmit()`, `cancel` (the X, Escape, or a recognition error) discards it |
| Waiting state | `createTypingIndicator()` renders an *indeterminate* indicator. It used to march "Initializing context -> Fetching profile data -> Querying Bedrock LLM" on a fixed 700 ms timer with nothing behind it, so a slow turn showed three completed steps while nothing had arrived and a fast turn showed steps for work that never happened. Waiting and streaming are the only two states this code can observe |
| Busy composer | `setInputState()` sets `readOnly`, not `disabled`, and puts `aria-busy` on the two message lists - the live regions the reply is being re-rendered into - rather than on the field. Both send buttons swap their `aria-label` along with their `title` ("Stop generating" / "Send message"), because the markup's static label outranks a title. The visitor is almost always focused in the composer when they press Enter, and disabling the focused element drops focus to `<body>`; both submit handlers already guard on `isGenerating`, so Enter cannot re-send. The refocus after a turn is gated on `#ai` still being the active section |
| Modality | The widget is a `modal.js` layer. `setChatOpen()`, the single writer of the open state, calls `pushLayer(widget, {trap: dialog, onEscape, onNavigate})` on open — `.chat-widget` is the layer and `#chat-dialog` the Tab trap — and `removeLayer(widget)` on close, and sets `aria-modal` itself. While it is open the stack makes `#main-content` and the site header `inert` while `#chat-toggle-btn` stays reachable; Escape (from the stack, top layer only) closes the chat and focuses the toggle; a route change, back and forward included, closes it through `onNavigate` without moving focus into it. The chat's own document `keydown` handler for Escape and Tab is gone. `body.chat-open` paints a scrim that takes pointer events; before the trap a mouse already found it modal while Tab walked out into a page the visitor could no longer click. Click-outside closes it only when the click is outside the widget, is not inside another `[role="dialog"]` / `[role="alertdialog"]`, and the chat is the top layer (`isTopLayer`) — so a click in the auth modal or a confirm opened over the chat no longer closes the chat beneath it, and one Escape there closes only that dialog. The `#ai` sidebar's Escape handler stands down when the event is `defaultPrevented` or any layer is open (`hasOpenLayer()`), so Escape in a confirm over the drawer closes only the confirm. It focuses the composer directly on open — it used to wait on a `transitionend` that never fires, because the global `.hidden` utility is `display: none !important` and an element leaving `display: none` runs no transition |
| Destructive actions | Deleting one conversation and clearing all history both go through `confirmAction` from `confirm-dialog.js`. Delete used to ask nothing while Clear All called the browser's blocking `confirm()` |
| Accessibility | `announceToScreenReader` writes to the page's permanent `#route-announcer` (clearing it first, then setting the text on the next frame), and a finished reply is announced once as "Response received". A reply cut off at the server's ceiling says so in visible text ("Cut off at the length limit"), not in a tooltip. `syncChatStatus()` keeps both `#chat-status` and `#ai-topbar-status` synced to `Online`, `Offline` or `Unavailable` (`data-state` + label) from `navigator.onLine` and the injected `apiConfigured()`, updated on `online`/`offline`; a send whose request got no response also reads `Unavailable` until a later request gets any response or `online` fires. `syncWidgetStarters(hasMessages)` shows the widget's three `#chat-widget-starters` `.chat-widget-starter-chip` buttons (`data-prompt`) only when the thread is empty (clicking one submits via the widget composer), while `#widget-expand-ai-btn` closes the widget, calls `navigateToSection('ai')`, and focuses `#ai-page-input`. The conversation row `.session-dropdown-menu` carries `aria-haspopup`, a synced `aria-expanded`, `role="menu"`/`"menuitem"`, focus moved in on open, `ArrowDown`/`ArrowUp`/`Home`/`End` roving focus across `[role="menuitem"]` children (`A11Y-7`), and `Escape` returning focus |

### `activity.js` (1,555 lines, lazy)

`initActivity()`, `loadActivity()`, `loadActivitySummary()`,
`loadActivityFunnel()`.

The section has two tabs (the ARIA tabs pattern: arrow keys, Home and End,
selection follows focus). Session activity, the default, is everything below.
App activity is `app-activity.js`, imported the first time its tab is chosen;
a failed import raises `rj:stale-build`, which `main.js` answers with the update
banner.

The section answers one question for the reader: *what has this site recorded
about my visit?* The whole session is fetched once (`limit=500`, the API's own
page ceiling) and held in memory, so every filter — search, family, time slice,
path — is local and instant, and the session strip has the complete series it
needs.

`loadState` (`idle | loading | ready | error`) drives the event stream's own
loading, empty and error painting. The two side panels load independently, so
they carry their own `summaryFailed` / `funnelFailed` flags: both used to
`return` on a bad status and log a throw to the console, which rendered a
failure as "No navigation recorded yet." and left the headline stats at `0` and
an em dash — placeholders reading as measurements. `renderPaths` takes a
`failed` option, and the stat grid marks unconfirmed figures.

**Five families over eleven event types**, because five hues are learnable at
a glance and eleven are a legend: `nav` (page_view, scroll_depth), `tap` (click,
terminal_command), `pref` (theme_change and other preferences), `reach`
(copy_email, copy_phone, contact_submission, contact_prompt) and `sys`
(ai_llm_telemetry, client_error). The grouping carries the colour encoding across the strip, chips,
dots and bars.

`sys` is the odd one out deliberately: telemetry and crash reports are things
the site recorded about itself, not things a visitor did, so it takes the only
neutral hue in the set. Those two and `contact_prompt` were missing from
`EVENT_FAMILY` entirely, so `familyOf` fell back to `nav` — a JavaScript crash
report rendered as Navigation, filed under the one label that hides it and
reachable only from the filter chip with nothing to do with it.

Also owns: the live SSE connection (`EventSource` with `withCredentials: true`
so the `HttpOnly` session cookie is sent even when the API is on another port;
an HTTP error answer closes it for good after one `error`, so a `CLOSED` source
reports "error" at once and is released, and Refresh reopens a stream that is
not open), an entry generation that stops an entry awaited across a leave from
opening the stream and timers on a hidden section,
frame normalisation between the compact and verbose shapes, the pipeline DAG
painted from `pipeline`/`hello` frames, a rolling 200-sample latency reservoir
fed by `onTelemetry`, focus restoration across re-renders, paginated
grouped rows (`PAGE_SIZE = 20`), and the session bar's one layout decision:
`watchSessionBarFit()` measures, with a `ResizeObserver`, whether the pipeline
chain fits between the session pill and Refresh, and sets `data-chain-inline`
so the chain drops to its own row below 1280px only when it does not.

### `app-activity.js` (196 lines, lazy)

`showAppActivity()` - the Activity section's App activity tab: the admin page's
Overview, mounted with `createOverview` over the `/analytics/app/*` routes,
accessible to all visitors without requiring authentication. The admin page's Visitors
and Users tabs have no counterpart. It carries the admin page's reporting window
(7, 30, 90 days or a year; figures on screen for the chosen window are not
refetched) and a refresh with its "Updated" time, cleared when the latest load
painted no panel. Its city panel asks for the
nearest whole-week window (`placeWindow`: 30 days as 28, 90 as 91, a year as
364), the only windows the public twin answers, and the card's meta names it;
a custom range is sent as it is and the card explains the refusal. `admin.css` is linked from
`index.html` `disabled`, so the browser does not fetch it until this module
removes the attribute before the first paint - a visitor who never opens the tab
never downloads it.

### `activity-charts.js` (248 lines)

Pure paint helpers — `activity.js` owns all state; every export here renders
from a snapshot passed in.

| Export | Role |
| :--- | :--- |
| `TIMELINE_BUCKETS` (48), `FAMILY_ORDER`, `TIMELINE_PEAK_FLOOR` (3) | Shared constants |
| `bucketSession(samples, from, to, buckets)` | Per-family counts across the session span |
| `renderTimeline(root, buckets, options)` | The brushable session strip |
| `moveTimelineFocus(root, key)` | Keyboard navigation across buckets |
| `percentile(values, fraction)`, `latencyBand(ms)` | Pipeline chain health figures |
| `renderPaths(root, funnel, options)` | Ranked path rows |

Deliberately dependency-free: a bucketed strip and a ranked bar list are a loop
and some positioned elements, while a charting library would add 45–200 KB to a
PWA that precaches its whole shell. DOM rather than canvas, because every bar is
a filter control that needs to be a real focusable, labelled element. Colours
come from CSS custom properties, so both themes and any accent change flow
through without touching this file.

### `form.js` (473 lines)

`export function initContactForm()` — the contact section.

Validation with accessible per-field error elements, a live message counter
(warning at 90 % of the limit), a copy-email control, prompt chips that prefill
the message (emitting `contact_prompt`), and AJAX submission to
`https://formsubmit.co/ajax/<CONTACT_EMAIL>` with a 10 s timeout
(`SUBMIT_TIMEOUT_MS`). Offline submissions are blocked with a message rather
than attempted. The FormSubmit honeypot is excluded from validation but
forwarded in the payload. A timeout must not fall through to a native
resubmission — `frontend/tests/contact-form.test.js` guards that. Success fires
confetti and tracks `contact_submission`.

`aria-describedby` is treated as the token list it is: `#contact-message` also
points at its character counter, and assigning the error id over the top of it
used to detach "0 / 1200" permanently on the first error. Blur reports an
*empty* required field too, and submit runs `validateAllFields`, which renders
every inline error and focuses the first bad one, rather than handing off to
`reportValidity()` and its native bubble that no live region mirrors.

### `resume-pdf.js` (172 lines)

`export function initResumePdf()` — the in-page preview for the resume PDF,
opened from the Experience section.

The trigger stays a plain link in the markup. Without JS, on a touch device or
on iOS the click is left alone and the browser's own PDF viewer takes over;
only where an embedded viewer actually works is it intercepted and turned into
a dialog. Two constraints shape it: `index.html`'s CSP sets `object-src 'none'`,
so the viewer is an `<iframe>` under the `default-src 'self'` fallback, not an
`<embed>`; and the dialog lives outside `#resume .item` so it can size to the
viewport. iPadOS reports itself as `MacIntel` with touch points, so
`hover: hover` alone does not exclude it — `supportsEmbeddedPdf()` checks the
user agent too. On close the iframe element is dropped rather than pointed at
`about:blank`, which would leave the plugin's rendering surface alive behind
the closed dialog. The `src` comes from the trigger's `href`, because the build
content-hashes the PDF. The backdrop closes it through `bindBackdropDismiss`, so
a drag that starts inside the panel or on the iframe and ends on the scrim does
not. Covered by `frontend/tests/resume-pdf.test.js`.

A download gives the page no event to observe, so the "Downloading the resume…"
toast is the visitor's only acknowledgement. It is bound to both download links
— the Experience section's `#resume-pdf-download` and the landing view's
split pill's `↓` half `#home-resume-download` — and does not depend on the preview modal
being present (`frontend/tests/home-resume-actions.test.js`).

### `analytics`-adjacent: `syntax-highlighter.js` (71 lines)

`highlightCode(code, lang)` — regex highlighting for Python, JavaScript, SQL,
JSON, HTML and Bash/Shell, escaping first. Small enough to ship instead of a
highlighting library. Masked tokens are restored with a replacement
**function**: a string replacement is scanned for `$&`, `` $` ``, `$'` and
`$$`, so a JS literal like `'$&'` rendered as the placeholder it replaced.

---

## The command prompt

`frontend/js/terminal/` — the interactive prompt in the About section, plus the
`Ctrl+K` command palette. Seven modules.

### `registry.js` (325 lines)

**Commands are data, not behaviour bolted onto a DOM closure.** Each descriptor
carries everything three surfaces need — the terminal, the mobile chip row and
the palette — so `help`, tab completion and the palette can never drift from
what is implemented.

```
name      string   the word typed
summary   string   one line, shown by `help` and the palette
usage     string   argument form, shown on misuse
hidden    boolean  omitted from help, completion and the palette
chip      boolean  surfaced as a tappable starter chip
complete  (ctx, partial, argIndex) => string[]
run       (ctx, args) => Node | Promise<Node> | void
```

`run` never touches `document` outside the output builders — every side effect
goes through the injected `ctx`, so a nav or theme refactor cannot silently
break a command the way a hardcoded `querySelector` once did.

Commands: `help`, `whoami`, `skills`, `stats`, `ls`, `cd`, `ask`, `ai`, `wget`,
`calc`, `echo`, `cowsay`, `fortune`, `history`, `matrix`, `shortcuts`, `theme`,
`date`, `clear`, `sudo`. `shortcuts` dispatches `rj:open-shortcuts` on
`document` rather than writing to a `ctx` hook, so `navigation.js` keeps the
overlay's one open path; it is marked `navigates: true` so the palette does not
first route to About, a route change that would dismiss the overlay it opens. `export const commands` is the list; `createRegistry(list)`
builds the lookup/completion surface.

### `math.js` (74 lines)

`evaluateMathExpression(expr)` — the arithmetic behind the `calc` command.

A recursive-descent parser over `+ - * / ( )` and numeric literals,
**deliberately not `eval`**: the grammar is the entire language, so no
identifier can ever be resolved and no visitor-supplied string can reach the JS
evaluator. Rejects malformed numbers, unbalanced parens, trailing input and
non-finite results by throwing.

### `output.js` (116 lines)

DOM-node builders — `line`, `text`, `err`, `pre`, `list`, `columns`, `tags`,
`frag`, `echoLine`. Every builder writes user-controlled strings through
`textContent`, **never `innerHTML`**, so escaping is structural: a command
handler cannot inject markup even if it forgets to sanitise.

### `history.js` (118 lines)

`createHistory({storage, key})` — bounded (100 entries), sanitised (non-strings
rejected, entries truncated at 500 characters individually so one oversized
entry never discards the list), debounced persistence (400 ms), and a one-time
migration from the v1 key. `export const STORAGE_KEY = "rj_terminal_history_v2"`.

### `keymap.js` (116 lines)

`Intent` (`SUBMIT`, `HIST_PREV`, `HIST_NEXT`, `COMPLETE`, `CLEAR`, `ABORT`,
`BLUR`, `NONE`), `intentFor(event)`, `commonPrefix(candidates)`,
`completeInput(raw, registry, ctx)`. Kept away from the DOM so the binding table
is testable and the palette can reuse the same vocabulary.

**Tab is claimed in one direction only.** `Shift+Tab` returns `NONE` and
`Escape` returns `BLUR`, and `index.js` declines to `preventDefault` a
completion on an empty prompt. Claiming Tab in both directions made
`#terminal-input` a keyboard trap (WCAG 2.1.2): focus could enter the About
prompt and never leave it without a mouse.

### `palette.js` (282 lines)

`initPalette({registry, run, panel, navigate})` — the `Ctrl+K` overlay. A second
renderer over the same registry, which is the payoff for modelling commands as
data: every terminal command is reachable site-wide with no duplicated list.
`role="dialog"`, `aria-modal`, focus restoration on close. `Ctrl+K` /
`⌘+K` does not open it while a `modal.js` layer is open (`hasOpenLayer()`), so
it never lands over a dialog or the chat widget.

It searches page content on that same seam. `matches()` merges command hits
with hits from `CONTENT_INDEX` (`js/search-index.js`), capped at
`MAX_CONTENT_RESULTS = 6` so a broad word cannot push every command off the
list; commands always render first. A content result carries `section` and
sometimes `anchor`: selecting one calls the injected `navigate` — the same
`ctx.navigate` the `cd` command uses, so there is one router entry point rather
than two — then focuses the anchor with `tabindex="-1"` and scrolls to it.

The list stays one flat listbox. A group-header `<li>` between options is
invalid inside `role="listbox"`, so the kind is a badge *inside* each option
(`.cmd-palette-kind`), which a screen reader announces as part of the label.

Find-in-page is not a substitute: the router keeps one section in the DOM at a
time, so the browser never has the other seven to search.

### `search-index.js` (155 lines, generated)

`CONTENT_INDEX` — the entries the `Ctrl+K` palette searches alongside the
command registry. Each is `{section, title, text, kind}` plus an optional
`anchor`.

**Generated** by `scripts/generate_resume.py` from `content/resume.json` and the
section headings read back out of `index.html`. Do not hand-edit:
`npm run check:resume` fails CI when it drifts from the source. Section titles
and intros are read from the page rather than duplicated into the source file,
so a new section becomes searchable as soon as it is written.

### `index.js` (326 lines)

`initTerminal()` — owns all DOM wiring, the output log (capped at
`MAX_BLOCKS = 200`, because unbounded output left hundreds of nodes under a
`backdrop-filter` ancestor), rotating placeholders, the mobile chip row, the
matrix toggle (`rj_terminal_matrix`), and the `ctx` object handed to commands
(navigation via `navigateToSection`, theme via `toggleTheme`, analytics via
`trackEvent`).

---

## UI and interaction

### `navigation.js` (981 lines)

`initNavigation()`, `initHeaderControls()`, `setActiveSection(target, options)`,
`navigateToSection(target, {updateHash, onAfterRender, focusSection})`, `syncSectionWithHash(hash)`,
`closeAllDropdowns()`. (`setActiveSection` and `navigateToSection` return the
transition settlement Promise so post-render callbacks such as
`#widget-expand-ai-btn` focus handoff run after async View Transitions complete.)

`initHeaderControls()` is the header on its own - hamburger panel, header
dropdowns, Escape and the Tab trap, the compact header on scroll - and
`initNavigation()` calls it first (also binding `.section-next-bridge a[data-target]`
alongside `a.nav-cta[data-target]` for linear next-section links). It is split
out so `/admin`, which carries a copy of the header but none of
the sections, can drive it without the router.

Hash-based section routing, header state on scroll, the hamburger menu, dropdown
menus, the image modal, keyboard shortcuts, the mobile bottom nav, swipe
gestures between sections, and online/offline banners. `isModalOpen()` is
`hasOpenLayer()` from `modal.js`: "a dialog is open" is the layer stack, not a
hand-kept list of selectors that each new dialog had to be added to, so digit
and other shortcuts stand down over any layer — the chat widget included.

`renderSection()` calls `dismissLayersOnNavigate()` right before
`announceRoute()`, so every route change closes the layers that registered an
`onNavigate` (the chat widget) and moves focus into the incoming section in the
same synchronous step — including when `startViewTransition` defers the swap
callback. Back and forward reach it through `syncSectionWithHash()`, so they
are covered too.

The keyboard shortcuts overlay (`#keyboard-overlay`) is a layer with one open
path, `openOverlay`, which pushes it with `onEscape: closeOverlay`, takes its
own scroll lock and focuses the close button; `closeOverlay` removes it and
restores focus through `restoreFocus` from `modal.js`. Two things reach that
open path: `?`, which toggles the overlay, and a `rj:open-shortcuts` event on
`document`, which the terminal's `shortcuts` command dispatches. Both are
ignored while another layer is open. Escape and the Tab wrap come from the
stack, which replaced the overlay's own Escape branch and a `Tab` listener whose
`handleFocusTrap` arguments were swapped and so never trapped. The close button
and a backdrop press (`bindBackdropDismiss`) close it.

**Single-key shortcuts can be switched off** (WCAG 2.1.4: a bare digit fired by
a speech tool or screen reader must not navigate). The preference lives in
`localStorage["rj-shortcut-keys"]` as `"on"` or `"off"`, defaults on, and is
read and written inside `try/catch` so blocked storage leaves the default
standing — the switch still holds for the page. `#shortcut-keys-switch`, a
`role="switch"` button inside the overlay, flips and persists it and keeps
`aria-checked` in step. While off, the digits and `?` do nothing (a `?` pressed
while the overlay is already open still closes it), and `body.shortcut-keys-off`
hides the `.nav-shortcut` hints. Ctrl/⌘+K and Escape are not single keys and
stay on, so the palette's `shortcuts` command is the way back in.

`setMobileMenuState()` owns the panel's focus and scroll behaviour. It moves
focus to `#nav-menu-close` on open, traps Tab via `handleFocusTrap`, returns
focus to the hamburger on close when focus is still inside, and takes the
reference-counted `lockBodyScroll` from `modal.js` rather than writing
`body.style.overflow`. On a phone this panel *is* the navigation, and it was
the only scrim-backed surface on the site with none of that.

The **mobile bottom bar is switched off.** `--mobile-bottom-nav` in the design
tokens is `0`, so `bottomNavEnabled()` returns false and `initMobileBottomNav()`
builds nothing, and `--mobile-bottom-nav-height` is `0px` at `width <= 1150px`.
With the flag at `1` it builds icon-only `.mobile-bottom-nav` links (`aria-label`
and `title` on each anchor, `<i aria-hidden="true">` inside with no
`.mobile-bottom-nav-label`). CSS keeps the hint below hidden while the bar is off.
`initMobileWayfindingHint()` pairs it on compact viewports (`<= 1150px`) with a
dismissible `<aside class="mobile-wayfinding-hint" aria-label="Navigation tip">`
(`"Use the bar below or swipe to browse"` + `.mobile-wayfinding-hint-dismiss`)
for first-time visitors; `dismissMobileWayfindingHint()` dismisses it on button
click, swipe, or real section navigation and persists
`localStorage["rj-mobile-hint-seen"] = "1"` inside `try/catch` (tolerating
blocked storage in memory).

This module is not the *first* thing to route: it arrives through `main.js` and
does not run until `DOMContentLoaded`, so the inline pre-boot router in
`index.html` has already applied the fragment (see
[`FRONTEND.md`](FRONTEND.md#indexhtml)). Two things here close that handover.
`initNavigation()` adds `nav-ready` to `<html>` right after its first
`syncSectionWithHash()`; and `setActiveSection()` clears the pre-boot router's
`is-boot-target` marker — but only once `nav-ready` is up, so the marker
survives this module's own first sync (same target, same page) and dies on the
first real navigation, when the entrance animation should return.

The two routers also have to *agree*, or a refresh lands somewhere the first
paint did not. `syncSectionWithHash()` hands `getValidHashTarget` a
`resolveSection(id)` that looks the id up in `sections`, not
`document.getElementById`: the laxer question — "is there any element with this
id?" — said yes for `<main id="main-content">`, which is the skip link's own
target, so following the skip link, or reloading after having followed it,
routed to a "section" that is not one, deactivated all eight real ones and left
the page blank. The pre-boot router validates the same way, against the header
nav. The fallback is the section that is active *now* rather than a literal
`"home"`, which is the other half of the same fix: the skip link has to move
focus into `<main>` without navigating away from what the visitor was reading,
and on the first sync the active section is already the one the pre-boot router
chose — home included, since that is what the markup ships.

### `modal.js` (324 lines)

`openModal(modal, {initialFocus, onClose, requestClose})` (`requestClose`, when given, answers Escape and swipe-dismiss instead of closing outright), `closeModal(modal, {restoreFocus})`,
`restoreFocus(opener)`, `getFocusableElements(container)`,
`handleFocusTrap(event, modal)`,
`bindBackdropDismiss(backdrop, onDismiss, {shouldDismiss})`, and the layer stack:
`pushLayer(el, {trap = el, onEscape, onNavigate})`, `removeLayer(el)`,
`hasOpenLayer()`, `isTopLayer(el)`, `dismissLayersOnNavigate()`.

Focus trapping, focus return via a `WeakMap`, per-modal teardown callbacks, and
a **reference-counted** body scroll lock — nested opens must not each stash
their own scroll position, so only the outermost close restores the page.
Integrates `ModalSwipeDismiss` for touch.

**One dialog stack for every scrimmed surface.** A *layer* is an open surface
registered with `pushLayer`; the *top layer* is the last one registered that is
still open. Pushing an element already on the stack does nothing (it is not
moved to the top), and `removeLayer` takes an element out wherever it sits.
Registered today: every `openModal` dialog (so `confirm-dialog.js`, the auth
modal and the resume PDF), the chat widget (`chat.js`) and the keyboard
shortcuts overlay (`navigation.js`).

- **Inert follows the top layer.** After every push and remove, `syncInert()`
  clears `inert` from everything it marked last time, then walks the top
  layer's ancestor chain up to `<body>` and marks each sibling — so a lower
  layer goes inert under a higher one, and comes back when the higher one
  closes. Removing a lower layer first leaves the page behind the remaining
  one inert. An `[aria-live]` region is never marked, and an element that was
  already `inert` is neither marked nor released, so it stays inert after the
  stack empties. `inert` is the only attribute the stack writes; `aria-hidden`
  and `aria-modal` stay with each surface. This replaced per-modal lift/hold
  bookkeeping that recorded what each modal had inerted and lifted.
- **One `keydown` listener**, on `document` in the bubble phase, installed
  lazily by the first `pushLayer` — however many layers are open. It acts on
  the top layer only: Escape calls `preventDefault()` and that layer's
  `onEscape`, so one Escape closes one layer; Tab runs `handleFocusTrap`
  against its `trap` element, so a lower layer's controls are never reached.
  An Escape that is already `defaultPrevented` — a surface inside the layer
  handled it first — is left alone.
- **`dismissLayersOnNavigate()`** calls each layer's `onNavigate`, top first;
  `renderSection` calls it on every route change right before `announceRoute`.
  Layers without one are untouched.
- **`restoreFocus(opener)`** focuses `opener` only when it is still connected
  and not inside `[inert]`; otherwise, if a layer is still on the stack and
  focus is not already inside it, it moves focus to that top layer's first
  focusable element (or `trap` itself). Used by `closeModal` and the keyboard
  overlay's close.

`openModal` and `closeModal` are built on it with unchanged signatures:
`openModal` takes the scroll lock and pushes the modal with an `onEscape` that
closes it, then does initial focus and swipe dismiss as before; `closeModal`
removes the layer before restoring focus, unlocking and calling `onClose`.
There is no per-modal keydown listener any more.

**`bindBackdropDismiss`** is the one backdrop-click rule. It calls `onDismiss`
only when the `pointerdown` *and* the following `click` both target the
backdrop itself, so a press inside the panel released over the scrim — an
overshooting text selection, a dragged scrollbar — no longer closes the
dialog; testing `event.target` on `click` alone did, because that `click`
lands on the common ancestor. The remembered target is reset on every click,
so a stale one cannot license the next. `shouldDismiss`, when it returns
`false`, vetoes the backdrop path alone; Escape and close buttons do not run
through it. It returns a function that removes both listeners. Used by
`resume-pdf.js`, `confirm-dialog.js`, `auth-ui.js` and the keyboard overlay in
`navigation.js`.

`lockBodyScroll` / `unlockBodyScroll` are exported for the mobile nav in
`navigation.js`, which is not a `.active`-toggled dialog but needs the same
lock — it used to write `document.body.style.overflow` directly, which neither
preserves the scroll offset nor applies the `position: fixed` that is what
actually stops iOS scroll-chaining.

### `confirm-dialog.js` (112 lines)

`confirmAction({title, body, confirmLabel, cancelLabel, destructive})`, which
resolves to a boolean.

The site's one confirmation dialog, built on `modal.js` so it inherits the
focus trap, the reference-counted scroll lock, Escape and focus restore.
Cancel takes initial focus, so a stray Enter is never the destructive answer,
and dismissing by Escape or backdrop (`bindBackdropDismiss`) resolves `false`
rather than leaving the promise pending.

It exists because destructive actions used to disagree about what
confirmation meant: clearing all chat history called the browser's blocking
`confirm()` — the only unthemed dialog in the codebase — while deleting a
single conversation and revoking a device session asked nothing at all.
Callers: `chat.js` (delete one chat, clear all history) and `auth-ui.js`
(revoke one session, log out all other devices).

### `swipe-handler.js` (446 lines)

`SwipeHandler`, `PullToRefresh`, `ModalSwipeDismiss`. `SwipeHandler` records
whether `touchstart` accepted the gesture, because `touchstart` and `touchend`
filtering independently on their own targets (which differ) produced phantom
swipes.

`PullToRefresh` is the site's **only** pull-to-refresh, on every page. It began
as a stand-in for the AI panel, which blocks the browser's own gesture:
`.layout` is `height: 100dvh`, `body` is `overflow: hidden` (which propagates
to the viewport, as no rule sets `overflow` on `html`), and `.ai-content-area`
sets `overscroll-behavior: contain` — so a downward drag never chains out to
the viewport and Chrome never sees the overscroll its pull-to-refresh is built
on. That left the gesture reading one way there and another everywhere else, so
the native one is now off site-wide (`overscroll-behavior-y: contain` on the
root and `body`, scoped to `.js-enabled`) and this drives all of it. It is also
the only version that works once the site is installed to a home screen.

Two modes, picked in the constructor from the element it is handed:

| | Nested scroller | Document scroller |
| :--- | :--- | :--- |
| Mounted on | `#ai .ai-content-area` | `document.scrollingElement` |
| Listens on | the element | `document` — a page pull can start on anything |
| Indicator | `.ptr-indicator`, absolute, on the positioned parent | `.ptr-indicator--viewport`, fixed under the header, on `body` |
| Marks itself | `[data-ptr-scroller]` | — |

The document instance stands down wherever the page is not what scrolls: a
touch starting inside a `[data-ptr-scroller]`, or a `body` whose computed
`overflow-y` is `hidden` (the AI shell, an open nav). Both would otherwise arm
off one touch and raise a second indicator, in a different place, on a page
that already has one.

`touchmove` is the only non-passive listener in the module, and it is bound
only for the length of a live pull — left bound on `document` it would make
every touch scroll on the site wait for JS. It cancels only while a pull that
started at `scrollTop === 0` is still heading down.

### `apps-filter.js` (138 lines)

`initAppsFilter()` — a category filter over the Apps shelf. The seven tiles
already displayed a category eyebrow (Football, Games, Dev Tools, Security);
this makes it a control. Reads `data-app-category` on the tile rather than the
eyebrow's text, so the visible label and the filter key are independent.

Counts on each chip are rendered in the markup so they are correct before this
module loads, then recomputed here — a category that ends up empty hides its
chip rather than offering a choice that shows nothing. Pressing the active chip
again clears the filter, because the row has no separate "clear" and a dead
control is worse than a redundant one. Each change is announced through
`#app-filter-status`, since the only other feedback is tiles disappearing.

Hiding sets **both** `hidden` and `.is-filtered-out`: `.app-tile` is
`display: flex` from the grid rules, and a display declaration beats the
`hidden` attribute's UA style, so the attribute alone would leave a hidden tile
laid out and tabbable.

The chip row is `js-only` — with scripting off the grid shows everything, which
is the right state for a launcher.

### `experience-groups.js` (104 lines)

`initExperienceGroups()` — the Experience section's seven bullet groups are
`<details>` elements emitted by `scripts/generate_resume.py`, with the first
shipped `open`. The collapsing needs no JavaScript; this module adds only what
`<details>` cannot do alone:

- **Expand all / Collapse all**, injected here rather than shipped in the markup
  because it does nothing without JS. It is icon-only (a chevron that turns over
  once every group is open) so it fits on the resume pair's line; its
  `aria-label` and `title` state what the next press will
  do, while `aria-expanded` reports the state of the set it controls — two
  different facts, and conflating them is why this kind of control usually
  announces backwards. A `toggle` listener on every group keeps the label honest
  when one is opened individually. It is appended to `#resume .section-actions`
  so it shares a line with the View/Download resume pair, pushed to the trailing
  edge by `margin-inline-start: auto`; the old placement above the list survives
  only as the fallback for a document with no controls row.
- **Revealing a navigated-to group.** The Ctrl+K palette resolves a content hit
  to `#exp-...` and focuses it; with the group closed that landed on a collapsed
  row and appeared to do nothing. Both a `hashchange` and a capturing `focusin`
  inside `#resume` open the ancestor `<details>` chain, so a pasted URL, a
  back/forward step and the palette all behave identically.

This is also why the anchor id sits on the `<details>` rather than the `<h4>`.

### `skills-carousel.js` (311 lines)

`initSkillsCarousel()` — a carousel below 640 px and a static grid above.
Autoplay at 4.5 s, 40 px swipe threshold, dot navigation, paused under
`prefers-reduced-motion`. Initialises after two `requestAnimationFrame` ticks so
measurements happen on a painted layout.

Autoplay also has a **latched pause control** (WCAG 2.2.2). Hover, focus and an
in-progress touch pause it transiently, but this runs only on the phone layout,
where there is no hover to give — so a reader had no way to stop the slide
moving under them. `.skills-carousel-pause` sits in a controls row *outside*
the `role="tablist"` (a pause button is not a tab) and is revealed only where
autoplay can actually run.

The dots are a proper tablist for the keyboard: a roving tabindex makes the
selected dot the one Tab stop (`tabIndex` 0, the rest -1, kept in sync by
`render()` and set at creation because `render()` only runs on the phone
layout), and a `keydown` listener on the dots container handles ArrowLeft /
ArrowRight (wrapping) and Home / End, each selecting like a click (restarting
autoplay) and focusing the new dot. Covered by `skills-carousel.test.js`.

### `ripple.js` (35 lines)

`initRipple()` — **one** delegated `pointerdown` listener on `document` for
`.btn`, `.contact-copy-btn`, `.contact-prompt`. Binding per element was both
memory overhead and blind to dynamically created nodes.

### `scroll-to-top.js` (36 lines)

`initScrollToTop()` — injects the button, shows at 500 px and hides at 300 px
(hysteresis avoids flicker), and honours `prefers-reduced-motion` for the scroll
itself.

### `home-portrait.js` (62 lines)

`initHomePortrait()` — the landing portrait's flip card. The rotation is
entirely CSS; this module owns the two things CSS cannot do.

It **enables the button**, which `index.html` ships `disabled` so a page
without JS never offers a control that cannot work — that one line is the whole
of the upgrade. And it **announces the change**: both faces are `alt=""`, so
`#home-portrait-status` is the only place a screen reader is told anything
happened, the same pattern as the theme shuffle's status line.

State lives in `aria-pressed`, which is also the selector the stylesheet
rotates on — one source of truth, and no class that can drift from what is
announced. It means "turned from rest", and the stylesheet rests the card on
the *studio* (`--back`) face at every width, so pressed announces the outdoor
photo and unpressed the studio one.

The outdoor (`--front`) face is `fetchpriority="low"` so it queues behind the
LCP; the first `pointerenter` or `focus` raises it to `high`, which is the
earliest honest signal that a click is coming.

See [The flip card](FRONTEND.md#the-flip-card) for the markup and CSS contract.

### `tilt.js` (101 lines)

`initTilt()` — pointer-tracked 3D tilt on `.tilt-card`, `requestAnimationFrame`
batched, and a complete no-op without hover support or with reduced motion.

### `theme.js` (165 lines)

`initTheme()`, `applyTheme(isDark)`, `toggleTheme()`, `cycleTheme()`. `toggleTheme` is exported
so callers (the command prompt) need not synthesise a click on `#theme-toggle`.

`readThemeMode()` (and `readStoredTheme()` for `isDark`) resolve in this order:
the saved `theme` key, then the site default's mode from `readSiteDefault()`
(`theme-palette.js`), then the OS `prefers-color-scheme`. A visitor's own
choice always wins; the default applies only while no `theme` key exists.
`reapplyStoredTheme()` re-runs that resolution and repaints, for
`site-theme.js` to call when the cached default changes.

Both `localStorage` reads guard against storage access errors, defaulting to
`"light"` (or `false` for `isDark`) when nothing is stored or storage throws.
Reading storage *throws* where it is blocked, and `initTheme` is the first call in
`main.js` — an uncaught throw here used to unwind the whole `DOMContentLoaded` handler.
Calls `syncThemeColorMeta()` from `theme-palette.js` after
`reapplyCustomTheme`, which covers the plain light/dark flip on the shipped
colours — the palette paths sync the tag themselves.

The header button advances through `nextThemeMode()`, which toggles strictly
between `"light"` and `"dark"`, keeping light as the default theme.
The glyph names the mode in effect (`fas fa-sun` for light, `fas fa-moon` for dark),
and the button's accessible name and tooltip indicate the current mode and next state.

### `theme-palette.js` (643 lines)

The palette engine, loaded eagerly: everything here runs on first paint
(`theme.js` re-applies the palette, `site-theme.js` derives the admin default,
the landing view's shuffle rolls one). It was split out of `theme-customizer.js`
so the ~58 KB panel UI could leave the critical path — esbuild splits by module,
so a lazy panel needed its own file. Imported by `theme.js`, `site-theme.js`,
`admin-theme.js`, `admin-theme-library.js`, `main.js` (for
`initHomeThemeShuffle`) and `theme-customizer.js`.

Exports `DEFAULT_COLORS`, `randomPalette(hex)`, `getDerivedPalette`,
`generateVariants`, `getContrast`, `SITE_THEME_KEY`, `isHexColor`,
`readSiteDefault()`, `readSavedPalette()`, `readActivePalette()`,
`resolveBackgroundHex(isDark)`, `applyPaletteVariables(palette, isDark)`,
`syncThemeColorMeta(isDark)`, `reapplyCustomTheme(isDark)`,
`applyRandomTheme()`, `clearCustomPalette()`, the theme library
(`readThemeLibrary`, `saveTheme`, `deleteTheme`, `THEME_LIBRARY_LIMIT`,
`THEME_NAME_MAX`), `initHomeThemeShuffle()`, `watchContrastPreference()` (the
idempotent `prefers-contrast` listener that re-applies a saved palette;
`main.js` boots it eagerly because the panel is lazy), and the shared-state accessors the
panel uses: `getUnsavedRawPalette` / `setUnsavedRawPalette` and
`setActiveContrastUpdater` (so a light/dark flip can refresh an open panel's
contrast readout without importing the panel).

Derives a full palette from one hex accent (`hexToHsl`, `generateVariants`),
checks contrast (`getLuminance`, `getContrast`), writes CSS custom properties
onto `document.body`, and reads `localStorage.rj_theme_palette`.
`clearCustomPalette()` restores the defaults.
When `prefersHighContrast()` matches `(prefers-contrast: more),
(prefers-contrast: high)`, `applyPaletteVariables()` skips setting inline
`--accent-text` and calls `removeProperty("--accent-text")` so stylesheet
high-contrast ink rules prevail while keeping `--accent-fill` (`A11Y-6`), and
validates property names and values through `ALLOWED_PALETTE_KEYS` and
`isSafePaletteValue()`.

The site default theme (ADR-033) hangs off this module's exports:
`getDerivedPalette(primary, secondary, accent)` and `DEFAULT_COLORS`, with
`SITE_THEME_KEY` (`"rj_theme_default"`), `isHexColor(value)` (the one `^#[0-9a-fA-F]{6}$` check shared with the server) and `readSiteDefault()`,
which reads the cache, re-derives the palette from the validated hex and returns
`{mode, raw, palette}` or null. Every palette read goes through
`readActivePalette()`: the visitor's `rj_theme_palette`, else the site default,
else nothing. `reapplyCustomTheme` clears the custom colours when neither
exists, so removing the default takes effect without a reload.

`initHomeThemeShuffle()` wires the wand in the landing view's `.home-socials`
row. It calls `applyRandomTheme()`, which rolls, derives and paints **without
persisting** — a visitor who presses it out of curiosity gets the real palette
back by reloading rather than hunting for Reset in a header dropdown. It is a
separate initialiser from `initThemeCustomizer()` because that one bails early
when its dropdown is absent, and that must not take the home button with it.

`syncThemeColorMeta()` copies the live **computed** `--accent-fill` into the
`theme-color` meta tag — the mobile browser toolbar, and the top bar of the
installed PWA. It is called from inside `applyPaletteVariables()` and
`clearCustomPalette()` rather than from their call sites, because the tag is a
plain attribute nothing re-derives and *every* paint path has to move it: a
roll, a panel preview, the rollback on cancel, Apply, Reset and a theme flip.
Writing it only from `applyTheme()` and Apply was the bug — a randomised theme
left the bar on the previous colour until the visitor pressed Apply. It reads
off `<body>`, not the root element, because the dark `--accent-fill` is
declared on `body.dark-theme`. The manifest `theme_color` is not a fallback for
any of this: it is static, read at install time, and only reaches the launch
splash and the task switcher.

The unsaved roll lives in one module-level `unsavedRawPalette` here, read and
written through `getUnsavedRawPalette()` / `setUnsavedRawPalette()`, and three
things have to agree about it. The home button sets it. The panel's `loadDefaults()`
reads it *before* localStorage, so opening the panel after a roll shows the roll —
otherwise Apply would save colours the visitor never saw. And
`reapplyCustomTheme` prefers it, so flipping light/dark re-derives the roll
instead of destroying it.

`readThemeLibrary()`, `saveTheme(name, raw)`, `deleteTheme(id)` and the
`THEME_LIBRARY_LIMIT` / `THEME_NAME_MAX` bounds are the saved-theme library,
kept in `localStorage.rj_theme_library` with no account behind it: the site's
auth exists for the owner's dashboard, so gating this behind a login would hide
it from everyone who actually uses the page. `readThemeLibrary` never throws —
it is called on every panel open, and a hand-edited value has to read as an
empty list rather than take the customiser down. Saving under an existing name
overwrites it rather than adding a second chip, keeping the original id, and
`saveTheme` returns that id because the panel has to keep pointing at what it
just wrote. Covered by `theme-library.test.js`.

`randomPalette(currentPrimaryHex)` backs both shuffles and is
exported because it is the one piece here worth testing on its own
(`theme-randomizer.test.js`). It is deliberately not uniform random: three
independent hues read as noise, and a colour outside a narrow
saturation/lightness band produces derived variants that fail against one theme
or the other. So it rolls ONE base hue — guaranteed 40-320 degrees from the
palette already on screen, because a shuffle that lands where it started looks
like a broken button — picks one of four fixed harmonies (analogous, triad,
split-complementary, accented analogous) for the other two, and constrains
saturation to 58-88% and lightness to 42-58%. `hslToHex` is its inverse of
`hexToHsl`. Like a preset click, a roll made inside the panel is a **preview**:
the panel's MutationObserver restores what the panel opened showing unless Apply
is pressed.

### `theme-customizer.js` (974 lines)

The header palette panel's UI only: `initThemeCustomizer({ openNow = false } = {})`.
The palette engine it sits on is `theme-palette.js`, which every caller of a
palette function (tests included) imports directly; this module exports
`initThemeCustomizer` only (its re-export of the engine's 15 names had no
shipped importer and was removed, 20261122-D2). `admin.js` still imports `initThemeCustomizer`
statically; `main.js` loads it lazily on the first click of `#palette-toggle`
and calls it with `{ openNow: true }`. `navigation.js` has already opened the
dropdown by then, before the panel's MutationObserver was watching, so
`openNow` takes the open-time snapshot itself (`paletteOnOpen`, so Cancel still
rolls back to what the panel opened showing) and populates the panel. A click
that opened and closed it again before the import landed leaves nothing to
fill. Covered by `theme-customizer-lazy.test.js`.

Apply persists to `localStorage.rj_theme_palette`; Apply/Reset storage
mutations are `try/catch`-guarded. Inside the panel, `#theme-preview-badge`
(`syncPreviewBadge()` against `baselineRawPalette`) flags unapplied previews,
`#theme-customizer-undo` steps back through an `undoStack`
(`recordUndoSnapshot(beforeTriple)`, capped at `UNDO_STACK_LIMIT = 50`,
`syncUndoButton()`, cleared on Apply/Reset/open), and `#color-contrast-status`
(`updateContrastStatus()`, registered through `setActiveContrastUpdater` so
light/dark toggles resync it) evaluates live WCAG contrast
(`data-contrast="pass"|"warn"` at the `4.5:1` threshold against resolved `--bg`).

Reset removes the visitor's own palette and paints the site default when there
is one, with the toast "Colors reset to the site default." (else "Colors reset.").
Every theme chip, built-in or saved, carries a swatch: `paintChip()` writes the
triple it applies as `--chip-a/b/c`, which the `.preset-btn::before` bar in
`styles.css` reads. Those are CSSOM writes, which `style-src 'self'` allows
where a `style` attribute would not be.

Apply and Reset clear the unsaved roll (`theme-palette.js`) outright. Closing
the panel without applying rolls it back to `paletteOnOpen` — a copy taken when the panel opened — rather than to
the saved palette, and the difference is the whole point: everything done
*inside* the panel is a preview, so cancel discards it, but a roll made on the
landing view before the panel was ever opened is not the panel's to throw away.
Opening the panel to look at a randomised theme and closing it untouched
therefore leaves the screen exactly as it was. Covered by
`theme-panel-cancel.test.js`, which drives the real panel because the rollback
hangs off a MutationObserver watching `is-open` and cannot be reached any other
way.

The panel tracks the saved theme those colours came from (`activeThemeId`, set
by a chip click and derived from the controls on every open so it survives a
reload). An edit KEEPS it — that is the point: the chip stays `aria-pressed`,
gains an `is-edited` dot while the controls hold something the theme does not,
and the Save field opens prefilled with the name so Enter updates it in place.
A preset, a roll or a delete drops it, so none of them can overwrite a theme by
accident, and Apply deliberately writes only `rj_theme_palette` — see the
saved-themes section of [FRONTEND.md](FRONTEND.md) for why that boundary is
where it is. Covered by `theme-library-update.test.js`, which drives the real
panel.

### `site-theme.js` (125 lines)

The site default theme's client (ADR-033). `loadSiteTheme()` waits for
`DOMContentLoaded` if the document is still loading, then runs `syncSiteTheme()`:
one `GET {API_BASE}/theme` with `cache: "no-cache"`, so a browser copy from before
an admin Save cannot overwrite the fresh cache (`API_BASE` from `analytics.js`;
skipped when `isApiConfigured()` is false), never before first paint and never
rejecting. It also adds one `storage` listener, so an open tab repaints through
`reapplyStoredTheme()` when another tab changes or removes `rj_theme_default`. Called
by `main.js` (through `boot`) and `admin.js`.
`parseSiteTheme(body)` validates every field - each colour by `isHexColor`, `mode`
in `light`, `dark` or null - and returns the record, `null` for `{"theme": null}`,
or `undefined` for a malformed body, which is never stored.
`applySiteTheme(body)` derives both palettes with `getDerivedPalette` and writes
`{mode, raw, palette, updated_at}` to `localStorage.rj_theme_default`, or removes
the key on `{"theme": null}`; when the cache changed it calls
`reapplyStoredTheme()` (`theme.js`), which repaints live through the same readers as
first load, so a visitor's own choices still win. A network, status or parse
failure leaves the cache as it was, silently. Covered by
`frontend/tests/site-theme.test.js`.

---

## Visual effects

### `animations.js` (191 lines)

`initAnimations()` — scroll reveals via `IntersectionObserver` (all revealed
immediately under reduced motion or without the API), animated stat counters,
the terminal intro sequence, spring-driven hover states, and page transitions.

The terminal intro's start delay and per-line step come from `--motion-base`
through `config.js`'s `motionMs()`, not from a constant here — they were a
literal 180 twice, which is a CSS token restated in JS and free to drift from
it (ADR-025). The two constants that remain (`REVEAL_STAGGER_MS` and
`STAT_COUNT_DURATION_MS`) have no counterpart in the stylesheet, so they stay
constants.

### `hero-title.js` (201 lines)

`initHeroTitle()` — tokenises the hero title into words and characters
(preserving wrapping), plays a staggered 3D roll-up entrance, and adds a
magnetic pointer tilt with a specular highlight. Fully reduced-motion aware.

The characters it builds start at `opacity: 0`, so this module is what makes
the page's only `<h1>` visible. Two things bound that. The wait on
`document.fonts.ready` is raced against `FONT_WAIT_CEILING_MS` (300 ms), so a
slow or hanging font request delays the entrance rather than withholding the
name; and `.hero-char` carries a `hero-char-failsafe` animation in
`styles.css` that reveals the characters at 1.5 s from CSS alone, so a throw
anywhere in this module cannot leave the hero blank. Keep the JS ceiling well
under the CSS deadline.

### `physics.js` (75 lines)

`Spring` (stiffness / damping / mass / rest thresholds) and
`animateSpring({from, to, onUpdate, onComplete, config})` — a small spring
integrator that gives `animations.js` framework-quality motion without a
framework.

### `confetti.js` (153 lines)

`triggerConfetti(options)` and `confettiPresets`. Canvas-based, self-removing,
colours read from CSS custom properties so it matches the active accent. Returns
without drawing when `prefersReducedMotion` (`config.js`) matches.

---

## Shared app chrome (`js/app-shared/`)

Two modules every standalone app runs, and the one entry point that carries
them into the two football predictors. They live outside the per-app folders
because they are genuinely shared - `docs/review/apps-uiux.md` H2 and H3 found
seven apps that were dead ends and one app (`/diff`) whose keyboard shortcuts
nothing documented, and the fix for both is one implementation rather than
seven.

They are drawn with `frontend/app-shared.css`, which names only the
seven-token chrome contract (`--chrome-bg`, `--chrome-border`, `--chrome-text`,
`--chrome-muted`, `--chrome-accent`, `--chrome-action-bg`,
`--chrome-action-hover`) that all seven apps already publish. That is what lets
one stylesheet sit on seven different palettes, the arcade's included, without
naming a single app-specific token. `app-chrome.css` could not carry them:
only three of the seven apps link it.

The build treats the six standalone-app entries as one esbuild `splitting`
group, so `app-switcher.js` and `app-shortcuts.js` are emitted once and shared
rather than inlined into each app's bundle.

### `app-switcher.js` (145 lines)

`bindSkipLink(doc)`, which `initAppSwitcher` calls first, makes each app's
"Skip to main content" link move focus to `<main id="main-content">` without
following the fragment: every app routes on `location.hash`, so following it
would switch the tab or close the arcade game (weekly audit 20261122-U4).
Turns each app's Back control into a popover listing all seven apps plus
Portfolio home and the shelf, with the current one marked `aria-current="page"`
rather than removed - a list whose contents change per page has to be re-read
on every page. Back keeps its place and its press, so nothing that was one
press away becomes two. It is a disclosure, not an ARIA menu: the panel is a
`<nav>` of plain links, the trigger carries `aria-expanded`/`aria-controls`
and no `aria-haspopup`, opening focuses the first link, and Tab walks the
links while it is open. `Esc` closes and returns focus to the trigger;
clicking outside dismisses. The `APPS` array is the single list of what the
shelf holds, and `app-shared.test.js` asserts it against `index.html` so the
two cannot drift.

### `app-shortcuts.js` (237 lines)

Binds `?` (the sheet), `/` (focus the primary input) and `1`-`9` (switch tab),
deduplicated per `document` via `WeakMap`, and builds the sheet **from the
same table that does the binding** - a hand-written sheet is a second source of
truth that starts lying the first time a shortcut is renamed. Per-app extras
register through the same table, which is how `/diff`'s `j`/`k` appear in its
sheet and nowhere else. An entry with no `run` is documentation only, for a key
the app itself owns. `suppress` hands the keyboard back entirely: `/arcade`
passes one for the time a game is on screen, because `Escape` belongs to the
shell then. The "not while you are typing" guard (text fields,
`contenteditable`, any modifier) lives here once rather than in each app. While
the sheet is open, Tab and Shift+Tab stay inside it, which is what its
`aria-modal="true"` promises (closing restores focus to whatever held it when
`?` was pressed); the trap is local rather than `modal.js`'s,
because that module belongs to the SPA's build group.

### `predictor-chrome.js` (29 lines)

`/ucl` and `/worldcup` keep everything else inline, so they have no module
entry of their own to hang the two above on. This is it, and the only external
script either page loads. Which app it is comes from the URL rather than a
per-page parameter, so both pages load byte-identical script.

### `theme-prepaint.js` (39 lines)

A **classic script**, not a module, loaded blocking in the `<head>` of `/cron`,
`/crypto`, `/json` and `/diff` ahead of their stylesheets. It sets
`data-theme` on `<html>` from the shared `theme` key - `"light"` or `"dark"`,
anything else queries `(prefers-color-scheme: dark)` so no-preference resolves
to `"light"` matching the SPA (`APP-7`) - with the storage read guarded.
The Dev Tools pages use the root attribute; when `/admin` or
`/privacy` loads it after the body opens, it also applies `body.dark-theme`, the
root `color-scheme` and the `js-enabled` class index.html's inline pre-boot
script sets, so the copied header's `.js-only` controls paint with the page.
The Dev Tools pages hard-code `data-theme="dark"` as the no-JS default and used
to apply a saved light theme at `DOMContentLoaded`, a visible dark flash. It is
a file rather than an inline script because their CSP is `script-src 'self'`;
`scripts/build.mjs` builds it as its own IIFE entry, the same way as
`theme-bootstrap.js`. Each app's module still runs its own theme code afterwards,
which syncs the toggle's icon and label and the `theme-color` meta; all four
Dev Tools entry modules (`cron-main.js`, `crypto-main.js`, `diff-main.js`, and
`json-main.js`) query `(prefers-color-scheme: dark)` so System mode matches
`theme-prepaint.js` (`"dark"` vs `"light"`).

---

## Arcade (`/arcade`)

Its own page, its own entry point, its own esbuild pass. Nothing here is
imported by the SPA and nothing here imports from it, which is deliberate:
`scripts/build.mjs` derives the service worker's precache list from the SPA's
dependency graph, so a shared module would drag game code into the app shell.

The six games are interchangeable. Each exports a `meta` describing itself and
a `create({ mount, api })` that returns `{ destroy() }`; the shell supplies the
mount point and an `api` of `{ audio, setScore, gameOver }`, and owns
everything the games have in common — the launcher, the HUD, best scores,
restart, pause and exit. Restarting is `destroy()` then `create()`, never a
per-game reset path, because a reset that misses one field produces a second
run that behaves like a continuation of the first.

Pause is deliberately not part of that contract. `engine.js` keeps the set of
running loops and `input.js` holds one blocked flag, so the shell pauses the
page rather than the game — a game added tomorrow is pausable without knowing
pause exists, which is the property that matters for the pause nobody presses:
leaving the tab.

The rules of each game are pure exported functions, tested directly in
`arcade.test.js` without a canvas. Everything else in a game module is drawing.

### `shell.js` (494 lines)

The page's entry point. Builds the launcher from each game module's own `meta`,
so adding a game is an import and one array entry. Owns the game lifecycle, the
sound toggle, pause, and the game-over panel. Banks the running score on exit
and restart as well as on game over — recording only on game over threw away
every run a player walked away from.

Which game is on screen is the URL fragment rather than a variable: `route()`
is the only thing that mounts or tears down a game, and a typed
`/arcade#tetris`, the browser's back button and a click on a card all reach it.
That is what makes the back button leave a game instead of the site, and a game
a link somebody can send.

`Escape` steps back out of wherever the player is rather than doing one fixed
thing — a live game pauses, a paused game resumes, and only a finished one
leaves — so it is never the key that throws a run away. The same pause runs on
`visibilitychange`, because a backgrounded tab throttles its animation frames
and a run left for a minute used to be a run spent. It does not resume by
itself: arriving back mid-fall is the same lost run by another route.

It also owns the switch between the page's two layouts: starting a game puts
`is-playing` on `<body>` (the stylesheet collapses the page to one viewport with
the board taking everything that is not the play bar), stamps the game's id on
the stage so the chrome takes that game's accent colour, and moves the one sound
button into the play bar — the masthead it normally lives in is not on screen
during a run, and two buttons kept in step is the version of this that goes
wrong.

### `engine.js` (121 lines)

The fixed-timestep loop and a display-density-aware canvas fit.

- `createLoop` calls `update` a whole number of times per frame at a constant
  step. Variable-timestep physics would make Flapper's jump height and Tetris's
  gravity depend on the visitor's refresh rate, and let collision tunnel
  through a column on a long frame. The accumulator is clamped, so returning to
  a backgrounded tab slows the simulation rather than fast-forwarding it
  through its own game over.
- `fitCanvas` sets the backing store to the CSS box times DPR (capped at 2) and
  scales the context, so one context unit stays one CSS pixel. Returns the
  CSS-pixel box; game logic reasons in that.
- `suspendLoops` stops every running loop and hands back the function that
  starts those same ones again. A module-level set is defensible because the
  page runs one game at a time, and it is what keeps pause out of the games: a
  pause each game has to remember to implement is a pause that will eventually
  be missing from one of them.

### `input.js` (135 lines)

`bindKeys`, `bindSwipe` and `bindPointerTrack`, each returning its own teardown. That is the point:
the shell destroys and recreates a game on every restart, and a listener left
on `window` keeps driving a dead game. Handled keys have their default
suppressed so arrows and space do not scroll the board off a phone screen.

`bindPointerTrack` is the one that is not a gesture: `bindSwipe` resolves a
whole drag into a direction once it is over, which is right for a board that
moves in steps and wrong for Breaker's paddle, which has to follow the pointer
while it is still moving and, on a mouse, before any button is pressed.

`setInputBlocked` closes all three paths for a pause. Checking a paused flag inside
each game instead is the check one game forgets, and the symptom is a piece
that hard drops behind a pause panel.

### `storage.js` (107 lines)

Best scores and the sound preference, every access wrapped. `localStorage` does
not merely read empty in a private window — the accessor itself throws — and an
arcade that refused to boot over a high score would be a poor trade.

### `audio.js` (128 lines)

A Web Audio synth; the page ships no audio files. The context is created lazily
on the first sound, because one built at import time is born outside a user
gesture and stays suspended — present, accepting `start()`, silent. Perfect
Stack drops walk up a pentatonic scale, which is what turns a streak into an
audible chord progression.

### `game-2048.js` (323 lines)

`collapse` and `move` are the rules: a merged tile cannot merge again within
the same move, and a move that changes nothing must not spawn. `move` also
returns each tile's journey, which is what lets the renderer animate a slide
rather than teleport tiles.

### `game-tetris.js` (577 lines)

Ten by twenty, seven-bag randomiser, SRS rotation with wall kicks. The kick
tables are stored in the standard's own coordinates, where `+y` is up, and
`kickedRotation` flips the sign once at the point of use — easier to check
against a reference than a pre-negated table. Without kicks a piece simply
refuses to turn against a wall, which reads as an unresponsive game rather than
a rule. Seven-bag rather than uniform random because uniform produces droughts
long enough that players reasonably believe the game is cheating.

### `game-flapper.js` (259 lines)

A flappy-style game with its own name and its own canvas-drawn art. Simulated
in a fixed 400x600 space and scaled to the canvas, so it is not harder on a
tall phone than a short laptop window. The ceiling clamps rather than kills —
every column reaches down from it, so hugging the roof is still paid for at the
next gap.

### `game-snake.js` (364 lines)

The hazard is the trail the player left, which is the one shape the other four
do not have. `step` is where the game lives: the tail vacates its cell on the
same tick the head enters it, so chasing your own tail is legal — resolving the
collision before the tail moves ends runs on a move that was never fatal.
`spawnFood` picks from the list of free cells rather than guessing at cells
until one is free, because rejection sampling is fine at the start and
pathological at the end, where the last free cell of 289 takes hundreds of
guesses. Turns are queued two deep and a reversal is refused, so rounding a
corner with two fast presses cannot resolve as right-then-left.

Alone among the games it paints nothing past its own world. The other three
bleed their sky to the canvas corners so a tall phone does not letterbox them;
here the edge of the board *is* the hazard, and a field carried on past the
last row would be painting open ground over a wall that kills.

### `game-stack.js` (298 lines)

Flat 2D side view: blocks slide, a drop trims the overhang, and the trimmed
width is what the next block inherits. `place()` holds that geometry. A drop
within a few units of flush snaps perfect, because without the tolerance
"perfect" is unreachable on a touchscreen and the width reward that keeps long
runs alive would be dead code.

### `game-breaker.js` (491 lines)

The only one of the six the player *aims*: `paddleBounce` takes the outgoing
angle from where on the paddle the ball struck, not from the angle it arrived
at. Reflecting the ball's own `vy` — the obvious implementation — leaves the
paddle a wall and the game with no decision in it. The deflection is capped
short of horizontal, because the tip of an uncapped paddle returns the ball
flat, and a flat ball inside a gap in the wall bounces side to side without
ever coming back down: a run that can be neither won nor lost.

`contactAxis` picks the axis a hit reflects on by which axis the ball is less
deep on, which is the one it came in through. Deciding from position instead
reads a ball that clipped a brick's underside from the left exactly backwards,
and reflecting both axes sends it back the way it came off a corner. An exact
corner resolves vertically: the bricks are three times wider than they are
tall, so the horizontal reading is the one that fires the ball off along the
row it just hit.

`sliceCount` is why the ball cannot leave through the wall. Collision here is a
test at a position rather than a swept volume, so a ball that travels further
than its own radius between two tests can cross a brick without ever being
inside it — and at the speed cap a whole 1/60 frame already does. The frame is
resolved in as many slices as that takes.

---

## Logic Inspector (`/cron` and `/regex`)

A standalone visual developer utility for back-end engineers and technical visitors. Like the Arcade, it lives on its own page (`frontend/cron.html`) with its own entry point (`js/cron/cron-main.js`), zero third-party assets (ADR-016), and pure vanilla ES modules (ADR-001).

### `cron-main.js` (331 lines)

The application controller. Binds the tab switcher between Cron and Regex views, synchronizes state to the URL hash and query string (`#cron?expr=...` and `#regex?pattern=...&flags=...`), handles clipboard sharing with visual toast feedback, and persists user inputs in `localStorage`.

### `cron-parser.js` (635 lines)

Pure mathematical parser and validator for standard 5-part POSIX cron schedules (`minute hour day-of-month month day-of-week`). Evaluates step expressions, lists, ranges, and month/weekday names. Provides natural language translation (`translateCron`) and calculates the next sequential trigger timestamps (`getNextRuns`) with leap year and calendar edge awareness.

### `cron-ui.js` (478 lines)

DOM controller for the Cron Visualizer view. Renders quick-select preset chips, an interactive 5-part picker with synchronized dropdowns, real-time error banner, human translation card, and next-10 scheduled triggers timeline with relative countdown badges.

### `regex-parser.js` (451 lines)

Browser RegExp tokenizer and safe execution engine. Breaks regular expressions into semantic tokens (character classes, quantifiers, capturing groups, anchors, alternations, escapes, literals) for syntax highlighting. Evaluates matches with boundary indices and extracts numbered and named capture groups with zero-length match guards to prevent infinite loops and ReDoS.

### `regex-ui.js` (418 lines)

DOM controller for the Regex Visualizer view. Binds pattern input and flag toggles (`gimsuy`), renders a color-coded syntax token breakdown bar, manages mirrored backdrop match highlighting in the sample textarea, and displays match summary cards and capture group tables.

---

## Crypto & Encoders (`/crypto` and `/encode`)

A standalone client-side cryptographic and data transformation workbench for software engineers and technical visitors. Like the Logic Inspector and Arcade, it lives on its own page (`frontend/crypto.html`) with its own entry point (`js/crypto/crypto-main.js`), zero third-party assets (ADR-016), and pure vanilla ES modules (ADR-001).

### `crypto-main.js` (220 lines)

The application controller. Manages tab switching across `#encoders`, `#hasher`, `#generators`, and `#time`, synchronizes state with the URL hash, handles dark/light theme toggling, provides shareable link copying, and initializes workbench UI handlers.

### `crypto-ui.js` (734 lines)

DOM controller for the Crypto & Encoders workbench. Manages live text encoding/decoding, file drag-and-drop for Base64 Data URIs (enforcing the 5 MB limit), real-time cryptographic hash updates, generator controls with customizable character sets, live ticking clock, and the "Clear All" privacy wipe action. Results are announced through one polite `#crypto-status` region, on transitions only: an output entering or changing its error, a converted file, an explicit Generate - never each keystroke's live output.

### `encoders.js` (216 lines)

Bidirectional transformation utilities for UTF-8 Base64, URL encoding, byte-level Hexadecimal, HTML entity escaping/restoration, and 8-bit Binary representation. Includes FileReader integration for local file conversion to Base64 Data URIs.

### `hasher.js` (150 lines)

Cryptographic hash computation module leveraging native `window.crypto.subtle.digest`. Supports real-time asynchronous computation of SHA-256, SHA-512, and SHA-1 with character and UTF-8 byte metric calculations.

### `jwt.js` (122 lines)

JSON Web Token decoder. Splits on `.`, Base64URL-decodes the header and
payload, annotates the registered claims and renders `exp`, `iat` and `nbf` -
NumericDate values, so seconds rather than milliseconds - through
`time-workbench.js`'s relative formatter. Decode only, and deliberately so: the
panel states that it does not verify the signature, because verification needs
the signing key and a page that checks a key pasted in beside the token has
told you nothing. Never throws - a malformed token returns
`{ valid: false, error }`, because pasting something truncated is the normal
way to arrive here.

### `share-state.js` (85 lines)

The Share button's URL. Encodes the workbench's *shape* - which tab, which
encoder format, which generator and how much of it - into `searchParams`, the
way `/cron` does, and restores it on load. What deliberately does not travel is
anything typed: plaintext waiting to be hashed, an HMAC key, a token, a
generated secret. The allowlist is closed-set controls only (`<select>` and a
range), and a value the page does not actually offer is dropped rather than
assigned, since a `<select>` accepts an unknown value by going blank.

### `generators.js` (253 lines)

Cryptographically secure random generators using `window.crypto.getRandomValues()` and `crypto.randomUUID()`. Generates RFC 4122 UUID v4, RFC 9562 time-ordered UUID v7 with millisecond precision, secure hex and Base64URL tokens, and customizable passwords with guaranteed character sets.

### `time-workbench.js` (159 lines)

Unix timestamp inspection and conversion module. Provides a live reference clock (UTC & Local seconds and milliseconds), bidirectional conversions between Unix Epoch and ISO 8601 / Local dates, and relative time calculations.

---

## JSON Workbench (`/json`, `/yaml` and `/jsonpath`)

A standalone client-side JSON toolkit: format, validate and repair; query with JSONPath or dot-notation; explore as a collapsible tree; convert to YAML, CSV and TypeScript. Like the Logic Inspector and the Crypto workbench it lives on its own page (`frontend/json.html`) with its own entry point (`js/json/json-main.js`), zero third-party assets (ADR-016) and pure vanilla ES modules (ADR-001).

The structural difference from `/crypto` is that its tabs are **not** independent tools. One source document is parsed once per edit, debounced, and all four panels read that single result — which is why parsing lives in its own module rather than inside the UI controller.

Two invariants hold across the whole directory. **No `eval` or `new Function`**: query filters are tokenised, parsed into an AST and walked by a `switch`, because the page ships `script-src 'self'` with no `'unsafe-eval'` and almost every JSONPath library implements filters with an evaluator. **No `innerHTML`**: every document-derived string reaches the DOM through `textContent`, so no sanitiser is needed — no HTML string is ever built.

### `json-main.js` (216 lines)

The application controller. Resolves the theme from the shared `theme` key before the panels render, manages the four deep-linkable tabs (`#format`, `#query`, `#tree`, `#convert`) with arrow-key roving tabindex and `hashchange` sync, persists preferences, and wraps startup in an error boundary. Document text is persisted **only** while the "Remember my document" switch is on, and that switch defaults to off.

### `json-ui.js` (884 lines)

DOM controller for the workbench. Owns the source pane, the debounced parse, drag-and-drop with the 5 MB cap, the repair log, copy-and-download on every output, and the four panel renderers. Holds no parsing logic of its own. Its `writeJson()` colouriser appends `<span>` elements it creates itself, so JSON containing markup is coloured without ever becoming nodes.

### `json-compare.js` (135 lines)

Structural JSON comparison, which closes the limitation `/diff`'s own About tab
states about itself: "two JSON documents that differ just in key order are
reported as different." Canonicalises both sides - keys sorted at every depth,
one fixed indent, array order untouched because in JSON it means something -
and runs `js/diff/diff-engine.js` over the two rendered strings.

That import across app folders is the one structural decision this workbench
takes deliberately: `diffLines` is a pure function over two strings with no DOM
and no diff-page state, so the alternative was a second copy of Myers in this
folder. `compareRows` flattens the hunks for painting and caps the row count
**per line**, not per change - a single `replace` can carry hundreds of lines.

### `json-parser.js` (599 lines)

Strict parsing, error location and repair. `JSON.parse` decides validity so the module never disagrees with the platform about what JSON is; when it throws, a hand-written scanner re-reads the text to produce a stable `{ line, column, offset, message, excerpt }` that engine-specific `SyntaxError` messages cannot. A tolerant mode of the same scanner accepts trailing commas, unquoted and single-quoted keys, comments, smart quotes, Python literals, hex and leading-zero numbers, missing commas and trailing garbage — logging every accommodation. Repairs that change a value rather than syntax (`NaN`, `Infinity` and `undefined`, which JSON cannot represent, become `null`) are flagged `lossy` so the UI can mark them differently.

### `json-query.js` (679 lines)

The query engine, in three stages: a path parser, a precedence-climbing expression parser for filters, and an evaluator. Supports `$`, `.name`, `['name']`, `[n]`, `[-n]`, `[start:end:step]`, `[*]`, `..name`, `..*` and `[?(expr)]`, plus bare dot-notation and `filter(...)` sugar that also chains (`items.filter(price > 50)`). Filter operators are `||`, `&&`, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `startsWith` and `endsWith`. Member access goes through a helper that reads own enumerable properties only, so `@.constructor` and `@.__proto__` resolve to Nothing rather than JavaScript internals. `formatPath()` renders a path as JSONPath, dot or bracket notation and is the single source of truth for path syntax on the page.

### `json-tree.js` (248 lines)

The collapsible tree. Children are built on first expand and cached, collapsing hides rather than destroys, and a node renders at most `CHILD_PAGE_SIZE` (200) children before offering a "show more" control — without which a 5 MB document expanded whole would lock the tab. `expandAll()` refuses past 5,000 nodes and returns an explanation instead of hanging.

### `json-yaml.js` (531 lines)

`toYaml()` and `fromYaml()`. The emitter's real work is quoting: YAML 1.1 re-reads `no`, `off`, `~`, `0755` and `1:30` as non-strings, so any scalar that would change type is quoted — the "Norway problem". The parser covers block mappings and sequences, flow collections, the three scalar styles, `|` and `>` block scalars with chomping, comments and a leading `---`. Anchors, aliases, merge keys, tags, multi-document streams and complex `? ` keys are **refused by name with a line number** rather than guessed at.

### `json-csv.js` (286 lines)

`toCsv()` and `fromCsv()`, to RFC 4180. The header is the union of every row's keys in first-seen order, so a ragged array does not shift columns; nested objects flatten to dotted paths and are rebuilt on the way back. An API envelope — `{ "data": [ ... ] }`, the shape most responses arrive in — is tabulated from its one array-of-objects property when there is exactly one, and the returned `sourceKey` names it so the panel can say so rather than unwrapping silently; two such properties is ambiguous and is refused. Type inference is opt-in and only converts a value that round-trips exactly, leaving `00123` and `+15551234567` as strings. CSV cannot distinguish `null` from `""` — both are an empty cell — and that asymmetry is stated in the panel rather than hidden.

### `json-typescript.js` (173 lines)

`toTypeScript()`. Two passes: the first unifies every value reaching a position into one schema node, which is what turns a key missing from some array elements into `name?: string` rather than a second interface; the second emits, de-duplicating structurally identical shapes so repeated objects share one named interface. Array element types unify into unions, invalid identifiers are quoted, and recursion is depth-bounded. One-way by design.

---

## Code Difference Checker (`/diff` and `/patch`)

A standalone client-side diff: compare two documents with character-level
highlighting, or paste a unified patch and read it back as a side-by-side view.
Like the Logic Inspector, the Crypto workbench and the JSON workbench it lives
on its own page (`frontend/diff.html`) with its own entry point
(`js/diff/diff-main.js`), zero third-party assets (ADR-016) and pure vanilla ES
modules (ADR-001). The page ships `connect-src 'none'`: people compare
production configs and proprietary source here, and nothing they paste can
leave the tab.

The structural decision is that **a computed diff and a parsed patch converge on
one hunk structure**. `diff-engine.js` produces it from two documents;
`diff-patch.js` produces the same thing from `git diff` text; `diff-render.js`
draws either without knowing which it has. Reading a patch therefore costs a
parser and no view code, and because the writer and the parser speak the same
structure, `applyPatch(a, writePatch(diff(a, b))) === b` is a property test that
holds all three honest.

Two invariants hold across the whole directory. **No `eval` or `new Function`**:
the syntax lexer is a character-stream scanner, and the page carries no
`'unsafe-eval'`. **No `innerHTML`**: both panes are attacker-controlled text
that the visitor has asked to see rendered, which is the exact shape of a
stored-XSS bug, so every segment is a `createElement` plus `textContent` and no
sanitiser is needed — no HTML string is ever built.

### `diff-main.js` (171 lines)

The application controller. Resolves the theme from the shared `theme` key,
manages the three deep-linkable tabs (`#compare`, `#patch`, `#about`) with
arrow-key roving tabindex and `hashchange` sync, and wraps startup in an error
boundary.

### `diff-ui.js` (623 lines)

DOM controller. Owns both panes, the debounced recompute, drag-and-drop with the
5 MB cap, the normalisation toggles, the split/unified switch, change navigation
(`j`/`k` and the Prev/Next buttons), patch parsing and the copy/download of the
emitted patch. Pane contents are persisted **only** while "Remember my panes" is
on, that switch defaults to off, and switching it off deletes what was already
stored rather than merely stopping future writes.

### `diff-engine.js` (597 lines)

Myers' O(ND) algorithm in its linear-space divide-and-conquer form, plus hunk
assembly. Three layers keep a large paste from freezing the tab: the shared
prefix and suffix are stripped before the algorithm runs, the k-loop is metered,
and when the meter trips a histogram diff takes over — anchoring on the rarest
line the two sides share — and the result reports which algorithm produced it, so
a diff that stopped being minimal says so. Comparison runs on a derived key per
line rather than the line itself, which is what lets `ignoreWhitespace` change
what counts as equal while changing nothing about what is drawn. A final line
with no newline after it carries a marker in its key, so it never compares equal
to a terminated one — git agrees, and without it the emitted patch cannot
round-trip.

### `diff-patch.js` (412 lines)

The unified patch writer and parser. The writer matches `git diff` byte for byte
on hunk headers, single-line ranges written bare, zero-count ranges anchored on
the preceding line, and `\ No newline at end of file`. The parser accepts a full
multi-file `git diff` with `diff --git` preambles, a bare paste of hunks with no
file headers, and context lines whose leading space a mail client has stripped;
a malformed header or a hunk whose declared counts disagree with its body is
refused with a `line`, `column` and an excerpt rather than half-rendered.
`applyPatch()` exists for the round-trip property test and is dropped from the
bundle by tree-shaking.

### `diff-refine.js` (160 lines)

Intra-line refinement. Each paired line is tokenised and run through
`diffSequences` — the same engine, one scale down — so `timeout = 30` against
`timeout = 300` highlights `30` and `300` rather than both whole lines. Two
guards stop it making things worse: lines past `MAX_REFINE_LENGTH` are left
whole, and a pair sharing less than `MIN_SIMILARITY` of its **non-whitespace**
tokens is left as a plain red/green pair, because a confetti of alternating
spans reads worse than a clean one.

### `diff-tokenize.js` (299 lines)

One generic syntax lexer, not a grammar per language. It handles the shapes
rather than the languages — four comment dialects, three quote styles plus
template literals, numeric literals including hex and exponents, and a keyword
set pooled across the C family, JavaScript, Python, Go, Java and SQL — which
reads well everywhere and is knowingly wrong about `#` where that is not a
comment. Block-comment state is threaded between lines; an unterminated string
stops at its own line end rather than repainting the rest of the document.

### `diff-render.js` (368 lines)

Hunks to DOM, in split or unified layout. Syntax spans and refinement spans both
want to wrap parts of the same line, so the two lists are merged into one set of
boundaries with a linear sweep and each segment carries whichever classes apply
— the DOM stays flat and "diff colour wins over token colour" becomes a question
of CSS rather than nesting order. Only hunks are drawn; the unchanged stretches
between them collapse to an expander that renders on demand, so a one-line change
in a ten-thousand-line file costs a handful of rows. `MAX_RENDER_ROWS` caps a
pathological pair and says what was left out.

---

## The Hunter browser extension (`extension/hunter/`)

Not part of the SPA or of `dist/`: a Manifest V3 extension loaded unpacked
(R101-R104, ADR-029; loading it is in `docs/OPERATIONS.md`), linted by `npm run
lint:js`. It holds no credential and calls no API. `manifest.json` asks for exactly
`activeTab`, `contextMenus` and `storage` - no host permissions, content scripts or
web-accessible resources - and pins `extension_pages` to `script-src 'self';
object-src 'none'`.

- **`intake.js`** (pure, no `chrome` reference): `buildIntakeUrl(origin, {url,
  title})` returns `{origin}/hunter/?url=...&title=...&source=extension`, or
  null for a page that is not http(s) (`pageUrl()` also drops the fragment and
  refuses userinfo). The title is cut to `MAX_TITLE` (300) and dropped first when
  the address would pass `MAX_URL` (4,000), and null after that.
  `normaliseOrigin(value)` accepts an `https://` origin or a local `http://localhost`
  / `127.0.0.1` one; `DEFAULT_ORIGIN` is `https://rjasti.com`, and `ORIGIN_KEY`
  (`hunterOrigin`) is the `chrome.storage.sync` key.
- **`background.js`**, the module service worker: `register(api)` attaches the
  listeners synchronously; the toolbar button (and `Alt+Shift+H`) sends the active
  tab's URL and title, which the `activeTab` grant gives for that click, and the
  "Send link to Hunter" menu item (`MENU_ID`, link contexts) sends the right-clicked
  link with no title; `sendToHunter()` opens the address in a new tab beside it and
  `hunterOrigin()` falls back to the default for a bad stored value. It never
  fetches, injects a script or reads a page.
- **`options.js`**: `initOptions(doc, api)` shows the stored origin, refuses a bad
  one and saves a good one, writing every message with `textContent`.

The React Hunter (`apps/hunter/`) then does the intake under the user's own session and role gate, exactly
as for a shared link (`apps/hunter/src/domain/share.ts`, `via: "extension"`). Covered by
`frontend/tests/hunter-extension.test.js`.

## Quant (`/quant/`, moved to `quant/`)

The legacy vanilla Quant modules (`frontend/js/quant/*.js`, `frontend/quant.html`,
`frontend/quant.css`) were retired in PR 4 of the Quant UI/UX redesign
([ADR-038](ADR.md)). Quant now ships as an independent React 19 + TypeScript +
Vite 6 application under top-level `quant/` (`base: '/quant/'`, deployed to
`dist/quant/`). See [`QUANT_FRONTEND.md`](QUANT_FRONTEND.md) and
[`QUANT_DESIGN.md`](QUANT_DESIGN.md).

## Browser storage keys

| Key | Store | Written by | Holds |
| :--- | :--- | :--- | :--- |
| `theme` | localStorage | `theme.js`, inline bootstrap | `"dark"` / `"light"` |
| `rj_theme_palette` | localStorage | `theme-customizer.js` (read by `theme-palette.js`) | Custom accent palette |
| `rj_theme_default` | localStorage | `site-theme.js` (read by `theme-bootstrap.js`, `theme.js`, `theme-palette.js`) | The admin's site default theme: `{mode, raw, palette, updated_at}`, ranked below `theme` and `rj_theme_palette` (ADR-033) |
| `rj_access_token` | localStorage | `auth.js` | JWT access token |
| `rj_refresh_token` | localStorage | `auth.js` | JWT refresh token |
| `rj_chat_sessions` | localStorage | `chat.js` | Up to 50 conversations |
| `rj_chat_active_session` | localStorage | `chat.js` | Active conversation id |
| `rj_sidebar_hidden` | localStorage | `chat.js` | AI page sidebar state |
| `rj-shortcut-keys` | localStorage | `navigation.js` | `"on"` / `"off"` single-key shortcut (`1`–`8`, `?`) preference (WCAG 2.1.4) |
| `rj-mobile-hint-seen` | localStorage | `navigation.js` | `"1"` once the compact-viewport `.mobile-wayfinding-hint` tip has been dismissed |
| `rj_terminal_history_v2` | localStorage | `terminal/history.js` | Last 100 commands |
| `rj_terminal_history` | localStorage | *(v1, read-only)* | Superseded by the `_v2` key. `history.js` migrates it once on load and never writes it again |
| `rj_terminal_matrix` | localStorage | `terminal/index.js` | Matrix effect toggle |
| `rj_event_queue:<session_id>` | localStorage | `analytics.js` | Pending analytics events |
| `rj_session_id` | **sessionStorage** | `analytics.js` | Analytics session id (per tab) |
| `rj_session_started_at` | **sessionStorage** | `analytics.js` | Session start timestamp, so a reloaded tab keeps one session rather than starting another |
| `rj_session_token` | **sessionStorage** | `analytics.js` | Capability token (per tab) |
| `rj-arcade:best:<game>` | localStorage | `arcade/storage.js` | Best score per arcade game |
| `rj-arcade:muted` | localStorage | `arcade/storage.js` | Arcade sound preference |
| `rj-inspector:state` | localStorage | `cron/cron-main.js` | Active tab, last expressions and test text |
| `rj-crypto:preferences` | localStorage | `crypto/crypto-main.js` | Last active tab and workbench preferences |
| `rj-json:preferences` | localStorage | `json/json-main.js` | Active tab, indent, path dialect, convert format. The **document itself** is written here only while "Remember my document" is on, which defaults to off — people paste tokens into JSON tools |
| `rj-diff:preferences` | localStorage | `diff/diff-ui.js`, `diff/diff-main.js` | Active tab, split/unified view, the four normalisation toggles, wrap and context |
| `rj-diff:left`, `rj-diff:right` | localStorage | `diff/diff-ui.js` | The two panes, written **only** while "Remember my panes" is on. It defaults to off, and switching it off deletes both keys rather than just stopping the writes |
| `hunter.notes.dismissed` | localStorage | `apps/hunter/src/lib/notes.ts` (React Hunter) | JSON array of dismissed Hunter explanatory note keys (never job or secret data) |
| `rj_session_token_<session_id>` | **cookie** | the API | Same token, `HttpOnly; SameSite=Strict` — what `EventSource` sends. One per session, so tabs do not overwrite each other's |

A session stored before capability tokens existed is discarded on load, so a
fresh one is created rather than issuing calls that will be refused.

---

## Conventions

**One initialiser per module.** Modules export `initX()` and keep their state in
the closure. There is no global store.

**Delegate, don't bind per element.** Ripples, code-copy buttons, click tracking
and the lazy-load triggers are all single delegated listeners.

**Abort what you attach.** Lazy-load listeners use `AbortController`; the
particle layer returns a teardown; modals register `onClose` callbacks.

**Escape at the boundary.** Prefer building DOM nodes with `textContent`. Where
an HTML string is unavoidable, `escapeHTML()` first — it escapes both quote
forms because the results land inside double-quoted attributes.

**Respect the user's preferences.** `prefers-reduced-motion` is checked at init
**and** on change; every animated surface can be torn down mid-session.

**Fail quietly on the network.** Analytics, chat and activity all treat an
unreachable API as a no-op with a console warning, never a broken page.

**Keep the client and server limits in sync.** `FREE_MESSAGE_LIMIT` in `chat.js`
must match `CHAT_FREE_MESSAGE_LIMIT`; the client-side summarisation threshold
must stay under `MAX_TOTAL_CONTENT_CHARS`.

**Linting** — ESLint (`.eslintrc.json`) covers `frontend/*.js`,
`frontend/js/*.js` and `frontend/js/terminal/*.js` with `no-undef: error`,
`DOMPurify` and `marked` declared as read-only globals, and a service-worker
environment override for `sw.js`. `dist/**` is ignored.
