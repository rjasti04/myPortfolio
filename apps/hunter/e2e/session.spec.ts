import { user } from "../tests/stand-in";
import { API, answer, expect, serve, test } from "./support";

test("Log out clears the page, ends the session and leads to the main site", async ({ page }) => {
  const ended = await serve(page, "/auth/logout", { message: "ok" });
  await page.route("http://localhost:4175/", (route) => route.fulfill({ contentType: "text/html", body: "Main site" }));
  await page.goto("");
  await page.getByRole("button", { name: "Account: sam" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await page.waitForURL("http://localhost:4175/");
  expect(ended).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem("rj_access_token"))).toBeNull();
});

test("signing out in one tab clears the other", async ({ page, context }) => {
  await page.goto("jobs");
  await expect(page.getByRole("link", { name: "Data Platform Engineer" })).toBeVisible();
  const other = await context.newPage();
  await other.goto("nowhere");
  await other.evaluate(() => localStorage.removeItem("rj_access_token"));
  await expect(page.getByRole("heading", { level: 1, name: "Log in to use Hunter" })).toBeVisible();
  await expect(page.getByText("Data Platform Engineer")).toHaveCount(0);
});

test("an account without Hunter is told so, and nothing is asked for it", async ({ page }) => {
  const asked: string[] = [];
  await page.route(`${API}/hunter/**`, async (route) => {
    asked.push(route.request().url());
    await answer(route, {}, 403);
  });
  await serve(page, "/auth/me", user({ role: "user" }));
  await page.goto("jobs");
  await expect(page.getByRole("heading", { level: 1, name: "This account cannot use Hunter" })).toBeVisible();
  expect(asked).toEqual([]);
});

test("a shared link is added, and the job can be opened", async ({ page }) => {
  const sent = await serve(page, "/hunter/links", {
    created: true,
    application_id: "new-1",
    posting_id: "p",
    status: "queued",
    block_reason: null,
  });
  await page.goto("?title=Data%20Engineer&text=Look%20https%3A%2F%2Fjobs.example%2F1");
  await page.getByRole("link", { name: "Open Data Engineer" }).click();
  await expect(page).toHaveURL(/\/hunter\/jobs\/new-1$/);
  expect(sent.map((request) => request.postDataJSON() as unknown)).toEqual([
    {
      url: "https://jobs.example/1",
      via: "share_target",
      title: "Data Engineer",
      text: "Look https://jobs.example/1",
    },
  ]);
});

test("a download gets the server's name", async ({ page }) => {
  await page.route(`${API}/hunter/applications/export?format=csv`, (route) =>
    route.fulfill({
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Expose-Headers": "Content-Disposition, X-Hunter-Truncated",
        "Content-Disposition": 'attachment; filename="hunter-applications.csv"',
      },
      contentType: "text/csv",
      body: "Title\nData Engineer\n",
    }),
  );
  await page.goto("jobs");
  await page.getByRole("button", { name: "Download" }).click();
  const started = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "CSV" }).click();
  expect((await started).suggestedFilename()).toBe("hunter-applications.csv");
});
