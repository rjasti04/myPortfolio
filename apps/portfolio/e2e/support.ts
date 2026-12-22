import { test as base, expect, type Page, type Route } from "@playwright/test";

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
    await context.route(`${API}/events/bulk`, (route) => answer(route, { inserted: 1, rejected: [] }));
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
    page.on("requestfailed", (request) => {
      if (request.url() !== LOCAL_API) problems.push(`failed: ${request.url()}`);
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

/** React has taken over an element once it carries React's own key. */
export const hydrated = (page: Page, selector: string) =>
  page.waitForFunction(
    (target) => Object.keys(document.querySelector(target) ?? {}).some((key) => key.startsWith("__reactFiber")),
    selector,
  );

export { expect, type Page };
