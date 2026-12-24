import { user } from "../tests/stand-in";
import { API, answer, expect, heading, serve, test } from "./support";

test("Logout clears the page, ends the session and leads to the site", async ({ page }) => {
  const ended = await serve(page, "/auth/logout", { message: "ok" });
  await page.route("http://localhost:4176/", (route) => route.fulfill({ contentType: "text/html", body: "The site" }));
  await page.goto("");
  await expect(heading(page, "Overview")).toBeVisible();
  await page.getByRole("button", { name: "Account menu for owner" }).click();
  await page.getByRole("menuitem", { name: "Logout" }).click();
  await page.waitForURL("http://localhost:4176/");
  expect(ended).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem("rj_access_token"))).toBeNull();
});

test("signing out in one tab clears the other", async ({ page, context }) => {
  await page.goto("visitors");
  await expect(page.getByText("203.0.113.8")).toBeVisible();
  const other = await context.newPage();
  await other.goto("users");
  await other.evaluate(() => localStorage.removeItem("rj_access_token"));
  await expect(heading(page, "Sign in required")).toBeVisible();
  await expect(page.getByText("203.0.113.8")).toHaveCount(0);
});

test("an account without admin access is told so, and nothing is asked for it", async ({ page, problems }) => {
  const asked: string[] = [];
  await page.route(
    (url) => url.href.startsWith(`${API}/admin/`),
    async (route) => {
      asked.push(route.request().url());
      await answer(route, {}, 403);
    },
  );
  await serve(page, "/auth/me", user({ role: "user" }));
  await page.goto("");
  await expect(heading(page, "No access")).toBeVisible();
  expect(asked).toEqual([]);
  expect(problems).toEqual([]);
});
