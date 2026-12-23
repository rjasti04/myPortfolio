import { ago, MINUTE, names, REPORT } from "./report";
import { accessibilityProblems, answerAfterPreflight, API, expect, hydrated, type Page, test } from "./support";

const EVENTS = [
  {
    event_id: 4,
    event_type: "copy_email",
    page_path: "/#contact",
    event_data: { success: true },
    created_at: ago(5000),
  },
  { event_id: 3, event_type: "click", page_path: "/#apps", event_data: { tag: "A" }, created_at: ago(4 * MINUTE) },
  {
    event_id: 2,
    event_type: "theme_change",
    page_path: "/",
    event_data: { theme: "dark" },
    created_at: ago(20 * MINUTE),
  },
  { event_id: 1, event_type: "page_view", page_path: "/", event_data: {}, created_at: ago(50 * MINUTE) },
];
const VISIT: Record<string, unknown> = {
  events: EVENTS,
  summary: { total_events: 4, distinct_paths: 3, first_event_at: EVENTS[3]?.created_at },
  funnel: {
    steps: [
      { path: "/", hits: 2, share: 0.5 },
      { path: "/#apps", hits: 1, share: 0.25 },
    ],
    transitions: [{ from: "/", to: "/#apps", weight: 1 }],
  },
};
/** Answers everything that the section asks for. Returns the queries to the report as they come in. */
async function open(page: Page, baseURL: string | undefined): Promise<URL[]> {
  const queries: URL[] = [];
  await page.route(
    (url) => url.href.startsWith(API) && /\/(events|summary|funnel)$/.test(url.pathname),
    async (route) => {
      const part = new URL(route.request().url()).pathname.split("/").at(-1) as string;
      await answerAfterPreflight(route, VISIT[part]);
    },
  );
  await page.route(`${API}/sessions/*/stream`, (route) => {
    const event = { i: 5, t: Date.now(), e: "scroll_depth", p: "/#activity", d: { percent: 50 } };
    // The browser comes back for more once it has it all, but not while a test runs.
    const body = `retry: 600000\n\nevent: activity\ndata: ${JSON.stringify(event)}\n\n`;
    const headers = {
      "Content-Type": "text/event-stream",
      "Access-Control-Allow-Origin": new URL(baseURL as string).origin,
      "Access-Control-Allow-Credentials": "true",
    };
    return route.fulfill({ body, headers });
  });
  await page.route(
    (url) => url.href.startsWith(`${API}/analytics/app/`),
    async (route) => {
      const url = new URL(route.request().url());
      if (await answerAfterPreflight(route, REPORT[url.pathname.split("/").at(-1) as string])) queries.push(url);
    },
  );
  await page.goto("/#activity");
  await hydrated(page, "#act-tab-app");
  await hydrated(page, "#scroll-to-top");
  await expect(page.locator(".admin-kpis")).toBeVisible();
  return queries;
}

/** Whether all of an element is on the screen. */
const isOnScreen = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const { top, left, right, bottom } = element.getBoundingClientRect();
    return top >= 0 && left >= 0 && right <= window.innerWidth && bottom <= window.innerHeight;
  });
const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

test("the report shows what the site is used for", async ({ page, baseURL, problems }) => {
  const queries = await open(page, baseURL);
  await expect(page.locator(".admin-kpi-value").first()).toHaveText("1,200");
  await expect(page.locator("#app-act-updated")).toHaveText(/^Updated \d/);
  // Its stylesheet came with it.
  await expect(page.locator(".admin-kpis")).toHaveCSS("display", "grid");
  await expect(page.locator(".admin-trend-col")).toHaveCount(30);

  const events = page.locator(".admin-card", { hasText: "Event mix" });
  await expect(events.locator(".admin-bar-label")).toHaveText(names.slice(0, 5));
  await events.getByRole("button", { name: "Next events" }).click();
  await expect(events.locator(".admin-bar-label")).toHaveText(names.slice(5));
  await expect(events.getByRole("button", { name: "Previous events" })).toBeFocused();

  const plot = page.getByRole("group", { name: /^Events per day/ });
  await plot.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".admin-trend-tip")).toBeVisible();

  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page.locator(".admin-trend-col")).toHaveCount(8);
  expect(queries.filter(({ search }) => search === "?days=7")).toHaveLength(4);

  expect(await overflows(page)).toBe(false);
  expect(await accessibilityProblems(page, "#activity")).toEqual([]);
  expect(problems).toEqual([]);
});

