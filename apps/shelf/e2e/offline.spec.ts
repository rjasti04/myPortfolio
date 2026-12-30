/** After one visit, a page opens without a network (R18). */
import { expect, test, VIEWS } from "./support.ts";

test.use({ serviceWorkers: "allow" });

for (const path of Object.keys(VIEWS)) {
  test(`${path} opens offline after one visit, with its fonts`, async ({ page, context, problems }) => {
    await page.goto(path);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await context.setOffline(true);
    await page.goto(`${path}?offline=1`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/#\w+$/);
    expect(
      await page.evaluate(() => document.fonts.ready.then((fonts) => [...fonts].map(({ status }) => status))),
    ).not.toContain("error");
    if (path === "/cron") {
      await page.getByRole("tab", { name: "Pattern" }).click();
      await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
    }
    // The network's own complaint about the page it was first asked for.
    problems.splice(0, problems.length, ...problems.filter((text) => !text.includes("ERR_INTERNET_DISCONNECTED")));
  });
}

test("each page keeps itself alone, and leaves the portfolio's cache be", async ({ page }) => {
  await page.goto("/cron");
  await page.evaluate(async () => {
    await caches.open("rj-portfolio-v1");
    await navigator.serviceWorker.ready;
  });
  await page.goto("/crypto");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  const names = await page.evaluate(() => caches.keys());
  expect(names.map((name) => name.replace(/[0-9a-f]{12}$/, "")).sort()).toEqual([
    "rj-portfolio-v1",
    "rj-shelf-cron@",
    "rj-shelf-crypto@",
  ]);
  const scopes = await page.evaluate(() =>
    navigator.serviceWorker.getRegistrations().then((all) => all.map(({ scope }) => new URL(scope).pathname).sort()),
  );
  expect(scopes).toEqual(["/cron", "/crypto"]);
});
