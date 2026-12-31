/**
 * Theme resolution for /privacy, before first paint.
 *
 * A classic script, not a module: a saved light theme applied when the modules
 * run is a visible dark flash. The page's CSP allows no inline script, so this
 * is a file, the same choice as js/theme-bootstrap.js, and built the same way
 * (an IIFE entry in scripts/build.mjs).
 *
 * Besides the root attribute, and because it is loaded after <body> opens and
 * wears the SPA's stylesheet, it applies the portfolio body's theme class and
 * colour scheme, and marks the root `js-enabled` as index.html's inline
 * pre-boot script does, so the header's `.js-only` controls paint with the page
 * rather than popping in when the module runs.
 */
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem("theme");
  } catch (e) {
    /* Storage is blocked; fall through to the system preference. */
  }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.setAttribute("data-theme", theme);
  var csMeta = document.querySelector('meta[name="color-scheme"]');
  if (csMeta) csMeta.content = theme;
  if (document.body) {
    document.body.classList.toggle("dark-theme", theme === "dark");
    document.documentElement.style.colorScheme = theme;
    document.documentElement.classList.add("js-enabled");
  }
})();
