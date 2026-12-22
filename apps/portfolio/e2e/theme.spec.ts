import type { Page } from "@playwright/test";
import { answer, API, expect, hydrated, test } from "./support";

const accent = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--accent-fill").trim());

test("a chosen theme and palette are there before the app's own code", async ({ page, problems }) => {
  await page.goto("/");
  await hydrated(page, "#theme-toggle");
  const shipped = await accent(page);
  await page.locator("#theme-toggle").click();
  await expect(page.locator("body")).toHaveClass(/dark-theme/);

  await hydrated(page, "#palette-toggle");
  await page.locator("#palette-toggle").click();
  await page.locator("[data-preset=matrix]").click();
  await page.locator("#theme-customizer-apply").click();
  await expect(page.locator("#theme-customizer-menu")).toBeHidden();
  const chosen = await accent(page);
  expect(chosen).not.toBe(shipped);

  // Only the module scripts are held back: the pre-paint one is a plain script.
  await page.route("**/assets/index-*.js", () => {});
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator("#home h1")).toBeVisible();
  await expect(page.locator("body")).toHaveClass(/dark-theme/);
  expect(await accent(page)).toBe(chosen);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", chosen);
  expect(problems).toEqual([]);
});

test("the palette panel fits the screen, and its colour editor stays inside it", async ({ page }) => {
  await page.goto("/");
  await hydrated(page, "#palette-toggle");
  await page.locator("#palette-toggle").click();
  const panel = page.locator("#theme-customizer-menu .customizer-content");
  await expect(panel).toBeInViewport({ ratio: 0.99 });
  for (const color of ["primary", "accent"]) {
    await page.locator(`#color-${color}`).click();
    const editor = page.locator("#theme-color-popover");
    await expect(editor).toBeVisible();
    const [outer, inner] = [await panel.boundingBox(), await editor.boundingBox()];
    if (!outer || !inner) throw new Error("not laid out");
    expect(inner.y).toBeGreaterThanOrEqual(outer.y);
    expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
  }
});

test("the owner's default is asked for, painted, and there on the next visit", async ({ page }) => {
  const theme = { mode: "dark", primary: "#0EA5E9", secondary: "#A855F7", accent: "#F59E0B", updated_at: null };
  await page.route(`${API}/theme`, (route) => answer(route, theme));
  await page.goto("/");
  await expect(page.locator("body")).toHaveClass(/dark-theme/);
  expect(await accent(page)).toBe("hsl(199, 89%, 48%)");
  await page.route("**/assets/index-*.js", () => {});
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator("#home h1")).toBeVisible();
  await expect(page.locator("body")).toHaveClass(/dark-theme/);
});
