// R4 and R7 (.claude/specs/2026-12-24-integration.md): every link to Hunter
// names /hunter/, the React app. The old page is gone, and /hunter.html only
// reaches the app through the live .htaccess's 301, so a link left on the old
// address costs a redirect and points at a file that no longer ships.
//
// Scans the shipped sources that link to Hunter: the SPA's modules, pages,
// service worker and manifest, the browser extension and the Admin and
// Portfolio apps. No file may name the old address but the service worker's
// bypass line, which keeps a request for it off the portfolio's cache.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The old address as a link writes it: after a slash or a quote, so prose
 *  such as "admin.html and hunter.html carry ..." in a comment is not one. */
const OLD_ADDRESS = /[/"'`]hunter\.html\b/;

const SOURCES = [
  { dir: "frontend/js", ext: /\.js$/ },
  { dir: "frontend", ext: /\.(html|json|js)$/, flat: true },
  { dir: "extension/hunter", ext: /\.(js|html|json)$/ },
  { dir: "apps/admin/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
  { dir: "apps/portfolio/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
];

/** The one line allowed the old address: sw.js lets /hunter, /hunter/ and
 *  /hunter.html through to the network. */
const SW_BYPASS = 'url.pathname === "/hunter.html") return;';
const allowed = (path, line) => path === "frontend/sw.js" && line.trim().endsWith(SW_BYPASS);

/** Each line of `text` that names the old address and is not allowed to. */
function offendersIn(path, text) {
  const out = [];
  text.split("\n").forEach((line, index) => {
    if (OLD_ADDRESS.test(line) && !allowed(path, line)) out.push(`${path}:${index + 1}: ${line.trim()}`);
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

describe("links to Hunter (R4)", () => {
  it("recognises the old address in a link and not in prose", () => {
    for (const link of ['href="/hunter.html"', "`${origin}/hunter.html?${params}`", '"hunter.html#jobs"'])
      assert.match(link, OLD_ADDRESS, link);
    for (const prose of ["admin.html and hunter.html also carry it", '"/hunter/"', "/hunter.htmlx"])
      assert.doesNotMatch(prose, OLD_ADDRESS, prose);
  });

  it("catches a planted link, in sw.js too, and lets only the bypass line through", () => {
    const bypass = readFileSync(join(ROOT, "frontend/sw.js"), "utf8")
      .split("\n")
      .find((line) => line.trim().endsWith(SW_BYPASS));
    assert.ok(bypass, "frontend/sw.js no longer bypasses /hunter.html: update SW_BYPASS");
    assert.deepEqual(offendersIn("frontend/sw.js", bypass), []);
    assert.equal(offendersIn("frontend/js/auth-ui.js", `a.href = "/hunter.html";\n${bypass}`).length, 2);
    assert.equal(offendersIn("frontend/sw.js", 'fetch("/hunter.html");').length, 1);
  });

  it("names /hunter/, never /hunter.html, in every shipped source", () => {
    const scanned = files();
    for (const must of [
      "frontend/js/auth-ui.js",
      "frontend/manifest.json",
      "frontend/sw.js",
      "extension/hunter/intake.js",
      "apps/portfolio/src/features/account/AccountMenu.tsx",
    ])
      assert.ok(scanned.includes(must), `${must} is not scanned`);
    assert.ok(
      scanned.some((path) => path.startsWith("apps/admin/src/")),
      "apps/admin/src is not scanned",
    );

    const offenders = [];
    for (const path of scanned) offenders.push(...offendersIn(path, readFileSync(join(ROOT, path), "utf8")));
    assert.deepEqual(offenders, [], "link to /hunter/ instead");
  });
});

describe("the manifest's share target", () => {
  // Moved from hunter-share.test.js when the old page went: the installed
  // share target opens the React app.
  it("declares the share target", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "frontend/manifest.json"), "utf8"));
    assert.deepEqual(manifest.share_target, {
      action: "/hunter/",
      method: "GET",
      params: { title: "title", text: "text", url: "url" },
    });
  });
});
