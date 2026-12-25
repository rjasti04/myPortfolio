// R5 and R8 (.claude/specs/2026-12-24-integration.md): every link to Admin
// names /admin/, the React app. The old page is gone, and /admin and
// /admin.html only reach the app through the live rules (a 301 to /admin,
// then Apache's slash), so a link left on either costs a redirect and points
// at a file that no longer ships.
//
// Scans the shipped sources that link to Admin: the SPA's modules and pages,
// its manifest and service worker, the browser extension and the three apps.
// Allowed: sw.js's bypass line, which keeps the old addresses off the
// portfolio's cache, and the Admin app's mapping of them onto its tabs.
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

const ALLOWED = new Set(["apps/admin/src/domain/addresses.ts"]);
/** The one line elsewhere allowed the old addresses: sw.js lets /admin,
 *  /admin/ and /admin.html through to the network. */
const SW_BYPASS = 'url.pathname === "/admin.html") return;';
const allowed = (path, line) => ALLOWED.has(path) || (path === "frontend/sw.js" && line.trim().endsWith(SW_BYPASS));

/** Each line of `text` that names an old address and is not allowed to. */
function offendersIn(path, text) {
  const out = [];
  text.split("\n").forEach((line, index) => {
    if (isOldAddress(line) && !allowed(path, line)) out.push(`${path}:${index + 1}: ${line.trim()}`);
  });
  return out;
}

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

  it("catches a planted link, in sw.js too, and lets only the bypass line through", () => {
    const bypass = readFileSync(join(ROOT, "frontend/sw.js"), "utf8")
      .split("\n")
      .find((line) => line.trim().endsWith(SW_BYPASS));
    assert.ok(bypass, "frontend/sw.js no longer bypasses /admin.html: update SW_BYPASS");
    assert.deepEqual(offendersIn("frontend/sw.js", bypass), []);
    assert.equal(offendersIn("frontend/js/auth-ui.js", `a.href = "/admin.html";\n${bypass}`).length, 2);
    assert.equal(offendersIn("frontend/sw.js", 'fetch("/admin");').length, 1);
    assert.deepEqual(offendersIn("apps/admin/src/domain/addresses.ts", 'const OLD = "/admin.html";'), []);
  });

  it("names /admin/, never /admin or /admin.html, in every shipped source", () => {
    const scanned = files();
    for (const must of [
      "frontend/js/auth-ui.js",
      "frontend/manifest.json",
      "frontend/sw.js",
      "extension/hunter/intake.js",
      "apps/admin/src/domain/addresses.ts",
      "apps/hunter/src/app/Shell.tsx",
      "apps/portfolio/src/features/account/AccountMenu.tsx",
    ])
      assert.ok(scanned.includes(must), `${must} is not scanned`);

    const offenders = [];
    for (const path of scanned) offenders.push(...offendersIn(path, readFileSync(join(ROOT, path), "utf8")));
    assert.deepEqual(offenders, [], "link to /admin/ instead");
  });
});

describe("the old Admin page (R8)", () => {
  // The build copies every file under frontend/ but tests/ into dist/, so a
  // page here would ship; scripts/tests/build.test.js checks dist/ itself.
  it("ships no file named admin.html, and the build has no Admin entry", () => {
    const pages = readdirSync(join(ROOT, "frontend"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name === "admin.html")
      .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)));
    assert.deepEqual(pages, [], "the old Admin page is gone; /admin/ is the React app");
    const build = readFileSync(join(ROOT, "scripts/build.mjs"), "utf8");
    assert.doesNotMatch(build, /js\/admin\.js/, "scripts/build.mjs still builds the old page's entry");
  });
});
