import { expect, hydrated, type Page, test } from "./support";

/** Opens the page at a section whose behaviour, and the page-wide effects, are running. */
async function open(page: Page, hash: string, ready: string): Promise<void> {
  await page.goto(`/${hash}`);
  await hydrated(page, ready);
  await hydrated(page, "#scroll-to-top");
}

test("the name rolls in and the portrait turns over", async ({ page, problems }) => {
  await open(page, "", "#home-portrait-flip");
  await expect(page.locator(".hero-char.kinetic-settled")).toHaveCount(11);
  await expect(page.locator(".hero-char").first()).toHaveCSS("opacity", "1");
  const portrait = page.locator("#home-portrait-flip");
  await portrait.click();
  await expect(portrait).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#home-portrait-status")).toHaveText("Showing the outdoor photo.");
  expect(problems).toEqual([]);
});

test("everything in a section shows once it is scrolled to", async ({ page, problems }) => {
  await open(page, "", "#about .stat-number");
  await page.evaluate(() => {
    window.location.hash = "#about";
  });
  const uptime = page.locator(".stat-card", { hasText: "Uptime" });
  await uptime.scrollIntoViewIfNeeded();
  await expect(uptime).toHaveCSS("opacity", "1");
  await expect(uptime.locator(".stat-number")).toHaveText("99.9%");
  expect(problems).toEqual([]);
});

test("the skills are a grid on a wide screen and a carousel on a phone", async ({ page, isMobile, problems }) => {
  await open(page, "", "#about .skills-carousel");
  // Laid out while its section was hidden, as it is for most visitors.
  await page.evaluate(() => {
    window.location.hash = "#about";
  });
  const cards = page.locator(".skill-group");
  await page.locator(".skills-title").scrollIntoViewIfNeeded();
  if (isMobile) {
    await expect(page.locator(".skill-group.is-active")).toHaveCSS("opacity", "1");
    await expect
      .poll(() => cards.evaluateAll((all) => all.filter((card) => card.scrollHeight > card.clientHeight).length))
      .toBe(0);
    // A phone resizes the page whenever its address bar comes or goes.
    const track = page.locator(".skills-grid");
    const height = await track.evaluate((grid) => grid.clientHeight);
    expect(height).toBeLessThan(500);
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    expect(await track.evaluate((grid) => grid.clientHeight)).toBe(height);
    await page.locator("#skills-carousel-pause").tap();
    await page.getByRole("tab", { name: "Show skill group 3 of 6" }).tap();
    await expect(cards.nth(2)).toHaveCSS("opacity", "1");
    await expect(cards.nth(0)).toHaveCSS("opacity", "0");
  } else {
    await page.setViewportSize({ width: 600, height: 800 });
    await expect(page.locator(".carousel-initialized")).toHaveCount(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const card of await cards.all()) await expect(card).toHaveCSS("opacity", "1");
  }
  expect(problems).toEqual([]);
});

test("one press opens an experience group, and one button opens them all", async ({ page, problems }) => {
  await open(page, "#resume", ".exp-group summary");
  const third = page.locator(".exp-group").nth(2);
  await expect(third).not.toHaveAttribute("open");
  await third.locator("summary").click();
  await expect(third).toHaveAttribute("open");
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.locator(".exp-group[open]")).toHaveCount(7);
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(page.locator(".exp-group[open]")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("the Tab key opens each experience group it reaches", async ({ page }) => {
  await open(page, "#resume", ".exp-group summary");
  const second = page.locator(".exp-group").nth(1);
  await page.locator(".exp-group summary").first().focus();
  await expect(second).not.toHaveAttribute("open");
  await page.keyboard.press("Tab");
  await expect(second.locator("summary")).toBeFocused();
  await expect(second).toHaveAttribute("open");
  await page.keyboard.press("Enter");
  await expect(second).not.toHaveAttribute("open");
});

test("the résumé opens in a dialog where the browser can show it", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone follows the link");
  await open(page, "#resume", "#resume-pdf-view");
  await hydrated(page, "#resume-pdf-modal");
  await page.locator("#resume-pdf-view").click();
  const dialog = page.getByRole("dialog", { name: "Rajeev Jasti's resume" });
  await expect(dialog).toBeVisible();
  const src = await dialog.locator("iframe").getAttribute("src");
  expect((await page.request.get(src ?? "")).headers()["content-type"]).toContain("pdf");
  for (const time of ["first", "second"]) {
    await expect(dialog.getByRole("button", { name: "Close" }), time).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.locator("#resume-pdf-view")).toBeFocused();
    await page.keyboard.press("Enter");
  }
});

test("a filtered shelf has an address, and Back leaves it", async ({ page, problems }) => {
  await open(page, "", "#apps .app-filter-chip");
  await page.evaluate(() => {
    window.location.hash = "#apps";
  });
  const tiles = page.locator(".app-tile:visible");
  await expect(tiles).toHaveCount(7);
  await page.getByRole("button", { name: /^Dev tools/ }).click();
  await expect(tiles).toHaveCount(3);
  await expect(page).toHaveURL(/#apps\/dev-tools$/);
  for (const tile of await tiles.all()) {
    await tile.scrollIntoViewIfNeeded();
    await expect(tile).toHaveCSS("opacity", "1");
  }
  await page.goBack();
  await expect(page.locator("#home")).toBeVisible();

  await open(page, "#apps/football", "#apps .app-filter-chip");
  await expect(tiles).toHaveCount(2);
  expect(problems).toEqual([]);
});
