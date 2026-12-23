/** The real worker in a real browser. Every other spec blocks it, so that the tests see each request. */
import { expect, hydrated, type Page, test } from "./support";

test.use({ serviceWorkers: "allow" });

const isServed = (page: Page) => page.waitForFunction(() => navigator.serviceWorker.controller !== null);

test("the page opens without a network once it has been seen", async ({ page, context }) => {
  await page.goto("/");
  await isServed(page);
  await context.setOffline(true);
  await page.goto("/?s=shared#about");
  await hydrated(page, "#about h1, #about h2");
  await expect(page.locator("#about")).toBeVisible();
  await expect(page.locator(".offline-banner")).toHaveText("You are offline");
  await expect(page.locator(".update-banner")).toHaveCount(0);
  const keys = await page.evaluate(async () => {
    const [name = ""] = (await caches.keys()).filter((key) => key.startsWith("rj-portfolio-"));
    return (await (await caches.open(name)).keys()).map(({ url }) => url);
  });
  expect(keys.filter((url) => url.includes("?"))).toEqual([]);
});

test("a newer build is offered, and Refresh moves to it", async ({ page, context }) => {
  let build = 1;
  await context.route("**/sw.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n// Build ${build}` });
  });
  await page.goto("/");
  await isServed(page);
  await expect(page.locator(".update-banner")).toHaveCount(0);
  build = 2;
  await page.reload();
  await expect(page.locator(".update-banner")).toContainText("A new version is available!");
  await page.evaluate(() => (document.documentElement.dataset.before = ""));
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-before");
  await hydrated(page, "#keyboard-overlay");
  await isServed(page);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).waiting)).toBeNull();
  await expect(page.locator(".update-banner")).toHaveCount(0);
});
