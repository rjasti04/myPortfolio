#!/usr/bin/env node
/**
 * Produces an optimised `dist/` from `frontend/`.
 *
 * The repository had no build step at all: the deploy rsynced source verbatim,
 * so the site shipped unminified CSS and ~30 separate ES module requests, and
 * because filenames were not content-hashed, .htaccess had to hold CSS and JS
 * at `max-age=3600, must-revalidate` - every returning visitor revalidating
 * every file, every hour.
 *
 * Two rules shape this script:
 *
 *  1. `frontend/` stays the source of truth and stays runnable on its own.
 *     `python -m http.server --directory frontend` must keep working, so the
 *     build only ever reads from it. Nothing here writes back.
 *
 *  2. Inline <script> bodies are never touched. index.html pins them by sha256
 *     in its CSP, so reformatting one silently stops it running. The build
 *     rewrites `src`/`href` attributes only, and verifies the hashes afterwards.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "frontend");
const OUT = join(ROOT, "dist");

/** Files copied verbatim. Everything else is either built or deliberately skipped. */
const COPY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".ico", ".svg", ".pdf",
  ".json", ".txt", ".xml", ".woff", ".woff2",
]);

/** Binary/static files whose URLs can safely carry content hashes. */
const HASHED_COPY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".ico", ".svg", ".pdf",
]);

/* Files that also ship un-hashed, at the URL they have in frontend/.

   Every image and PDF ships under a content-hashed name, and the pages are
   rewritten to point at it. These URLs are held by things the build cannot
   rewrite: a recruiter's bookmark or a résumé link to /rjasti_resume.pdf,
   the /favicon.ico browsers and crawlers ask for unprompted, and the
   <image:loc> entries sitemap.xml gives search engines for the *-preview.png
   social cards. Shipped only hashed, all of them 404'd in production. The
   hashed copy still ships and the pages still reference it; the alias is a
   second copy, which .htaccess serves `max-age=3600, must-revalidate` because
   its name carries no hash. Matched by pattern, so a new app's preview card
   needs no registration here. */
const isStableAlias = (rel) =>
  rel === "rjasti_resume.pdf" || rel === "favicon.ico" || /^[\w-]+-preview\.png$/.test(rel);

/** Never shipped: tests are excluded from the deploy already, .htaccess is copied explicitly. */
const SKIP_DIRS = new Set(["tests"]);

/* Size budgets, in KiB, over the minified code the browser actually executes
   and parses on the critical path.

   CI had thirteen frontend gates and not one of them was about weight: lint,
   tests, CSP hashes, doc counts, resume, audit. The build was already
   computing every number a budget needs - each esbuild call passes
   `metafile: true` - and printing a single total to a log nobody reads.

   Code only. Images, fonts and sourcemaps are excluded deliberately: they are
   content rather than critical-path bytes, and a budget that fires whenever a
   photo is added is a budget people learn to raise reflexively. The ceilings
   sit roughly 20% above the measured baseline, so ordinary work fits and a
   dependency landing in the bundle does not. Raise them on purpose, in a
   commit that says why - that argument is the whole point of the gate.

   Raised 300/240 -> 305/250 for the /cron and /crypto main-content redesign:
   the two-column workspaces, the cron field-map strip, the encoder transform
   rail and the empty states are new UI, not a dependency, and both stylesheets
   were already trimmed of the selectors the redesign orphaned. The standing
   fat is elsewhere: arcade.css, cron.css and crypto.css each carry their own
   copy of the same app chrome (header, brand, mode tabs, action buttons,
   footer and their responsive rules), roughly 10 KiB of triplication that a
   shared chrome stylesheet would reclaim. That is its own change.

   Raised 305/250 -> 355/265 for /json, the sixth standalone app, measured at
   46.2 KiB of JS and 16.5 KiB of CSS. The JS cost is six hand-written parsers
   and emitters, not a dependency: a tolerant JSON scanner with a repair log,
   a JSONPath engine whose filter expressions are tokenised and walked rather
   than eval'd (the page ships no 'unsafe-eval', so there was no library
   option), a YAML emitter and subset parser, a CSV reader/writer, a
   TypeScript interface inferencer and a lazy tree renderer. It is the largest
   app on the shelf and also the one that does the most: /cron is 28.2 KiB for
   two parsers, this is 46.2 KiB for six.

   The CSS ceiling moves less than the JS one because json.css came in under
   estimate. It is a fourth copy of the app chrome described above, which
   makes that shared-stylesheet reclaim worth more than it was - still its own
   change, and still the first place to look before raising these again.

   Raised 355/265 -> 390/285 for /diff, the seventh standalone app, measured
   at 29.3 KiB of JS and 14.1 KiB of CSS. The JS is Myers' O(ND) algorithm in
   its linear-space divide-and-conquer form, a histogram fallback for the case
   where Myers' edit distance explodes, a token-level refiner that reuses the
   same engine one scale down, a unified-patch writer and parser, a generic
   syntax lexer and the renderer. No dependency: jsdiff was considered and
   rejected at ~12 KiB, a third vendored library to audit, and the loss of the
   written-from-scratch claim the rest of the Dev Tools shelf makes.

   diff.css was a third copy of the app chrome, and that extraction has since
   been done: app-chrome.css is emitted as its own asset and linked by
   /crypto, /json and /diff. It reclaimed 3.0 KiB - less than the ~10 KiB
   guessed here before anyone measured it, because only three of the apps were
   ever really copies. /arcade never wore this chrome (its masthead is a
   different component) and /cron only looks like it does: it breaks to two
   tiers at 860px rather than 960px and to its smallest tier at 480px rather
   than 430px, so adopting the shared file would move two of its breakpoints.
   Both stay out, deliberately. The real win was removing three hand-synced
   copies of a 200-line block, not the bytes. */
/* CSS raised 285 -> 288 for the Apps category filter, the collapsible
   Experience groups and the section ledes. The reclaim this note asks for
   first was done before raising: `.act-fam` and the new `.app-filter-chip`
   were declaration-for-declaration identical apart from one transition
   duration, and the Experience expand-all control was about to become a third
   copy. All three now share one filter-pill rule in the SECTION TITLES & CARD
   PRIMITIVES region, which gave back 1.0 KiB of the 1.5 KiB the features
   cost. The remaining 0.5 KiB is new surface, not duplication.

   Worth knowing for whoever raises this next: the ceiling was already at 99%
   before that work, so there was never 1.5 KiB to spend. The next reclaim of
   this kind is /cron and /arcade, both of which sit outside app-chrome.css
   deliberately (see above) - so the one after that is probably a real audit of
   the ACTIVITY and AI PAGE regions, which are the two largest by a wide
   margin. */
/* CSS lowered 292 -> 288, back to where it sat before the #home schematic
   backdrop. That raise bought room for the coordinate grid, the sheet rulers
   and the plan's stroke weights; the backdrop has now been removed along with
   the animated plexus, so the room it was given goes back rather than becoming
   silent headroom for the next feature.

   The note above still holds and its advice is unchanged: the reclaim it
   points at - a real audit of the ACTIVITY and AI PAGE regions, the two
   largest by a wide margin - has still not been done, and is the right next
   move for whoever needs room. */
