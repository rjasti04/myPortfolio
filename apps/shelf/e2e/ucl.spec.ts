import { accessibilityProblems, drag, expect, middleOf, open, sideways, test, type Page } from "./support.ts";

const KEY = "ucl-predictor-state";
const headline = (page: Page) => page.locator("[data-result]");
const kept = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY);
const circle = (page: Page) => page.getByRole("img", { name: /^The bracket as a circle/ });
const fill = (page: Page) => page.getByRole("button", { name: "Fill the rest" }).click();

test("the circle and the next tie are in the first screen (R7)", async ({ page }, { project }) => {
  await open(page, "/ucl");
  await expect(headline(page)).toHaveText("Who wins in Madrid?");
  const { y, height } = (await circle(page).boundingBox())!;
  expect(y).toBeGreaterThan(0);
  expect(y + height).toBeLessThan(project.name === "phone" ? 844 : 768);
});

test("a whole bracket is picked in the circle, and is still there after a reload", async ({ page }) => {
  await open(page, "/ucl");
  const top = circle(page).locator('[data-ring="0"][data-team="0"]');
  await top.click();
  await expect(circle(page).locator('[data-ring="1"][data-team="0"]')).toBeVisible();
  await fill(page);
  await expect(headline(page)).toHaveText(/ beat .+ in Madrid$/);
  await expect(page.getByRole("list", { name: /^How .+ get there$/ }).getByRole("listitem")).toHaveCount(4);
  const [says, code] = [await headline(page).textContent(), await kept(page)];
  await page.reload();
  await expect(headline(page)).toHaveText(says!);
  expect(await kept(page)).toBe(code);
});

test("a shared link opens the friend's bracket, and gives the visitor's own back (R3)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/ucl");
  await fill(page);
  const mine = await kept(page);
  await page.getByRole("button", { name: "Share my bracket" }).click();
  await expect(page.getByRole("status")).toHaveText("Link to your bracket copied.");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(`http://localhost:4177/ucl?s=${mine}`);
  await page.getByRole("button", { name: "Start over" }).click();
  await fill(page);
  const other = await kept(page);
  await page.goto(link);
  await expect(page.getByText("You’re viewing a shared bracket. Your own is saved.").first()).toBeVisible();
  await expect(page).toHaveURL("/ucl#bracket");
  expect(await kept(page)).toBe(mine);
  await page.getByRole("button", { name: "Restore my bracket" }).click();
  expect(await kept(page)).toBe(other);
});

test("a club is dragged through the table, and the circle follows", async ({ page }, { project }) => {
  await open(page, "/ucl");
  await page.getByRole("button", { name: "Open the league table" }).click();
  const table = page.getByRole("region", { name: "League table" });
  const place = (club: string) =>
    table
      .getByRole("listitem")
      .filter({ hasText: club })
      .getByRole("button", { name: /Type another place$/ });
  const grips = table.getByTitle("Drag to move");
  // Once this one is in view, so is the other.
  const to = await middleOf(grips.nth(3));
  const from = await middleOf(grips.nth(0));
  const club = "Paris Saint-Germain";
  await expect(place(club)).toHaveText("1");
  await drag(page, [from, { x: from.x, y: from.y + 20 }, to], project.name === "phone");
  await expect(place(club)).toHaveText("4");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(place(club)).toHaveText("1");
});

test("the table scrolls by itself beside the circle, and opens at the part that was asked for", async ({ page }, {
  project,
}) => {
  await open(page, "/ucl");
  await page.getByRole("button", { name: "25 to 36: out. Open the table there" }).click();
  await expect(page.getByRole("button", { name: /finish 25th/ })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Done", exact: true })).toBeInViewport();
  if (project.name === "desktop") expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("the bracket is saved as a picture", async ({ page }) => {
  await open(page, "/ucl");
  await fill(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save a picture" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("champions-league-bracket.png");
  const bytes = await download.createReadStream().then(async (stream) => {
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(part as Buffer);
    return Buffer.concat(parts);
  });
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 1240]);
  // A canvas nobody drew on is far smaller.
  expect(bytes.length).toBeGreaterThan(60_000);
});

test("a finished bracket, its table and its help have no serious accessibility problem (R15)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "/ucl");
  await fill(page);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Switch between light and dark" }).click();
    expect(await accessibilityProblems(page), theme).toEqual([]);
    await page.getByRole("button", { name: "Open the league table" }).click();
    expect(await accessibilityProblems(page), `${theme}, table`).toEqual([]);
    expect(await sideways(page)).toBe(0);
    await page.getByRole("button", { name: "Done", exact: true }).click();
  }
  await page.getByRole("button", { name: "How it works" }).click();
  expect(await accessibilityProblems(page)).toEqual([]);
});
