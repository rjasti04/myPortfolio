import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Locator, type Page } from "@playwright/test";

/** Every page these tests can open, with each of its views. */
export const VIEWS = {
  "/cron": ["cron", "regex"],
  "/crypto": ["encoders", "generators", "jwt", "time"],
  "/json": ["recipe"],
  "/diff": ["compare", "patch"],
  "/ucl": ["bracket"],
  "/worldcup": ["bracket"],
  "/arcade": ["breaker"],
} as const;

export const everyView = Object.entries(VIEWS).flatMap(([path, tabs]) => tabs.map((tab) => `${path}#${tab}`));

/**
 * The page is cut off from every other host, and a request to one fails the test (R4),
 * as does anything the browser complains about.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ context, page, baseURL }, provide) => {
      const problems: string[] = [];
      await context.route(
        (url) => url.protocol.startsWith("http") && !url.href.startsWith(baseURL!),
        (route) => {
          problems.push(`asked another host: ${route.request().url()}`);
          return route.abort();
        },
      );
      page.on("console", (message) => {
        // Playwright's own note about the workers it holds back.
        if (message.text().includes("registration blocked by Playwright")) return;
        if (["error", "warning"].includes(message.type())) problems.push(message.text());
      });
      page.on("pageerror", (error) => problems.push(error.message));
      await provide(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** Opens a page and waits until React has taken it over. */
export async function open(page: Page, address: string): Promise<void> {
  await page.goto(address);
  await expect(page).toHaveURL(/#\w+$/);
}

/** Keeps the page's own script waiting, to see what is there before it. Returns the way to let it go. */
export async function holdScript(page: Page, path: string): Promise<() => void> {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  await page.route(new RegExp(`/shelf${path}-.*\\.js$`), (route) => waiting.then(() => route.continue()));
  return release;
}

/** Presses at the first point, goes through the others and lets go at the last, with a finger or the mouse. */
export async function drag(page: Page, points: readonly { x: number; y: number }[], isTouch: boolean): Promise<void> {
  const [first, ...rest] = points;
  if (!first) return;
  if (!isTouch) {
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    for (const { x, y } of rest) await page.mouse.move(x, y, { steps: 5 });
    return page.mouse.up();
  }
  const session = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number }[]) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [first]);
  let { x, y } = first;
  for (const to of rest) {
    for (let step = 1; step <= 5; step += 1) {
      await touch("touchMove", [{ x: x + ((to.x - x) * step) / 5, y: y + ((to.y - y) * step) / 5 }]);
    }
    ({ x, y } = to);
  }
  await touch("touchEnd", []);
}

/** The middle of an element. */
export async function middleOf(element: Locator): Promise<{ x: number; y: number }> {
  await element.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await element.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** The serious and critical rules the page breaks, with the elements that do (R15). */
export async function accessibilityProblems(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(", ")}`);
}

/** How far the page can be scrolled sideways (R16). */
export const sideways = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(9999, window.scrollY);
    const x = window.scrollX;
    window.scrollTo(0, window.scrollY);
    return x;
  });

export { expect, type Page };
