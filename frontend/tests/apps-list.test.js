// The Apps page is a list of pages built somewhere else: the seven apps are React
// pages under apps/shelf/ (ADR-041), and they carry their own copy of this list,
// because an app may not import from frontend/ (ADR-039). A tile whose page does not
// ship, or a name that drifted, shows up nowhere but in these.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.join(__dirname, "..");
const SHELF = path.join(__dirname, "../../apps/shelf");
const read = (name) => fs.readFileSync(path.join(FRONTEND, name), "utf8");

const tiles = [...new JSDOM(read("index.html")).window.document.querySelectorAll("a.app-tile")].map((tile) => ({
  href: tile.getAttribute("href"),
  name: tile.querySelector(".app-tile-title").textContent,
}));
/** What the apps' own menu lists. */
const listed = [
  ...fs.readFileSync(path.join(SHELF, "src/shell/apps.ts"), "utf8").matchAll(/\{ id: "([^"]+)", name: "([^"]+)" \}/g),
].map(([, id, name]) => ({ href: `/${id}`, name }));

// R55 (.claude/specs/2026-11-28-quant.md): Quant is the admin's console, so neither the
// Apps page nor the apps' own menu may list it.
test("neither the Apps page nor the apps' menu lists Quant", () => {
  assert.ok(tiles.length > 0 && listed.length > 0, "a list was not read");
  assert.deepEqual(
    [...tiles, ...listed].filter((app) => /quant/i.test(`${app.href} ${app.name}`)),
    [],
  );
  assert.doesNotMatch(read("index.html"), /href="\/quant(\.html)?"/);
});

test("the apps' menu lists the Apps page's tiles, in its order and under its names", () => {
  assert.deepEqual(listed, tiles);
});

test("every app listed is a page the shelf builds, and only the shelf", () => {
  for (const { href } of listed) {
    const page = `${href.slice(1)}.html`;
    assert.ok(fs.existsSync(path.join(SHELF, page)), `${href} is listed, and apps/shelf/${page} does not exist`);
    // With both, the release would refuse the clash.
    assert.ok(!fs.existsSync(path.join(FRONTEND, page)), `frontend/${page} is still there as well`);
  }
});

// U12 / APP-7: a page flashed dark before applying a saved light theme, and the
// system default falls back to light unless dark is matched.
test("the pre-paint script applies the saved theme, or the system's", () => {
  const source = read("js/theme-prepaint.js");
  const run = ({ stored, systemDark, blocked = false, noMatchMedia = false }) => {
    const dom = new JSDOM('<!doctype html><html data-theme="dark"><head></head></html>', {
      runScripts: "outside-only",
      url: "https://rjasti.com/privacy",
    });
    if (blocked) {
      Object.defineProperty(dom.window, "localStorage", {
        get() {
          throw new Error("blocked");
        },
      });
    } else if (stored) {
      dom.window.localStorage.setItem("theme", stored);
    }
    dom.window.matchMedia = noMatchMedia
      ? undefined
      : (query) => ({ matches: query === "(prefers-color-scheme: dark)" && Boolean(systemDark) });
    dom.window.eval(source);
    return dom.window.document.documentElement.getAttribute("data-theme");
  };
  assert.equal(run({ stored: "light", systemDark: true }), "light");
  assert.equal(run({ stored: "dark", systemDark: false }), "dark");
  assert.equal(run({ stored: "bogus", systemDark: false }), "light");
  assert.equal(run({ stored: "bogus", systemDark: true }), "dark");
  assert.equal(run({ blocked: true, systemDark: false }), "light");
  assert.equal(run({ blocked: true, systemDark: true }), "dark");
  assert.equal(run({ blocked: true, noMatchMedia: true }), "light");
  assert.match(read("privacy.html"), /<script src="js\/theme-prepaint\.js"><\/script>/);
});

test("every icon a page names is one the vendored font carries", () => {
  // An icon the font lacks renders as blank space, with no error.
  const vendored = new Set([...read("fonts.css").matchAll(/^\.(fa-[a-z0-9-]+)::before/gm)].map((m) => m[1]));
  for (const file of ["index.html", "privacy.html"]) {
    const named = [...read(file).matchAll(/class="fa[sb]? (fa-[a-z0-9-]+)/g)].map((m) => m[1]);
    assert.ok(named.length > 0, `no icon was read in ${file}`);
    for (const icon of new Set(named)) {
      assert.ok(vendored.has(icon), `${file} uses ${icon}, which fonts.css does not carry`);
    }
  }
});