test("a period is chosen in the calendar", async ({ page, baseURL, problems }) => {
  const queries = await open(page, baseURL);
  const custom = page.locator("#app-act-custom-btn");
  await custom.scrollIntoViewIfNeeded();
  await custom.click();
  const calendar = page.getByRole("dialog", { name: "Custom date range picker" });
  await expect(calendar).toBeVisible();
  await expect(calendar.locator(".is-today")).toBeFocused();
  expect(await isOnScreen(page, ".admin-calendar-popover")).toBe(true);
  expect(await accessibilityProblems(page, ".admin-calendar-popover")).toEqual([]);

  // Tab stays in it.
  for (let count = 0; count < 45; count++) {
    await page.keyboard.press("Tab");
    expect(await calendar.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await calendar.getByRole("button", { name: "Previous month" }).click();
  const days = calendar.locator(".admin-calendar-day");
  await days.nth(2).click();
  await days.nth(11).click();
  await expect(calendar.locator(".admin-calendar-summary")).toHaveText(/\(10 days\)$/);
  await expect(calendar.locator(".is-in-range")).toHaveCount(8);
  await calendar.getByRole("button", { name: "Apply" }).click();
  await expect(calendar).toHaveCount(0);
  await expect(custom).toBeFocused();
  await expect(custom).toHaveText(/ – /);
  await expect.poll(() => queries.filter(({ searchParams }) => searchParams.has("start_date")).length).toBe(4);

  // Back at the page, which can be scrolled again.
  await expect(page.locator("body")).not.toHaveClass(/modal-scroll-locked/);
  await custom.click();
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveCount(0);
  await expect(custom).toBeFocused();
  expect(problems).toEqual([]);
});

test("the calendar is all there on a phone that lies on its side", async ({ page, baseURL, isMobile }) => {
  test.skip(!isMobile, "for the phone");
  await page.setViewportSize({ width: 740, height: 340 });
  await open(page, baseURL);
  await page.locator("#app-act-custom-btn").click();
  await expect(page.locator(".admin-calendar-popover")).toBeVisible();
  expect(await isOnScreen(page, ".admin-calendar-popover")).toBe(true);
  await page.locator(".admin-calendar-btn--cancel").click();
  await expect(page.locator(".admin-calendar-popover")).toHaveCount(0);
});

test("the visit is shown as it goes on", async ({ page, baseURL, isMobile, problems }) => {
  await open(page, baseURL);
  await page.getByRole("tab", { name: "App activity" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Session activity" })).toBeFocused();

  const log = page.locator("#act-stream .act-ev-text");
  // The first one came with the stream.
  await expect(log).toHaveText([
    "Read 50% of /#activity",
    "Copied the email address",
    "Clicked a link on /#apps",
    "Switched to the dark theme",
    "Arrived on /",
  ]);
  await expect(page.locator("#act-stat-duration")).toHaveText(/^5\dm \d\ds$/);
  await expect(page.locator("#act-live")).toHaveText("Live");
  const stages = page.locator(".act-chain");
  if (isMobile) {
    // They are wider than the screen, and the keyboard can scroll them.
    await expect(stages).toHaveAttribute("tabindex", "0");
  } else {
    await expect(page.locator(".act-bar")).toHaveAttribute("data-chain-inline", "");
    await expect(stages).not.toHaveAttribute("tabindex");
  }
  // The Contact events have a colour of their own.
  expect(
    await page.evaluate(() => Number(document.documentElement.style.getPropertyValue("--fam-reach-hue"))),
  ).toBeGreaterThan(0);

  await page
    .getByRole("button", { name: /^1 event around/ })
    .first()
    .click();
  await expect(log).toHaveText(["Arrived on /"]);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page.locator("#act-families button").first()).toBeFocused();
  await page.getByRole("searchbox", { name: "Search your events" }).fill("email");
  await expect(log).toHaveText(["Copied the email address"]);
  await page.getByRole("button", { name: "Show the raw data for this event" }).click();
  await expect(page.locator(".act-ev-pre")).toHaveText(/"success": true/);

  expect(await overflows(page)).toBe(false);
  expect(await accessibilityProblems(page, "#activity")).toEqual([]);
  expect(problems).toEqual([]);
});
