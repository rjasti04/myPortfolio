import type { Application } from "@/api/types";
import { applications, job, setup } from "../tests/stand-in";
import { accessibilityProblems, API, answer, expect, type Page, serve, test } from "./support";

const PAGES = [
  ["", "9 things need you"],
  ["jobs", "Jobs"],
  ["resumes", "Resumes"],
  ["nowhere", "There is no such page"],
] as const;

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
/** How far the page can be scrolled sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(9999, window.scrollY);
    return window.scrollX;
  });

for (const theme of ["light", "dark"]) {
  test(`every page is accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    for (const [path, name] of PAGES) {
      await page.goto(path);
      await expect(heading(page, name)).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await accessibilityProblems(page), path).toEqual([]);
    }
    expect(problems).toEqual([]);
  });

  test(`what opens on a page is accessible, ${theme}`, async ({ page, problems, isMobile }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await page.goto("");
    await page.getByRole("button", { name: /^Draft a follow-up/ }).click();
    expect(await accessibilityProblems(page), "a dialog").toEqual([]);
    await page.keyboard.press("Escape");

    await page.goto("jobs");
    await page.getByRole("button", { name: isMobile ? "Filters" : "More filters" }).click();
    await page.getByRole("button", { name: "Board" }).click();
    expect(await accessibilityProblems(page), "the board, with all filters").toEqual([]);
    await page
      .getByRole("button", { name: /^Move / })
      .first()
      .click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await accessibilityProblems(page), "a menu").toEqual([]);
    await page.keyboard.press("Escape");

    if (isMobile) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      expect(await accessibilityProblems(page), "the sheet").toEqual([]);
    }
    expect(problems).toEqual([]);
  });
}

test("no page scrolls sideways at 360 pixels, whatever the names", async ({ page }) => {
  const title = "Staff-Platform-Infrastructure-and-Reliability-Engineer-with-a-very-long-name";
  await page.route(`${API}/hunter/applications`, async (route) => {
    const items = ["needs_input", "submitted", "ready_for_review"].map((status) =>
      job({ title, company: title, status, ghosted: true, fit_score: 88 }),
    );
    await answer(route, applications(items));
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("");
  await expect(heading(page, "4 things need you")).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.goto("jobs");
  await expect(page.getByRole("link", { name: title }).first()).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("button", { name: "Board" }).click();
  expect(await sideways(page)).toBe(0);
  await page.goto("vault");
  await expect(heading(page, "Vault")).toBeVisible();
  expect(await sideways(page)).toBe(0);
});

test("a page opens in the theme that the site was left in, and remembers a change", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Use light colours" }).filter({ visible: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("all that is there can be reached and read with the keyboard", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await page.goto("");
  await expect(heading(page, "9 things need you")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.locator("main a, main button").filter({ visible: true }).first()).toBeFocused();

  await page.goto("jobs");
  await page.getByRole("columnheader", { name: "Fit" }).getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("columnheader", { name: "Fit" }).getByRole("button")).toBeFocused();
  await page.getByRole("button", { name: /^Move Data Platform Engineer/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Move Data Platform Engineer/ })).toBeFocused();
});

test("a dialog keeps the focus and gives it back", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await serve(page, "/hunter/setup", setup({ complete: true }));
  await page.goto("");
  const draft = page.getByRole("button", { name: /^Draft a follow-up/ });
  await draft.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Follow-up draft" });
  await expect(dialog).toBeVisible();
  for (let press = 0; press < 12; press += 1) {
    await page.keyboard.press("Tab");
    // The browser's own controls take a turn; the page behind never does.
    expect(
      await page.evaluate(
        () =>
          !document.activeElement ||
          document.activeElement === document.body ||
          Boolean(document.activeElement.closest("dialog")),
      ),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(draft).toBeFocused();
});

test("a question that a menu asks gives the focus back to the menu's button", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await page.goto("jobs");
  const row = page.getByRole("row", { name: /With employer|Submitted/ }).first();
  const move = row.getByRole("button", { name: /^Move / });
  await move.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Rejected" }).press("Enter");
  const question = page.getByRole("alertdialog", { name: "Move to Rejected?" });
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(move).toBeFocused();
});

test("after a move the next job's button has the focus", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  const jobs = ["One", "Two", "Three"].map((title) => job({ id: title, title, status: "submitted" }));
  const [one, two, three] = jobs as [Application, Application, Application];
  let items = jobs;
  await page.route(`${API}/hunter/applications`, (route) => answer(route, applications(items)));
  await page.route(`${API}/hunter/applications/Two/move`, async (route) => {
    const rejected = { ...two, status: "rejected" };
    items = [one, rejected, three];
    await answer(route, { application: rejected, allowed_actions: ["undo"] });
  });
  await page.goto("jobs");
  await page.getByRole("button", { name: "Move Two" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Rejected" }).press("Enter");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Moved Two to Rejected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move Three" })).toBeFocused();
});