/* CSS raised 288 -> 291 for the landing hero's glass frame. 288 was not 99%
   this time, it was 100.0% exactly - there was literally nothing to spend, so
   the raise is the whole of the room.

   What it bought, measured: 2.2 KiB. Five theme tokens in both themes, the
   frame rule itself, the masked rim pseudo-element, a re-derived portrait
   height bound, and four blocks the frame owes the rest of the system -
   forced-colors, prefers-contrast, print and the @supports backdrop-filter
   fallback. There is no new markup and no new JavaScript; the change is CSS
   and one media query around the paint panel, which is unchanged and now
   paints below 901px only.

   Trimmed before raising, which is the order this file asks for, though the
   reclaim was small: the specular sheen is a background LAYER on the frame
   rather than a second pseudo-element, and the rim and glow are built out of
   --accent-fill/--accent-soft/--accent-mild instead of six color-mix() calls.
   Together 0.4 KiB - and the tokens are the better code regardless, since a
   custom palette now reaches them through the ramp.

   291 -> 296 for docs/review/apps-uiux.md; 288.1 KiB -> 294.0 KiB used. Five
   new panels across four apps is where the 5.9 KiB went: About tabs on /cron,
   /crypto and /json (H1), the JWT decoder and HMAC row on /crypto (E3), the
   structural Compare tab on /json (F3), /diff's three labelled option groups
   (G2), plus the per-tile trait chips (A4), /worldcup's hero chips and
   progress bar (B3), the arcade's launcher summary (C1), /cron's timezone
   select (D2) and the new app-shared.css carrying the switcher and the
   shortcuts sheet for all seven apps (H2, H3).

   The JS budget did NOT move for the same pass, though the same work added
   roughly 48 KiB of JavaScript. Building the six standalone-app entries as one
   `splitting` group instead of six separate esbuild calls reclaimed ~29 KiB of
   duplicated shared code - see the note on `appsResult` below. That is what
   trimming before raising looks like when there is something real to trim.

   Trimmed before raising, as this file asks. The reclaim was real but small:
   --app-media-scrim and the .app-tile-media::after veil are gone outright
   (A1 - the tiles now carry screenshots with no baked-in copy, so there is no
   second headline to hold back), .prose-* moved from diff.css into
   app-chrome.css instead of being copied into three more stylesheets, and
   .tz-pill, .opt-remember and .footer-privacy-action went with the controls
   they styled.

   The advice in the notes above is unchanged and is now three raises old:
   nobody has audited the ACTIVITY and AI PAGE regions, which are still the
   two largest by a wide margin, and that is still the right move for whoever
   needs room next. 296 leaves ~4 KiB, which is a margin and not room. */
/* Raised for docs/review/codebase_review_20260924.md section 4 (UI/UX), the
   accessibility pass. Both ceilings were already full going in: CSS measured
   296.0 of 296 (100%) and JS 387.0 of 390 on the tree that pass started from,
   so there was nothing to spend and nothing obvious to trim that belongs to
   this work - the reclaim every note above points at is still an audit of the
   ACTIVITY and AI PAGE regions, which is its own job.

   Each raise below is the measured cost of one phase, no more:
   - Phase A (U1, U7): CSS +0.4 KiB - the account control's button reset and
     focus rings, and the 44px password toggle with the padding its field
     needs. JS +0.9 KiB - the account menu's keyboard handling.
     CSS 296 -> 297, JS 390 -> 391.
   - Phases B-D fitted inside that: the chat's status states and truncation
     note, the promoted headings' resets, the Dev Tools focus rings, /crypto's
     status region, the shortcuts sheet's Tab trap (CSS 297.0, JS 388.9).
     The predictors keep their CSS and script inline, so Phase C cost nothing
     here.
   - Phase E (U5, U6, U8, U10, U12): CSS +0.5 KiB - the arcade's Apps trigger,
     /cron's toast close button and /diff's pane note. JS +2.3 KiB - the
     honest copy fallbacks, /cron's dismissable toast, /diff's file notes,
     three armed confirm labels, and the new theme-prepaint entry.
     CSS 297 -> 298, JS 391 -> 392.
   Section 4 in all: CSS 296.0 -> 297.5 KiB, JS 387.0 -> 391.2 KiB. */
/* Raised 393/299 -> 400/302 for admin-only user management, role delegation,
   and per-IP visitor analytics. Measured output is 398.0 KiB JS and 301.6 KiB
   CSS; this leaves 2 KiB JS and 0.4 KiB CSS of maintenance headroom. */
/* Raised 400/302 -> 414/316 for the admin page redesign and the privacy note
   (2026-09-27). Every byte is in a file only /admin or /privacy loads, so no
   visitor of the SPA downloads more:
   - CSS: styles.css, which blocks first paint on every visit, lost the ~470
     lines of admin and owner-analytics rules (195.3 -> 188.2 KB), and the new
     admin.css (16.9 KB) carries the tabbed dashboard - tiles, tables that
     reflow into cards on phones, badges, filters. privacy.css (1.9 KB) styles
     the note on the site's own tokens. Net 301.6 -> 313.8 KiB.
   - JS: the three tabs as their own modules (admin-overview, admin-visitors,
     admin-users) plus shared helpers (admin-ui) and the page entry, which now
     also drives the copied SPA header. 399.6 -> 411.6 KiB.
   Both leave about 2 KiB of headroom. */
/* Raised 414/316 -> 421/323 for the admin dashboard's second UI/UX pass
   (2026-09-28). Again every byte is in a file only /admin loads - admin.css
   and the admin-*.js modules - so no SPA visitor downloads more:
   - JS 412.3 -> 418.9 KiB: the events-over-time chart the overview route's
     `daily_events` had always carried and nothing drew (zero-filled series,
     weekly buckets for a year, pointer and keyboard read-out), the stacked
     device split, the refresh control with its "Updated" time, and the
     compact in-card pager.
   - CSS 314.3 -> 320.9 KiB: the chart, the split and its legend, the
     tabs-and-filters row, the tile icon chips and live pulse, the pill-shaped
     select, and the ranked bars' new track.
   Trimmed before raising: admin.css now declares its glass blur, its control
   transitions and hovers, and its small-caps label once each instead of per
   selector, and the split bar clips its own ends - 1.3 KiB back, most of it
   duplication older than this pass. Both leave about 2 KiB of headroom. */
/* JS raised 421 -> 424 for the Activity section's two tabs (2026-09-28).
   App activity draws the admin Overview in the SPA for any signed-in account:
   418.9 -> 422.5 KiB, all of it in lazy chunks - the tab switch in
   activity.js, the new app-activity.js, and the import glue of admin-overview
   and admin-ui moving out of the admin entry into a chunk both now share. The
   SPA's entry is unchanged (61.8 KB); the one extra precache file is the old
   auth + confirm-dialog chunk split in two, same bytes, because App activity
   reaches auth.js but not the dialog. CSS stays at 323: styles.css gains the
   tabs and the sign-in prompt (+1.7 KB, 322.6 KiB in all) and admin.css only
   a shared selector - it is linked `disabled`, so the SPA never fetches it
   until the tab opens. Leaves 1.5 KiB of JS headroom. */
