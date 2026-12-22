import { test as base, expect, type Page } from "@playwright/test";

/**
 * Every page here is cut off from the network: with no API on port 8000 the site
 * falls back to production, and a test run must not send it anything. A test
 * that needs an answer routes it itself; a later route is asked first.
 */
export const test = base.extend<{ problems: string[] }>({
  // On the context, so that it holds for a tab the page opens too.
  context: async ({ context, baseURL }, provide) => {
    await context.route(
      (url) => url.protocol.startsWith("http") && !(baseURL && url.href.startsWith(baseURL)),
      (route) => route.abort(),
    );
    await provide(context);
  },
  /** What the browser complained about: errors, warnings, failed files. */
  problems: async ({ page }, provide) => {
    const problems: string[] = [];
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type())) problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
    page.on("response", (response) => {
      if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
    });
    await provide(problems);
  },
});

/** React has taken over an element once it carries React's own key. */
export const hydrated = (page: Page, selector: string) =>
  page.waitForFunction(
    (target) => Object.keys(document.querySelector(target) ?? {}).some((key) => key.startsWith("__reactFiber")),
    selector,
  );

export { expect };
