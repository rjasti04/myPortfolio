import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/* The admin page's Theme tab (spec 2026-10-27, R10): the site default palette
   and mode, written with PUT /api/admin/theme and removed with DELETE. That a
   non-admin never sees the tab is pinned in admin.test.js.

   Saved themes (spec 2026-11-03-admin-uiux-and-theme-presets, R6 and
   R15-R20): the library card over /api/admin/theme/presets, "Save as theme",
   Load, Delete, the denied path and the no-markup rule. */

const THEME_TEXT = readFileSync(new URL("../js/admin-theme.js", import.meta.url), "utf8");
const LIBRARY_TEXT = readFileSync(new URL("../js/admin-theme-library.js", import.meta.url), "utf8");

describe("Admin theme tab", () => {
  let dom;
  let createTheme;
  let AUTH_TOKEN_KEY;
  let respond;
  let calls;
  let root;
  let tab;
  let denied;
  let presets;
  let presetRespond;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const created = (body) => ({ ok: true, status: 201, json: async () => body });
  const fail = (status, body = {}) => ({ ok: false, status, json: async () => body });
  const noContent = () => ({
    ok: true,
    status: 204,
    json: async () => {
      throw new SyntaxError("empty");
    },
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
  const SAVED = {
    mode: "light",
    primary: "#0ea5e9",
    secondary: "#a855f7",
    accent: "#f59e0b",
    updated_at: "2026-10-27T10:00:00Z",
  };

  const hex = (key) => document.getElementById(`admin-theme-${key}`);
  const trigger = () => root.querySelector('[role="combobox"]');
  const button = (text) => [...root.querySelectorAll("button")].find((node) => node.textContent.includes(text));
  const writes = () => calls.filter((call) => call.options.method === "PUT" || call.options.method === "DELETE");
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const submit = () => root.querySelector("form").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  const confirmDialog = () => document.querySelector(".confirm-modal");
  const PRESET = (id, name, over = {}) => ({
    id,
    name,
    mode: "dark",
    primary: "#c02645",
    secondary: "#36c987",
    accent: "#9442d7",
    created_at: "2026-11-03T10:00:00Z",
    updated_at: "2026-11-03T10:00:00Z",
    ...over,
  });
  const library = () => document.getElementById("admin-theme-library");
  const rows = () => [...root.querySelectorAll(".admin-theme-preset")];
  const row = (name) => rows().find((node) => node.querySelector(".admin-theme-preset-name").textContent === name);
  const action = (name, which) => row(name).querySelector(`[data-action="${which}"]`);
  const presetCalls = () => calls.filter((call) => call.url.pathname.startsWith("/api/admin/theme/presets"));
  const nameInput = () => document.getElementById("admin-theme-preset-name");
  const saveAs = () => root.querySelector("form.admin-theme-saveas");
  const submitSaveAs = () => saveAs().dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  const toasts = () => document.getElementById("toast-container").textContent;
  const loaded = async () => {
    await tab.load();
    await tick();
  };

  before(async () => {
    dom = new JSDOM(
      '<!DOCTYPE html><html><head><meta name="theme-color" content="#D88D31" /></head>' +
        '<body><div id="toast-container"></div><div id="panel"></div></body></html>',
      { url: "https://rjasti.com/admin#theme", pretendToBeVisual: true },
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    dom.window.scrollTo = () => {};
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, options });
      return respond(parsed, options);
    };
    ({ createTheme } = await import("../js/admin-theme.js"));
    ({ AUTH_TOKEN_KEY } = await import("../js/auth.js"));
  });

  after(() => {
    dom.window.close();
    for (const name of [
      "window",
      "document",
      "localStorage",
      "requestAnimationFrame",
      "getComputedStyle",
      "AbortController",
      "Event",
      "fetch",
    ]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    localStorage.clear();
    localStorage.setItem(AUTH_TOKEN_KEY, "admin-token");
    // Ocean matches SAVED exactly, so it is the live one.
    presets = [
      PRESET("p-1", "Ocean", { mode: "light", primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" }),
      PRESET("p-2", "Ember"),
      PRESET("p-3", "Moss", { mode: null, primary: "#2f855a" }),
    ];
    presetRespond = (url, options = {}) => {
      const id = url.pathname.split("/presets/")[1];
      if (options.method === "POST") {
        return created({ ...PRESET("p-new", ""), ...JSON.parse(options.body) });
      }
      if (options.method === "PUT") return ok({ ...PRESET(id, ""), ...JSON.parse(options.body) });
      if (options.method === "DELETE") return noContent();
      return ok({ items: presets, limit: 24 });
    };
    respond = (url, options = {}) => {
      if (url.pathname.startsWith("/api/admin/theme/presets")) return presetRespond(url, options);
      if (options.method === "PUT") return ok({ ...JSON.parse(options.body), updated_at: "2026-10-27T11:00:00Z" });
      if (options.method === "DELETE") return noContent();
      return ok(SAVED);
    };
    document.body.className = "";
    document.body.removeAttribute("style");
    root = document.getElementById("panel");
    root.replaceChildren();
    tab?.clear();
    tab = createTheme(root, {
      onDenied: () => {
        denied += 1;
      },
    });
  });

  it("loads GET /api/theme uncached and fills the form from it", async () => {
    assert.equal(await tab.load(), true);

    assert.equal(calls[0].url.pathname, "/api/theme");
    assert.equal(calls[0].options.cache, "no-store");
    assert.equal(hex("primary").value, "#0EA5E9");
    assert.equal(hex("secondary").value, "#A855F7");
    assert.equal(hex("accent").value, "#F59E0B");
    assert.match(trigger().textContent, /Light/);
    assert.match(root.textContent, /Saved /);
    assert.equal(button("Reset to built-in").disabled, false);
    assert.ok(localStorage.getItem("rj_theme_default"), "this browser caches the fresh answer");
  });

  it("starts from the built-in colours, with System and no Reset, when nothing is saved", async () => {
    respond = () => ok({ theme: null });
    await tab.load();

    assert.equal(hex("primary").value, "#D88D31");
    assert.match(trigger().textContent, /System/);
    assert.match(root.textContent, /Built-in theme/);
    assert.equal(button("Reset to built-in").disabled, true);
  });

  it("uses a combobox over a hidden native select, and labels every control", async () => {
    await tab.load();

    const native = document.getElementById("admin-theme-mode");
    assert.equal(native.tagName, "SELECT");
    assert.ok(native.classList.contains("sr-only"));
    assert.equal(native.tabIndex, -1);
    assert.equal(native.getAttribute("aria-hidden"), "true");
    assert.equal(root.querySelectorAll("select:not(.sr-only)").length, 0, "no bare <select>");

    const combo = trigger();
    assert.equal(combo.getAttribute("aria-haspopup"), "listbox");
    assert.equal(combo.tabIndex, 0);
    assert.equal(document.getElementById(combo.getAttribute("aria-labelledby")).textContent, "Mode");
    assert.deepEqual(
      [...root.querySelectorAll('[role="option"]')].map((node) => node.textContent),
      ["System", "Light", "Dark"],
    );
    for (const key of ["primary", "secondary", "accent"]) {
      assert.ok(root.querySelector(`label[for="admin-theme-${key}"]`), key);
      assert.ok(document.getElementById(`admin-theme-${key}-picker`).getAttribute("aria-label"));
    }
  });

  it("opens and closes the mode list from the keyboard", async () => {
    await tab.load();
    const combo = trigger();
    combo.focus();
    combo.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(combo.getAttribute("aria-expanded"), "true");
    assert.equal(document.activeElement.getAttribute("aria-selected"), "true", "focus lands on the current option");

    document.activeElement.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(combo.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, combo, "Escape restores focus to the trigger");
  });

  it("marks an invalid hex live with aria-invalid, and blocks Save", async () => {
    await tab.load();

    for (const bad of ["red", "#12345", "#1234567", "#12345g"]) {
      type(hex("secondary"), bad);
      assert.equal(hex("secondary").getAttribute("aria-invalid"), "true", bad);
      const error = document.getElementById(hex("secondary").getAttribute("aria-describedby"));
      assert.equal(error.hidden, false);
      assert.match(error.textContent, /six hex digits/);
    }

    submit();
    await tick();
    assert.deepEqual(writes(), [], "nothing is sent");
    assert.equal(document.activeElement, hex("secondary"), "focus goes to the field to fix");

    type(hex("secondary"), "#A855F7");
    assert.equal(hex("secondary").hasAttribute("aria-invalid"), false, "the mark clears once valid");
  });

  it("Save sends PUT /api/admin/theme with the mode and the lower-cased colours", async () => {
    await tab.load();
    trigger().click();
    root.querySelector('[role="option"][data-value="dark"]').click();
    type(hex("primary"), "#C02645");

    submit();
    await tick();

    const [put] = writes();
    assert.equal(put.url.pathname, "/api/admin/theme");
    assert.equal(put.options.method, "PUT");
    assert.equal(put.options.headers.Authorization, "Bearer admin-token");
    assert.deepEqual(JSON.parse(put.options.body), {
      mode: "dark",
      primary: "#c02645",
      secondary: "#a855f7",
      accent: "#f59e0b",
    });
    assert.equal(JSON.parse(localStorage.getItem("rj_theme_default")).raw.primary, "#c02645");
    assert.match(document.getElementById("toast-container").textContent, /saved/i);
  });

  it("sends System as a null mode", async () => {
    await tab.load();
    trigger().click();
    root.querySelector('[role="option"][data-value=""]').click();

    submit();
    await tick();

    assert.equal(JSON.parse(writes()[0].options.body).mode, null);
  });

  it("keeps the picker and the hex field in step", async () => {
    await tab.load();
    const picker = document.getElementById("admin-theme-accent-picker");
    picker.value = "#112233";
    picker.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    assert.equal(hex("accent").value, "#112233".toUpperCase());
    type(hex("accent"), "#445566");
    assert.equal(picker.value, "#445566");
  });

  it("Randomize fills all three colours, clears validation errors, and waits for Save", async () => {
    await tab.load();
    type(hex("secondary"), "bad");
    assert.equal(hex("secondary").getAttribute("aria-invalid"), "true");

    button("Randomize").click();

    for (const key of ["primary", "secondary", "accent"]) {
      const value = hex(key).value;
      assert.match(value, /^#[0-9A-F]{6}$/, key);
      assert.equal(document.getElementById(`admin-theme-${key}-picker`).value, value.toLowerCase());
      assert.equal(hex(key).hasAttribute("aria-invalid"), false);
    }
    assert.notEqual(hex("primary").value, "#0EA5E9");
    assert.match(document.getElementById("admin-theme-status").textContent, /Randomised colours:/);
    assert.deepEqual(writes(), [], "Randomize previews without saving");
  });

  it("Reset sends DELETE after a confirm, and clears this browser's cache", async () => {
    await tab.load();

    button("Reset to built-in").click();
    await tick();
    assert.deepEqual(writes(), [], "the confirmation comes first");
    assert.ok(confirmDialog().classList.contains("active"));
    confirmDialog().querySelector(".confirm-modal-confirm").click();
    await tick();

    const [del] = writes();
    assert.equal(del.url.pathname, "/api/admin/theme");
    assert.equal(del.options.method, "DELETE");
    assert.equal(del.options.headers.Authorization, "Bearer admin-token");
    assert.equal(localStorage.getItem("rj_theme_default"), null);
    assert.equal(hex("primary").value, "#D88D31", "the form goes back to the built-in colours");
    assert.match(trigger().textContent, /System/);
  });

  it("sends nothing when the reset is cancelled", async () => {
    await tab.load();
    button("Reset to built-in").click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-cancel").click();
    await tick();
    assert.deepEqual(writes(), []);
  });

  it("hands a refused write to the page gate", async () => {
    await tab.load();
    respond = (url, options = {}) =>
      options.method === "PUT" ? { ok: false, status: 403, json: async () => ({ detail: "Admin only" }) } : ok(SAVED);

    submit();
    await tick();

    assert.equal(denied, 1);
    assert.equal(root.childElementCount, 0, "the panel is cleared");
  });

  it("says why a rejected save failed, as text", async () => {
    await tab.load();
    respond = () => ({ ok: false, status: 422, json: async () => ({ detail: "<b>bad</b> colour" }) });

    submit();
    await tick();

    const toasts = document.getElementById("toast-container");
    assert.match(toasts.textContent, /<b>bad<\/b> colour/);
    assert.equal(toasts.querySelector("b"), null);
  });

  it("shows a retry card when the theme cannot be read", async () => {
    respond = () => Promise.reject(new TypeError("Failed to fetch"));
    await tab.load();
    assert.match(root.textContent, /Could not load/);
    assert.equal(hex("primary"), null);
  });

  describe("R6 editor layout", () => {
    it("wraps the fields and the preview in .admin-theme-editor, inside the form", async () => {
      await loaded();
      const editor = root.querySelector(".admin-theme-editor");
      assert.ok(editor, "the editor grid exists");
      assert.ok(editor.closest("form.admin-theme-form"), "the grid is inside the editor form");
      assert.equal(editor.querySelector(".admin-theme-preview")?.parentElement, editor, "the preview is a grid column");
      const fields = editor.querySelector(":scope > .admin-theme-fields");
      assert.ok(fields.querySelector("#admin-theme-mode"));
      assert.ok(fields.querySelector("#admin-theme-accent"));
      assert.equal(
        fields.compareDocumentPosition(editor.querySelector(".admin-theme-preview")) &
          dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        "one column below 1024px: the preview comes after the colours",
      );
    });
  });

  describe("R15 library card", () => {
    it("renders each preset from GET /api/admin/theme/presets with name, swatches, mode and count", async () => {
      await loaded();
      const [get] = presetCalls();
      assert.equal(get.url.pathname, "/api/admin/theme/presets");
      assert.equal(get.options.method ?? "GET", "GET");
      assert.equal(get.options.headers.Authorization, "Bearer admin-token");

      assert.ok(library(), "#admin-theme-library is rendered");
      const editorCard = root.querySelector("form.admin-theme-form").closest(".admin-card");
      assert.equal(
        editorCard.compareDocumentPosition(library()) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        "the library card follows the editor card",
      );
      assert.equal(editorCard.contains(library()), false, "a card of its own");
      assert.match(library().querySelector(".admin-card-title").textContent, /Saved themes/);
      assert.equal(library().querySelector(".admin-card-meta").textContent, "3 of 24");
      assert.deepEqual(
        rows().map((node) => node.querySelector(".admin-theme-preset-name").textContent),
        ["Ocean", "Ember", "Moss"],
      );

      const ember = row("Ember");
      const dots = [...ember.querySelectorAll(".admin-theme-swatch")];
      assert.equal(dots.length, 3);
      assert.deepEqual(
        dots.map((dot) => dot.style.backgroundColor),
        ["rgb(192, 38, 69)", "rgb(54, 201, 135)", "rgb(148, 66, 215)"],
      );
      assert.equal(ember.querySelector(".admin-theme-preset-mode").textContent, "Dark");
      assert.equal(row("Ocean").querySelector(".admin-theme-preset-mode").textContent, "Light");
      assert.equal(row("Moss").querySelector(".admin-theme-preset-mode").textContent, "System");
    });

    it("marks only the preset equal to the published default as Live", async () => {
      await loaded();
      const live = rows().filter((node) => node.querySelector(".admin-badge"));
      assert.equal(live.length, 1);
      assert.equal(live[0], row("Ocean"));
      assert.match(row("Ocean").querySelector(".admin-badge").textContent, /Live/);
    });

    it("re-marks Live after the editor publishes a preset's palette", async () => {
      await loaded();
      action("Ember", "load").click();
      submit();
      await tick();

      assert.equal(row("Ember").querySelector(".admin-badge")?.textContent, "Live");
      assert.equal(row("Ocean").querySelector(".admin-badge"), null);
    });

    it("re-marks Live after Reset to built-in", async () => {
      presets.push(
        PRESET("p-4", "Built-in", { mode: null, primary: "#d88d31", secondary: "#36c987", accent: "#9442d7" }),
      );
      await loaded();
      assert.equal(row("Built-in").querySelector(".admin-badge"), null);

      button("Reset to built-in").click();
      await tick();
      confirmDialog().querySelector(".confirm-modal-confirm").click();
      await tick();

      assert.equal(row("Built-in").querySelector(".admin-badge")?.textContent, "Live");
      assert.equal(row("Ocean").querySelector(".admin-badge"), null);
    });

    it("says so when there are no saved themes", async () => {
      presets = [];
      await loaded();
      assert.match(library().textContent, /No saved themes yet\./);
      assert.equal(library().querySelector(".admin-card-meta").textContent, "0 of 24");
      assert.equal(rows().length, 0);
    });

    it("shows a retry card when the list cannot be read, and the editor still works", async () => {
      const working = presetRespond;
      presetRespond = () => fail(500);
      await loaded();

      assert.match(library().textContent, /Could not load/);
      assert.ok(hex("primary"), "the editor card is still there");
      submit();
      await tick();
      assert.equal(
        writes().filter((call) => call.url.pathname === "/api/admin/theme").length,
        1,
        "Save still publishes",
      );

      presetRespond = working;
      [...library().querySelectorAll("button")].find((node) => node.textContent.includes("Retry")).click();
      await tick();
      assert.equal(rows().length, 3);
    });

    it("renders names as text, and never paints a colour that fails the hex check", async () => {
      presets = [
        PRESET("p-x", '<img src=x onerror="alert(1)">'),
        PRESET("p-bad", "Bad", { primary: "red;background:url(https://evil.example)" }),
      ];
      await loaded();

      assert.equal(library().querySelector("img"), null);
      assert.equal(rows().length, 1, "the malformed preset is not rendered");
      assert.equal(rows()[0].querySelector(".admin-theme-preset-name").textContent, '<img src=x onerror="alert(1)">');
      assert.doesNotMatch(library().outerHTML, /evil\.example/);
    });
  });

  describe("R16 save as theme", () => {
    it("has a labelled, length-capped name field and a Save as theme button", async () => {
      await loaded();
      const input = nameInput();
      assert.equal(input.maxLength, 40);
      assert.equal(root.querySelector('label[for="admin-theme-preset-name"]').textContent, "Theme name");
      assert.ok(
        saveAs().closest(".admin-card").querySelector("form.admin-theme-form"),
        "the row is in the editor card",
      );
      assert.notEqual(saveAs(), root.querySelector("form.admin-theme-form"), "its own form: Enter never publishes");
      assert.match(saveAs().querySelector('button[type="submit"]').textContent, /Save as theme/);
    });

    it("refuses an empty name inline, focuses the field, and sends nothing", async () => {
      await loaded();
      nameInput().value = "   ";
      submitSaveAs();
      await tick();

      assert.equal(presetCalls().filter((call) => call.options.method === "POST").length, 0);
      assert.equal(document.activeElement, nameInput());
      assert.equal(nameInput().getAttribute("aria-invalid"), "true");
      const error = document.getElementById(nameInput().getAttribute("aria-describedby"));
      assert.equal(error.hidden, false);
      assert.match(error.textContent, /name/i);
    });

    it("blocks on an invalid hex the way Save does", async () => {
      await loaded();
      type(hex("accent"), "#12");
      nameInput().value = "Dusk";
      submitSaveAs();
      await tick();

      assert.equal(presetCalls().filter((call) => call.options.method === "POST").length, 0);
      assert.equal(document.activeElement, hex("accent"));
      assert.match(toasts(), /Fix the highlighted colour/);
    });

    it("POSTs the name, mode and lower-cased colours, and adds the item without a reload", async () => {
      await loaded();
      trigger().click();
      root.querySelector('[role="option"][data-value="dark"]').click();
      type(hex("primary"), "#ABCDEF");
      nameInput().value = "  Dusk  ";
      const gets = presetCalls().length;
      submitSaveAs();
      await tick();

      const post = presetCalls().find((call) => call.options.method === "POST");
      assert.equal(post.url.pathname, "/api/admin/theme/presets");
      assert.equal(post.options.headers.Authorization, "Bearer admin-token");
      assert.deepEqual(JSON.parse(post.options.body), {
        name: "Dusk",
        mode: "dark",
        primary: "#abcdef",
        secondary: "#a855f7",
        accent: "#f59e0b",
      });
      assert.equal(presetCalls().length, gets + 1, "no reload of the list");
      assert.deepEqual(
        rows().map((node) => node.querySelector(".admin-theme-preset-name").textContent),
        ["Ocean", "Ember", "Moss", "Dusk"],
      );
      assert.equal(library().querySelector(".admin-card-meta").textContent, "4 of 24");
      assert.deepEqual(
        writes().filter((call) => call.url.pathname === "/api/admin/theme"),
        [],
        "nothing is published",
      );
      assert.match(toasts(), /Saved "Dusk"/);
    });

    it("asks before replacing a duplicate, then PUTs to the existing id", async () => {
      await loaded();
      const base = presetRespond;
      presetRespond = (url, options = {}) =>
        options.method === "POST"
          ? fail(409, {
              detail: 'A saved theme named "Ember" already exists.',
              code: "preset_exists",
              preset_id: "p-2",
            })
          : base(url, options);
      type(hex("primary"), "#112233");
      nameInput().value = "Ember";
      submitSaveAs();
      await tick();

      assert.ok(confirmDialog().classList.contains("active"));
      assert.equal(document.getElementById("confirm-modal-title").textContent, 'Replace "Ember"?');
      assert.equal(presetCalls().filter((call) => call.options.method === "PUT").length, 0, "the confirm comes first");
      confirmDialog().querySelector(".confirm-modal-confirm").click();
      await tick();

      const put = presetCalls().find((call) => call.options.method === "PUT");
      assert.equal(put.url.pathname, "/api/admin/theme/presets/p-2");
      assert.equal(JSON.parse(put.options.body).primary, "#112233");
      assert.equal(rows().length, 3, "replaced in place, not added");
      const dot = row("Ember").querySelector(".admin-theme-swatch");
      assert.equal(dot.style.backgroundColor, "rgb(17, 34, 51)");
    });

    it("sends no PUT when the replace is cancelled", async () => {
      await loaded();
      const base = presetRespond;
      presetRespond = (url, options = {}) =>
        options.method === "POST"
          ? fail(409, { detail: "exists", code: "preset_exists", preset_id: "p-2" })
          : base(url, options);
      nameInput().value = "Ember";
      submitSaveAs();
      await tick();
      confirmDialog().querySelector(".confirm-modal-cancel").click();
      await tick();

      assert.equal(presetCalls().filter((call) => call.options.method === "PUT").length, 0);
    });

    it("reports a full library with the server's detail, as text", async () => {
      await loaded();
      const base = presetRespond;
      presetRespond = (url, options = {}) =>
        options.method === "POST"
          ? fail(409, { detail: "You can keep up to 24 saved themes. <b>Delete</b> one first.", code: "preset_limit" })
          : base(url, options);
      nameInput().value = "One too many";
      submitSaveAs();
      await tick();

      assert.equal(confirmDialog()?.classList.contains("active") ?? false, false, "no replace prompt");
      assert.match(toasts(), /You can keep up to 24 saved themes\. <b>Delete<\/b> one first\./);
      assert.equal(document.getElementById("toast-container").querySelector("b"), null);
      assert.equal(presetCalls().filter((call) => call.options.method === "PUT").length, 0);
      assert.equal(rows().length, 3);
    });

    it("marks the button aria-busy, not disabled, while the request runs", async () => {
      await loaded();
      let release;
      const base = presetRespond;
      presetRespond = (url, options = {}) =>
        options.method === "POST"
          ? new Promise((resolve) => {
              release = () => resolve(base(url, options));
            })
          : base(url, options);
      nameInput().value = "Slow";
      submitSaveAs();
      await tick();
      const btn = saveAs().querySelector('button[type="submit"]');
      assert.equal(btn.getAttribute("aria-busy"), "true");
      assert.equal(btn.disabled, false);
      submitSaveAs();
      await tick();
      assert.equal(
        presetCalls().filter((call) => call.options.method === "POST").length,
        1,
        "a second submit is ignored",
      );
      release();
      await tick();
      assert.equal(btn.hasAttribute("aria-busy"), false);
    });
  });

  describe("R17 load into editor", () => {
    it("fills mode, hexes and pickers, repaints, announces, and sends nothing", async () => {
      await loaded();
      type(hex("secondary"), "bad");
      const before = calls.length;
      action("Ember", "load").click();

      assert.match(trigger().textContent, /Dark/);
      assert.equal(document.getElementById("admin-theme-mode").value, "dark");
      assert.equal(hex("primary").value, "#C02645");
      assert.equal(hex("secondary").value, "#36C987");
      assert.equal(hex("accent").value, "#9442D7");
      assert.equal(document.getElementById("admin-theme-primary-picker").value, "#c02645");
      assert.equal(hex("secondary").hasAttribute("aria-invalid"), false, "re-validated");
      const swatch = root.querySelector(".admin-theme-preview .admin-theme-swatch");
      assert.equal(swatch.style.backgroundColor, "rgb(192, 38, 69)", "the preview repaints");
      assert.equal(document.getElementById("admin-theme-status").textContent, 'Loaded "Ember" — Save to publish it.');
      assert.equal(calls.length, before, "no request at all");
      assert.equal(
        calls.some((call) => call.options.method === "PUT"),
        false,
      );
    });

    it("loads System as the empty mode", async () => {
      await loaded();
      action("Moss", "load").click();
      assert.equal(document.getElementById("admin-theme-mode").value, "");
      assert.match(trigger().textContent, /System/);
    });
  });

  describe("R18 delete", () => {
    const deleteCalls = () => presetCalls().filter((call) => call.options.method === "DELETE");
    const confirmDelete = async (name) => {
      const btn = action(name, "delete");
      btn.focus();
      btn.click();
      await tick();
      assert.equal(document.getElementById("confirm-modal-title").textContent, `Delete "${name}"?`);
      assert.ok(confirmDialog().querySelector(".confirm-modal-confirm").classList.contains("is-destructive"));
      confirmDialog().querySelector(".confirm-modal-confirm").click();
      await tick();
    };

    it("DELETEs after a destructive confirm, removes the item, and focuses the next Load", async () => {
      await loaded();
      await confirmDelete("Ember");

      const [del] = deleteCalls();
      assert.equal(del.url.pathname, "/api/admin/theme/presets/p-2");
      assert.equal(del.options.headers.Authorization, "Bearer admin-token");
      assert.equal(row("Ember"), undefined);
      assert.equal(library().querySelector(".admin-card-meta").textContent, "2 of 24");
      assert.equal(document.activeElement, action("Moss", "load"));
    });

    it("focuses the previous Load when the last item goes, and the name field when none are left", async () => {
      presets = presets.slice(0, 2);
      await loaded();
      await confirmDelete("Ember");
      assert.equal(document.activeElement, action("Ocean", "load"));

      await confirmDelete("Ocean");
      assert.equal(rows().length, 0);
      assert.match(library().textContent, /No saved themes yet\./);
      assert.equal(document.activeElement, nameInput());
    });

    it("sends nothing on cancel and returns focus to Delete", async () => {
      await loaded();
      const btn = action("Ember", "delete");
      btn.focus();
      btn.click();
      await tick();
      confirmDialog().querySelector(".confirm-modal-cancel").click();
      await tick();

      assert.deepEqual(deleteCalls(), []);
      assert.equal(document.activeElement, btn);
      assert.ok(row("Ember"));
    });
  });

  describe("R19 denied", () => {
    it("clears the tab and calls onDenied when the list is refused", async () => {
      presetRespond = () => fail(403, { detail: "Admin only" });
      await loaded();
      assert.equal(denied, 1);
      assert.equal(root.childElementCount, 0);
    });

    it("clears the tab and calls onDenied when a save as is refused", async () => {
      await loaded();
      presetRespond = () => fail(403, { detail: "Admin only" });
      nameInput().value = "Nope";
      submitSaveAs();
      await tick();
      assert.equal(denied, 1);
      assert.equal(root.childElementCount, 0);
    });

    it("clears the tab and calls onDenied when a delete is refused", async () => {
      await loaded();
      presetRespond = () => fail(403, { detail: "Admin only" });
      action("Ember", "delete").click();
      await tick();
      confirmDialog().querySelector(".confirm-modal-confirm").click();
      await tick();
      assert.equal(denied, 1);
      assert.equal(root.childElementCount, 0);
    });
  });

  describe("R20 safe output", () => {
    it("writes no markup from either module", () => {
      for (const [file, text] of [
        ["admin-theme.js", THEME_TEXT],
        ["admin-theme-library.js", LIBRARY_TEXT],
      ]) {
        assert.doesNotMatch(text, /innerHTML|insertAdjacentHTML|outerHTML\s*=/, file);
      }
    });

    it("sets a swatch colour only after isHexColor", () => {
      assert.match(LIBRARY_TEXT, /if \(isHexColor\(preset\[key\]\)\) swatch\.style\.backgroundColor = preset\[key\];/);
    });
  });
});
