/** Light or dark, shared with the portfolio under the `theme` key. `public/shelf/theme.js` sets it before the first paint. */

export function toggleTheme(): void {
  const root = document.documentElement;
  const theme = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = theme;
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (bar?.dataset[theme]) bar.content = bar.dataset[theme];
  try {
    window.localStorage.setItem("theme", theme);
  } catch {
    // Blocked storage: the choice lasts as long as the page.
  }
}
