// R5 (.claude/specs/2026-12-24-integration.md): every link to Admin names
// /admin/, the React app. The old page still ships until its removal PR, and
// /admin and /admin.html only reach the app through the live rules (a 301 to
// /admin, then Apache's slash), so a link left on either costs a redirect.
//
// Scans the shipped sources that link to Admin: the SPA's modules and pages,
// its manifest and service worker, the browser extension and the three apps.
// Allowed: the old Hunter page (frontend/hunter.html, frontend/js/hunter/),
// which its removal PR deletes; sw.js's bypass of the old addresses; and the
// Admin app's mapping of them onto its tabs.
//
// Not a link to Admin: the API's /api/admin/..., the Admin app's API paths
// (/admin/users, a path under the API base), the SPA's own /admin.css and
// /js/admin-*.js, and a file named in prose (frontend/admin.html).

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Where a link starts: a quote, a paren, `=`, a template's `}`, or an origin. */
const START = String.raw`(?:^|["'\x60(=}]|https?://[^/\s"'\x60]+)`;
/** /admin with nothing after it but a quote, a fragment or a query. */
const BARE = new RegExp(String.raw`${START}/admin(?=$|["'\x60#?)])`);
/** /admin.html, or admin.html written as a relative href. */
const PAGE = new RegExp(String.raw`${START}/admin\.html\b|["']admin\.html\b`);

const isOldAddress = (line) => BARE.test(line) || PAGE.test(line);

const SOURCES = [
  { dir: "frontend/js", ext: /\.js$/ },
  { dir: "frontend", ext: /\.(html|json|js)$/, flat: true },
  { dir: "extension/hunter", ext: /\.(js|html|json)$/ },
  { dir: "apps/admin/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
  { dir: "apps/hunter/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
  { dir: "apps/portfolio/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
];

const ALLOWED = new Set(["frontend/hunter.html", "apps/admin/src/domain/addresses.ts"]);
const ALLOWED_DIRS = ["frontend/js/hunter/"];
/** Files where only some lines may name the old addresses. */
const ALLOWED_LINES = { "frontend/sw.js": /url\.pathname === "\/admin(\.html)?"/ };

const allowed = (path) => ALLOWED.has(path) || ALLOWED_DIRS.some((dir) => path.startsWith(dir));

function files() {
  const out = [];
  for (const { dir, ext, flat } of SOURCES) {
    const abs = join(ROOT, dir);
    assert.ok(existsSync(abs), `${dir} is missing: the scan would pass by reading nothing`);
    for (const entry of readdirSync(abs, { recursive: !flat, withFileTypes: true })) {
      if (!entry.isFile() || !ext.test(entry.name)) continue;
      const path = relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join("/");
      if (path.includes("/node_modules/")) continue;
      out.push(path);
    }
  }
  return out;
}

describe("links to Admin (R5)", () => {
  it("recognises the old addresses in a link and nothing else", () => {
    for (const link of [
      'href="/admin"',
      "adminLink.href = '/admin';",
      "<MenuLink href={`/admin`}>",
      "`${origin}/admin`",
      '"https://rjasti.com/admin"',
      'href="/admin#users"',
      'href="/admin?x=1"',
      'href="/admin.html"',
      'href="/admin.html#logs"',
      'href="admin.html#theme"',
      "window.open('https://rjasti.com/admin.html')",
    ])
      assert.ok(isOldAddress(link), link);
    for (const other of [
      'href="/admin/"',
      'href="/admin/users"',
      'request("/admin/users?limit=50")',
      "`/admin/logs?${query}`",
      '"/api/admin/analytics/overview"',
      "`${base}/api/admin/theme`",
      '<link rel="stylesheet" href="/admin.css">',
      '<script type="module" src="/js/admin-ui.js"></script>',
      "(see frontend/admin.html)",
      "admin.html and hunter.html also carry it",
      "`admin.html`'s window buttons",
      '"/administrator"',
      '"/admin.htmlx"',
    ])
      assert.ok(!isOldAddress(other), other);
  });

  it("names /admin/, never /admin or /admin.html, in every shipped source", () => {
    const scanned = files();
    for (const must of [
      "frontend/js/auth-ui.js",
      "frontend/js/admin.js",
      "frontend/admin.html",
      "frontend/manifest.json",
      "frontend/sw.js",
      "extension/hunter/intake.js",
      "apps/admin/src/domain/addresses.ts",
      "apps/hunter/src/app/Shell.tsx",
      "apps/portfolio/src/features/account/AccountMenu.tsx",
    ])
      assert.ok(scanned.includes(must), `${must} is not scanned`);

    const offenders = [];
    for (const path of scanned) {
      if (allowed(path)) continue;
      const lineAllowed = ALLOWED_LINES[path];
      readFileSync(join(ROOT, path), "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (lineAllowed?.test(line)) return;
          if (isOldAddress(line)) offenders.push(`${path}:${index + 1}: ${line.trim()}`);
        });
    }
    assert.deepEqual(offenders, [], "link to /admin/ instead");
  });
});
