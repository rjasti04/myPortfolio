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
      if (visit === "reload") {
        // For the check below: a colour caught halfway through a fade is not the one that stays.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.reload();
      }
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
      const prerendered = document.querySelectorAll("#root *");
      for (const element of prerendered) element.setAttribute("data-prerendered", "");
      document.documentElement.dataset.prerendered = String(prerendered.length);
    });
  });
  // DOMContentLoaded fires after module scripts, so hold the app's code back until the marks are on.
  // The pre-paint theme script is not a module, and the page waits for it.
  await page.route(/\/assets\/(?!theme-bootstrap).*\.js$/, async (route) => {
    await page.waitForFunction(() => document.querySelector("#keyboard-overlay") !== null);
    await route.continue();
  });
  await page.goto("/#contact", { waitUntil: "commit" });
  await hydrated(page, "#contact h1");
  await hydrated(page, "#keyboard-overlay");
  await hydrated(page, "#scroll-to-top");
  const total = Number(await page.locator("html").getAttribute("data-prerendered"));
  expect(total).toBeGreaterThan(1000);
  await expect(page.locator("#root [data-prerendered]")).toHaveCount(total);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("every section can be read", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("main > section:visible")).toHaveCount(SECTIONS.length);
    await expect(page.locator(".noscript-banner")).toBeVisible();
  });
});
