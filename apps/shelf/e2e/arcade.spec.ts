import { accessibilityProblems, drag, expect, middleOf, open, test, type Page } from "./support.ts";

const console_ = (page: Page) => page.getByRole("region", { name: /^(2048|Tetris|Flapper|Stack|Snake|Breaker)$/ });
const score = (page: Page) => console_(page).getByText(/^Score/);
const best = (page: Page) => console_(page).getByText(/^Best/);
const screenOf = (page: Page) => page.getByRole("application", { name: / screen$/ });
const over = (page: Page) => page.getByRole("group", { name: "Game over" });
const paused = (page: Page) => page.getByRole("group", { name: "Paused" });

test.beforeEach(async ({ page }) => {
  // Every tile, gap and serve lands where the tests expect it.
  await page.addInitScript(() => {
    Math.random = () => 0;
  });
});

test("the console and its buttons are in the first screen, the cartridges below (R14)", async ({ page }, {
  project,
}) => {
  await open(page, "/arcade");
  await expect(console_(page)).toHaveAccessibleName("Breaker");
  const start = page.getByRole("button", { name: "Start", exact: true });
  const box = (await start.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(project.name === "phone" ? 844 : 768);
  for (const name of ["Move left", "Move right", "Serve", "Start"]) {
    const { width, height } = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole("heading", { name: "Pull a cartridge to change the game" })).toBeVisible();
  expect(await accessibilityProblems(page)).toEqual([]);
});

test.describe("by keyboard", () => {
  test.skip(({ isMobile }) => isMobile, "a keyboard's way");

  test("2048 slides and scores", async ({ page }) => {
    await open(page, "/arcade#2048");
    await screenOf(page).focus();
    await page.keyboard.press("ArrowRight");
    await expect(score(page)).toHaveText("Score 4");
  });

  test("Tetris drops and scores, and runs until the well is full", async ({ page }) => {
    await open(page, "/arcade#tetris");
    await screenOf(page).focus();
    // The first Space starts the run; Tetris does not also take it as a drop.
    await page.keyboard.press("Space");
    await expect(score(page)).toHaveText("Score 0");
    await page.keyboard.press("Space");
    await expect(score(page)).not.toHaveText("Score 0");
    for (let i = 0; i < 40 && !(await over(page).isVisible()); i += 1) await page.keyboard.press("Space");
    await expect(over(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Play again" }).first()).toBeFocused();
  });

  test("Flapper flaps and falls", async ({ page }) => {
    await open(page, "/arcade#flapper");
    await screenOf(page).focus();
    await page.keyboard.press("Space");
    await expect(over(page)).toBeVisible({ timeout: 5000 });
    await expect(over(page)).toContainText("0");
  });

  test("Stack drops and scores", async ({ page }) => {
    await open(page, "/arcade#stack");
    await screenOf(page).focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Space");
    await expect(score(page)).toHaveText("Score 1");
  });

  test("Snake turns and runs into the wall", async ({ page }) => {
    await open(page, "/arcade#snake");
    await screenOf(page).focus();
    await page.keyboard.press("ArrowUp");
    await expect(over(page)).toBeVisible({ timeout: 5000 });
  });

  test("Breaker serves and breaks a brick", async ({ page }) => {
    await open(page, "/arcade#breaker");
    await screenOf(page).focus();
    await page.keyboard.press("Space");
    await expect(score(page)).not.toHaveText("Score 0", { timeout: 5000 });
  });

  test("Escape pauses and resumes, and Tab leaves the game", async ({ page }) => {
    await open(page, "/arcade#snake");
    await screenOf(page).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await expect(paused(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Resume" }).first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(paused(page)).toBeHidden();
    await expect(screenOf(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(screenOf(page)).not.toBeFocused();
  });
});

test.describe("by touch at 390", () => {
  test.skip(({ isMobile }) => !isMobile, "a touch screen's way");

  /** From the middle of the screen, so far across and so far down. */
  const swipe = async (page: Page, right: number, down: number) => {
    const { x, y } = await middleOf(screenOf(page));
    const from = { x: x - right / 2, y: y - down / 2 };
    await drag(page, [from, { x: from.x + right, y: from.y + down }], true);
  };

  // Each in a page of its own: the browser drops a tap right after a swipe that took no time.
  test("2048 takes a swipe", async ({ page }) => {
    await open(page, "/arcade#2048");
    await swipe(page, 120, 0);
    await expect(score(page)).toHaveText("Score 4");
  });

  test("Tetris takes a swipe down as a drop", async ({ page }) => {
    await open(page, "/arcade#tetris");
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await expect(score(page)).toHaveText("Score 0");
    await swipe(page, 0, 120);
    await expect(score(page)).not.toHaveText("Score 0");
  });

  test("Snake turns with a swipe, into the wall", async ({ page }) => {
    await open(page, "/arcade#snake");
    await swipe(page, 0, -120);
    await expect(over(page)).toBeVisible({ timeout: 5000 });
  });

  test("a tap flaps, serves and drops", async ({ page }) => {
    await open(page, "/arcade#flapper");
    await screenOf(page).tap();
    await expect(over(page)).toBeVisible({ timeout: 5000 });
    await page.getByRole("button", { name: /^Breaker,/ }).tap();
    await screenOf(page).tap();
    await expect(score(page)).not.toHaveText("Score 0", { timeout: 5000 });
    await page.getByRole("button", { name: /^Stack,/ }).tap();
    await screenOf(page).tap();
    await screenOf(page).tap();
    await expect(score(page)).toHaveText("Score 1");
  });

  test("the on-screen buttons play every game", async ({ page }) => {
    const pad = (name: string) => page.getByRole("button", { name, exact: true }).tap();
    await open(page, "/arcade#2048");
    await pad("Slide right");
    await expect(score(page)).toHaveText("Score 4");
    await expect(page.getByRole("button", { name: "Serve" })).toHaveCount(0);

    await page.getByRole("button", { name: /^Tetris,/ }).tap();
    await pad("Start");
    await pad("Drop");
    await expect(score(page)).not.toHaveText("Score 0");

    await page.getByRole("button", { name: /^Snake,/ }).tap();
    await pad("Turn up");
    await expect(over(page)).toBeVisible({ timeout: 5000 });

    await page.getByRole("button", { name: /^Flapper,/ }).tap();
    await pad("Flap");
    await expect(over(page)).toBeVisible({ timeout: 5000 });

    await page.getByRole("button", { name: /^Breaker,/ }).tap();
    await pad("Serve");
    await expect(score(page)).not.toHaveText("Score 0", { timeout: 5000 });

    await page.getByRole("button", { name: /^Stack,/ }).tap();
    await pad("Start");
    await pad("Drop");
    await expect(score(page)).toHaveText("Score 1");
  });
});

test("a run pauses when the tab is hidden, and waits", async ({ page }) => {
  await open(page, "/arcade#breaker");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(paused(page)).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(300);
  await expect(paused(page)).toBeVisible();
});

test("the best score and the sound setting outlast a reload", async ({ page }) => {
  await open(page, "/arcade#2048");
  await page.getByRole("button", { name: "Slide right" }).click();
  await expect(score(page)).toHaveText("Score 4");
  await page.getByRole("button", { name: "Sound on" }).click();
  // Changing the game keeps what the run scored.
  await page.getByRole("button", { name: /^Snake,/ }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: /^2048,/ })).toHaveAccessibleName("2048, best score 4");
  await page.getByRole("button", { name: /^2048,/ }).click();
  await expect(best(page)).toHaveText("Best 4");
  await expect(page.getByRole("button", { name: "Sound off" })).toBeVisible();
  expect(await page.evaluate(() => [localStorage["rj-arcade:best:2048"], localStorage["rj-arcade:muted"]])).toEqual([
    "4",
    "1",
  ]);
});
