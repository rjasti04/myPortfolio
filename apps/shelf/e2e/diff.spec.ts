import { accessibilityProblems, expect, open, sideways, test, type Page } from "./support.ts";

const headline = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 });
const list = (page: Page) => page.getByRole("group", { name: "Both texts in one list" });
const side = (page: Page, name: "Original" | "Changed") => page.getByRole("group", { name, exact: true });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `const line${i + 1} = ${i + 1};`);
const asFile = (name: string, lines: string[]) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(`${lines.join("\n")}\n`),
});
const openFiles = async (page: Page, before: string[], after: string[]) => {
  await page.locator("input[type=file]").setInputFiles([asFile("before.js", before), asFile("after.js", after)]);
  await expect(page.getByText("before.js is the original, after.js the changed")).toBeVisible();
};

test("the example's comparison is in the first screen (R7)", async ({ page }, { project }) => {
  await open(page, "/diff");
  await expect(headline(page)).toHaveText("One line reworked, five new");
  const box = (await page.locator("[data-result]").boundingBox())!;
  expect(box.y + box.height).toBeLessThan(project.name === "phone" ? 844 : 768);
});

test("threads join the lines the engine paired, also where lines wrap (R9)", async ({ page }, { project }) => {
  test.skip(project.name === "phone", "there is no room for two sides");
  await open(page, "/diff");
  for (const width of [1360, 900]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(side(page, "Original")).toBeVisible();
    await expect(list(page)).toBeHidden();
    // Where each thread begins and ends, beside where the lines it joins lie.
    const ends = () =>
      page.evaluate(() => {
        const svg = document.querySelector("main svg:has(path[data-kind])")!;
        const { top } = svg.getBoundingClientRect();
        const runs = [...document.querySelectorAll("[data-side]")].map((side) =>
          [...side.querySelectorAll("[data-kind]")].map((run) => {
            const { top: from, bottom: to } = run.getBoundingClientRect();
            return from === to ? [from - top - 1, to - top + 1] : [from - top, to - top];
          }),
        );
        return [...svg.querySelectorAll("path")].map((path, index) => {
          const [, a, c, d, b] = /^M0 (\S+?)C.* 100 (\S+?)V(\S+?)C.* 0 (\S+?)Z$/.exec(path.getAttribute("d")!)!;
          return { drawn: [a, b, c, d].map(Number), lines: [...runs[0]![index]!, ...runs[1]![index]!] };
        });
      });
    await expect(async () => {
      const threads = await ends();
      expect(threads).toHaveLength(6);
      for (const { drawn, lines } of threads) {
        for (const [index, y] of drawn.entries()) expect(Math.abs(y - lines[index]!)).toBeLessThan(1);
      }
    }).toPass();
  }
  await page.setViewportSize({ width: 899, height: 768 });
  await expect(list(page)).toBeVisible();
  await expect(side(page, "Original")).toBeHidden();
});

