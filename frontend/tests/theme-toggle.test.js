import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

describe("Theme toggle (2-state binary toggle, light default)", () => {
  let dom;
  let themeModule;
  let instance = 0;

  beforeEach(async () => {
    dom = new JSDOM(
      `<!DOCTYPE html>
      <html>
        <head>
          <meta name="theme-color" content="#D88D31" />
        </head>
        <body>
          <button type="button" class="header-icon-btn js-only" id="theme-toggle"
            title="Theme: light. Switch to dark." aria-label="Theme: light. Switch to dark.">
            <i class="fas fa-sun" id="theme-icon" aria-hidden="true"></i>
          </button>
        </body>
      </html>`,
      { url: "https://rjasti.com/" },
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);

    themeModule = await import(`../js/theme.js?v=${++instance}`);
  });

  afterEach(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.sessionStorage;
    delete global.getComputedStyle;
  });

  it("defaults to light mode when nothing is stored", () => {
    assert.strictEqual(themeModule.readThemeMode(), "light");
    themeModule.initTheme();
    assert.strictEqual(dom.window.document.body.classList.contains("dark-theme"), false);
    assert.strictEqual(dom.window.document.documentElement.style.colorScheme, "light");

    const btn = dom.window.document.getElementById("theme-toggle");
    const icon = dom.window.document.getElementById("theme-icon");
    assert.strictEqual(btn.getAttribute("aria-label"), "Theme: light. Switch to dark.");
    assert.strictEqual(btn.getAttribute("title"), "Theme: light. Switch to dark.");
    assert.strictEqual(icon.className, "fas fa-sun");
  });

  it("treats an empty or unknown stored theme as unset, like readThemeMode", () => {
    dom.window.matchMedia = (query) => ({ matches: query === "(prefers-color-scheme: dark)" });
    for (const stale of ["", "auto"]) {
      dom.window.localStorage.setItem("theme", stale);
      themeModule.initTheme();
      assert.strictEqual(themeModule.readThemeMode(), "dark", `readThemeMode with "${stale}"`);
      assert.strictEqual(
        dom.window.document.body.classList.contains("dark-theme"),
        true,
        `initTheme with "${stale}" follows the OS, as the inline bootstrap does`,
      );
    }
  });

  it("cycles strictly between light and dark", () => {
    themeModule.initTheme();
    const btn = dom.window.document.getElementById("theme-toggle");
    const icon = dom.window.document.getElementById("theme-icon");

    // First click: light -> dark
    btn.click();
    assert.strictEqual(themeModule.readThemeMode(), "dark");
    assert.strictEqual(dom.window.localStorage.getItem("theme"), "dark");
    assert.strictEqual(dom.window.document.body.classList.contains("dark-theme"), true);
    assert.strictEqual(dom.window.document.documentElement.style.colorScheme, "dark");
    assert.strictEqual(btn.getAttribute("aria-label"), "Theme: dark. Switch to light.");
    assert.strictEqual(btn.getAttribute("title"), "Theme: dark. Switch to light.");
    assert.strictEqual(icon.className, "fas fa-moon");

    // Second click: dark -> light
    btn.click();
    assert.strictEqual(themeModule.readThemeMode(), "light");
    assert.strictEqual(dom.window.localStorage.getItem("theme"), "light");
    assert.strictEqual(dom.window.document.body.classList.contains("dark-theme"), false);
    assert.strictEqual(dom.window.document.documentElement.style.colorScheme, "light");
    assert.strictEqual(btn.getAttribute("aria-label"), "Theme: light. Switch to dark.");
    assert.strictEqual(btn.getAttribute("title"), "Theme: light. Switch to dark.");
    assert.strictEqual(icon.className, "fas fa-sun");

    // Third click: light -> dark again
    btn.click();
    assert.strictEqual(themeModule.readThemeMode(), "dark");
    assert.strictEqual(icon.className, "fas fa-moon");
  });

  it("honours stored dark preference on init", () => {
    dom.window.localStorage.setItem("theme", "dark");
    themeModule.initTheme();
    assert.strictEqual(dom.window.document.body.classList.contains("dark-theme"), true);
    assert.strictEqual(dom.window.document.documentElement.style.colorScheme, "dark");

    const btn = dom.window.document.getElementById("theme-toggle");
    const icon = dom.window.document.getElementById("theme-icon");
    assert.strictEqual(btn.getAttribute("aria-label"), "Theme: dark. Switch to light.");
    assert.strictEqual(icon.className, "fas fa-moon");
  });

  it("falls back safely to light mode when localStorage throws", () => {
    const throwingStorage = {
      getItem() {
        throw new Error("localStorage is blocked");
      },
      setItem() {
        throw new Error("localStorage is blocked");
      },
      removeItem() {
        throw new Error("localStorage is blocked");
      },
    };
    global.localStorage = throwingStorage;

    assert.strictEqual(themeModule.readThemeMode(), "light");
    assert.doesNotThrow(() => themeModule.initTheme());
    assert.strictEqual(dom.window.document.body.classList.contains("dark-theme"), false);
  });

  it("header markup ships matching light-default theme-toggle across index, admin, and hunter", () => {
    const parse = (file) => new JSDOM(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).window.document;
    const squash = (node) => node.outerHTML.replace(/\s+/g, " ").trim();

    const indexBtn = parse("index.html").getElementById("theme-toggle");
    const adminBtn = parse("admin.html").getElementById("theme-toggle");
    const hunterBtn = parse("hunter.html").getElementById("theme-toggle");

    assert.ok(indexBtn, "index.html has #theme-toggle");
    assert.ok(adminBtn, "admin.html has #theme-toggle");
    assert.ok(hunterBtn, "hunter.html has #theme-toggle");

    assert.strictEqual(squash(adminBtn), squash(indexBtn));
    assert.strictEqual(squash(hunterBtn), squash(indexBtn));

    assert.strictEqual(indexBtn.getAttribute("aria-label"), "Theme: light. Switch to dark.");
    assert.strictEqual(indexBtn.getAttribute("title"), "Theme: light. Switch to dark.");
    assert.strictEqual(indexBtn.querySelector("i").className, "fas fa-sun");
  });

  it("header places #theme-toggle before #nav-auth-container as the last header-action", () => {
    const parse = (file) => new JSDOM(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).window.document;
    for (const file of ["index.html", "admin.html", "hunter.html"]) {
      const doc = parse(file);
      const actions = [...doc.querySelectorAll("#header .header-actions > *")];
      const authIndex = actions.findIndex((el) => el.id === "nav-auth-container");
      const themeToggleIndex = actions.findIndex((el) => el.id === "theme-toggle");
      assert.ok(authIndex !== -1, `${file} has #nav-auth-container in header-actions`);
      assert.ok(themeToggleIndex !== -1, `${file} has #theme-toggle in header-actions`);
      assert.strictEqual(authIndex, actions.length - 1, `#nav-auth-container is the last child in ${file}`);
      assert.strictEqual(
        themeToggleIndex,
        authIndex - 1,
        `#theme-toggle is immediately before #nav-auth-container in ${file}`,
      );
    }
  });
});
