import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

/* The site default theme (spec 2026-10-27, R8 and R9): site-theme.js fetches
   `GET /api/theme` after paint and caches it as `rj_theme_default`;
   theme-bootstrap.js paints that cache before first paint; and the readers in
   theme.js and theme-customizer.js put it UNDER the visitor's own choices. */

const KEY = "rj_theme_default";
const FIXTURE = `<!DOCTYPE html><html><head>
  <meta name="theme-color" content="#FF4F00" />
</head><body>
  <div id="toast-container"></div>
  <div class="header-dropdown" id="theme-customizer-dropdown">
    <button type="button" id="palette-toggle" aria-expanded="false"></button>
    <div class="header-dropdown-menu" aria-hidden="true">
      <div class="header-dropdown-container customizer-content">
        <button type="button" id="theme-customizer-save"></button>
        <div id="theme-save-form" hidden>
          <input type="text" id="theme-save-name" />
          <button type="button" id="theme-save-confirm"></button>
          <button type="button" id="theme-save-cancel"></button>
        </div>
        <div id="theme-chips"></div>
        <button type="button" id="theme-customizer-shuffle"></button>
        <p id="theme-customizer-status"></p>
        <button type="button" id="color-primary" data-color-value="#FF4F00"><span id="hex-primary"></span></button>
        <button type="button" id="color-secondary" data-color-value="#111214"><span id="hex-secondary"></span></button>
        <button type="button" id="color-accent" data-color-value="#8B9098"><span id="hex-accent"></span></button>
        <div id="theme-color-popover" hidden>
          <span id="color-popover-title"></span>
          <span id="color-popover-preview"></span>
          <input type="text" id="color-popover-hex" />
          <button type="button" id="color-popover-close"></button>
          <div id="color-popover-swatches"></div>
        </div>
        <button type="button" id="theme-customizer-reset">Reset</button>
        <button type="button" id="theme-customizer-apply">Apply</button>
      </div>
    </div>
  </div>
</body></html>`;

const RECORD = {
  mode: "dark",
  primary: "#0ea5e9",
  secondary: "#a855f7",
  accent: "#f59e0b",
  updated_at: "2026-10-27T10:00:00Z",
};

