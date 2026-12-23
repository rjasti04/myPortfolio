import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page, type Request, type Route } from "@playwright/test";
import { REPORT } from "./report";

/** The page's own policy stops its look for an API on this machine, so it settles on production's. */
export const API = "https://rjasti.com/api";
const LOCAL_API = "http://localhost:8000/health";
/** What the browser says because of how these tests run. */
const EXPECTED = [LOCAL_API, "Local API health check", "Service Worker registration blocked by Playwright"];

/**
 * Every page here is cut off from the network: a test run must not send
 * production anything. The API answers as it does for a new visitor. A test that
 * needs another answer routes it itself; a later route is asked first.
 */
export const test = base.extend<{ problems: string[] }>({
  // On the context, so that it holds for a tab the page opens too.
  context: async ({ context, baseURL }, provide) => {
    await context.route(
      (url) => url.protocol.startsWith("http") && !(baseURL && url.href.startsWith(baseURL)),
      (route) => route.abort(),
    );
    await context.route(`${API}/theme`, (route) => answer(route, { theme: null }));
    await context.route(`${API}/sessions`, (route) =>
      answer(route, { session_id: "11111111-1111-4111-8111-111111111111", session_token: "token" }, 201),
    );
    await context.route(`${API}/sessions/*/*`, (route) => answer(route, {}));
    await context.route(`${API}/chat/history`, (route) => answerAfterPreflight(route, { conversations: [] }));
    await context.route(`${API}/events/bulk`, (route) => answer(route, { inserted: 1, rejected: [] }));
    await context.route(
      (url) => url.href.startsWith(`${API}/analytics/app/`),
      (route) => {
        const part = new URL(route.request().url()).pathname.split("/").at(-1) as string;
        return answerAfterPreflight(route, REPORT[part]);
      },
    );
    await provide(context);
  },
  /** What the browser complained about: errors, warnings, failed files. */
  problems: async ({ page }, provide) => {
    const problems: string[] = [];
    page.on("console", (message) => {
      const isExpected = EXPECTED.some((text) => message.text().includes(text));
      if (["error", "warning"].includes(message.type()) && !isExpected) problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(error.message));
    // What is still on its way when the page is left or reloaded is dropped, which is no problem.
    let ofThisPage = new WeakSet<Request>();
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) ofThisPage = new WeakSet();
      ofThisPage.add(request);
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText;
      const isLeftBehind = reason === "net::ERR_ABORTED" && !ofThisPage.has(request);
      if (request.url() !== LOCAL_API && !isLeftBehind) problems.push(`failed: ${request.url()} (${reason})`);
    });
    page.on("response", (response) => {
      if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
    });
    await provide(problems);
  },
});

/** An API answer, which comes from another origin here. */
export const answer = (route: Route, json: unknown, status = 200) =>
  route.fulfill({ status, json, headers: { "Access-Control-Allow-Origin": "*" } });

/**
 * The same, and the answer to what a browser asks first about JSON, a token or a method
 * that a plain form cannot send. Returns whether this was the request itself.
 */
export async function answerAfterPreflight(route: Route, json: unknown, status = 200): Promise<boolean> {
  if (route.request().method() !== "OPTIONS") {
    await answer(route, json, status);
    return true;
  }
  await route.fulfill({
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, content-type, x-session-id, x-session-token",
      "Access-Control-Allow-Methods": "DELETE, PATCH",
    },
  });
  return false;
}

/** Answers one address. Returns the requests as they come in. */
export async function serve(page: Page, url: string, json: unknown = {}, status = 200): Promise<Request[]> {
  const requests: Request[] = [];
  await page.route(url, async (route) => {
    if (await answerAfterPreflight(route, json, status)) requests.push(route.request());
  });
  return requests;
}

/** Puts a finger on the screen and moves it down. Returns how to lift it. */
export async function pullDown(page: Page, from: number, distance: number): Promise<() => Promise<unknown>> {
  const touch = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
    touch.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] });
  await send("touchStart", from);
  for (let moved = 10; moved <= distance; moved += 10) await send("touchMove", from + moved);
  return () => send("touchEnd");
}

/** The rules that part of the page breaks, or all of it, with the elements that do. */
export async function accessibilityProblems(page: Page, selector = "html"): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page })
    .include(selector)
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(", ")}`);
}

/** React has taken over an element once it carries React's own key. */
export const hydrated = (page: Page, selector: string) =>
  page.waitForFunction(
    (target) => Object.keys(document.querySelector(target) ?? {}).some((key) => key.startsWith("__reactFiber")),
    selector,
  );

export { expect, type Page };
