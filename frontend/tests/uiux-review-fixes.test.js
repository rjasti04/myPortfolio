// Cover for the 2026-12-11 UI/UX review fixes
// (spec .claude/specs/2026-12-11-uiux-review-fixes.md, R1-R20).
//
// Two behaviours run for real: the chat button's first click, which used to
// load the chat and do nothing else, and the auth forms' wording for a dropped
// connection. The rest are stylesheet rules, read the way the cascade reads
// them: rule by rule, inside the at-rule that holds each one. A layout fix that
// quietly goes back to its old value keeps rendering, so the value is the
// thing to hold.
//
// Imports the real main.js, as sw-update.test.js does. Its boot waits for
// DOMContentLoaded, which has already fired by the time a JSDOM exists, so only
// the module-level wiring and the exported helpers run here.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Split on `sep` outside parentheses and quotes. */
function splitTop(text, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
    } else if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** Every style rule, with its selector list, declarations and enclosing at-rules. */
function parse(css) {
  const rules = [];
  const stack = [];
  let i = 0;
  let start = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "{") {
      const prelude = css.slice(start, i).trim();
      if (prelude.startsWith("@")) {
        stack.push(prelude);
        start = ++i;
        continue;
      }
      let depth = 1;
      let j = i + 1;
      while (depth && j < css.length) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") depth--;
        j++;
      }
      const decls = new Map();
      for (const d of splitTop(css.slice(i + 1, j - 1), ";")) {
        const k = d.indexOf(":");
        if (k > 0)
          decls.set(
            d.slice(0, k).trim(),
            d
              .slice(k + 1)
              .trim()
              .replace(/\s+/g, " "),
          );
      }
      rules.push({
        selectors: splitTop(prelude, ",").map((s) => s.trim().replace(/\s+/g, " ")),
        decls,
        at: stack.join(" | "),
      });
      start = i = j;
      continue;
    }
    if (ch === "}") {
      stack.pop();
      start = ++i;
      continue;
    }
    if (ch === ";") start = i + 1;
    i++;
  }
  return rules;
}

/** The last value `prop` is given for `selector` in the `at` context ("" = top level). */
function valueIn(rules, selector, prop, at = "") {
  let found;
  for (const r of rules) {
    if (!r.selectors.includes(selector)) continue;
    if (at instanceof RegExp ? !at.test(r.at) : r.at !== at) continue;
    if (r.decls.has(prop)) found = r.decls.get(prop);
  }
  return found;
}

