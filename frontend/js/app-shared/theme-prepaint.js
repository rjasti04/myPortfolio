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
 * The root attribute is used by Dev Tools CSS. When loaded after <body> opens,
 * the same pass also applies the portfolio body's theme class and color scheme.
 */
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem("theme");
  } catch (e) {
    /* Storage is blocked; fall through to the system preference. */
  }
  if (theme !== "light" && theme !== "dark") {
    theme =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.setAttribute("data-theme", theme);
  if (document.body) {
    document.body.classList.toggle("dark-theme", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }
})();
