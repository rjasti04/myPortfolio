import { expect, hydrated, type Page, test } from "./support";

/** Where the first match, or every match, is on the page. */
const boxes = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) =>
    elements.map((element) => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    }),
  );
type Box = Awaited<ReturnType<typeof boxes>>[number];
async function box(page: Page, selector: string): Promise<Box> {
  const [first] = await boxes(page, selector);
  if (!first) throw new Error(`Nothing matches ${selector}`);
  return first;
}
const near = (a: number, b: number) => Math.abs(a - b) <= 1;

test.describe("on a wide screen", () => {
  test.skip(({ isMobile }) => isMobile, "a phone has one column");
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the report packs into three columns that end level", async ({ page }) => {
    await page.goto("/#activity");
    await expect(page.locator("#app-act-overview .admin-card")).toHaveCount(6);
    const [traffic, devices, events, paths, cities, ai] = (await boxes(page, "#app-act-overview .admin-card")) as [
      Box,
      Box,
      Box,
      Box,
      Box,
      Box,
    ];
    expect(near(traffic.top, devices.top)).toBe(true);
    expect(near(devices.left, events.left) && events.top > devices.bottom).toBe(true);
    expect(near(paths.left, traffic.left) && near(cities.right, traffic.right)).toBe(true);
    expect(near(paths.bottom, events.bottom) && near(cities.bottom, events.bottom)).toBe(true);
    expect(near(ai.left, traffic.left) && near(ai.right, devices.right)).toBe(true);
  });

  test("experience has who and when beside the work", async ({ page }) => {
    await page.goto("/#resume");
    await hydrated(page, "#resume h1");
    const [who, groups, tags] = [
      await box(page, "#resume .job-who"),
      await box(page, "#resume .job-groups"),
      await box(page, "#resume .item-tags"),
    ];
    expect(groups.left).toBeGreaterThan(who.right);
    expect(near(tags.left, groups.left)).toBe(true);
  });

  test("the skills start on the first screen, however long the terminal session", async ({ page }) => {
    await page.goto("/#about");
    await hydrated(page, "#terminal-input");
    const heading = "#about .skills-title";
    await expect.poll(async () => (await box(page, heading)).bottom).toBeLessThan(900);
    const before = await box(page, heading);
    for (const command of ["help", "skills", "help"]) {
      await page.locator("#terminal-input").fill(command);
      await page.locator("#terminal-input").press("Enter");
    }
    await expect(page.locator("#terminal-body")).toContainText("skills");
    const [panel, text] = [await box(page, ".terminal-panel"), await box(page, "#about .hero")];
    expect(near(panel.height, text.height)).toBe(true);
    expect(near((await box(page, heading)).top, before.top)).toBe(true);
  });

  test("the shelf stands four and three, and a filtered one in equal columns", async ({ page }) => {
    await page.goto("/#apps");
    await hydrated(page, "#apps h2");
    const rows = async () => {
      const tops = (await boxes(page, ".app-tile:not(.is-filtered-out)")).map(({ top }) => Math.round(top));
      return [...new Set(tops)].map((top) => tops.filter((other) => other === top).length);
    };
    await expect.poll(rows).toEqual([4, 3]);
    const tile = await box(page, ".app-tile");
    expect((await box(page, ".app-tile-cta")).width).toBeLessThan(tile.width / 2);

    await page.getByRole("button", { name: /^Dev tools/ }).click();
    await expect.poll(rows).toEqual([3]);
    const [first, , last] = (await boxes(page, ".app-tile:not(.is-filtered-out)")) as [Box, Box, Box];
    const grid = await box(page, ".app-grid");
    expect(near(first.left, grid.left) && near(last.right, grid.right)).toBe(true);
  });

  test("contact's halves start level, with name and email in one row", async ({ page }) => {
    await page.goto("/#contact");
    await hydrated(page, "#contact-form");
    const [text, form] = [await box(page, ".contact-text-content"), await box(page, ".contact-form-container")];
    expect(near(text.top, form.top)).toBe(true);
    const [name, email] = [await box(page, "#contact-name"), await box(page, "#contact-email")];
    expect(near(name.top, email.top) && email.left > name.right).toBe(true);
    expect((await box(page, "#contact-message")).top).toBeGreaterThan(name.bottom);
  });
});

test("on a phone the chat button is small, in the corner and clear of the page's end", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide screen has room beside the page");
  await page.goto("/#hobbies");
  await hydrated(page, "#chat-toggle-btn");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const button = await box(page, "#chat-toggle-btn");
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  expect(button.width).toBe(48);
  expect(width - button.right).toBeLessThanOrEqual(20);
  expect(height - button.bottom).toBeLessThanOrEqual(20);
  await expect
    .poll(async () => (await box(page, "#hobbies .section-next-bridge-link")).bottom)
    .toBeLessThan(button.top);
});
