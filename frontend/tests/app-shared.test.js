// Cover for the two modules every standalone app here runs: the header app
// switcher and the `?` shortcuts sheet. (/cron, /crypto, /diff and /json are
// React pages with a header of their own, tested in apps/shelf/.)
//
// Their failure mode is invisible: a switcher that quietly lists six apps, or a
// sheet that lists a key nothing is bound to. Those are what these assert.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

import { initAppSwitcher, APPS } from "../js/app-shared/app-switcher.js";
import { initAppShortcuts } from "../js/app-shared/app-shortcuts.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
/** The apps rebuilt in React, served beside these (ADR-041). */
const SHELF = path.join(__dirname, "../../apps/shelf");
/** The apps that still run js/app-shared/. */
const HERE = APPS.filter((app) => fs.existsSync(path.join(__dirname, "..", `${app.id}.html`)));

/** The seven apps the shelf lists, from the shelf itself. */
const SHELF_HREFS = [...read("index.html").matchAll(/<a class="app-tile[^"]*"[^>]*href="([^"]+)"/g)].map((m) => m[1]);

function mount(page, url) {
  const dom = new JSDOM(read(page), { url, pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  return dom;
}

const key = (dom, init) =>
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, ...init }));

// R55 (.claude/specs/2026-11-28-quant.md): Quant is the admin's console, so
// neither the public switcher nor the shelf it mirrors may list it.
test("the public app switcher and the shelf never list Quant", () => {
  assert.equal(
    APPS.some((app) => /quant/i.test(`${app.id} ${app.href} ${app.name}`)),
    false,
  );
  assert.equal(
    SHELF_HREFS.some((href) => /quant/i.test(href)),
    false,
  );
  assert.doesNotMatch(read("index.html"), /href="\/quant(\.html)?"/);
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppSwitcher({ current: "arcade", doc: dom.window.document });
  const hrefs = [...dom.window.document.querySelectorAll(".app-switcher-item")].map((item) =>
    item.getAttribute("href"),
  );
  assert.ok(hrefs.length > 0, "the switcher rendered");
  assert.equal(
    hrefs.some((href) => /quant/i.test(href)),
    false,
  );
});

test("the switcher lists every app the shelf does, in its order, and no others", () => {
  assert.deepEqual(
    APPS.map((app) => app.href),
    SHELF_HREFS,
    "the switcher and the shelf have drifted apart",
  );
});

test("the switcher marks exactly one entry as current", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppSwitcher({ current: "arcade", doc: dom.window.document });

  const items = dom.window.document.querySelectorAll(".app-switcher-item");
  // Seven apps, plus Portfolio home and All apps.
  assert.equal(items.length, APPS.length + 2);

  const current = dom.window.document.querySelectorAll('.app-switcher-item[aria-current="page"]');
  assert.equal(current.length, 1);
  assert.equal(current[0].getAttribute("href"), "/arcade");
});

test("the Back link survives - it was one press and it stays one press", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppSwitcher({ current: "arcade", doc: dom.window.document });

  const back = dom.window.document.querySelector(".back-btn");
  assert.ok(back, "the back control was replaced rather than kept");
  assert.equal(back.getAttribute("href"), "/");
  assert.equal(back.parentElement.className, "app-switcher");
});

test("the menu opens, closes on Escape, and returns focus to its trigger", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  const switcher = initAppSwitcher({ current: "arcade", doc: dom.window.document });
  const d = dom.window.document;
  const trigger = d.getElementById("app-switcher-trigger");
  const menu = d.getElementById("app-switcher-menu");

  assert.equal(menu.hidden, true);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");

  switcher.open();
  assert.equal(menu.hidden, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");

  menu.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(menu.hidden, true);
  assert.equal(d.activeElement, trigger, "focus was left inside a closed menu");
});

test("every app the switcher lists is a page that actually ships", () => {
  for (const app of APPS) {
    const file = `${app.href.replace(/^\//, "")}.html`;
    // One page or the other: with both, the release would refuse the clash.
    const homes = [path.join(__dirname, ".."), SHELF].filter((dir) => fs.existsSync(path.join(dir, file)));
    assert.equal(homes.length, 1, `${app.href} is listed, and ${file} exists in ${homes.length} places`);
  }
});

