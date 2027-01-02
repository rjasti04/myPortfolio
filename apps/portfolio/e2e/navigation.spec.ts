import { expect, hydrated, test } from "./support";

/** What the stylesheet chooses between. A closed menu leaves only its button. */
const NAVIGATIONS = { links: "#nav-menu", menu: "#hamburger-toggle", bar: ".mobile-bottom-nav" };
const SCREENS = [
  ["a phone", 390, 844, "bar"],
  ["a small phone on its side", 667, 375, "menu"],
  ["a large phone on its side", 844, 390, "menu"],
  ["a tablet held upright", 820, 1180, "bar"],
  ["a tablet on its side", 1024, 768, "menu"],
  ["a wide screen", 1280, 800, "links"],
  ["a wide screen stood upright", 1200, 1920, "links"],
] as const;

for (const [screen, width, height, shown] of SCREENS) {
  test(`${screen} has one navigation, the ${shown}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    for (const [name, selector] of Object.entries(NAVIGATIONS)) {
      await expect(page.locator(selector)).toBeVisible({ visible: name === shown });
    }
  });
}

test("the navigation, the keyboard and the browser's buttons all move between sections", async ({ page, problems }) => {
  await page.goto("/");
  await hydrated(page, "#home h1");
  // In the header on a wide screen, and behind the bar's More on a phone.
  const more = page.locator("#bottom-nav-more-toggle");
  if (await more.isVisible()) await more.click();
  await page.locator("nav a[href='#hobbies']:visible").click();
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

test.describe("on a tablet on its side", () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test("the open menu hangs below the header and inside its sides", async ({ page }) => {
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

  test("the open menu gives way to the bar when the tablet is turned upright", async ({ page }) => {
    await page.goto("/#hobbies");
    await hydrated(page, "#home h1");
    await page.locator("#hamburger-toggle").click();
    await expect(page.locator("#nav-menu")).toBeVisible();
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.locator("#nav-menu")).toBeHidden();
    await expect(page.locator("body")).not.toHaveClass(/nav-open|modal-scroll-locked/);
    await page.locator(".mobile-bottom-nav a[href='#apps']").click();
    await expect(page.locator("#apps")).toBeVisible();
  });
});

test("More opens the sections that the bar has no room for, and a turn of the phone closes it", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "a wide screen has every link in the header");
  await page.goto("/");
  await hydrated(page, "#home h1");
  const [more, menu] = [page.locator("#bottom-nav-more-toggle"), page.locator("#bottom-nav-more-menu")];
  await more.tap();
  await menu.getByRole("link", { name: "Contact" }).tap();
  await expect(page.locator("#contact")).toBeVisible();
  await expect(menu).toBeHidden();

  await more.tap();
  await expect(menu.getByRole("link", { name: "Contact" })).toHaveAttribute("aria-current", "page");
  // Where the header's menu is the navigation instead.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator("body")).not.toHaveClass(/dropdown-open/);
  await page.locator("#hamburger-toggle").tap();
  await page.locator("#nav-menu a[href='#apps']").tap();
  await expect(page.locator("#apps")).toBeVisible();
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
