import { tokenFor, user } from "../tests/stand-in";
import { accessibilityProblems, expect, heading, serve, test } from "./support";

const pair = { requires_2fa: false, access_token: tokenFor(user().id), refresh_token: "refresh" };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // Once a tab: what the test signs in with stays.
    if (sessionStorage.getItem("is-out")) return;
    sessionStorage.setItem("is-out", "yes");
    localStorage.clear();
  });
});

test("the password and the code lead to the page that was asked for", async ({ page, problems }) => {
  await serve(page, "/auth/login", { requires_2fa: true, pre_auth_token: "pre", access_token: null });
  const checks = await serve(page, "/auth/2fa/verify", pair);
  await page.goto("visitors");
  await page.getByLabel("Email or username").fill("sam");
  await page.keyboard.press("Tab");
  await page.keyboard.type("a-long-Secret9");
  await page.keyboard.press("Enter");
  await expect(heading(page, "Enter your code")).toBeVisible();
  await expect(page.getByLabel("Authenticator or recovery code")).toBeFocused();
  await page.keyboard.type("123456");
  await page.keyboard.press("Enter");
  await expect(page.getByText("203.0.113.8")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/visitors$/);
  expect(checks).toHaveLength(1);
  await page.reload();
  await expect(heading(page, "Visitors")).toBeVisible();
  expect(problems).toEqual([]);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [320, 390, 768, 1440]) {
    test(`the door fits and reads well at ${width} px, ${colorScheme}`, async ({ page, problems }) => {
      await serve(page, "/auth/login", { requires_2fa: true, pre_auth_token: "pre", access_token: null });
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ colorScheme });
      await page.goto("");
      await expect(heading(page, "Sign in to Admin")).toBeVisible();

      const check = async () => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(await accessibilityProblems(page)).toEqual([]);
      };
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await check();
      await page.getByLabel("Email or username").fill("sam");
      await page.getByLabel("Password").fill("a-long-Secret9");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(heading(page, "Enter your code")).toBeVisible();
      await check();
      expect(problems).toEqual([]);
    });
  }
}