test("the prerendered page shows the view its width has room for (R9)", async ({ browser, baseURL }, { project }) => {
  const isPhone = project.name === "phone";
  const viewport = isPhone ? { width: 390, height: 844 } : { width: 1360, height: 768 };
  const context = await browser.newContext({ baseURL, viewport, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/diff");
  await expect(list(page)).toBeVisible({ visible: isPhone });
  await expect(side(page, "Original")).toBeVisible({ visible: !isPhone });
  await context.close();
});

test("two texts are pasted and compared", async ({ page }) => {
  await open(page, "/diff");
  await page.getByRole("button", { name: "Paste yours" }).click();
  await expect(page.getByRole("textbox", { name: "Original" })).toBeFocused();
  await page.keyboard.insertText("The cat sat on the mat for a long time.\n");
  await page.getByRole("textbox", { name: "Changed" }).fill("The cat slept on the mat for a long time.\n");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(headline(page)).toHaveText("One line reworked");
  await expect(page.locator("mark:visible")).toHaveText(["sat", "slept"]);
});

test("files are compared two at once, and the changes gone to by key", async ({ page }) => {
  await open(page, "/diff");
  const before = numbered(400);
  await openFiles(page, before, before.with(149, "// one").toSpliced(300, 0, "// two", "// three").toSpliced(390, 5));
  await expect(headline(page)).toHaveText("One line reworked, two new, five gone");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(page.getByRole("button", { name: /^Lines 301 and 302/ })).toHaveAttribute("aria-current", "true");
  await expect(page.locator("code:visible", { hasText: "// two" }).last()).toBeInViewport();
  await page.keyboard.press("k");
  await expect(page.locator("code:visible", { hasText: "// one" }).last()).toBeInViewport();
  await page.getByRole("button", { name: "Show 146 lines that are the same" }).click();
  await expect(page.locator("code:visible", { hasText: "const line1 = 1;" }).last()).toBeVisible();
});

test("a patch is read one file at a time, and applied (R9)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/diff");
  const before = numbered(60);
  const after = before.with(9, "// one").toSpliced(40, 2).toSpliced(50, 0, "// two");
  await openFiles(page, before, after);
  await page.getByRole("button", { name: "Copy patch" }).click();
  const patch = await page.evaluate(() => navigator.clipboard.readText());
  expect(patch).toContain("--- a/before.js\n+++ b/after.js\n@@ -7,7 +7,7 @@\n");

  await page.getByRole("tab", { name: "Patch" }).click();
  await page.getByRole("textbox", { name: "Patch" }).fill(patch);
  await expect(headline(page)).toHaveText("One line reworked, one new, two gone");
  await page.getByRole("button", { name: "Apply to the original" }).click();
  await expect(page.getByRole("tab", { name: "Compare" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Changed" })).toHaveValue(`${after.join("\n")}\n`);
});

test("the keyboard goes on from where a button was that went away (R15)", async ({ page }) => {
  await open(page, "/diff#patch");
  await page.getByRole("button", { name: "Clear the patch" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Patch" })).toBeFocused();
  await page.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Patch" })).toBeFocused();

  await page.getByRole("tab", { name: "Compare" }).click();
  await page
    .getByRole("button", { name: "Edit" })
    .or(page.getByRole("button", { name: "Paste yours" }))
    .click();
  await page.getByRole("textbox", { name: "Original" }).fill("one\ntwo\n");
  await page.getByRole("button", { name: "Clear original" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Original" })).toBeFocused();
  await page.getByRole("textbox", { name: "Original" }).fill("one\ntwo\n");
  await page.getByRole("tab", { name: "Patch" }).click();
  await page.getByRole("textbox", { name: "Patch" }).fill("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n");
  await page.getByRole("button", { name: "Apply to the original" }).press("Enter");
  await expect(page.getByRole("tab", { name: "Compare" })).toBeFocused();
  await expect(headline(page)).toHaveText("One line reworked");
});

test("lines that are not wrapped are moved sideways together", async ({ page }, { project }) => {
  await open(page, "/diff");
  const long = `const long = "${"0123456789".repeat(30)}";`;
  await openFiles(
    page,
    [...numbered(30), long, ...numbered(3)],
    [long, ...numbered(30), long, "// new", ...numbered(3)],
  );
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByLabel("Wrap long lines").uncheck();
  await page.getByRole("button", { name: "Options" }).click();
  expect(await sideways(page)).toBe(0);
  expect(await accessibilityProblems(page)).toEqual([]);
  if (project.name === "phone") {
    await list(page).evaluate((list) => list.scrollTo(300, 0));
    expect(await list(page).evaluate((list) => list.scrollLeft)).toBe(300);
    return;
  }
  await side(page, "Changed")
    .first()
    .evaluate((side) => side.scrollTo(300, 0));
  await expect(async () => {
    const places = await page.locator("[data-side]").evaluateAll((sides) => sides.map(({ scrollLeft }) => scrollLeft));
    expect(places.filter((place) => place === 300).length).toBeGreaterThan(2);
  }).toPass();
});

test("typing, one list and open options have no serious accessibility problem (R15)", async ({ page }, { project }) => {
  await open(page, "/diff");
  await page.getByRole("button", { name: "Options" }).click();
  if (project.name === "desktop") {
    await page.getByLabel("One list, not two sides").check();
    await expect(list(page)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Next change" }).click();
  expect(await accessibilityProblems(page)).toEqual([]);
  await page.getByRole("button", { name: "Paste yours" }).click();
  expect(await accessibilityProblems(page)).toEqual([]);
  expect(await sideways(page)).toBe(0);
});

test("remembered texts are there on the next visit, and gone when that is switched off", async ({ page }) => {
  await open(page, "/diff");
  await openFiles(page, ["a"], ["b"]);
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByLabel("Remember both texts").check();
  await page.reload();
  await expect(headline(page)).toHaveText("One line reworked");
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByLabel("Remember both texts").uncheck();
  expect(await page.evaluate(() => Object.keys(localStorage))).not.toContain("rj-diff:left");
  await page.reload();
  await expect(headline(page)).toHaveText("One line reworked, five new");
});
