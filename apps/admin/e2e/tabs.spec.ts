import { superuser } from "../tests/stand-in";
import { accessibilityProblems, expect, heading, type Page, sideways, styleElements, test } from "./support";

const TABS = [
  ["", "Overview"],
  ["visitors", "Visitors"],
  ["users", "Users"],
  ["inbox", "Inbox"],
  ["theme", "Theme"],
  ["logs", "Logs"],
] as const;

/** Opens a tab and waits until what it shows has arrived. */
async function openTab(page: Page, path: string, name: string) {
  await page.goto(path);
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText("Loading…")).toHaveCount(0);
}

for (const theme of ["light", "dark"]) {
  test(`every tab is accessible to the admin, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    for (const [path, name] of TABS) {
      await openTab(page, path, name);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await accessibilityProblems(page), path || "overview").toEqual([]);
    }
    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });

  test(`what opens from the header is accessible, ${theme}`, async ({ page, problems, isMobile }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await openTab(page, "", "Overview");

    await page.getByRole("button", { name: "Custom" }).click();
    const dialog = page.getByRole("dialog", { name: "Custom date range" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Apply" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await accessibilityProblems(page), "custom range").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.getByRole("button", { name: "Account menu for owner" }).click();
    await expect(page.getByRole("menuitem", { name: "Logout" })).toBeVisible();
    expect(await accessibilityProblems(page), "account menu").toEqual([]);
    await page.keyboard.press("Escape");

    if (isMobile) {
      await page.getByRole("button", { name: "More" }).click();
      const more = page.getByRole("dialog", { name: "More sections" });
      await expect(more).toBeVisible();
      await expect(more.getByRole("link", { name: "Logs" })).toBeVisible();
      expect(await accessibilityProblems(page), "more sections").toEqual([]);
      await more.getByRole("link", { name: "Logs" }).click();
      await expect(heading(page, "Logs")).toBeVisible();
    }
    // Radix's menus would lock the page's scroll with a <style> element; the policy refuses it.
    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });
}

test.describe("a superuser", () => {
  test.describe("with owner analytics", () => {
    test.use({ account: superuser(["owner_analytics"]) });
    test("has Overview alone, and is led there from an admin tab", async ({ page, problems }) => {
      await openTab(page, "", "Overview");
      await expect(page.getByText("Sessions", { exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Admin sections" })).toHaveCount(0);
      expect(await accessibilityProblems(page)).toEqual([]);
      await page.goto("users");
      await expect(heading(page, "Overview")).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/$/);
      expect(problems).toEqual([]);
    });
  });

  test.describe("with visitor IP activity", () => {
    test.use({ account: superuser(["visitor_ips"]) });
    test("has Visitors alone, and opens there", async ({ page, problems }) => {
      await page.goto("");
      await expect(heading(page, "Visitors")).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/visitors$/);
      await expect(page.getByText("203.0.113.8")).toBeVisible();
      expect(await accessibilityProblems(page)).toEqual([]);
      expect(problems).toEqual([]);
    });
  });

  test.describe("with the error report and visitor IP activity", () => {
    test.use({ account: superuser(["client_errors", "visitor_ips"]) });
    test("has Overview with the errors alone, and Visitors", async ({ page, problems }) => {
      await openTab(page, "", "Overview");
      await expect(page.getByRole("heading", { name: /^Client errors/ })).toBeVisible();
      await expect(page.getByText("Sessions", { exact: true })).toHaveCount(0);
      for (const [path, name] of [
        ["", "Overview"],
        ["visitors", "Visitors"],
      ] as const) {
        await openTab(page, path, name);
        expect(await accessibilityProblems(page), name).toEqual([]);
      }
      expect(problems).toEqual([]);
    });
  });

  test.describe("with Hunter alone", () => {
    test.use({ account: superuser(["hunter"]) });
    test("is told there is nothing here, with the way to Hunter", async ({ page, problems }) => {
      await page.goto("");
      await expect(heading(page, "Nothing on this page for your account")).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Hunter" })).toHaveAttribute("href", "/hunter/");
      expect(await accessibilityProblems(page)).toEqual([]);
      expect(problems).toEqual([]);
    });
  });
});

test("Overview and Visitors show their figures", async ({ page, problems }) => {
  await openTab(page, "", "Overview");
  for (const name of ["Traffic", "Devices", "Event mix", "Where visitors go", "Visitors by city", "AI usage"]) {
    await expect(page.getByRole("heading", { level: 2, name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await expect(page.getByRole("group", { name: /Use the arrow keys/ })).toBeVisible();
  await page.getByRole("button", { name: /Distinct IPs/ }).click();
  await expect(heading(page, "Visitors")).toBeVisible();
  await expect(page.getByText("203.0.113.8")).toBeVisible();
  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
  expect(problems).toEqual([]);
});

test("no tab scrolls sideways at 360 pixels", async ({ page, problems }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const [path, name] of TABS) {
    await openTab(page, path, name);
    expect(await sideways(page), path || "overview").toBe(0);
  }
  expect(problems).toEqual([]);
});

test("a wide table scrolls in its own region, not the page", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openTab(page, "visitors", "Visitors");
  const region = page.getByRole("region", { name: /addresses|visitors|IP/i }).last();
  const widths = await region.evaluate((node) => ({ inner: node.scrollWidth, outer: node.clientWidth }));
  expect(widths.inner).toBeGreaterThan(widths.outer);
  expect(await sideways(page)).toBe(0);
});

test("a tab opens in the theme the site was left in, and remembers a change", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openTab(page, "", "Overview");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Use the light theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
});

test("the live page's addresses lead to their tab", async ({ page }) => {
  await page.goto("#logs?service=httpd&level=ERROR");
  await expect(heading(page, "Logs")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/logs\?service=httpd&level=ERROR$/);
  await page.goto("admin.html#visitors");
  await expect(heading(page, "Visitors")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/visitors$/);
});
