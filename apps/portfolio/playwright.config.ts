import { defineConfig, devices } from "@playwright/test";

const URL = "http://localhost:4174/";

/**
 * Runs against the built page: `npm run build` first. CHROMIUM_PATH names a
 * browser to use where Playwright's own is not installed.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: URL,
    // Nothing listens there. e2e/support.ts refuses requests to other hosts, and
    // this does so for a test that forgets to use it.
    proxy: { server: "http://127.0.0.1:9", bypass: "localhost" },
    trace: "on-first-retry",
    // A worker could answer or send requests that the tests then never see.
    serviceWorkers: "block",
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH,
      // Stops the page's dns-prefetch too.
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
    },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: { command: "npm run preview", url: URL, reuseExistingServer: !process.env.CI, timeout: 30_000 },
});
