/**
 * Theme in a real browser (R18, R19, R21, R22, R24): accessible in both themes with a colour
 * marked and a question asked, no sideways scroll at 360 px, and the preview the one element a
 * typed colour reaches, through a custom property of its own.
 */
import { accessibilityProblems, expect, heading, type Page, sideways, styleElements, test } from "./support";

async function openTheme(page: Page) {
  await page.goto("theme");
  await expect(heading(page, "Theme")).toBeVisible();
  await expect(page.getByRole("list", { name: "Saved themes" })).toBeVisible();
}

const primary = (page: Page) => page.getByRole("textbox", { name: "Primary", exact: true });

for (const theme of ["light", "dark"]) {
  test(`Theme, a marked colour and its questions are accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await openTheme(page);
    await expect(page.locator("h1")).toHaveCount(1);
    expect(await accessibilityProblems(page), "tab").toEqual([]);

    await primary(page).fill("#12");
    await expect(primary(page)).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Enter # and six hex digits, for example #D88D31.")).toBeVisible();
    expect(await accessibilityProblems(page), "marked").toEqual([]);
    await primary(page).fill("#C02645");

    await page.getByRole("button", { name: "Reset to built-in" }).click();
    const reset = page.getByRole("alertdialog", { name: "Reset the site theme to built-in?" });
    await expect(reset).toBeVisible();
    expect(await accessibilityProblems(page), "reset question").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(reset).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reset to built-in" })).toBeFocused();

    await page.getByRole("button", { name: 'Delete "Ember"' }).click();
    const remove = page.getByRole("alertdialog", { name: 'Delete "Ember"?' });
    await expect(remove).toBeVisible();
    expect(await accessibilityProblems(page), "delete question").toEqual([]);
    await remove.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("status", { name: "Latest change" })).toHaveText(/Deleted "Ember"\./);
    await expect(page.getByRole("button", { name: 'Load "Moss" into the editor' })).toBeFocused();

    const saving = page.waitForRequest((sent) => sent.method() === "PUT");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saving).postDataJSON()).toEqual({
      mode: "light",
      primary: "#c02645",
      secondary: "#a855f7",
      accent: "#f59e0b",
    });
    await expect(page.getByRole("status", { name: "Latest change" })).toHaveText(/Site theme saved\./);
    expect(await accessibilityProblems(page), "saved").toEqual([]);

    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });
}

test("Theme does not scroll sideways at 360 pixels", async ({ page, problems }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openTheme(page);
  expect(await sideways(page)).toBe(0);
  expect(await accessibilityProblems(page)).toEqual([]);
  expect(problems).toEqual([]);
});

test("a typed colour changes only the preview's own element, once it passes", async ({ page, problems }) => {
  await openTheme(page);
  const preview = page.getByRole("region", { name: "Preview" });
  const action = preview.getByText("Primary action");
  const pageTokens = () =>
    page.evaluate(() => {
      const styles = getComputedStyle(document.documentElement);
      return ["--accent", "--surface", "--fg"].map((name) => styles.getPropertyValue(name));
    });
  const before = await pageTokens();

  await primary(page).fill("#C02645");
  await expect(action).toHaveCSS("background-color", "rgb(192, 38, 69)");
  await primary(page).fill("#C0264");
  await expect(primary(page)).toHaveAttribute("aria-invalid", "true");
  await expect(action).toHaveCSS("background-color", "rgb(192, 38, 69)");

  expect(await preview.evaluate((node) => node.style.getPropertyValue("--preview-primary"))).toBe("#c02645");
  const painted = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[style]")]
      .filter((node) => [...node.style].some((name) => name.startsWith("--")))
      .map((node) => (node.matches("[data-preview]") ? "preview" : (node.dataset.swatch ?? node.tagName))),
  );
  // The preview, and the saved themes' swatches, each its own element: nothing else.
  expect(painted.filter((name) => name !== "primary" && name !== "secondary" && name !== "accent")).toEqual([
    "preview",
  ]);
  expect(await page.evaluate(() => document.documentElement.getAttribute("style"))).toBeNull();
  expect(await page.evaluate(() => document.body.getAttribute("style"))).toBeNull();
  expect(await pageTokens()).toEqual(before);

  // Load fills the editor and publishes nothing.
  const writes: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() !== "GET" && sent.method() !== "OPTIONS") writes.push(sent.method());
  });
  await page.getByRole("button", { name: 'Load "Ember" into the editor' }).click();
  await expect(primary(page)).toHaveValue("#C02645");
  await expect(page.getByLabel("Mode")).toHaveValue("dark");
  expect(writes).toEqual([]);
  expect(await styleElements(page)).toBe(0);
  expect(problems).toEqual([]);
});