const sheet = (file) => parse(stripComments(source(file)));
/** The page's own inline <style>, for the two single-file predictors. */
const inlineSheet = (file) =>
  parse(stripComments([...source(file).matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n")));

// With the two sections cut from it, in the order the page links them.
const STYLES = ["styles.css", "activity.css", "chat.css"].flatMap(sheet);
const CHROME = sheet("app-chrome.css");
const APPS = { crypto: sheet("crypto.css"), json: sheet("json.css"), diff: sheet("diff.css"), cron: sheet("cron.css") };

/** WCAG 2.2 contrast ratio of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("UI/UX review fixes (2026-12-11)", () => {
  let dom;
  let main;
  let auth;

  before(async () => {
    dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://rjasti.com/" });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event;
    global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    dom.window.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    global.matchMedia = dom.window.matchMedia;
    Object.defineProperty(global, "navigator", {
      value: { onLine: true, userAgent: "node", serviceWorker: { controller: {}, addEventListener() {} } },
      configurable: true,
    });
    global.setInterval = () => 0;
    global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) });
    main = await import("../js/main.js");
    auth = await import("../js/auth.js");
  });

  after(() => {
    delete global.fetch;
    dom.window.close();
  });

  describe("R1: the chat button's first click opens the chat", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** A toggle whose real handler, like initChat()'s, arrives with the module. */
    function harness({ loads = true } = {}) {
      const toggle = document.createElement("button");
      toggle.setAttribute("aria-expanded", "false");
      document.body.append(toggle);
      let ready = false;
      let opened = 0;
      let imports = 0;
      const loadChat = async () => {
        imports += 1;
        if (!loads) return null;
        if (!ready) {
          toggle.addEventListener("click", () => {
            opened += 1;
            toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
          });
          ready = true;
        }
        return {};
      };
      return {
        toggle,
        loadChat,
        isReady: () => ready,
        setReady: () => loadChat(),
        counts: () => ({ opened, imports }),
      };
    }

    it("replays the click once the module is up", async () => {
      const h = harness();
      main.wireLazyChatToggle(h.toggle, h.loadChat, h.isReady);
      h.toggle.click();
      await settle();
      assert.deepEqual(h.counts(), { opened: 1, imports: 1 });
      assert.equal(h.toggle.getAttribute("aria-expanded"), "true");

      h.toggle.click();
      assert.equal(h.toggle.getAttribute("aria-expanded"), "false", "later clicks are the real handler's alone");
      assert.equal(h.counts().imports, 1);
    });

    it("stays out of the way when the chat was already loaded (the AI page)", async () => {
      const h = harness();
      await h.setReady();
      main.wireLazyChatToggle(h.toggle, h.loadChat, h.isReady);
      h.toggle.click();
      await settle();
      assert.equal(h.counts().opened, 1, "one click opens once, not open-then-close");
      assert.equal(h.toggle.getAttribute("aria-expanded"), "true");
    });

    it("does not click again when the import failed", async () => {
      const h = harness({ loads: false });
      main.wireLazyChatToggle(h.toggle, h.loadChat, h.isReady);
      h.toggle.click();
      await settle();
      assert.deepEqual(h.counts(), { opened: 0, imports: 1 });
    });
  });

  describe("R4: auth forms name a dropped connection", () => {
    const OFFLINE = "Couldn't reach the server. Check your connection and try again.";

    it("words every engine's network TypeError the same way", () => {
      for (const message of [
        "Failed to fetch",
        "NetworkError when attempting to fetch resource.",
        "Load failed",
        "Network request failed",
      ]) {
        assert.equal(auth.errorMessageFor(new TypeError(message), "fallback"), OFFLINE, message);
      }
    });

    it("keeps the server's own message, a bug's message and the fallback", () => {
      assert.equal(auth.errorMessageFor(new Error("Invalid 2FA code."), "fallback"), "Invalid 2FA code.");
      assert.equal(auth.errorMessageFor(new TypeError("x is not a function"), "fallback"), "x is not a function");
      assert.equal(auth.errorMessageFor(new Error(""), "fallback"), "fallback");
      assert.equal(auth.errorMessageFor(undefined, "fallback"), "fallback");
    });

    it("is what every auth-ui error line goes through", () => {
      const ui = source("js/auth-ui.js");
      const raw = ui.match(/\b(?:err|e)\.message \|\|/g) || [];
      assert.deepEqual(raw, [], "an error line still shows the engine's wording");
      assert.ok((ui.match(/errorMessageFor\(/g) || []).length >= 18);
    });
  });

  describe("SPA stylesheet", () => {
    it("R5, R6: the widget's field can shrink and messages break long strings", () => {
      assert.equal(valueIn(STYLES, ".chat-input", "min-width"), "0");
      assert.equal(valueIn(STYLES, ".chat-message", "overflow-wrap"), "anywhere");
    });

    it("R8, R9: résumé badges and contact values wrap on a phone", () => {
      assert.equal(valueIn(STYLES, "#resume .item-badge", "white-space", "@media (width <=768px)"), "normal");
      assert.equal(valueIn(STYLES, ".contact-channel-value", "white-space", "@media (width <=640px)"), "normal");
      assert.equal(valueIn(STYLES, ".contact-channel-value", "overflow-wrap", "@media (width <=640px)"), "anywhere");
      // The address breaks after its "@", not wherever the column runs out.
      assert.match(source("index.html"), /class="contact-channel-value">[^<]*@<wbr>/);
    });

    it("R10: the privacy link is accent ink", () => {
      assert.equal(valueIn(STYLES, ".contact-form-privacy a", "color"), "var(--accent-text)");
    });

    it("R11: a page's end clears the chat button at <=1150px", () => {
      assert.equal(
        valueIn(STYLES, ":root", "--chat-fab-clearance"),
        "calc(var(--chat-fab-offset) + var(--chat-fab-size) + var(--space-lg))",
      );
      assert.equal(valueIn(STYLES, ".chat-widget", "bottom"), "var(--chat-fab-offset)");
      assert.equal(valueIn(STYLES, ".chat-toggle-btn", "width"), "var(--chat-fab-size)");
      const at = "@media (width <=1150px)";
      assert.match(valueIn(STYLES, "main", "padding-bottom", at), /var\(--chat-fab-clearance\)/);
      assert.match(
        valueIn(STYLES, ".js-enabled main:has(> #contact.active)", "padding-bottom", at),
        /var\(--chat-fab-clearance\)/,
      );
    });

    it("R15: the AI rail's buttons take the touch floor on a coarse pointer", () => {
      for (const selector of [".ai-sidebar-toggle", ".ai-close-btn"]) {
        assert.equal(valueIn(STYLES, selector, "width", "@media (pointer: coarse)"), "var(--min-touch-target)");
        assert.equal(valueIn(STYLES, selector, "height", "@media (pointer: coarse)"), "var(--min-touch-target)");
      }
    });

    it("R19: the chat's literals are tokens", () => {
      assert.equal(valueIn(STYLES, ".chat-message.user", "box-shadow"), "var(--elev-2)");
      assert.equal(valueIn(STYLES, ".chat-message.user", "border-bottom-right-radius"), "var(--radius-xs)");
      assert.equal(valueIn(STYLES, ".chat-input-area", "padding"), "var(--space-lg)");
      assert.equal(valueIn(STYLES, ".chat-input-area", "gap"), "var(--space-sm)");
      assert.equal(valueIn(STYLES, ".contact-form-privacy", "margin"), "var(--space-md) 0 0");
    });
  });

  describe("App pages", () => {
    const TWO_TIER = "@media (max-width: 1280px)";

    it("R7: /crypto, /json and /diff go two-tier at 1280px, and only there", () => {
      assert.equal(valueIn(CHROME, ".header-container", "flex-direction", TWO_TIER), "column");
      assert.equal(valueIn(CHROME, ".brand-text", "min-width", TWO_TIER), "0");
      for (const [name, rules] of Object.entries({
        chrome: CHROME,
        crypto: APPS.crypto,
        json: APPS.json,
        diff: APPS.diff,
      })) {
        assert.equal(
          valueIn(rules, ".header-container", "flex-direction", "@media (max-width: 960px)"),
          undefined,
          `${name} still restates the header at 960px`,
        );
        assert.equal(valueIn(rules, ":root", "--header-h", TWO_TIER), "121px", `${name}: the two-tier header is 121px`);
        if (name !== "chrome") {
          assert.equal(valueIn(rules, ".header-container", "flex-direction", TWO_TIER), "column", name);
        }
      }
    });

    it("R7: /crypto drops three labels above 1280px, and Clear keeps its Confirm step", () => {
      const at = "@media (min-width: 1281px)";
      for (const selector of [
        "#share-link-btn .action-label",
        ".app-switcher-trigger .action-label",
        "#privacy-clear-all-btn:not(.is-confirming) .action-label",
      ]) {
        assert.equal(valueIn(APPS.crypto, selector, "display", at), "none", selector);
      }
    });

    it("R12: /cron's zone select has the builder selects' box", () => {
      assert.equal(valueIn(APPS.cron, ".tz-select", "border"), "1px solid var(--border)");
      assert.equal(valueIn(APPS.cron, ".tz-select", "border-radius"), "var(--radius-md)");
      assert.equal(valueIn(APPS.cron, ".tz-select", "background-color"), "var(--bg-subtle)");
      assert.equal(valueIn(APPS.cron, ".tz-select", "color"), "var(--text)");
    });

    it("R13: the fields that dropped their outline draw a focus ring", () => {
      const ring = (rules, selector) => valueIn(rules, selector, "outline");
      assert.match(ring(APPS.cron, ".primary-input:focus-visible"), /^2px solid /);
      assert.match(ring(APPS.cron, ".regex-literal:has(.primary-input:focus-visible)"), /^2px solid /);
      assert.match(ring(APPS.cron, ".test-text-wrapper:focus-within"), /^2px solid /);
      assert.match(ring(APPS.crypto, ".code-area:focus-visible"), /^2px solid /);
      assert.match(ring(APPS.json, ".code-area:focus-visible"), /^2px solid /);
      assert.match(ring(APPS.json, ".text-input:focus-visible"), /^2px solid /);
    });

    it("R14: the light theme's ink tokens meet 4.5:1", () => {
      const token = (app, name) => valueIn(APPS[app], ":root", name);
      for (const app of ["cron", "crypto", "json", "diff"]) {
        const subtle = token(app, "--bg-subtle");
        assert.ok(contrast(token(app, "--text-muted"), subtle) >= 4.5, `${app} --text-muted on --bg-subtle`);
        assert.ok(contrast(token(app, "--color-error"), "#ffffff") >= 4.5, `${app} --color-error on white`);
      }
      for (const [app, name] of [
        ["cron", "--accent-cron"],
        ["cron", "--accent-regex"],
        ["crypto", "--primary"],
        ["crypto", "--accent-encoder"],
      ]) {
        assert.ok(contrast(token(app, name), "#ffffff") >= 4.5, `${app} ${name} with white`);
      }
      assert.ok(contrast(token("cron", "--accent-cron"), token("cron", "--bg-subtle")) >= 4.5);
    });

    it("R15, R19: /cron's chips take the touch floor and a shipped weight", () => {
      assert.equal(valueIn(APPS.cron, ".chip-btn", "min-height", "@media (pointer: coarse)"), "44px");
      assert.equal(valueIn(APPS.cron, ".chip-btn", "font-weight"), "600");
    });

    it("R17: /cron's pinned rail shows a shadow while more is below", () => {
      const background = valueIn(APPS.cron, ".rail-card", "background", "@media (min-width: 1080px)");
      assert.match(background, /no-repeat local/, "the cover scrolls with the content");
      assert.match(background, /no-repeat scroll/, "the shadow stays at the visible foot");
    });

    it("R18: an overflowing tab row fades its scrollable edge", () => {
      // Inside the two-tier tier: the only widths where the row scrolls.
      const at = "@media (max-width: 1280px) | @supports (animation-timeline: scroll())";
      assert.equal(valueIn(CHROME, ".mode-tabs", "animation-timeline", at), "scroll(self inline)");
      assert.match(valueIn(CHROME, ".mode-tabs", "mask-image", at), /var\(--tabs-fade-start\)/);
    });
  });

  it("R16: /ucl and /worldcup hand the bar to their actions at <=430px", () => {
    for (const page of ["ucl.html", "worldcup.html"]) {
      const rules = inlineSheet(page);
      assert.equal(valueIn(rules, ".header-left", "display", "@media (max-width: 430px)"), "none", page);
      assert.equal(valueIn(rules, ".app-switcher", "margin-inline-end", "@media (max-width: 430px)"), "auto", page);
    }
  });

  it("R20: names match across the shelf", () => {
    assert.match(source("arcade.html"), /<a href="\/cron" class="footer-link">Cron &amp; Regex Visualizer<\/a>/);
    assert.match(source("index.html"), /<h2 class="hobby-title">Food &amp; Cooking<\/h2>/);
  });
});
