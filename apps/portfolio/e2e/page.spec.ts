import AxeBuilder from "@axe-core/playwright";
import { SECTIONS } from "../src/content/sections";
import { expect, hydrated, test } from "./support";

for (const { id } of SECTIONS) {
  test(`#${id} opens directly, survives a reload and has no serious accessibility problem`, async ({
    page,
    problems,
  }) => {
    await page.goto(`/#${id}`);
    for (const visit of ["first load", "reload"]) {
      if (visit === "reload") await page.reload();
      await hydrated(page, `#${id} h1, #${id} h2`);
      await hydrated(page, "#keyboard-overlay");
      await expect(page.locator("main > section:visible")).toHaveCount(1);
      await expect(page.locator(`#${id}`)).toBeVisible();
      await expect(page.locator("#nav-menu a[aria-current=page]")).toHaveAttribute("href", `#${id}`);
    }
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    const serious = violations.filter(({ impact }) => impact === "serious" || impact === "critical");
    expect(serious.map(({ id: rule, nodes }) => `${rule}: ${nodes.map(({ target }) => target).join(", ")}`)).toEqual(
      [],
    );
    expect(problems).toEqual([]);
  });
}

test("back and forward move between sections", async ({ page }) => {
  await page.goto("/");
  await hydrated(page, "#home h1");
  await page.evaluate(() => (location.hash = "#about"));
  await expect(page.locator("#about")).toBeVisible();
  await expect(page.locator("#home")).toBeHidden();
  await page.goBack();
  await expect(page.locator("#home")).toBeVisible();
  await page.goForward();
  await expect(page.locator("#about")).toBeVisible();
});

test("keeps the prerendered markup when React takes over", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      for (const element of document.querySelectorAll("#root *")) element.setAttribute("data-prerendered", "");
    });
  });
  // DOMContentLoaded fires after module scripts, so hold the app's code back until the marks are on.
  await page.route("**/assets/*.js", async (route) => {
    await page.waitForFunction(() => document.querySelector("#keyboard-overlay") !== null);
    await route.continue();
  });
  await page.goto("/#contact", { waitUntil: "commit" });
  await hydrated(page, "#contact h1");
  await hydrated(page, "#keyboard-overlay");
  await expect(page.locator("#root :not([data-prerendered])")).toHaveCount(0);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("every section can be read", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("main > section:visible")).toHaveCount(SECTIONS.length);
    await expect(page.locator(".noscript-banner")).toBeVisible();
  });
});