// The React pages carry their own copy of the list, since an app may not import
// JavaScript from frontend/ (ADR-039).
test("the redesigned apps list the same shelf under the same names", () => {
  const source = fs.readFileSync(path.join(SHELF, "src/shell/apps.ts"), "utf8");
  const listed = [...source.matchAll(/\{ id: "([^"]+)", name: "([^"]+)" \}/g)].map(([, id, name]) => ({ id, name }));
  assert.deepEqual(
    listed,
    APPS.map(({ id, name }) => ({ id, name })),
  );
});

test("the shortcuts sheet is generated from the bindings, not written beside them", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  const sheet = initAppShortcuts({
    tabs: ".navigation-tabs .tab-btn",
    extra: [
      { keys: ["j"], label: "Next change", run: () => {} },
      { keys: ["k"], label: "Previous change", run: () => {} },
    ],
    doc: dom.window.document,
  });

  const rows = dom.window.document.querySelectorAll(".shortcuts-list dt");
  // Every registered binding, plus Esc and `?` which this module owns.
  assert.equal(rows.length, sheet.shortcuts.length + 2);

  const labels = [...dom.window.document.querySelectorAll(".shortcuts-list dd")].map((d) => d.textContent);
  assert.ok(labels.includes("Next change"), "a bound key is missing from the sheet");
  assert.ok(labels.includes("Show or hide this sheet"));
});

test("`?` opens and closes the sheet; Escape closes it", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppShortcuts({ doc: dom.window.document });
  const panel = dom.window.document.getElementById("shortcuts-sheet");

  assert.equal(panel.hidden, true);
  key(dom, { key: "?" });
  assert.equal(panel.hidden, false);
  key(dom, { key: "Escape" });
  assert.equal(panel.hidden, true);
});

test("shortcuts stay out of the way while you are typing", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppShortcuts({ doc: dom.window.document });
  const d = dom.window.document;
  const panel = d.getElementById("shortcuts-sheet");

  const field = d.body.appendChild(d.createElement("textarea"));
  field.focus();
  field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "?", bubbles: true }));
  assert.equal(panel.hidden, true, "`?` opened the sheet from inside a textarea");

  // And a modifier combination is the browser's, not ours.
  key(dom, { key: "?", metaKey: true });
  assert.equal(panel.hidden, true);
});

test("a digit switches tab", () => {
  const dom = mount("ucl.html", "https://rjasti.com/ucl");
  initAppShortcuts({ tabs: ".navigation-tabs .tab-btn", doc: dom.window.document });

  let clicked = null;
  for (const btn of dom.window.document.querySelectorAll(".navigation-tabs .tab-btn")) {
    btn.addEventListener("click", () => {
      clicked = btn.id;
    });
  }

  key(dom, { key: "3" });
  const third = dom.window.document.querySelectorAll(".navigation-tabs .tab-btn")[2];
  assert.equal(clicked, third.id, "3 should reach the third tab");
});

test("suppress hands the keyboard back to the app entirely", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  let playing = false;
  initAppShortcuts({ suppress: () => playing, doc: dom.window.document });
  const panel = dom.window.document.getElementById("shortcuts-sheet");

  key(dom, { key: "?" });
  assert.equal(panel.hidden, false);

  // A game starts while the sheet is up: the sheet gets out of the way rather
  // than answering Escape alongside the shell.
  playing = true;
  key(dom, { key: "Escape" });
  assert.equal(panel.hidden, true);

  key(dom, { key: "?" });
  assert.equal(panel.hidden, true, "the sheet opened while the app owned the keyboard");
});

test("a documentation-only entry is listed and binds nothing", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppShortcuts({
    extra: [{ keys: ["Esc"], label: "Pause, resume, or leave a game" }],
    doc: dom.window.document,
  });

  const labels = [...dom.window.document.querySelectorAll(".shortcuts-list dd")].map((d) => d.textContent);
  assert.ok(labels.includes("Pause, resume, or leave a game"));
  // No `run`, so nothing throws when the key arrives.
  assert.doesNotThrow(() => key(dom, { key: "Esc" }));
});

