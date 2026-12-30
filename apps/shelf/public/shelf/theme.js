// What has to be known before the first paint: light or dark, and whether the page
// will open on something else than a first visit's. A file, because the pages' policy
// refuses inline scripts. src/shell/theme.ts reads the same theme.
(function () {
  var html = document.documentElement;
  var theme = null;
  var saved = null;
  try {
    theme = window.localStorage.getItem("theme");
    saved = window.localStorage.getItem(html.dataset.store);
  } catch {
    // Storage is blocked: the system's choice below.
  }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  html.dataset.theme = theme;
  var bar = document.querySelector('meta[name="theme-color"]');
  if (bar && bar.dataset[theme]) bar.content = bar.dataset[theme];
  // What was saved or linked is put in by React. Until then base.css holds the
  // prerendered page back, which would show somebody else's schedule for a moment.
  var isFirstView = !location.hash || location.hash === "#" + html.dataset.view;
  if (saved || location.search || !isFirstView) html.dataset.pending = "";
})();