/* CSS raised 323 -> 324 for the hover-ink token (2026-10-01). The light
   --accent-hover moved from hsl(33, 68%, 42%) to 37.6% so a hover fill clears
   4.5:1 against --bg; no fill that dark can still carry dark ink (4.00:1), so
   the hover takes its own --on-accent-hover - white on light, --on-accent on
   dark - in eight solid hover rules across styles.css and admin.css. +0.3 KiB
   (323.2 KiB in all), and nothing smaller covers it: each rule paints its own
   ink. Leaves 0.8 KiB of CSS headroom; JS stays inside 424. */
/* JS raised 424 -> 426 for two data-loss fixes (2026-10-02). chat.js gains
   the cross-tab merge (20261001-C1): each tab wrote its whole conversation
   list, so the last tab to save erased a conversation started in another;
   a save now three-way merges what another tab stored, and a `storage`
   listener keeps the rail current. +1.1 KB minified, all in the chat chunk,
   which loads only when the chat opens. analytics.js, in the entry, gains the
   per-event replay key (20261001-C5): +0.1 KB. 423.0 -> 424.2 KiB. Nothing
   here trims without dropping a case the merge exists for; the dead
   initMatrixDecode() (20260928-D2, ~1.7 KiB) is the next thing to take out.
   Leaves 1.8 KiB of JS headroom. */
/* CSS raised 324 -> 326 for the Slate-900 Liquid Glass design system audit
   (2026-10-02). Systematically applied the Liquid Glass recipe (specular
   sheen, specular rim bevels, vibrancy filters, and dense fills) across
   containers, cards, pills, modals, and control surfaces. Measured 324.6 KiB,
   leaving 1.4 KiB of CSS headroom; JS stays inside 426. */
/* CSS raised 326 -> 328 for the dropdown pass (2026-10-14). Native selects
   on /cron, /crypto, /json and /diff took the OS chevron at 26-40px with no
   focus ring on two of them; one drawn chevron, hover, disabled and focus
   rule now lives once in app-shared.css, and once more in admin.css for the
   admin and Hunter selects, with a hover edge for both. The account menu
   gains a who-is-signed-in head, grouped sections and a danger item; the
   chat menu's Delete reads red at rest. +2.0 KiB, 325.2 -> 327.2 KiB. The
   only CSS trim was the dead .act-live connecting-dot rule (~0.1 KiB;
   paintLive sets connected or error only) - the account menu's removed
   inline tint was JS, not CSS. Nothing else trims without dropping one of
   the fixes. Leaves 0.8 KiB of CSS headroom; JS stays inside 426. The
   button-fill pass the same day spent +0.4 KiB of it, unraised: light-only
   elevation for .admin-btn--primary, .app-tile-cta and the pressed
   .admin-window-btn, the primary's edge following its hover fill, and -fill
   error tokens on two red hovers. 327.7 KiB, leaving 0.3 KiB. */
/* CSS raised 328 -> 350 for the home-hero cinematic entrance animation and
   future styling headroom (ambient shadow bloom, animated glowing border beam
   circuit, specular light sweep shimmer, and choreographed entrance sequence).
   Measured 331.6 KiB, leaving 18.4 KiB of CSS headroom; JS stays inside 426. */
/* JS raised 432 -> 442 for custom date range calendar picker module,
   interactive month popover, and date bounds querying (2026-10-19).
   Measured at 438.3 KiB, leaving 3.7 KiB of JS headroom. */
/* JS raised 442 -> 458 for the site default theme (2026-10-27, spec
   2026-10-27-hunter-autonomy-and-site-theme R8-R10): the admin-only Theme tab
   (admin-theme.js, ~8.9 KiB, loads only on /admin), the default-theme cache
   and precedence (site-theme.js plus theme, theme-bootstrap and customiser
   edits, ~2.7 KiB). Measured 452.1 KiB. Same rule as Hunter's line (round up
   to next 2 KiB + 4 KiB): 458 KiB. CSS stays inside 350. */
/* JS raised 458 -> 464 for centralized log monitoring (2026-11-01, spec
   2026-11-01-admin-logs-elasticache R7-R9): the admin-only Logs tab
   (admin-logs.js, loads only on /admin). Measured 461.2 KiB.
   Same rule: 464 KiB. CSS stays inside 350. */
/* JS raised 464 -> 476 and CSS 350 -> 356 for the Logs tab's revision 2
   (2026-11-03, spec 2026-11-01-admin-logs-elasticache R16-R29). Both are
   admin-only: admin-logs.js and admin.css load on /admin and nowhere else.
   admin-logs.js gained live-tail deltas, request ordering, held entries,
   paging, request drill-down, the summary bar, copy actions and filters in
   the hash (+10.2 KiB). The Logs CSS block was rescoped (it had restyled
   the Users and Visitors tabs) and given its phone layout (+1.3 KiB, after
   folding the alert and summary colours into one --log-ink token). Measured
   471.4 KiB JS, 350.8 KiB CSS. Same rule (round up to the next 2 KiB, plus
   4 KiB): 476 and 356. */
/* JS raised 476 -> 484 for the admin's saved themes (2026-11-03, spec
   2026-11-03-admin-uiux-and-theme-presets R15-R20): admin-theme-library.js
   (new) and admin-theme.js's Save-as row and editor split, both admin-only
   (load on /admin and nowhere else). Measured 478.5 KiB JS. Same rule:
   484. The same spec's layout polish (R1-R8) and preset styles stay inside
   356 KiB CSS (measured 353.6). */
/* CSS raised 356 -> 364 for the UX micro-features (2026-11-11, spec
   2026-11-11-ux-micro-features). Unlike the raises above, this one is
   visitor-facing: the shortcut-keys switch in the keyboard overlay (WCAG
   2.1.4) with its forced-colors ring, the hero's split Resume pill (view |
   download), and the overlay's `visibility 0s` open transition. Measured
   358.4 KiB CSS. Same rule (round up to the next 2 KiB, plus 4 KiB): 364.
   JS stays inside 484 (measured 483.6): bindBackdropDismiss replaced four
   copies of a backdrop handler, which roughly paid for the shortcut
   preference. */
/* UI/UX intuitiveness pass (2026-11-12, .claude/specs/2026-11-12-uiux-intuitiveness-pass.md;
   Phase 1 R1-R2 and Phase 2 R4-R5 reverted, keeping icon-only mobile bottom
   nav + section bridges, #activity onboarding clarity, AI chat starter
   chips / topbar status / expand button / local feedback, theme customizer
   live contrast + undo + high-contrast accent guard, and shared Dev Tools
   keyboard shortcuts) took SPA bundles to 491.5 KiB JS and 365.4 KiB CSS.
   Same rule (round up to the next 2 KiB, plus 4 KiB): 496 KiB JS, 370 KiB CSS.
   Hunter (309.4 KiB JS, 59.6 KiB CSS) stays inside { js: 342, css: 60 }. */
/* JS raised 496 -> 506 for the admin contact Inbox tab (2026-11-19,
   .claude/specs/2026-11-19-review-followups.md R16): admin-inbox.js is ~5.6
   KiB minified, and the theme-editor split (R6) cost ~1.4 KiB of module
   overhead in the total. Measured 500.1 KiB. Same rule (round up to the next
   2 KiB, plus 4 KiB): 506. None of it is on the critical path - the Inbox ships
   in the staff-only /admin entry - so CRITICAL_BUDGETS_KIB is unchanged. CSS
   stays inside 370 (measured 368.8). */
