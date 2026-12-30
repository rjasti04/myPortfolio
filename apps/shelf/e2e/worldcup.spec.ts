import { accessibilityProblems, drag, expect, middleOf, open, sideways, test, type Page } from "./support.ts";

const KEY = "predictor-state";
const isPhone = (project: { name: string }) => project.name === "phone";
const kept = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY);
const step = (page: Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Rounds" }).getByRole("button", { name });
const question = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 }).first();
const fill = (page: Page) => page.getByRole("button", { name: "Fill the rest" }).click();
const seen = (page: Page) =>
  page.locator("main img").evaluateAll((all) =>
    all.map((flag) => {
      const { complete, naturalWidth, src } = flag as HTMLImageElement;
      return { isDrawn: complete && naturalWidth > 0, src };
    }),
  );

test("on a wide screen the tournament is one pyramid of flags, all of them this site's (R13)", async ({ page }, {
  project,
}) => {
  test.skip(isPhone(project), "one match at a time there");
  await open(page, "/worldcup");
  await expect(page.getByRole("navigation", { name: "Rounds" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: /^Last 32, match/ })).toHaveCount(17);
  // The final above the semi-finals, and so on down to the last 32.
  const tops: number[] = [];
  for (const name of ["Final", "Semi-final 1", "Quarter-final 1", "Last 16, match 1", "Last 32, match 1"]) {
    tops.push((await page.getByRole("group", { name, exact: true }).boundingBox())!.y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(async () => (await seen(page)).filter(({ isDrawn }) => !isDrawn)).toEqual([]);
  const sources = new Set((await seen(page)).map(({ src }) => src));
  expect(sources.size).toBe(48);
  for (const source of sources) expect(source).toMatch(/^http:\/\/localhost:4177\/shelf\/[\w-]+\.svg$/);
});

test("a flag goes up row by row, and the champion's way is marked (R13)", async ({ page }, { project }) => {
  test.skip(isPhone(project), "one match at a time there");
  await open(page, "/worldcup");
  const brazil = (match: string) =>
    page.getByRole("group", { name: match, exact: true }).getByRole("button", { name: /^Brazil/ });
  await brazil("Last 32, match 4").click();
  await expect(brazil("Last 16, match 2")).toBeVisible();
  await fill(page);
  await expect(question(page)).toHaveText(/ are world champions$/);
  await expect(page.getByText("Bracket complete, 40 of 40")).toBeVisible();
  await expect(page.locator("main path[data-way]")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "Who they beat" }).getByRole("listitem")).toHaveCount(5);
});

test("a flag is dragged along its group, by mouse", async ({ page }, { project }) => {
  test.skip(isPhone(project), "the groups are lists there");
  await open(page, "/worldcup");
  const flags = page.getByRole("region", { name: "Group A" }).getByRole("listitem").getByRole("button");
  const [from, to] = [await middleOf(flags.nth(3)), await middleOf(flags.nth(0))];
  await drag(page, [from, to], false);
  await expect(flags.nth(0)).toHaveAccessibleName(/^Czechia, 1st/);
  expect(await kept(page)).toMatch(/^3012/);
});

test("on a phone the whole tournament is decided one match at a time, up to the pyramid (R13)", async ({ page }, {
  project,
}) => {
  test.skip(!isPhone(project), "the pyramid is there from the start");
  await open(page, "/worldcup");
  await expect(question(page)).toHaveText("Put the groups in order");
  await page.getByRole("button", { name: "On to the third places" }).tap();
  await expect(question(page)).toHaveText("Which eight go through?");
  await page.getByRole("button", { name: "On to the last 32" }).tap();
  await expect(question(page)).toHaveText("South Africa or Switzerland?");
  const go = page.getByRole("button", { name: /: (Go through|Win the cup|Finish third)$/ });
  for (let match = 0; match < 32; match += 1) {
    await expect(go).toHaveCount(2);
    await expect(go.first()).toBeInViewport();
    const before = await kept(page);
    await go.nth(match % 2).tap();
    await expect.poll(() => kept(page)).not.toBe(before);
  }
  await expect(step(page, "Pyramid")).toHaveAttribute("aria-current", "step");
  await expect(question(page)).toHaveText(/ are world champions$/);
  await expect(page.getByRole("group", { name: /^Last 32, match/ })).toHaveCount(16);
  expect(await sideways(page)).toBe(0);
});