test("every app links the stylesheet the shared chrome is drawn with", () => {
  assert.ok(HERE.length > 0, "no page was read");
  for (const app of HERE) {
    const markup = read(`${app.href.replace(/^\//, "")}.html`);
    assert.match(markup, /href="app-shared\.css"/, `${app.href} runs js/app-shared/ but does not link app-shared.css`);
  }
});

test("app-shared.css names only the seven-token chrome contract", () => {
  const css = read("app-shared.css");
  const tokens = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  const allowed = new Set([
    "--chrome-bg",
    "--chrome-border",
    "--chrome-text",
    "--chrome-muted",
    "--chrome-accent",
    "--chrome-action-bg",
    "--chrome-action-hover",
  ]);
  for (const token of tokens) {
    assert.ok(allowed.has(token), `${token} is not in the chrome contract, so it will be undefined on some app`);
  }
  // And every app publishes all of them.
  for (const app of HERE) {
    const file = app.href.replace(/^\//, "");
    const source = fs.existsSync(path.join(__dirname, "..", `${file}.css`))
      ? read(`${file}.css`)
      : read(`${file}.html`);
    for (const token of tokens) {
      assert.match(source, new RegExp(`${token}:`), `${file} never defines ${token}`);
    }
  }
});

/* --- Codebase review section 4: focus and semantics ----------------------- */

// U6 (3): aria-modal="true" with nothing keeping Tab inside.
test("the shortcuts sheet keeps Tab inside itself", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  initAppShortcuts({ doc: dom.window.document });
  const d = dom.window.document;
  const panel = d.getElementById("shortcuts-sheet");

  key(dom, { key: "?" });
  assert.equal(panel.hidden, false);
  const tab = (shiftKey) =>
    d.activeElement.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
    );
  assert.equal(tab(false), false, "Tab from the last control is taken back");
  assert.ok(panel.contains(d.activeElement));
  assert.equal(tab(true), false, "and so is Shift+Tab from the first");
  assert.ok(panel.contains(d.activeElement));
});

// U6 (4): role="menu" promised arrow keys and a single Tab stop it never had.
test("the Apps switcher is a disclosure of links, not an ARIA menu", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  const switcher = initAppSwitcher({ current: "arcade", doc: dom.window.document });
  const d = dom.window.document;
  const menu = d.getElementById("app-switcher-menu");

  assert.equal(menu.tagName, "NAV");
  assert.equal(d.querySelector('[role="menu"], [role="menuitem"]'), null);
  assert.equal(d.getElementById("app-switcher-trigger").hasAttribute("aria-haspopup"), false);
  switcher.open();
  assert.equal(d.activeElement, menu.querySelector("a"), "opening moves focus to the first link");
});

// U11: arcade had no <main>; a control's name has to contain what it shows (WCAG 2.5.3).
test("/arcade has one top-level heading and a main landmark", () => {
  const d = new JSDOM(read("arcade.html")).window.document;
  assert.equal(d.querySelectorAll("h1").length, 1);
  assert.equal(d.querySelectorAll("main").length, 1);
});

// Weekly audit 20261122-U4.
test("/arcade opens with a skip link to its main landmark", () => {
  const d = new JSDOM(read("arcade.html")).window.document;
  const first = d.body.querySelector("a[href], button, input, select, textarea, [tabindex]");
  assert.equal(first?.className, "skip-link", "the skip link is the first Tab stop");
  assert.equal(first.getAttribute("href"), "#main-content");
  assert.equal(first.textContent.trim(), "Skip to main content");
  const main = d.getElementById("main-content");
  assert.equal(main?.tagName, "MAIN", "#main-content is the main landmark");
  assert.equal(main.getAttribute("tabindex"), "-1", "main can take focus");
});

