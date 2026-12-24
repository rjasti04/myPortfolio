/**
 * Theme resolution for the Dev Tools apps, before first paint.
 *
 * A classic script, not a module: it is loaded blocking in <head>, ahead of
 * the stylesheets, which is the only point early enough. The four pages hard
 * code data-theme="dark" (the no-JS default), and their modules used to apply
 * a saved light theme at DOMContentLoaded - a visible dark flash on every load
 * for anyone who picked light. The SPA and the predictors resolve it early
 * already; these pages carry a CSP with `script-src 'self'`, so this is a
 * file rather than an inline script needing four more pinned hashes. The same
 * choice as js/theme-bootstrap.js, and built the same way (an IIFE entry in
 * scripts/build.mjs).
 *
 * The root attribute is used by Dev Tools CSS. When loaded after <body> opens -
 * as privacy.html does, because it wears the SPA's stylesheet (the old /admin
 * page, which wore the SPA's header too, did the same) - the same pass also applies the portfolio body's theme class and colour
 * scheme, and marks the root `js-enabled` as index.html's inline pre-boot
 * script does, so the header's `.js-only` controls paint with the page rather
 * than popping in when the module runs.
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