describe("site default theme", () => {
  let dom;
  let siteTheme;
  let theme;
  let customizer;
  let paletteModule;
  let respond;
  let calls;
  let osDark = false;
  let instance = 0;

  const accentFill = () => document.body.style.getPropertyValue("--accent-fill");
  const themeColor = () => document.querySelector('meta[name="theme-color"]').getAttribute("content");
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const cached = () => JSON.parse(localStorage.getItem(KEY));
  const cacheRecord = (record = RECORD) => {
    const palette = paletteModule.getDerivedPalette(record.primary, record.secondary, record.accent);
    const raw = { primary: record.primary, secondary: record.secondary, accent: record.accent };
    localStorage.setItem(KEY, JSON.stringify({ mode: record.mode, raw, palette, updated_at: record.updated_at }));
    return palette;
  };
  const runBootstrap = () => import(`../js/theme-bootstrap.js?site=${instance++}`);

  before(async () => {
    dom = new JSDOM(FIXTURE, { url: "https://rjasti.com/", pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.MutationObserver = dom.window.MutationObserver;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.Element = dom.window.Element;
    dom.window.matchMedia = (query) => ({
      matches: query.includes("dark") ? osDark : !osDark,
      addEventListener() {},
      removeEventListener() {},
    });
    global.fetch = async (url, options) => {
      calls.push(String(url));
      return respond(url, options);
    };
    customizer = await import("../js/theme-customizer.js");
    paletteModule = await import("../js/theme-palette.js");
    theme = await import("../js/theme.js");
    siteTheme = await import("../js/site-theme.js");
    customizer.initThemeCustomizer();
  });

  after(() => {
    dom.window.close();
    for (const name of [
      "window",
      "document",
      "localStorage",
      "MutationObserver",
      "getComputedStyle",
      "requestAnimationFrame",
      "Element",
      "fetch",
    ]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    localStorage.clear();
    calls = [];
    respond = () => ok({ theme: null });
    osDark = false;
    document.body.className = "";
    document.body.removeAttribute("style");
    document.documentElement.removeAttribute("style");
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#FF4F00");
  });

  describe("loadSiteTheme (R8)", () => {
    it("fetches {API_BASE}/theme and stores {mode, raw, palette, updated_at}", async () => {
      respond = () => ok(RECORD);

      assert.equal(await siteTheme.loadSiteTheme(), true);

      assert.deepEqual(calls, ["https://rjasti.com/api/theme"]);
      const stored = cached();
      assert.equal(stored.mode, "dark");
      assert.deepEqual(stored.raw, { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" });
      assert.equal(stored.updated_at, RECORD.updated_at);
      assert.deepEqual(stored.palette, paletteModule.getDerivedPalette("#0ea5e9", "#a855f7", "#f59e0b"));
    });

    it("accepts the system mode (null)", async () => {
      respond = () => ok({ ...RECORD, mode: null });
      await siteTheme.loadSiteTheme();
      assert.equal(cached().mode, null);
    });

    it('clears the cache on {"theme": null}', async () => {
      cacheRecord();
      respond = () => ok({ theme: null });

      assert.equal(await siteTheme.loadSiteTheme(), true);
      assert.equal(localStorage.getItem(KEY), null);
    });

    for (const bad of ["red", "#12345", "#1234567", "#12345g", "", null, 123]) {
      it(`rejects the malformed colour ${JSON.stringify(bad)} and leaves the cache alone`, async () => {
        cacheRecord();
        const before = localStorage.getItem(KEY);
        respond = () => ok({ ...RECORD, secondary: bad });

        assert.equal(await siteTheme.loadSiteTheme(), false);
        assert.equal(localStorage.getItem(KEY), before);
      });
    }

    it("rejects a mode outside light, dark and null, and a missing one", async () => {
      for (const body of [{ ...RECORD, mode: "sepia" }, { ...RECORD, mode: undefined }, [RECORD], "theme"]) {
        respond = () => ok(body);
        assert.equal(await siteTheme.loadSiteTheme(), false);
        assert.equal(localStorage.getItem(KEY), null);
      }
    });

    it("leaves the cache unchanged, silently, when the fetch rejects", async () => {
      cacheRecord();
      const before = localStorage.getItem(KEY);
      respond = () => Promise.reject(new TypeError("Failed to fetch"));

      assert.equal(await siteTheme.loadSiteTheme(), false);
      assert.equal(localStorage.getItem(KEY), before);
    });

    it("leaves the cache unchanged on an error status or an unparseable body", async () => {
      cacheRecord();
      const before = localStorage.getItem(KEY);
      for (const response of [
        { ok: false, status: 503, json: async () => ({ theme: null }) },
        {
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("bad json");
          },
        },
      ]) {
        respond = () => response;
        assert.equal(await siteTheme.loadSiteTheme(), false);
        assert.equal(localStorage.getItem(KEY), before);
      }
    });

    it("re-applies live, with no reload, for a visitor with no choices of their own", async () => {
      respond = () => ok(RECORD);
      await siteTheme.loadSiteTheme();

      const palette = paletteModule.getDerivedPalette("#0ea5e9", "#a855f7", "#f59e0b");
      assert.equal(document.body.classList.contains("dark-theme"), true, "the default mode applies");
      assert.equal(accentFill(), palette.dark["--accent-fill"]);

      // Removing the default takes its colours with it.
      respond = () => ok({ theme: null });
      await siteTheme.loadSiteTheme();
      assert.equal(accentFill(), "");
      assert.equal(document.body.classList.contains("dark-theme"), false);
    });

    it("revalidates rather than reusing a browser-cached answer from before a Save", async () => {
      let mode;
      respond = (url, options) => {
        mode = options?.cache;
        return ok(RECORD);
      };
      await siteTheme.loadSiteTheme();
      assert.equal(mode, "no-cache");
    });

    it("repaints an open tab when another tab changes or removes the default", async () => {
      await siteTheme.loadSiteTheme();
      assert.equal(accentFill(), "");

      // Another tab (the admin's Save) wrote the cache; this tab only hears the event.
      const palette = cacheRecord();
      window.dispatchEvent(new window.StorageEvent("storage", { key: KEY }));
      assert.equal(document.body.classList.contains("dark-theme"), true);
      assert.equal(accentFill(), palette.dark["--accent-fill"]);

      // An unrelated key leaves the paint alone.
      localStorage.removeItem(KEY);
      window.dispatchEvent(new window.StorageEvent("storage", { key: "unrelated" }));
      assert.equal(accentFill(), palette.dark["--accent-fill"]);

      // The admin's Reset removed it.
      window.dispatchEvent(new window.StorageEvent("storage", { key: KEY }));
      assert.equal(accentFill(), "");
      assert.equal(document.body.classList.contains("dark-theme"), false);
    });

    it("never repaints over the visitor's own mode and palette", async () => {
      const own = paletteModule.getDerivedPalette("#C02645", "#2ECDA7", "#6366F1");
      localStorage.setItem("theme", "light");
      localStorage.setItem("rj_theme_palette", JSON.stringify(own));
      respond = () => ok(RECORD);

      await siteTheme.loadSiteTheme();

      assert.ok(cached(), "the default is still cached for later");
      assert.equal(document.body.classList.contains("dark-theme"), false);
      assert.equal(accentFill(), own.light["--accent-fill"]);
    });
  });

  describe("precedence (R9)", () => {
    it("bootstrap with only the default sets the mode, the properties and the bar colour", async () => {
      const palette = cacheRecord();

      await runBootstrap();

      assert.equal(document.body.classList.contains("dark-theme"), true);
      assert.equal(document.documentElement.style.colorScheme, "dark");
      assert.equal(accentFill(), palette.dark["--accent-fill"]);
      assert.equal(document.body.style.getPropertyValue("--secondary-fill"), palette.dark["--secondary-fill"]);
      assert.equal(themeColor(), palette.dark["--accent-fill"]);
    });

    // Weekly audit 20261109-C4: theme.js reads an empty or stale stored mode
    // as unset; the prepaint used to apply the default only to a missing key.
    for (const stale of ["", "auto"]) {
      it(`bootstrap treats a stored theme of ${JSON.stringify(stale)} as unset, as theme.js does`, async () => {
        const palette = cacheRecord();
        localStorage.setItem("theme", stale);

        await runBootstrap();

        assert.equal(document.body.classList.contains("dark-theme"), true, "the site default mode applies");
        assert.equal(document.documentElement.style.colorScheme, "dark");
        assert.equal(accentFill(), palette.dark["--accent-fill"]);
        assert.equal(theme.readThemeMode(), "dark", "theme.js agrees with the prepaint");
      });
    }

    it("bootstrap leaves the mode to the OS when the default mode is System", async () => {
      const palette = cacheRecord({ ...RECORD, mode: null });

      await runBootstrap();

      assert.equal(document.body.classList.contains("dark-theme"), false);
      assert.equal(accentFill(), palette.light["--accent-fill"]);
    });

    it("bootstrap ignores the default when the visitor saved their own theme and palette", async () => {
      cacheRecord();
      localStorage.setItem("theme", "light");
      localStorage.setItem(
        "rj_theme_palette",
        JSON.stringify({
          version: 1,
          raw: {},
          light: { "--accent-fill": "hsl(263, 70%, 50%)" },
          dark: { "--accent-fill": "hsl(263, 70%, 60%)" },
        }),
      );

      await runBootstrap();

      assert.equal(document.body.classList.contains("dark-theme"), false, "their own mode wins");
      assert.equal(accentFill(), "hsl(263, 70%, 50%)", "their own palette wins");
    });

    it("bootstrap keeps the visitor's own mode but still lends them the default palette", async () => {
      const palette = cacheRecord();
      localStorage.setItem("theme", "light");

      await runBootstrap();

      assert.equal(document.body.classList.contains("dark-theme"), false);
      assert.equal(accentFill(), palette.light["--accent-fill"]);
    });

    it("bootstrap refuses a cached value that is not a derived colour", async () => {
      const raw = { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" };
      localStorage.setItem(
        KEY,
        JSON.stringify({
          mode: "light",
          raw,
          palette: { light: { "--accent-fill": "url(https://evil.example/x.png)", "--data-fill": "hsl(1, 2%, 3%)" } },
        }),
      );

      await runBootstrap();

      assert.equal(accentFill(), "");
      assert.equal(themeColor(), "#FF4F00");
      assert.equal(document.body.style.getPropertyValue("--data-fill"), "hsl(1, 2%, 3%)");
    });

    it("bootstrap refuses url() with no scheme and any key outside the palette", async () => {
      const raw = { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" };
      localStorage.setItem(
        KEY,
        JSON.stringify({
          mode: "light",
          raw,
          palette: {
            light: {
              "--bg-gradient": "url(logout)",
              "--skill-bg": "var(--x)",
              "--text": "hsl(1, 2%, 3%)",
              "--data-text": "radial-gradient(ellipse at top, hsl(1, 2%, 3%) 0%, #ffffff 100%)",
            },
          },
        }),
      );

      await runBootstrap();

      assert.equal(document.body.style.getPropertyValue("--bg-gradient"), "");
      assert.equal(document.body.style.getPropertyValue("--skill-bg"), "");
      assert.equal(document.body.style.getPropertyValue("--text"), "");
      assert.equal(document.body.style.getPropertyValue("--data-text"), "", "a gradient is not a colour");
    });

    it("bootstrap ignores a cache whose raw colours fail the hex check", async () => {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          mode: "dark",
          raw: { primary: "red", secondary: "#a855f7", accent: "#f59e0b" },
          palette: { dark: { "--accent-fill": "hsl(1, 2%, 3%)" } },
        }),
      );

      await runBootstrap();

      assert.equal(document.body.classList.contains("dark-theme"), false);
      assert.equal(accentFill(), "");
    });

    it("readThemeMode: the saved theme, then the default mode, then the OS", () => {
      osDark = false;
      assert.equal(theme.readThemeMode(), "light", "nothing set: the OS");
      osDark = true;
      assert.equal(theme.readThemeMode(), "dark", "nothing set: the OS");

      cacheRecord({ ...RECORD, mode: "light" });
      assert.equal(theme.readThemeMode(), "light", "the default beats the OS");

      localStorage.setItem("theme", "dark");
      cacheRecord({ ...RECORD, mode: "light" });
      assert.equal(theme.readThemeMode(), "dark", "the saved theme beats the default");

      localStorage.removeItem("theme");
      cacheRecord({ ...RECORD, mode: null });
      assert.equal(theme.readThemeMode(), "dark", "a System default defers to the OS");
    });

    it("initTheme applies the default mode when the visitor has none", () => {
      cacheRecord({ ...RECORD, mode: "dark" });
      theme.initTheme();
      assert.equal(document.body.classList.contains("dark-theme"), true);
    });

    it("the customiser falls back to the default palette when the visitor has none", () => {
      const palette = cacheRecord({ ...RECORD, mode: null });
      paletteModule.reapplyCustomTheme(false);
      assert.equal(accentFill(), palette.light["--accent-fill"]);
    });

    it("re-derives the default palette rather than trusting the stored one", () => {
      const raw = { primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" };
      localStorage.setItem(KEY, JSON.stringify({ mode: null, raw, palette: { light: { "--accent-fill": "url(x)" } } }));
      paletteModule.reapplyCustomTheme(false);
      assert.equal(
        accentFill(),
        paletteModule.getDerivedPalette(raw.primary, raw.secondary, raw.accent).light["--accent-fill"],
      );
    });

    it("Reset removes the visitor's palette and falls back to the default", () => {
      const palette = cacheRecord({ ...RECORD, mode: null });
      const own = paletteModule.getDerivedPalette("#C02645", "#2ECDA7", "#6366F1");
      localStorage.setItem("rj_theme_palette", JSON.stringify(own));
      paletteModule.reapplyCustomTheme(false);
      assert.equal(accentFill(), own.light["--accent-fill"]);

      document.getElementById("theme-customizer-reset").click();

      assert.equal(localStorage.getItem("rj_theme_palette"), null);
      assert.equal(accentFill(), palette.light["--accent-fill"]);
    });

    it("Reset with no default goes back to the shipped colours", () => {
      const own = paletteModule.getDerivedPalette("#C02645", "#2ECDA7", "#6366F1");
      localStorage.setItem("rj_theme_palette", JSON.stringify(own));
      paletteModule.reapplyCustomTheme(false);

      document.getElementById("theme-customizer-reset").click();

      assert.equal(accentFill(), "");
    });
  });
});
