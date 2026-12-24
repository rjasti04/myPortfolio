// Sets light or dark before the first paint. A file, because the page's policy
// refuses inline scripts. src/app/theme.ts reads the same choice.
(function () {
  var theme = null;
  try {
    theme = window.localStorage.getItem("theme");
  } catch {
    // Storage is blocked: the system's choice below.
  }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.dataset.theme = theme;
})();
