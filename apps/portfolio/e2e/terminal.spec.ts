import { expect, hydrated, test } from "./support";

test("the terminal answers, scrolls to its answer and lets a visitor copy", async ({ page, isMobile, problems }) => {
  await page.goto("/#about");
  await hydrated(page, "#terminal-input");
  const prompt = page.getByLabel("Terminal command input");
  if (isMobile) {
    await expect(prompt).toBeHidden();
    await page.getByRole("button", { name: "Show or hide the command prompt" }).tap();
    await expect(prompt).toBeFocused();
  } else {
    await prompt.click();
  }
  // Its parts fade in first.
  await expect(page.getByRole("group", { name: "Starter commands" })).toHaveCSS("opacity", "1");
  await page.keyboard.type("he");
  await page.keyboard.press("Tab");
  await expect(prompt).toHaveValue("help ");
  await page.keyboard.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText("Clear the terminal")).toBeInViewport();

  await page.keyboard.type("half a line");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Control+c");
  await expect(prompt).toHaveValue("half a line");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+c");
  await expect(prompt).toHaveValue("");
  await expect(log).toContainText("$ half a line^C");
  expect(problems).toEqual([]);
});

test("the palette finds a part of the résumé, and opens it", async ({ page, problems }) => {
  await page.goto("/");
  await hydrated(page, "#scroll-to-top");
  await page.keyboard.press("Control+k");
  const field = page.getByRole("combobox", { name: "Run a command" });
  await expect(field).toBeFocused();
  await page.keyboard.type("devops");
  await page.getByRole("option").first().click();
  const group = page.locator("#exp-devops-infrastructure");
  await expect(group).toBeFocused();
  await expect(group).toHaveAttribute("open");
  await expect(group.locator("li").first()).toBeInViewport();
  await expect(page.locator(".cmd-palette")).toBeHidden();
  expect(problems).toEqual([]);
});

test("a command given from another section shows its answer in the terminal", async ({ page, isMobile, problems }) => {
  test.skip(isMobile, "the terminal is folded away there, as on the live page");
  await page.goto("/#hobbies");
  await hydrated(page, "#scroll-to-top");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("skills");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#about$/);
  await expect(page.getByRole("log").getByText("$ skills")).toBeAttached();
  await expect(page.locator(".terminal-tags span").last()).toBeInViewport();
  expect(problems).toEqual([]);
});