/* CSS raised 370 -> 378 for the UI/UX review fixes (2026-12-11,
   .claude/specs/2026-12-11-uiux-review-fixes.md): the chat button's page-end
   clearance, focus rings on the app fields that had none, the app headers'
   1280px two-tier move, /cron's rail cue and touch-sized chips, and the
   tab-row scroll fade. The base already sat at 369.8 KiB, so no fix fit;
   these took it to 372.3 KiB. Same rule (round up to the next 2 KiB, plus
   4 KiB): 378. JS stays inside 506 (measured 504.9); the critical-path
   ceilings are unchanged (226.3 KiB JS, 227.6 KiB CSS). */
/* JS raised 506 -> 518 for superuser permissions (2026-12-13,
   .claude/specs/2026-12-12-superuser-permissions.md R17-R21; ADR-037): the
   Users tab's side panel with five permission switches, its discard and
   confirm flows, the Access column and Permission filter, and the shared
   permissions.js. Measured 512.3 KiB. Same rule (round up to the next 2 KiB,
   plus 4 KiB): 518. All of it ships in the staff-only /admin entry; auth-ui.js
   checks permissions inline rather than importing permissions.js, so the
   critical path moved 0.2 KiB and CRITICAL_BUDGETS_KIB is unchanged. CSS stays
   inside 378 (measured 377.6). */
const BUDGETS_KIB = { js: 518, css: 378 };
/* Hunter's own ceilings (2026-10-03, .claude/specs/2026-10-03-hunter.md R28).
   /hunter.html is a staff-only page that no visitor loads, so its bytes are
   measured apart and never spend the SPA's headroom above: every asset named
   `hunter-*` - the entry, built on its own with no shared chunk, and
   hunter.css - counts here and only here. The entry bundles its own copies of
   auth.js, analytics.js, the theme modules and admin-ui.js rather than sharing
   the SPA's chunks, which is what keeps the two budgets independent. First
   measured at 95.7 KiB JS and 10.1 KiB CSS. Revision 2's UI/UX pass (R45)
   measured 152.9 KiB JS - 117.3 KiB of it Hunter's own modules, the rest the
   shared header, theme and auth code - and 19.2 KiB CSS. Revision 3's Phase 2
   UI (R88: automation, board, follow-ups, export, Microsoft mail, the shared
   step-up, the Searches boards and polling status, Workday in the Vault)
   measured 187.7 KiB JS and 22.2 KiB CSS; each ceiling is that measure x 1.2,
   rounded up. */
/* CSS raised 27 -> 30 for the Hunter Webapp UI/UX Liquid Glass Copilot overhaul
   (2026-10-17). Adds the 4-KPI metric header, slide-over drawer with glass
   backdrop, kanban column accents, drag-and-drop dropzone, rich selectable
   apply mode glass cards, and vault vendor accents. Measured at 190.7 KiB JS
   and 28.0 KiB CSS, leaving 35.3 KiB JS and 2.0 KiB CSS of maintenance headroom.
   Does not affect the public SPA budget. */
/* Hunter Phase 3 (spec Revision 4). S35's Network and Prep tabs and review-card
   links took it to 229.8 KiB JS and 31.7 KiB CSS; S36's experiments,
   translation, retargeting and per-vendor consent cards to 253.5 KiB JS and
   33.0 KiB CSS. Each ceiling is that measurement rounded up to the next 2 KiB
   plus 4 KiB of headroom: 258 KiB JS (about 4.5 KiB left) and 38 KiB CSS
   (about 5 KiB left). */
/* Staff pages UI/UX fixes (2026-10-21, spec 2026-10-21-staff-uiux-fixes):
   the Applications table, fit bands, dismissible notes (hunter-ui.js), one
   add-form pattern and the follow-up-aware attention count took it to
   258.9 KiB JS and 37.9 KiB CSS. Same rule: rounded up to the next 2 KiB plus
   4 KiB of headroom - 264 KiB JS and 42 KiB CSS. */
/* Own Bedrock API keys (2026-10-22, spec 2026-10-22-hunter-own-bedrock-keys,
   ADR-030): the Profile tab's AI model section (hunter-ai-keys.js) took it to
   268.3 KiB JS, CSS unchanged. Same rule: 274 KiB JS. */
/* Job enrichment & UI pagination (2026-10-22): Auto-fill details button in
   Next Steps and Review card, and client pagination for Next Steps, Applications
   list and Kanban columns took it to 275.1 KiB JS. Same rule (round up to 2 KiB + 4 KiB):
   280 KiB JS. */
/* Hunter shell sidebar & utility header (2026-10-24, spec 2026-10-24-hunter-sidebar-shell):
   persistent left sidebar for 10 tabs, slim utility header, compact KPI chips,
   and Daily/Setup group indicators took CSS to 43.9 KiB. Same rule (round up to
   next 2 KiB + 4 KiB): 48 KiB CSS. */
/* Hunter Insights custom date filter (2026-10-25): date-range-picker.js wired
   into hunter-dashboard.js brings custom date filtering to Hunter insights,
   taking Hunter JS to 287.3 KiB. Same rule (round up to next 2 KiB + 4 KiB):
   292 KiB JS. */
/* Hunter mobile section dropdown & form select polish (2026-10-25): bespoke
   Liquid Glass section switcher and SVG chevrons took CSS to 49.0 KiB.
   Same rule (round up to next 2 KiB + 4 KiB): 54 KiB CSS. */
/* Hunter Liquid Glass custom form select component across all tabs (2026-10-25):
   accessible combobox/listbox select component with floating popover menus,
   checkmarks, and full two-way sync took Hunter JS to 294.2 KiB.
   Same rule (round up to next 2 KiB + 4 KiB): 300 KiB JS. */
/* Hunter review-card Job match block (2026-10-27, spec 2026-10-27-hunter-
   tailoring-followups R11): measured 297.1 KiB JS and 53.5 KiB CSS.
   Same rule (round up to next 2 KiB + 4 KiB): 302 KiB JS, 58 KiB CSS. */
/* Hunter profile UX (2026-10-27, spec 2026-10-27-hunter-autonomy-and-site-
   theme R11-R16): inline validation, the countries multi-select, the skills
   inventory editor and the Autonomous claim log took Hunter JS to 311.2 KiB.
   Same rule (round up to next 2 KiB + 4 KiB): 316 KiB JS; CSS stays inside 58. */
/* Hunter employer match (2026-10-28, spec 2026-10-28-hunter-employer-match
   R17, R21, R22): the employer label, the "Switch to employer site" action,
   the Autonomous-accounts consent switch and the "still waits for you" list
   took Hunter JS to 316.4 KiB. Same rule (round up to next 2 KiB + 4 KiB):
   322 KiB JS; CSS stays inside 58. */
/* Hunter board filters (2026-10-29, spec 2026-10-29-hunter-board-filters
   R11-R18): hunter-filters.js (about 7.3 KiB minified - the search, Status,
   two toggles and eight "More filters" selects over ApplicationSummary)
   took Hunter JS to 328.8 KiB. Same rule (round up to next 2 KiB + 4 KiB):
   334 KiB JS; CSS stays inside 58 (57.5 KiB). */
