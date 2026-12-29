(function () {
  // A visit that opens on Activity or the AI page needs that section's stylesheet
  // straight away. main.js, which fetches it otherwise (lazy-styles.js), runs only
  // once the page and its modules are here. styles.css keeps the section unseen
  // until the class is on.
  var name = { "#activity": "activity", "#ai": "chat" }[window.location.hash];
  var link = name && document.getElementById(name + "-css");
  if (!link) return;
  link.addEventListener("load", function () {
    if (link.sheet) link.sheet.disabled = false;
    // As in lazy-styles.js: in effect before transitions are let go.
    void document.body.offsetHeight;
    document.documentElement.classList.add(name + "-styled");
  });
  // Off again, so that main.js asks for it once more.
  link.addEventListener("error", function () {
    link.setAttribute("disabled", "");
  });
  link.removeAttribute("disabled");
})();

(function () {
  // The admin's site default theme (cached by site-theme.js as
  // `rj_theme_default`) sits UNDER the visitor's own choices: it applies only
  // where the visitor has saved no `theme` and no `rj_theme_palette`. Read
  // here, before first paint, because fetching it first would block paint.
  var HEX = /^#[0-9a-fA-F]{6}$/;
  // Only what getDerivedPalette emits: its own keys, and values made of hex,
  // numbers, percentages and the hsl()/hsla()/radial-gradient() functions. Any
  // other function - url(), image-set(), var(), env() - is refused, so a
  // tampered cache can neither fetch nor reach past the palette.
  var SAFE_VALUE = /^[#a-zA-Z0-9%(),.\s-]+$/;
  var PALETTE_KEYS = {
    "--accent-fill": 1,
    "--accent-hover": 1,
    "--accent-mild": 1,
    "--accent-soft": 1,
    "--accent-text": 1,
    "--bg-gradient": 1,
    "--data-fill": 1,
    "--data-text": 1,
    "--on-accent": 1,
    "--on-accent-hover": 1,
    "--secondary-fill": 1,
    "--secondary-text": 1,
    "--skill-bg": 1,
  };
  function safeValue(value) {
    if (typeof value !== "string" || !SAFE_VALUE.test(value)) return false;
    return value.replace(/\b(?:hsla?|radial-gradient)\(/g, "").indexOf("(") === -1;
  }
  var site = null;
  try {
    var cached = JSON.parse(localStorage.getItem("rj_theme_default") || "null");
    var raw = cached && cached.raw;
    if (raw && HEX.test(raw.primary) && HEX.test(raw.secondary) && HEX.test(raw.accent)) {
      site = cached;
    }
  } catch (e) {
    site = null;
  }

  // The mode. Only "light" or "dark" counts as saved - anything else (no key,
  // "", a stale "auto") is unset, exactly as readStoredTheme() in theme.js
  // reads `theme`, so the site default lands here and not, with a flash, at
  // DOMContentLoaded (weekly audit 20261109-C4). The inline bootstrap in
  // index.html is not changed to match (its CSP hash would move): it can paint
  // a stale value light, and this step then corrects it before first paint.
  try {
    var storedMode = localStorage.getItem("theme");
    if (site && (site.mode === "light" || site.mode === "dark") && storedMode !== "light" && storedMode !== "dark") {
      document.body.classList.toggle("dark-theme", site.mode === "dark");
      document.documentElement.style.colorScheme = site.mode;
      var csMeta = document.querySelector('meta[name="color-scheme"]');
      if (csMeta) csMeta.content = site.mode;
      // privacy.html also carries theme-prepaint's root attribute.
      if (document.documentElement.hasAttribute("data-theme")) {
        document.documentElement.setAttribute("data-theme", site.mode);
      }
    }
  } catch (e) {
    /* Storage blocked: the inline bootstrap's choice stands. */
  }

  try {
    var contrastMq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-contrast: more), (prefers-contrast: high)")
        : null;
    var highContrast = Boolean(contrastMq && contrastMq.matches);
    if (highContrast && document.body) {
      document.body.style.removeProperty("--accent-text");
    }
    var savedPalette = localStorage.getItem("rj_theme_palette");
    var palette = savedPalette ? JSON.parse(savedPalette) : site && site.palette;
    // Validate every palette entry (saved or site-default) before painting so
    // an edited localStorage record cannot inject arbitrary CSS properties or url().
    if (palette) {
      var isDark = document.body.classList.contains("dark-theme");
      var modeColors = isDark ? palette.dark : palette.light;
      if (modeColors) {
        for (var key in modeColors) {
          if (Object.prototype.hasOwnProperty.call(modeColors, key)) {
            var value = modeColors[key];
            if (highContrast && key === "--accent-text") continue;
            if (!(Object.prototype.hasOwnProperty.call(PALETTE_KEYS, key) && safeValue(value))) continue;
            document.body.style.setProperty(key, value);
          }
        }

        // The custom properties are only half of the repaint: the mobile
        // browser toolbar - and the top bar of the installed PWA - is painted
        // from the theme-color meta tag, which carries the shipped amber until
        // something writes to it. Without this, a visitor with a saved palette
        // launches on the wrong bar colour until `applyTheme()` runs at
        // DOMContentLoaded, which is most visible in the standalone app,
        // straight after the splash.
        //
        // Taken from the palette rather than from a computed style: this runs
        // before first paint, deliberately, so there may be no resolved value
        // to read yet. `syncThemeColorMeta()` in theme-palette.js takes over
        // from here and does read the live one.
        var meta = document.querySelector('meta[name="theme-color"]');
        var accent = modeColors["--accent-fill"];
        if (meta && accent && safeValue(accent)) {
          meta.setAttribute("content", accent);
        }
      }
    }
  } catch (e) {
    console.error("Failed to load custom theme palette", e);
  }
})();
