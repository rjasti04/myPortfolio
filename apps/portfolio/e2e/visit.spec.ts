import type { Request } from "@playwright/test";
import { API, expect, hydrated, type Page, pullDown, test } from "./support";

/** What the page tells the API about the visit. */
function record(page: Page) {
  const requests: Request[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(API) && request.method() !== "GET") requests.push(request);
  });
  const to = (end: string) => requests.filter((request) => request.url().endsWith(end));
  const events = (): { event_type: string; page_path: string; event_data: object }[] =>
    to("/events/bulk").flatMap((request) => request.postDataJSON().events);
  return { to, events };
}

test("a visit is recorded from page to page, and is one visit", async ({ page, problems }) => {
  const { to, events } = record(page);
  await page.goto("/");
  await hydrated(page, "#keyboard-overlay");
  await expect.poll(() => events().map((event) => event.event_type)).toContain("page_view");
  await page.locator("#home").getByRole("link", { name: "About me" }).click();
  await expect
    .poll(events)
    .toContainEqual(
      expect.objectContaining({ event_type: "click", event_data: expect.objectContaining({ tag: "A" }) }),
    );
  expect(to("/events/bulk")[0]?.headers()["x-session-token"]).toBe("token");

  await page.reload();
  await expect.poll(events).toContainEqual(
    expect.objectContaining({
      event_type: "page_view",
      page_path: "/#about",
      event_data: expect.objectContaining({ is_reload: true }),
    }),
  );
  await expect.poll(() => to("/heartbeat").length).toBeGreaterThan(0);
  expect(to("/sessions")).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("everything works where recording is blocked", async ({ page }) => {
  await page.route(`${API}/**`, (route) => route.abort());
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto("/");
  await hydrated(page, "#keyboard-overlay");
  await page.locator("#home").getByRole("link", { name: "About me" }).click();
  await expect(page.locator("#about")).toBeVisible();
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(failures).toEqual([]);
});

test("pulling down reloads the page, and the AI view within its frame", async ({ page, isMobile }) => {
  test.skip(!isMobile, "it needs a touch screen");
  for (const [address, scroller, own] of [
    ["/", "#home", ".ptr-indicator--viewport"],
    ["/#ai", "#ai .ai-content-area", "#ai .ptr-indicator"],
  ] as const) {
    await page.goto(address);
    const indicator = page.locator(own);
    await expect(indicator).toBeAttached();
    await page.evaluate(() => (document.documentElement.dataset.before = ""));
    // While one section slides to the next, a touch lands on the page and not on the section.
    const start = await page
      .waitForFunction((target) => {
        const y = (document.querySelector(target)?.getBoundingClientRect().y ?? 0) + 60;
        return document.elementFromPoint(200, y)?.closest(target) ? y : 0;
      }, scroller)
      .then((y) => y.jsonValue());
    const lift = await pullDown(page, start, 120);
    await expect(indicator).toHaveAttribute("style", /--ptr-progress: 1;/);
    await lift();
    await expect(page.locator("html")).not.toHaveAttribute("data-before");
  }
});
