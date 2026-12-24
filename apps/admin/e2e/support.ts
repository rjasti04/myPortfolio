import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page, type Request, type Route } from "@playwright/test";
import type { User } from "@shared/types/auth.ts";
import { adminAnswers, adminWrite } from "../tests/answers";
import { tokenFor, user } from "../tests/stand-in";

/** The page's own policy stops its look for an API on this machine, so it settles on production's. */
export const API = "https://rjasti.com/api";
const LOCAL_API = "http://localhost:8000/health";
const EXPECTED = [LOCAL_API, "Local API health check"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
};

/** An API answer, which comes from another origin here, after what a browser asks first. A 204 has no body. */
export async function answer(route: Route, json: unknown, status = 200): Promise<void> {
  const isPreflight = route.request().method() === "OPTIONS";
  const isEmpty = isPreflight || status === 204 || json === undefined;
  await route.fulfill(
    isEmpty ? { status: isPreflight ? 204 : status, headers: CORS } : { status, headers: CORS, json },
  );
}

/** Answers one path, whatever its query. Returns the requests as they come in. */
export async function serve(page: Page, path: string, json: unknown, status = 200): Promise<Request[]> {
  const requests: Request[] = [];
  await page.route(
    (url) => url.href.startsWith(API) && url.pathname === `/api${path}`,
    async (route) => {
      if (route.request().method() !== "OPTIONS") requests.push(route.request());
      await answer(route, json, status);
    },
  );
  return requests;
}

/**
 * Every page here is cut off from the network, so that a test never reaches production.
 * `account` is logged in (the admin unless a test uses another), and the admin routes answer
 * with made-up figures; their writes (a permission change, archiving or deleting a message)
 * answer as the server would (`adminWrite`). A route with no answer is a 404, which the
 * console reports, and the test fails on. A test that needs another answer routes it itself: a page's route is asked first.
 */
export const test = base.extend<{ account: User; problems: string[] }>({
  account: [user(), { option: true }],
  context: async ({ context, baseURL, account }, provide) => {
    await context.route(
      (url) =>
        url.protocol.startsWith("http") && !url.href.startsWith(API) && !(baseURL && url.href.startsWith(baseURL)),
      (route) => route.abort(),
    );
    const answers: Record<string, unknown> = { "/auth/me": account, "/auth/logout": {}, ...adminAnswers() };
    await context.route(
      (url) => url.href.startsWith(API),
      async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname.slice("/api".length);
        const method = request.method();
        if (method === "OPTIONS" || (method === "GET" && Object.hasOwn(answers, path))) {
          await answer(route, answers[path]);
          return;
        }
        const written = adminWrite(method, path, request.postDataJSON() as unknown);
        if (written) await answer(route, written.json, written.status);
        else await answer(route, { detail: `No answer for ${path}` }, 404);
      },
    );
    await context.addInitScript((token) => {
      // Once a tab, so that a test can log out.
      if (sessionStorage.getItem("has-session")) return;
      sessionStorage.setItem("has-session", "yes");
      localStorage.setItem("rj_access_token", token);
      localStorage.setItem("rj_refresh_token", "refresh");
    }, tokenFor(account.id));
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
      if (request.url() !== LOCAL_API) problems.push(`failed: ${request.url()} (${request.failure()?.errorText})`);
    });
    await provide(problems);
  },
});

/** The serious and critical rules the page breaks, with the elements that do. */
export async function accessibilityProblems(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(", ")}`);
}

/** How far the page can be scrolled sideways. */
export const sideways = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(9999, window.scrollY);
    const x = window.scrollX;
    window.scrollTo(0, window.scrollY);
    return x;
  });

/** `<style>` elements: the policy refuses them, so none may be made (Radix's menu would). */
export const styleElements = (page: Page) => page.locator("style").count();

export const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

export { expect, type Page };