/* Hunter queued skip & batch skip (2026-10-30, spec 2026-10-30-hunter-queued-skip-batch):
   selection toolbar, checkbox column, and bulk skip UI took Hunter CSS to 58.0 KiB.
   Same rule: 60 KiB CSS; JS stays inside 334. */
/* Hunter tailoring truthfulness & fallback notice (2026-10-30, spec 2026-10-30-hunter-tailoring-truthfulness):
   fallback reason banner and truthfulness claim labels took Hunter JS to 334.1 KiB.
   Same rule: 336 KiB JS; CSS stays inside 60. */
/* Hunter domain bridge & multi-channel outreach engine (2026-11-01, spec 2026-11-01-hunter-domain-bridge-and-outreach):
   application notes, LinkedIn DM, and cold email review UI took Hunter JS to 338.0 KiB.
   Same rule (round up to next 2 KiB + 4 KiB): 342 KiB JS; CSS stays inside 60. */
const HUNTER_BUDGETS_KIB = { js: 342, css: 60 };
/* Critical-path ceilings (2026-11-19, .claude/specs/2026-11-19-review-followups.md
   R9): what every visitor's first load fetches - the precache shell's scripts
   and stylesheets - measured apart from the SPA+apps totals above. Those
   totals cannot see a lazy module turning eager, since the bytes only move
   between chunks; these can. Set at the measurement after the theme editor
   moved out of the entry (220.7 KiB JS, 226.3 KiB CSS), plus under 2%
   headroom. */
/* Weekly audit 20261122 fixes (2026-11-23): the base sat at 223.9 KiB; the
   recovery-code close guard in auth-ui.js and modal.js (C2), the theme
   prepaint's stale-value check (20261109-C4) and the wayfinding listener guard
   (U6) took critical JS to 224.2 KiB. No module moved between chunks, so 1 KiB
   more - not the 2% rule - keeps the ceiling tight enough to catch a lazy
   module turning eager: 225 KiB JS; CSS stays inside 230. */
/* DOMPurify 3.4.17 -> 3.5.1 (2026-12-08, .claude/specs/2026-11-28-quant.md R92):
   the vendored sanitizer is precached, and the release that fixes the
   SAFE_FOR_TEMPLATES advisories (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) is
   1.5 KiB larger, taking critical JS from 224.4 to 225.9 KiB. Nothing else
   moved, so the same 1 KiB of headroom: 227 KiB JS; CSS stays inside 230. */
const CRITICAL_BUDGETS_KIB = { js: 227, css: 230 };
const isHunterAsset = (rel) => /^hunter-/.test(rel);
/* Quant's own ceilings (2026-11-30, .claude/specs/2026-11-28-quant.md R51;
   ADR-035). /quant.html is the admin's research console, which no visitor
   loads, so - like Hunter - its bytes are measured apart and never spend the
   SPA's or Hunter's headroom: every asset named `quant-*` (the entry, built
   on its own with no shared chunk, and quant.css) counts here and only here.
   The entry bundles its own copies of auth.js, analytics.js, the theme
   modules, admin-ui.js and confirm-dialog.js. First measured at 144.6 KiB
   JS and 13.2 KiB CSS; each ceiling is that measure rounded up to the next
   2 KiB plus 4 KiB of headroom, Hunter's rule: 150 KiB JS, 18 KiB CSS. */
/* JS raised 150 -> 158 for superuser research access (2026-12-13,
   .claude/specs/2026-12-12-superuser-permissions.md R24; ADR-037): the
   research flag that leaves trading controls unrendered for a superuser
   holding Quant, its notice, and the page's copy of permissions.js. Measured
   152.4 KiB. Same rule: 158. CSS stays inside 18 (measured 15.9). */
/* JS raised 158 -> 172 for the console review fixes (2026-12-16,
   .claude/specs/2026-11-28-quant.md R133-R141): job and list polling that
   survives a reload, verdict states with their not-judged notes, the
   Universe-step ticker check with the derived-list path and its provenance,
   the run's data snapshot and the trial family's holdout notice - code and
   the sentences that explain each state, with no new import. Measured 166.7
   KiB (154.5 before). Same rule: 172. CSS stays inside 18 (measured 16.5). */
/* JS raised 172 -> 190 and CSS 18 -> 24 for the console's P2 fixes
   (2026-12-17, .claude/specs/2026-11-28-quant.md R142-R151): budget, limits
   and risk as sub-views of the launch step, the default deployment name and
   its inline error, the catalog-prefilled hypothesis, readiness per step,
   gate values in words with a tooltip per gate (prose, which does not
   minify), diagnostics tables and the IC-decay sparkline, Eastern-time
   stamps, labelled data-issue examples, the running-jobs worker card and the
   Overview table with its stage and verdict filters - code and copy, with no
   new import. Measured 184.7 KiB JS (171.4 before) and 18.2 KiB CSS (16.5
   before). Same rule: 190 and 24. */
const QUANT_BUDGETS_KIB = { js: 190, css: 24 };
const isQuantAsset = (rel) => /^quant-/.test(rel);

const hash8 = (contents) =>
  createHash("sha256").update(contents).digest("base64url").slice(0, 8);

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...(await walk(join(dir, entry.name), base)));
    } else {
      out.push(relative(base, join(dir, entry.name)).replace(/\\/g, "/"));
    }
  }
  return out;
}

function hashedPath(rel, contents) {
  const extension = extname(rel);
  const withoutExtension = rel.slice(0, -extension.length);
  return `${withoutExtension}-${hash8(contents)}${extension}`;
}

/**
 * The loopback API origins are for serving frontend/ locally
 * (docs/FRONTEND.md, "Local development"). dist/ is what production serves,
 * and a page there has no business talking to a developer's machine. Only the
 * meta tag changes: a CSP hash covers an inline script's body, so no pin
 * moves. staging-api stays - getApiBaseUrl() still routes a staging host there.
 *
 * Every shipped page whose policy names them, not index.html alone: admin.html
 * - the signed-in page that shows visitor emails and IP addresses - shipped
 * them until 20260928-S1. index.html must have them to strip, so a policy that
 * has changed shape fails the build instead of shipping unexamined.
 */
const LOOPBACK_ORIGINS = /\s+http:\/\/localhost:8000\s+http:\/\/127\.0\.0\.1:8000/;

function stripLoopbackOrigins(rel, text) {
  const stripped = text.replace(LOOPBACK_ORIGINS, "");
  if (rel === "index.html" && stripped === text) {
    throw new Error("index.html: the loopback connect-src origins were not found to strip");
  }
  return stripped;
}

/**
 * Drop HTML comments from a page that ships, leaving `frontend/` untouched.
 *
 * index.html carries ~20 KB of architectural commentary - why the portrait is
 * a flip card, why the app grid uses auto-fill, why the router resolves a
 * fragment the way it does. That is deliberate: the repo is itself a
 * portfolio piece and those notes are part of it. But index.html is also the
 * render-blocking document, and a visitor downloads and parses every byte of
 * prose written for a reader of the source. Stripping here keeps both: the
 * commentary stays in the source of truth, `dist/` ships without it.
 *
 * Everything inside <script>, <style>, <pre> and <textarea> is passed through
 * byte for byte. That is rule 2 at the top of this file and it is load
 * bearing: index.html pins three inline scripts by sha256 in its CSP, so
 * touching one stops it running. `scripts/check_csp_hashes.py` runs against
 * dist/ and is what proves this held.
 *
 * Conditional comments (`<!--[if ...]>`) are kept - they are markup, not
 * commentary - as is anything starting `<!--!`, the usual "preserve me"
 * convention for licence headers.
 */
