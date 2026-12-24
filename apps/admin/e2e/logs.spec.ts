import type { LogEntry, LogsPage } from "@/domain/logs";
import {
  accessibilityProblems,
  answer,
  API,
  expect,
  heading,
  type Page,
  sideways,
  styleElements,
  test,
} from "./support";

const MARKUP = '<img src=x onerror="window.__pwned=1"><b>bold</b>';

const entry = (id: string, patch: Partial<LogEntry> = {}): LogEntry => ({
  id,
  timestamp: new Date(Date.now() - 60_000).toISOString(),
  service: "fastapi",
  level: "INFO",
  message: `GET /api/health 200 in 3 ms (${id})`,
  host: null,
  request_id: null,
  raw: null,
  ...patch,
});

const logsPage = (logs: LogEntry[], patch: Partial<LogsPage> = {}): LogsPage => ({
  status: "connected",
  detail: null,
  key: "logs:list",
  total_buffered: 48211,
  scanned: 600,
  oldest_scanned_at: new Date(Date.now() - 3_600_000).toISOString(),
  has_more: true,
  next_cursor: "12.0123456789abcdef",
  gap: false,
  summary: [
    { service: "httpd", warnings: 2, errors: 3 },
    { service: "fastapi", warnings: 1, errors: 0 },
  ],
  summary_scanned: 1000,
  logs,
  ...patch,
});

const startingRows = () => [
  entry("0123456789abcdef", {
    level: "ERROR",
    service: "httpd",
    // Long and unbroken, as a path or a token can be: it must not push the page sideways.
    message: `${MARKUP} upstream timed out /api/${"x".repeat(160)}`,
    host: "ip-10-0-0-1.eu-west-2.compute.internal",
    request_id: "9f2c1a7e-55b1-4c1e-9d1a-0123456789ab",
    raw: { pid: 7, path: `/api/${"y".repeat(120)}`, note: "<script>window.__pwned=2</script>" },
  }),
  entry("1123456789abcdef", { level: "WARNING", message: "Slow query: 812 ms" }),
  entry("2123456789abcdef", { service: "worker", host: "worker-1" }),
  entry("3123456789abcdef", { service: "alembic", level: "DEBUG" }),
];

/**
 * `GET /admin/logs` over a few entries, routed by the page so it is asked before the support
 * handler. A live-tail poll (`after=`) brings one new entry each time.
 */
async function logsApi(page: Page) {
  const asked: URL[] = [];
  let polls = 0;
  await page.route(
    (url) => url.href.startsWith(`${API}/admin/logs`),
    async (route) => {
      if (route.request().method() === "OPTIONS") return answer(route, {});
      const url = new URL(route.request().url());
      asked.push(url);
      if (url.searchParams.has("after")) {
        polls += 1;
        return answer(route, logsPage([entry(`f${polls}23456789abcdef`, { message: `tail entry ${polls}` })]));
      }
      return answer(route, logsPage(startingRows()));
    },
  );
  return asked;
}

async function openLogs(page: Page) {
  await page.goto("logs");
  await expect(heading(page, "Logs")).toBeVisible();
  await expect(page.getByRole("list", { name: "Log entries, newest first" })).toBeVisible();
}

const rows = (page: Page) => page.getByRole("list", { name: "Log entries, newest first" }).getByRole("listitem");

for (const theme of ["light", "dark"]) {
  test(`logs, a drawer open, are accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await logsApi(page);
    await openLogs(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("h1")).toHaveCount(1);
    await rows(page).first().getByRole("button", { name: "Show details" }).click();
    await expect(rows(page).first().locator("pre")).toBeVisible();
    await page.getByRole("button", { name: "Live tail" }).click();
    await expect(page.getByRole("button", { name: "Live tail" })).toHaveAttribute("aria-pressed", "true");
    expect(await accessibilityProblems(page)).toEqual([]);
    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });
}

test("log data stays text, and the filters go in the address", async ({ page, problems }) => {
  const asked = await logsApi(page);
  await openLogs(page);
  await expect(rows(page).first().getByText(MARKUP, { exact: false })).toBeVisible();
  await rows(page).first().getByRole("button", { name: "Show details" }).click();
  await expect(page.locator("main li img, main li b, main li script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();

  await page.getByRole("group", { name: "Filter by minimum level" }).getByRole("button", { name: "Warn+" }).click();
  await expect(page).toHaveURL(/\/admin\/logs\?level=WARNING$/);
  await expect.poll(() => asked.at(-1)?.searchParams.get("level")).toBe("WARNING");
  expect(problems).toEqual([]);
});

test("the focus stays in the search box while the rows repaint", async ({ page, problems }) => {
  const asked = await logsApi(page);
  await openLogs(page);
  await page.getByRole("button", { name: "Live tail" }).click();
  const box = page.getByRole("searchbox", { name: "Search logs" });
  await box.click();
  await box.pressSequentially("slo");
  // The live tail's poll lands while the owner is still typing.
  await expect(rows(page).first()).toContainText("tail entry 1", { timeout: 8000 });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("slo");
  await box.pressSequentially("w");
  await expect.poll(() => asked.some((url) => url.searchParams.get("query") === "slow")).toBe(true);
  await expect(page).toHaveURL(/\/admin\/logs\?q=slow$/);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("slow");
  expect(problems).toEqual([]);
});

test("logs do not scroll sideways at 360 pixels, a drawer open", async ({ page, problems }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await logsApi(page);
  await openLogs(page);
  await rows(page).first().getByRole("button", { name: "Show details" }).click();
  await expect(rows(page).first().locator("pre")).toBeVisible();
  expect(await sideways(page)).toBe(0);
  expect(problems).toEqual([]);
});