test("on a phone a team is dragged through its group with a finger, and the page still scrolls", async ({ page }, {
  project,
}) => {
  test.skip(!isPhone(project), "a touch screen's gesture");
  await open(page, "/worldcup");
  const group = page.getByRole("region", { name: "Group A" });
  const grips = group.getByTitle("Drag to move");
  const [from, to] = [await middleOf(grips.nth(0)), await middleOf(grips.nth(2))];
  await drag(page, [from, { x: from.x, y: from.y + 20 }, to], true);
  await expect(group.getByRole("listitem").nth(2)).toContainText("Mexico");
  const names = await middleOf(group.getByText("Czechia"));
  await drag(page, [names, { x: names.x, y: names.y - 200 }], true);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
  await expect(group.getByRole("listitem").nth(2)).toContainText("Mexico");
});

test("turning a phone swaps the two, with every pick kept", async ({ page }, { project }) => {
  test.skip(isPhone(project), "sets its own widths");
  await open(page, "/worldcup");
  await fill(page);
  const before = await kept(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(step(page, "Pyramid")).toHaveAttribute("aria-current", "step");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("heading", { name: "The groups" })).toBeVisible();
  expect(await kept(page)).toBe(before);
});

test("before the script runs, each width has its own first view", async ({ browser, baseURL }, { project }) => {
  const viewport = isPhone(project) ? { width: 390, height: 844 } : { width: 1360, height: 768 };
  const context = await browser.newContext({ baseURL, viewport, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/worldcup");
  await expect(page.getByRole("heading", { name: "Put the groups in order" })).toBeVisible({
    visible: isPhone(project),
  });
  await expect(page.getByRole("heading", { name: "Who wins the World Cup?" })).toBeVisible({
    visible: !isPhone(project),
  });
  await context.close();
});

test("the pyramid is saved as a picture, flags and all", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("theme", "light"));
  await open(page, "/worldcup");
  await fill(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save a picture" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("world-cup-bracket.png");
  const { size, colours } = await page.evaluate(
    async (bytes) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      // The row of the last 32, where 16 of the flags are in full colour.
      const { data } = context.getImageData(0, 936, image.width, 32);
      const colours = new Set<string>();
      for (let i = 0; i < data.length; i += 4)
        colours.add(`${data[i]! >> 5},${data[i + 1]! >> 5},${data[i + 2]! >> 5}`);
      return { size: [image.width, image.height], colours: colours.size };
    },
    [
      ...(await download.createReadStream().then(async (stream) => {
        const parts: Buffer[] = [];
        for await (const part of stream) parts.push(part as Buffer);
        return Buffer.concat(parts);
      })),
    ],
  );
  expect(size).toEqual([1600, 1100]);
  expect(colours).toBeGreaterThan(20);
});

test("a finished bracket and its help have no serious accessibility problem (R15)", async ({ page }, { project }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "/worldcup");
  await fill(page);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Switch between light and dark" }).click();
    expect(await accessibilityProblems(page), theme).toEqual([]);
  }
  await page.getByRole("button", { name: "How it works" }).click();
  expect(await accessibilityProblems(page)).toEqual([]);
  await page.keyboard.press("Escape");
  if (!isPhone(project)) return;
  await page.getByRole("button", { name: "Start over" }).click();
  for (const name of ["Groups", "Thirds", "Last 32", "Last 16"]) {
    await step(page, name).click();
    expect(await accessibilityProblems(page), name).toEqual([]);
    expect(await sideways(page), name).toBe(0);
  }
});