test("the skip link moves focus to main and leaves the hash route alone", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade#snake");
  try {
    let hashChanges = 0;
    dom.window.addEventListener("hashchange", () => {
      hashChanges += 1;
    });
    initAppSwitcher({ current: "arcade", doc: dom.window.document });
    const link = dom.window.document.querySelector("a.skip-link");
    link.click();
    assert.equal(dom.window.document.activeElement.id, "main-content");
    assert.equal(dom.window.location.hash, "#snake", "the game in the hash is untouched");
    assert.equal(hashChanges, 0);
  } finally {
    dom.window.close();
  }
});

test("a labelled control's name contains the words on it", () => {
  const d = new JSDOM(read("arcade.html")).window.document;
  for (const label of d.querySelectorAll(".action-label, .back-label-long, .back-label-short")) {
    const control = label.closest("[aria-label]");
    if (!control) continue;
    const name = control.getAttribute("aria-label").toLowerCase();
    assert.ok(
      name.includes(label.textContent.trim().toLowerCase()),
      `"${control.getAttribute("aria-label")}" does not contain "${label.textContent.trim()}"`,
    );
  }
});

// U12: arcade's Back link lacked .back-btn, so the switcher silently mounted
// nothing there; the trigger it mounts needs arcade's own styling.
test("/arcade gets the Apps switcher, styled in its own vocabulary", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  const switcher = initAppSwitcher({ current: "arcade", doc: dom.window.document });
  assert.ok(switcher, "initAppSwitcher found no Back control on /arcade");
  assert.equal(dom.window.document.querySelector(".back-btn").getAttribute("href"), "/");
  assert.match(read("arcade.css"), /\.app-switcher-trigger\s*\{/);
});

// U12 / APP-7: a page flashed dark before applying a saved light theme, and the
// system default falls back to light unless dark is matched.
test("the pre-paint script applies the saved theme, or the system's", () => {
  const source = read("js/app-shared/theme-prepaint.js");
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
  assert.match(read("privacy.html"), /<script src="js\/app-shared\/theme-prepaint\.js"><\/script>/);
});

// No visible ? button in any app header: the sheet is reached by the `?` key
// alone, built once per document, and restores focus on close.
test("the sheet injects no header button; ? still opens it once", () => {
  const dom = mount("arcade.html", "https://rjasti.com/arcade");
  const d = dom.window.document;
  initAppShortcuts({ doc: d });
  initAppShortcuts({ doc: d });
  assert.equal(d.querySelector("#shortcuts-trigger-btn, .shortcuts-trigger"), null);
  assert.equal(d.querySelectorAll("#shortcuts-sheet").length, 1);

  const back = d.querySelector(".back-btn");
  const sheet = d.getElementById("shortcuts-sheet");
  back.focus();
  key(dom, { key: "?" });
  assert.equal(sheet.hidden, false);
  assert.equal(d.activeElement?.classList.contains("shortcuts-close"), true);
  key(dom, { key: "Escape" });
  assert.equal(sheet.hidden, true);
  assert.equal(d.activeElement, back);
});

// R9 (APP-2): the reduced-motion rule lives once, in the sheet every app links (tested above).
test("the shared sheet honours reduced motion", () => {
  assert.match(read("app-shared.css"), /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
});

test("every icon the apps ask for is one the vendored font actually carries", () => {
  // An unvendored class renders as blank space with no error. /ucl and /worldcup
  // load Font Awesome from cdnjs: the standing exception in AGENTS.md.
  const vendored = new Set([...read("fonts.css").matchAll(/^\.(fa-[a-z0-9-]+)::before/gm)].map((m) => m[1]));
  for (const file of ["arcade.html", "js/app-shared/app-switcher.js", "js/app-shared/app-shortcuts.js"]) {
    const used = new Set([...read(file).matchAll(/\bfa-[a-z0-9-]+/g)].map((m) => m[0]));
    for (const icon of used) {
      if (["fa-solid", "fa-regular", "fa-brands"].includes(icon)) continue;
      assert.ok(vendored.has(icon), `${file} uses ${icon}, which fonts.css does not carry`);
    }
  }
});
