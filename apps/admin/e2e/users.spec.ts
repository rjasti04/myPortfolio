/**
 * Users in a real browser (R16, R21, R22): accessible in both themes with the panel open and a
 * question asked, no sideways scroll at 360 px, and the panel a modal sheet on a phone, with
 * the page behind it inert and its scroll held.
 */
import { accessibilityProblems, expect, heading, type Page, sideways, styleElements, test } from "./support";

const DELEGATE = "44444444-4444-4444-8444-444444444441";
const opener = (page: Page, id = DELEGATE) => page.locator(`button[data-user-id="${id}"]`);

/** Waits for the sheet to finish coming in: half-faded text is not what a reader gets. */
const settled = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));

async function openUsers(page: Page) {
  await page.goto("users");
  await expect(heading(page, "Users")).toBeVisible();
  await expect(page.getByRole("table", { name: "Registered users" })).toBeVisible();
}

for (const theme of ["light", "dark"]) {
  test(`Users, its panel and its question are accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await openUsers(page);
    await expect(page.locator("h1")).toHaveCount(1);
    expect(await accessibilityProblems(page), "list").toEqual([]);

    await opener(page).click();
    const panel = page.getByRole("dialog", { name: "delegate" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("switch")).toHaveCount(5);
    await settled(page);
    expect(await accessibilityProblems(page), "panel").toEqual([]);

    await panel.getByRole("switch", { name: "Hunter" }).click();
    await panel.getByRole("button", { name: "Make superuser" }).click();
    const question = page.getByRole("alertdialog", { name: /^Make delegate/ });
    await expect(question).toBeVisible();
    expect(await accessibilityProblems(page), "question").toEqual([]);
    const saving = page.waitForRequest((sent) => sent.method() === "PUT");
    await question.getByRole("button", { name: "Make superuser" }).click();
    // The whole set, nothing else in the body.
    expect((await saving).postDataJSON()).toEqual({ permissions: ["hunter"] });
    await expect(page.getByRole("status", { name: "Latest change" })).toHaveText(
      /delegate@example\.com is now a superuser\./,
    );
    await expect(panel.getByRole("button", { name: "Save access" })).toBeFocused();
    expect(await accessibilityProblems(page), "saved").toEqual([]);

    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });
}

test("the configured admin and a blocked account say why their switches are held", async ({ page, problems }) => {
  await openUsers(page);
  await opener(page, "44444444-4444-4444-8444-444444444440").click();
  await expect(page.getByRole("group", { name: "Access" })).toHaveAccessibleDescription("Set by ADMIN_EMAIL");
  await expect(page.getByRole("dialog").getByRole("switch").first()).toBeDisabled();
  await page.keyboard.press("Escape");
  await opener(page, "44444444-4444-4444-8444-444444444442").click();
  await expect(page.getByRole("group", { name: "Access" })).toHaveAccessibleDescription(
    "The address must be verified first",
  );
  expect(problems).toEqual([]);
});

test("Users does not scroll sideways at 360 pixels, with the panel open or not", async ({ page, problems }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openUsers(page);
  expect(await sideways(page)).toBe(0);
  await opener(page).click();
  await expect(page.getByRole("dialog", { name: "delegate" })).toBeVisible();
  await settled(page);
  expect(await sideways(page)).toBe(0);
  expect(await accessibilityProblems(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test("on a phone the panel is a modal sheet: the page behind is inert and held", async ({ page, problems }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openUsers(page);
  await opener(page).click();
  const sheet = page.getByRole("dialog", { name: "delegate" });
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((node) => node.matches("dialog:modal"))).toBe(true);
  // It covers the page, and nothing behind it takes the focus.
  await settled(page);
  const box = await sheet.boundingBox();
  const main = await page.locator("main").boundingBox();
  expect(box && main && box.x <= main.x && box.x + box.width >= main.x + main.width - 1).toBe(true);
  const behind = await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>("table button[data-user-id]");
    button?.focus();
    return document.activeElement === button;
  });
  expect(behind).toBe(false);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe("hidden");

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe("hidden");
  expect(problems).toEqual([]);
});

test("above 1024 pixels the panel sits beside the table, which stays usable", async ({ page, isMobile }) => {
  test.skip(isMobile, "a desktop width");
  await page.setViewportSize({ width: 1280, height: 800 });
  await openUsers(page);
  await opener(page).click();
  const panel = page.getByRole("dialog", { name: "delegate" });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((node) => node.tagName)).toBe("SECTION");
  await opener(page, "44444444-4444-4444-8444-444444444444").click();
  await expect(page.getByRole("dialog", { name: "su" })).toBeVisible();
});
