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

const pageHeight = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight);
async function talkToTerminal(page: Page) {
  for (const command of ["help", "skills", "help", "skills", "help", "skills"]) {
    await page.locator("#terminal-input").fill(command);
    await page.locator("#terminal-input").press("Enter");
  }
  const log = page.locator("#terminal-body");
  await expect.poll(() => log.evaluate((body) => body.scrollHeight > 2 * body.clientHeight)).toBe(true);
}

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
    const [before, height] = [await box(page, heading), await pageHeight(page)];
    await talkToTerminal(page);
    expect(await pageHeight(page)).toBe(height);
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

test("on a phone the chat button is small, over the bar's corner and clear of the page's end", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "a wide screen has room beside the page");
  await page.goto("/#hobbies");
  await hydrated(page, "#chat-toggle-btn");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const button = await box(page, "#chat-toggle-btn");
  const bar = await box(page, ".mobile-bottom-nav");
  expect(button.width).toBe(48);
  expect(bar.right - button.right).toBeLessThanOrEqual(20);
  expect(bar.top - button.bottom).toBe(20);
  await expect
    .poll(async () => (await box(page, "#hobbies .section-next-bridge-link")).bottom)
    .toBeLessThan(button.top);
});

test.describe("on the narrowest phone, the bar at the foot of the screen", () => {
  test.skip(({ isMobile }) => !isMobile, "a wide screen has the links in the header");
  test.use({ viewport: { width: 320, height: 568 } });
  test.beforeEach(async ({ page }) => {
    await page.goto("/#resume");
    await hydrated(page, "#resume h1");
    await page.evaluate(() => window.scrollTo(0, 600));
    await expect(page.locator("#scroll-to-top")).toBeVisible();
  });

  test("is the header's card over again, as far from the edges", async ({ page }) => {
    const card = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        const { backgroundColor, backgroundImage, border, borderRadius, boxShadow } = getComputedStyle(element);
        return { backgroundColor, backgroundImage, border, borderRadius, boxShadow };
      });
    // Both fade to their denser fill once the page is scrolled.
    await expect(async () => {
      expect(await card(".mobile-bottom-nav")).toEqual(await card("header.scrolled"));
    }).toPass({ timeout: 5_000 });
    const header = await box(page, "header");
    const bar = await box(page, ".mobile-bottom-nav");
    expect([bar.left, bar.width, bar.height]).toEqual([header.left, header.width, header.height]);
    expect(568 - bar.bottom).toBe(header.top);
  });

  test("has five targets that fill it from side to side", async ({ page }) => {
    const names = await page.evaluate(() => {
      const nav = document.querySelector(".mobile-bottom-nav")!;
      const { left, top, height } = nav.getBoundingClientRect();
      const [edge, column] = [7, (nav.clientWidth - 12) / 5];
      const nameAt = (x: number, y: number) =>
        document
          .elementFromPoint(left + edge + x, top + y)
          ?.closest("a, button")
          ?.getAttribute("aria-label");
      return Array.from({ length: 5 }, (_, index) =>
        [2, column / 2, column - 2].flatMap((x) => [2, height - 2].map((y) => nameAt(index * column + x, y))),
      );
    });
    expect(names).toEqual(
      ["Home", "About", "Experience", "Apps", "More sections"].map((name) => Array<string>(6).fill(name)),
    );
  });

  test("marks the section on show in the visitor's own high-contrast colors too", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const colors = () =>
      page.evaluate(() => {
        const sample = document.body.appendChild(document.createElement("i"));
        sample.style.cssText = "forced-color-adjust: none; background: Highlight; color: HighlightText";
        return [document.querySelector(".mobile-bottom-nav .active")!, sample].map((element) => {
          const { color, backgroundColor } = getComputedStyle(element);
          return `${color} on ${backgroundColor}`;
        });
      });
    await expect(async () => {
      const [icon, selected] = await colors();
      expect(icon).toBe(selected);
    }).toPass({ timeout: 5_000 });
  });

  test("opens More over itself, clear of the corner buttons, with room for every name", async ({ page }) => {
    await page.locator("#bottom-nav-more-toggle").tap();
    const panel = ".bottom-nav-sheet";
    await expect
      .poll(async () => near((await box(page, ".mobile-bottom-nav")).top - (await box(page, panel)).bottom, 8))
      .toBe(true);
    await expect(page.locator("#chat-toggle-btn")).toBeHidden();
    await expect(page.locator("#scroll-to-top")).toBeHidden();
    const [tiles, names] = [await boxes(page, `${panel} a`), await boxes(page, `${panel} .nav-label`)];
    expect(tiles).toHaveLength(4);
    for (const [index, tile] of tiles.entries()) expect(tile.right - names[index]!.right).toBeGreaterThanOrEqual(8);
    const fits = await page
      .locator(`${panel} .nav-label`)
      .evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth));
    expect(fits).toBe(true);
  });
});

test("the AI page's greeting starts at its top on a short phone, and scrolls", async ({ page, isMobile }) => {
  test.skip(!isMobile, "it fits a wide screen");
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto("/#ai");
  await hydrated(page, "#ai-page-input");
  const top = async () => (await box(page, ".ai-hero-icon")).top - (await box(page, ".ai-content-area")).top;
  await expect.poll(top).toBe(16);
  await page.locator(".ai-content-area").evaluate((area) => area.scrollTo(0, area.scrollHeight));
  const [lastStarter, area] = [
    (await boxes(page, ".ai-empty-view button")).at(-1)!,
    await box(page, ".ai-content-area"),
  ];
  expect(lastStarter.bottom).toBeLessThan(area.bottom);
  await expect(page.locator("#ai-jump-btn")).toBeHidden();
});

test("Home fits the screen over the bar, without scrolling", async ({ page }) => {
  // What a browser's own bars leave of a phone, and a tablet held upright.
  for (const [width, height] of [
    [320, 454],
    [375, 553],
    [390, 664],
    [412, 732],
    [768, 954],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await hydrated(page, "#home h1");
    const screen = `${width}x${height}`;
    expect(await pageHeight(page), screen).toBe(height);
    await expect
      .poll(async () => (await box(page, ".mobile-bottom-nav")).top - (await box(page, ".home-socials")).bottom, screen)
      .toBeGreaterThanOrEqual(16);
  }
});

test("on a phone a long terminal session leaves no blank page below it", async ({ page, isMobile }) => {
  test.skip(!isMobile, "measured with the wide layout above");
  await page.goto("/#about");
  await hydrated(page, "#terminal-input");
  await page.getByRole("button", { name: "Show or hide the command prompt" }).tap();
  await talkToTerminal(page);
  const end = await page.evaluate(
    () => window.scrollY + document.querySelector("main")!.getBoundingClientRect().bottom,
  );
  expect(await pageHeight(page)).toBeLessThanOrEqual(Math.ceil(end) + 1);
});

test("on a phone a banner stays clear of the open chat", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide screen shows the two side by side");
  await page.goto("/#apps");
  await hydrated(page, "#chat-toggle-btn");
  await page.evaluate(() => {
    for (const name of ["update-banner", "offline-banner"]) {
      const banner = document.createElement("div");
      banner.className = name;
      banner.textContent = "A new version of this site is ready.";
      document.body.append(banner);
    }
  });
  await page.locator("#chat-toggle-btn").tap();
  await expect(page.locator("#chat-input")).toBeVisible();
  const dialog = async () => (await box(page, ".chat-dialog")).top;
  await expect.poll(async () => (await box(page, ".update-banner")).bottom < (await dialog())).toBe(true);
  expect((await box(page, ".offline-banner")).bottom).toBeLessThan(await dialog());
});
