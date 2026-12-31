import { tokenFor, user } from "../tests/stand-in";
import { accessibilityProblems, expect, type Page, serve, test } from "./support";

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const pair = { requires_2fa: false, access_token: tokenFor(user().id), refresh_token: "refresh" };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // Once a tab: what the test logs in with stays.
    if (sessionStorage.getItem("is-out")) return;
    sessionStorage.setItem("is-out", "yes");
    localStorage.clear();
  });
});

test("the password and the code lead to the page that was asked for", async ({ page, problems }) => {
  await serve(page, "/auth/login", { requires_2fa: true, pre_auth_token: "pre", access_token: null });
  const checks = await serve(page, "/auth/2fa/verify", pair);
  await page.goto("jobs");
  await page.getByLabel("Email or username").fill("sam");
  await page.keyboard.press("Tab");
  await page.keyboard.type("a-long-Secret9");
  await page.keyboard.press("Enter");
  await expect(heading(page, "One more step")).toBeVisible();
  await expect(page.getByLabel("Authenticator or recovery code")).toBeFocused();
  await page.keyboard.type("123456");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: "Data Platform Engineer" })).toBeVisible();
  await expect(page).toHaveURL(/\/hunter\/jobs$/);
  expect(checks).toHaveLength(1);
  await page.reload();
  await expect(heading(page, "Jobs")).toBeVisible();
  expect(problems).toEqual([]);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [320, 390, 768, 1440]) {
    test(`the sign fits and reads well at ${width} px, ${colorScheme}`, async ({ page, problems }) => {
      await serve(page, "/auth/login", { requires_2fa: true, pre_auth_token: "pre", access_token: null });
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ colorScheme });
      const scene = page.waitForResponse(/\/assets\/trail-/);
      await page.goto("");
      await expect(heading(page, "Log in to Hunter")).toBeVisible();
      expect((await scene).url()).toContain(`trail-${colorScheme}-`);

      const check = async () => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(await accessibilityProblems(page)).toEqual([]);
      };
      await page.getByRole("button", { name: "Log in" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await check();
      await page.getByLabel("Email or username").fill("sam");
      await page.getByLabel("Password").fill("a-long-Secret9");
      await page.getByRole("button", { name: "Log in" }).click();
      await expect(heading(page, "One more step")).toBeVisible();
      await check();
      expect(problems).toEqual([]);
    });
  }
}

test("somebody who is let in never loads the scene", async ({ page }) => {
  const files: string[] = [];
  page.on("request", (request) => files.push(request.url()));
  await page.addInitScript((token) => {
    localStorage.setItem("rj_access_token", token);
    localStorage.setItem("rj_refresh_token", "refresh");
  }, tokenFor(user().id));
  await page.goto("jobs");
  await expect(page.getByRole("link", { name: "Data Platform Engineer" })).toBeVisible();
  expect(files.filter((url) => url.includes("trail-"))).toEqual([]);
});
