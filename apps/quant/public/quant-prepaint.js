// Applies Quant's independent Chartroom theme before first paint without an inline script.
// Never reads or writes Portfolio's theme keys or body.dark-theme (ADR-038).
(function () {
  try {
    var stored = window.localStorage.getItem("quant_theme");
    var theme = stored === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-quant-theme", theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", theme === "light" ? "#F2F5FA" : "#0C1424");
    }
  } catch {
    document.documentElement.setAttribute("data-quant-theme", "dark");
  }
})();