function stripHtmlComments(text) {
  const PROTECTED = /<(script|style|pre|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  const COMMENT = /<!--(?!\[if|!)[\s\S]*?-->/g;

  // Comment removal leaves behind the blank lines the comment sat between, so
  // each cleaned slice is collapsed too - but ONLY the cleaned slices. Running
  // that over the whole result would reach inside the protected blocks and
  // reflow the inline scripts, which is exactly what their sha256 pins forbid.
  const clean = (slice) =>
    slice.replace(COMMENT, "").replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n");

  let result = "";
  let cursor = 0;
  for (const match of text.matchAll(PROTECTED)) {
    result += clean(text.slice(cursor, match.index));
    result += match[0];
    cursor = match.index + match[0].length;
  }
  return result + clean(text.slice(cursor));
}

function rewriteReferences(text, rewrites) {
  let out = text;
  for (const [from, to] of rewrites) {
    out = out.split(`https://rjasti.com/${from}`).join(`https://rjasti.com/${to}`);
    out = out.split(`./${from}`).join(to);
    out = out.split(`/${from}`).join(`/${to}`);
    out = out.split(from).join(to);
  }
  return out;
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  const rewrites = new Map(); // source path -> hashed output path

  // --- JavaScript ----------------------------------------------------------
  // Bundled, so the ~30 module requests collapse into an entry plus the chunks
  // the dynamic imports in main.js genuinely need. `splitting` keeps chat.js and
  // activity.js lazily loaded rather than folding them into the entry and
  // undoing the work main.js does to defer them.
  const jsResult = await esbuild.build({
    entryPoints: {
      main: join(SRC, "js/main.js"),
      "auth-ui": join(SRC, "js/auth-ui.js"),
      admin: join(SRC, "js/admin.js"),
    },
    bundle: true,
    splitting: true,
    format: "esm",
    minify: true,
    sourcemap: true,
    target: ["es2022"],
    outdir: join(OUT, "assets"),
    entryNames: "[name]-[hash]",
    chunkNames: "chunk-[hash]",
    assetNames: "[name]-[hash]",
    metafile: true,
    logLevel: "warning",
  });

  const jsOutputs = jsResult.metafile.outputs;
  for (const [outPath, meta] of Object.entries(jsOutputs)) {
    if (!meta.entryPoint) continue;
    const src = relative(SRC, join(ROOT, meta.entryPoint)).replace(/\\/g, "/");
    // Page entry points are rewritten in their HTML. Everything else with an
    // `entryPoint` here is a dynamic-import chunk, which the browser resolves
    // through the entry.
    if (src === "js/main.js" || src === "js/auth-ui.js" || src === "js/admin.js") {
      rewrites.set(src, relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"));
    }
  }

  // The app shell is the two entries plus everything they reach through
  // *static* imports. Dynamic-import chunks - chat and activity - are
  // deliberately excluded: precaching those is exactly what the old
  // hand-maintained 40-entry list did, and it undid the lazy-loading main.js
  // goes to some trouble to arrange. They still get cached on first use by the
  // worker's runtime strategy.
  const shellChunks = new Set();
  const followStatic = (outPath) => {
    if (shellChunks.has(outPath)) return;
    shellChunks.add(outPath);
    for (const imp of jsOutputs[outPath]?.imports ?? []) {
      if (imp.kind === "import-statement" && jsOutputs[imp.path]) followStatic(imp.path);
    }
  };
  for (const [outPath, meta] of Object.entries(jsOutputs)) {
    const src = meta.entryPoint && relative(SRC, join(ROOT, meta.entryPoint));
    if (src === "js/main.js" || src === "js/auth-ui.js") followStatic(outPath);
  }

  // app-logic.js is a classic script that assigns window.AppLogic, not a
  // module. It is loaded with `defer` before the module entries and has to stay
  // a separate, non-module file.
  const appLogic = await esbuild.build({
    entryPoints: [join(SRC, "js/app-logic.js")],
    bundle: true, minify: true, sourcemap: true, format: "iife",
    outdir: join(OUT, "assets"), entryNames: "[name]-[hash]", metafile: true, logLevel: "warning",
    // app-logic.js carries a `module.exports` block so the Node test runner can
    // require it. That is intentional, and harmless once wrapped in an IIFE.
    logOverride: { "commonjs-variable-in-esm": "silent" },
  });
  for (const [outPath, meta] of Object.entries(appLogic.metafile.outputs)) {
    if (meta.entryPoint) rewrites.set("js/app-logic.js", relative(OUT, join(ROOT, outPath)));
  }

  // theme-bootstrap.js runs before first paint and is loaded as a plain script.
  const bootstrap = await esbuild.build({
    entryPoints: [join(SRC, "js/theme-bootstrap.js")],
    bundle: true, minify: true, format: "iife",
    outdir: join(OUT, "assets"), entryNames: "[name]-[hash]", metafile: true, logLevel: "warning",
  });
  for (const [outPath, meta] of Object.entries(bootstrap.metafile.outputs)) {
    if (meta.entryPoint) {
      rewrites.set(
        "js/theme-bootstrap.js",
        relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"),
      );
    }
  }

  // The Dev Tools apps' equivalent, for the same reason: it runs before first
  // paint as a plain script, and their CSP allows no inline one.
  const prepaint = await esbuild.build({
    entryPoints: [join(SRC, "js/app-shared/theme-prepaint.js")],
    bundle: true, minify: true, format: "iife",
    outdir: join(OUT, "assets"), entryNames: "[name]-[hash]", metafile: true, logLevel: "warning",
  });
  for (const [outPath, meta] of Object.entries(prepaint.metafile.outputs)) {
    if (meta.entryPoint) {
      rewrites.set(
        "js/app-shared/theme-prepaint.js",
        relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"),
      );
    }
  }

  // The six standalone-app entries, built as ONE splitting group.
  //
  // They used to be six separate esbuild calls, and the note that justified
  // that said a shared chunk "could only produce a chunk each page half-uses".
  // That was true while the apps shared no module. It stopped being true when
  // js/app-shared/ arrived: app-switcher.js and app-shortcuts.js are now run by
  // all six pages, and six separate builds meant six copies of them - about
  // 16 KiB of the same code, inlined once per app. `splitting` emits it once
  // and each entry imports it, which is what "shared" was supposed to mean.
  //
  // They are still kept out of the SPA's group above: they share nothing with
  // it, and folding them in would put game and workbench code inside the
  // dependency graph the service worker derives its shell list from.
  const appsResult = await esbuild.build({
    entryPoints: {
      arcade: join(SRC, "js/arcade/shell.js"),
      cron: join(SRC, "js/cron/cron-main.js"),
      crypto: join(SRC, "js/crypto/crypto-main.js"),
      json: join(SRC, "js/json/json-main.js"),
      diff: join(SRC, "js/diff/diff-main.js"),
      // /ucl and /worldcup keep everything else inline, so this one entry is
      // the only script either of them loads.
      "predictor-chrome": join(SRC, "js/app-shared/predictor-chrome.js"),
    },
    bundle: true,
    splitting: true,
    format: "esm",
    minify: true,
    sourcemap: true,
    target: ["es2022"],
    outdir: join(OUT, "assets"),
    entryNames: "[name]-[hash]",
    chunkNames: "app-chunk-[hash]",
    metafile: true,
    logLevel: "warning",
  });
  for (const [outPath, meta] of Object.entries(appsResult.metafile.outputs)) {
    if (outPath.endsWith(".map")) continue;
    if (!meta.entryPoint) continue;
    rewrites.set(
      relative(SRC, join(ROOT, meta.entryPoint)).replace(/\\/g, "/"),
      relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"),
    );
  }

  // Hunter (/hunter.html), a staff-only page, built apart from both groups
  // above: sharing the SPA's splitting group would re-cut its chunks and move
  // Hunter's weight into the SPA's budget, and it shares nothing with the
  // apps. One file, no splitting, so every byte it ships is named hunter-*.
  const hunterResult = await esbuild.build({
    entryPoints: { hunter: join(SRC, "js/hunter/hunter.js") },
    bundle: true,
    format: "esm",
    minify: true,
    sourcemap: true,
    target: ["es2022"],
    outdir: join(OUT, "assets"),
    entryNames: "[name]-[hash]",
    metafile: true,
    logLevel: "warning",
  });
  for (const [outPath, meta] of Object.entries(hunterResult.metafile.outputs)) {
    if (outPath.endsWith(".map") || !meta.entryPoint) continue;
    const src = relative(SRC, join(ROOT, meta.entryPoint)).replace(/\\/g, "/");
    if (src === "js/hunter/hunter.js") {
      rewrites.set(src, relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"));
    }
  }

  // Quant (/quant.html, ADR-035), the admin's research console: built apart
  // from every group above for Hunter's reasons - one file, no splitting, so
  // every byte it ships is named quant-* and counts against its own budget.
  const quantResult = await esbuild.build({
    entryPoints: { quant: join(SRC, "js/quant/main.js") },
    bundle: true,
    format: "esm",
    minify: true,
    sourcemap: true,
    target: ["es2022"],
    outdir: join(OUT, "assets"),
    entryNames: "[name]-[hash]",
    metafile: true,
    logLevel: "warning",
  });
  for (const [outPath, meta] of Object.entries(quantResult.metafile.outputs)) {
    if (outPath.endsWith(".map") || !meta.entryPoint) continue;
    const src = relative(SRC, join(ROOT, meta.entryPoint)).replace(/\\/g, "/");
    if (src === "js/quant/main.js") {
      rewrites.set(src, relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"));
    }
  }

  // --- CSS -----------------------------------------------------------------
  const cssAssets = new Set();
  for (const css of ["styles.css", "auth-modal.css", "fonts.css", "admin.css", "privacy.css", "app-chrome.css", "app-shared.css", "arcade.css", "cron.css", "crypto.css", "json.css", "diff.css", "hunter.css", "quant.css"]) {
    const result = await esbuild.build({
      entryPoints: [join(SRC, css)],
      bundle: true, minify: true, sourcemap: true,
      outdir: join(OUT, "assets"), entryNames: "[name]-[hash]",
      metafile: true, logLevel: "warning",
      loader: {
        ".woff2": "file",
        ".woff": "file",
        ".png": "file",
        ".jpg": "file",
        ".jpeg": "file",
        ".webp": "file",
        ".svg": "file",
        ".ico": "file",
      },
      assetNames: "[name]-[hash]",
    });
    for (const [outPath, meta] of Object.entries(result.metafile.outputs)) {
      if (outPath.endsWith(".map")) continue;
      if (meta.entryPoint) {
        rewrites.set(css, relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"));
        continue;
      }
      // Fonts and assets referenced via url() in CSS are hashed and emitted
      // alongside the stylesheet, and esbuild rewrites the url() references to
      // match. index.html preloads two of them by their source path, so those
      // have to be rewritten too - a preload pointing at the un-hashed copy
      // fetches the same font a second time and logs "preloaded but not used".
      for (const input of Object.keys(meta.inputs ?? {})) {
        const relInput = relative(SRC, join(ROOT, input)).replace(/\\/g, "/");
        cssAssets.add(relInput);
        rewrites.set(relInput, relative(OUT, join(ROOT, outPath)).replace(/\\/g, "/"));
      }
    }
  }

  // --- Static assets -------------------------------------------------------
  const copied = [];
  for (const rel of await walk(SRC)) {
    const ext = rel.slice(rel.lastIndexOf("."));
    if (!COPY_EXTENSIONS.has(ext)) continue;
    // Fonts and CSS-referenced assets ship as the hashed copies esbuild emitted next to stylesheets.
    const normalizedRel = rel.replace(/\\/g, "/");
    if (normalizedRel.startsWith("fonts/") || cssAssets.has(normalizedRel)) continue;

    const source = join(SRC, rel);
    const contents = await readFile(source);
    const outputRel = HASHED_COPY_EXTENSIONS.has(ext) ? hashedPath(rel, contents) : rel;
    const dest = join(OUT, outputRel);
    await mkdir(dirname(dest), { recursive: true });
    await cp(source, dest);
    copied.push(outputRel);

    if (outputRel !== rel) rewrites.set(rel, outputRel);
    if (outputRel !== rel && isStableAlias(normalizedRel)) {
      await cp(source, join(OUT, rel));
      copied.push(rel);
    }
  }
  // Vendored third-party scripts, copied verbatim: they are already minified
  // and their filenames are referenced from index.html unchanged.
  for (const rel of ["vendor/purify.min.js", "vendor/marked.min.js"]) {
    await mkdir(dirname(join(OUT, rel)), { recursive: true });
    await cp(join(SRC, rel), join(OUT, rel));
    copied.push(rel);
  }

  // --- Text references -----------------------------------------------------
  // Rewrite every HTML page that ships, not just index.html. This is required
  // because hashed image/PDF URLs can be referenced from the shareable pages.
  const textFiles = [
    "index.html",
    "manifest.json",
    ...(await walk(SRC)).filter((rel) => rel.endsWith(".html") && rel !== "index.html"),
  ].filter((rel, i, all) => all.indexOf(rel) === i && existsSync(join(SRC, rel)));

  for (const rel of textFiles) {
    let text = await readFile(join(SRC, rel), "utf8");
    const before = text;
    text = rewriteReferences(text, rewrites);
    if (rel === "index.html") {
      if (text === before) throw new Error("index.html: no asset references were rewritten");
    }
    // Like admin.html's entry: an unrewritten module path would 404 in dist/.
    if (rel === "hunter.html" && (text.includes("js/hunter/hunter.js") || !text.includes("assets/hunter-"))) {
      throw new Error("hunter.html: its entry point or stylesheet was not rewritten to the hashed build");
    }
    if (rel === "quant.html" && (text.includes("js/quant/main.js") || !text.includes("assets/quant-"))) {
      throw new Error("quant.html: its entry point or stylesheet was not rewritten to the hashed build");
    }
    if (rel.endsWith(".html")) text = stripLoopbackOrigins(rel, text);
    if (rel.endsWith(".html")) text = stripHtmlComments(text);
    await writeFile(join(OUT, rel), text);
  }

  for (const extra of [".htaccess"]) {
    if (existsSync(join(SRC, extra))) {
      await cp(join(SRC, extra), join(OUT, extra));
      copied.push(extra);
    }
  }

  // --- Service worker ------------------------------------------------------
  // Copied assets are content-hashed now, so a precache entry for one cannot be
  // written as a literal path - it has to be looked up. Throws rather than
  // returning undefined: a bad entry is otherwise invisible (see the check
  // below).
  const shellUrl = (rel) => {
    const out = rewrites.get(rel);
    if (!out) throw new Error(`sw.js: no build output for precache entry '${rel}'`);
    return `/${out}`;
  };

  // The precache list is generated from what was actually built, rather than
  // hand-maintained. The old list named 40 files by hand, which both defeated
  // the lazy-loading in main.js and made a single renamed file able to fail
  // `cache.addAll` and stop the worker installing at all.
  const shell = [
    "/",
    "/index.html",
    // Entry points, their static chunks, the stylesheets, and the two classic
    // scripts that run before them.
    ...[...shellChunks].map((p) => `/${relative(OUT, join(ROOT, p))}`),
    ...["js/app-logic.js", "js/theme-bootstrap.js", "styles.css", "auth-modal.css", "fonts.css"]
      .map((k) => rewrites.get(k))
      .filter(Boolean)
      .map((p) => `/${p}`),
    "/vendor/purify.min.js",
    "/vendor/marked.min.js",
    "/manifest.json",
    // The LCP image, and the only hashed static asset in the shell: the
    // landing portrait's studio face, which the card rests on at every width.
    // It has to stay the width index.html preloads - precaching a width the
    // page never requests costs the install a fetch and still leaves the real
    // LCP image cold. The outdoor face is behind a click, so it is not here.
    shellUrl("profile-cutout-back-380.webp"),
  ].filter((p, i, all) => !p.endsWith(".map") && all.indexOf(p) === i);

  // A precache URL with no file behind it is silent in production: the worker
  // adds each entry separately under Promise.allSettled specifically so one
  // 404 cannot fail the install, which also means one 404 reports nothing and
  // the shell just quietly loses a file. Fail the build instead.
  for (const url of shell) {
    if (url === "/") continue;
    if (!existsSync(join(OUT, url.slice(1)))) {
      throw new Error(`sw.js: precache URL '${url}' has no matching file in dist/`);
    }
  }

  const swSource = await readFile(join(SRC, "sw.js"), "utf8");
  // Version the worker from the bytes of every generated shipped file. This
  // means a change to an un-hashed metadata file or vendored script bumps the
  // worker even when the precache URL list itself is unchanged.
  const shippedFiles = (await walk(OUT))
    .filter((rel) => rel !== "sw.js")
    .sort();
  const shippedFingerprints = [];
  for (const rel of shippedFiles) {
    const contents = await readFile(join(OUT, rel));
    shippedFingerprints.push(`${rel}:${hash8(contents)}`);
  }
  const version = hash8(`${swSource}|${shippedFingerprints.join("|")}`).toLowerCase();

  const sw = swSource
    .replace(/const CACHE_NAME = '[^']*';/, `const CACHE_NAME = 'rj-portfolio-${version}';`)
    .replace(
      /const PRECACHE_URLS = \[[\s\S]*?\];/,
      `const PRECACHE_URLS = ${JSON.stringify(shell, null, 2)};`
    );
  if (sw === swSource) throw new Error("sw.js: CACHE_NAME or PRECACHE_URLS was not rewritten");
  await writeFile(join(OUT, "sw.js"), sw);

  // --- Report --------------------------------------------------------------
  const sizes = async (dir) => {
    let total = 0;
    for (const rel of await walk(dir)) total += (await stat(join(dir, rel))).size;
    return total;
  };
  console.log("Built dist/");
  for (const [from, to] of rewrites) console.log(`  ${from.padEnd(24)} -> ${to}`);
  console.log(`  ${copied.length} static files copied`);
  console.log(`  precache entries: ${shell.length} (was 40 hand-maintained)`);
  console.log(`  dist total: ${((await sizes(OUT)) / 1024 / 1024).toFixed(2)} MB`);

  // --- Budget --------------------------------------------------------------
  const assets = join(OUT, "assets");
  const byExtension = async (extension, include) => {
    let total = 0;
    for (const rel of await walk(assets)) {
      if (rel.endsWith(".map") || !rel.endsWith(extension) || !include(rel)) continue;
      total += (await stat(join(assets, rel))).size;
    }
    return total / 1024;
  };

  const overspent = [];
  const groups = [
    ["", BUDGETS_KIB, (rel) => !isHunterAsset(rel) && !isQuantAsset(rel)],
    ["hunter ", HUNTER_BUDGETS_KIB, isHunterAsset],
    ["quant ", QUANT_BUDGETS_KIB, isQuantAsset],
  ];
  for (const [group, budgets, include] of groups) {
    for (const [kind, ceiling] of Object.entries(budgets)) {
      const used = await byExtension(`.${kind}`, include);
      const share = ((used / ceiling) * 100).toFixed(0);
      console.log(
        `  ${`${group}${kind}`.toUpperCase().padEnd(10)} ${used.toFixed(1).padStart(7)} KiB` +
        ` of ${ceiling} KiB budget (${share}%)`
      );
      if (used > ceiling) overspent.push(`${group}${kind} is ${used.toFixed(1)} KiB, over its ${ceiling} KiB budget`);
    }
  }
  // The critical path is the precache shell: exactly what every visitor's
  // first load fetches, derived above from the static-import graph, so the two
  // cannot drift. The totals above cannot see a lazy module turning eager -
  // the bytes only move between chunks - and this can.
  const criticalKiB = async (extension) => {
    let total = 0;
    for (const url of shell) {
      if (url.endsWith(extension)) total += (await stat(join(OUT, url.slice(1)))).size;
    }
    return total / 1024;
  };
  for (const [kind, ceiling] of Object.entries(CRITICAL_BUDGETS_KIB)) {
    const used = await criticalKiB(`.${kind}`);
    const share = ((used / ceiling) * 100).toFixed(0);
    console.log(
      `  ${`critical ${kind}`.toUpperCase().padEnd(12)} ${used.toFixed(1).padStart(7)} KiB` +
      ` of ${ceiling} KiB budget (${share}%)`
    );
    if (used > ceiling) overspent.push(`critical ${kind} is ${used.toFixed(1)} KiB, over its ${ceiling} KiB budget`);
  }
  if (overspent.length > 0) {
    throw new Error(
      `Size budget exceeded:\n  ${overspent.join("\n  ")}\n` +
      "Trim the bundle, or raise BUDGETS_KIB / HUNTER_BUDGETS_KIB / QUANT_BUDGETS_KIB / CRITICAL_BUDGETS_KIB in scripts/build.mjs and say why in the commit."
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
