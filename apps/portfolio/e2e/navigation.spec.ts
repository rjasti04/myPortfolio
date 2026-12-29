import { expect, hydrated, test } from "./support";

test("the header, the keyboard and the browser's buttons all move between sections", async ({ page, problems }) => {
  await page.goto("/");
  await hydrated(page, "#home h1");
  const isCompact = await page.locator("#hamburger-toggle").isVisible();
  if (isCompact) await page.locator("#hamburger-toggle").click();
  await page.locator("#nav-menu a[href='#hobbies']").click();
  await expect(page.locator("#hobbies")).toBeVisible();
  await expect(page.locator("#home")).toBeHidden();
  await expect(page).toHaveTitle("Hobbies | Rajeev Jasti");
  await expect(page).toHaveURL(/#hobbies$/);

  await hydrated(page, "#scroll-to-top");
  await page.keyboard.press("5");
  await expect(page.locator("#apps")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#hobbies")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#home")).toBeVisible();
  await expect(page).toHaveTitle("Rajeev Jasti | Principal Data Engineer");
  await page.goForward();
  await expect(page.locator("#hobbies")).toBeVisible();
  expect(problems).toEqual([]);
});

test("the open menu hangs below the header and inside its sides", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide screen shows the menu in the header");
  await page.goto("/");
  await hydrated(page, "#home h1");
  await page.locator("#hamburger-toggle").click();
  await expect(page.locator("#hamburger-toggle")).toHaveAttribute("aria-expanded", "true");
  const box = (selector: string) =>
    page.locator(selector).evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    });
  await expect
    .poll(async () => {
      const [header, menu] = [await box("header"), await box("#nav-menu")];
      return menu.top > header.bottom && menu.left >= header.left && menu.right <= header.right;
    })
    .toBe(true);
});

test("a link into a section's own state opens that section", async ({ page }) => {
  await page.goto("/#apps/dev-tools");
  await expect(page.locator("#apps")).toBeVisible();
  await expect(page.locator("main > section:visible")).toHaveCount(1);
  await hydrated(page, "#apps h2");
  await expect(page.locator("#apps")).toBeVisible();
});

test("the shortcuts overlay opens, holds focus and closes", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no key to press");
  await page.goto("/");
  await hydrated(page, "#scroll-to-top");
  await page.keyboard.press("?");
  const overlay = page.locator("#keyboard-overlay");
  await expect(overlay).toBeVisible();
  await expect(page.locator(".layout")).toHaveAttribute("inert", "");
  await page.keyboard.press("Tab");
  expect(await overlay.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(overlay).toBeHidden();
  await expect(page.locator(".layout")).not.toHaveAttribute("inert");
});
