// R4 (.claude/specs/2026-12-24-integration.md): every link to Hunter names
// /hunter/, the React app. The old page still ships until its removal PR, and
// /hunter.html only reaches the app through the live .htaccess's 301, so a
// link left on the old address costs a redirect and keeps the old page alive.
//
// Scans the shipped sources that link to Hunter: the SPA's modules and pages,
// its manifest, the browser extension and the Admin app. The old page itself
// (frontend/hunter.html) and its modules (frontend/js/hunter/) are the only
// files allowed to name it; both go in the removal PR.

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
  { dir: "frontend", ext: /\.(html|json)$/, flat: true },
  { dir: "extension/hunter", ext: /\.(js|html|json)$/ },
  { dir: "apps/admin/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
  { dir: "apps/portfolio/src", ext: /\.(ts|tsx|js|json|html|css)$/ },
];

const ALLOWED = new Set(["frontend/hunter.html"]);
const ALLOWED_DIRS = ["frontend/js/hunter/"];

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

describe("links to Hunter (R4)", () => {
  it("recognises the old address in a link and not in prose", () => {
    for (const link of ['href="/hunter.html"', "`${origin}/hunter.html?${params}`", '"hunter.html#jobs"'])
      assert.match(link, OLD_ADDRESS, link);
    for (const prose of ["admin.html and hunter.html also carry it", '"/hunter/"', "/hunter.htmlx"])
      assert.doesNotMatch(prose, OLD_ADDRESS, prose);
  });

  it("names /hunter/, never /hunter.html, in every shipped source but the old page", () => {
    const scanned = files();
    for (const must of [
      "frontend/js/auth-ui.js",
      "frontend/manifest.json",
      "extension/hunter/intake.js",
      "apps/portfolio/src/features/account/AccountMenu.tsx",
    ])
      assert.ok(scanned.includes(must), `${must} is not scanned`);
    assert.ok(
      scanned.some((path) => path.startsWith("apps/admin/src/")),
      "apps/admin/src is not scanned",
    );

    const offenders = [];
    for (const path of scanned) {
      if (allowed(path)) continue;
      readFileSync(join(ROOT, path), "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (OLD_ADDRESS.test(line)) offenders.push(`${path}:${index + 1}: ${line.trim()}`);
        });
    }
    assert.deepEqual(offenders, [], "link to /hunter/ instead");
  });
});
