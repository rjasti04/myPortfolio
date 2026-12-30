import { expect, open, test, type Page } from "./support.ts";

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const result = (page: Page) => page.getByRole("region", { name: /^Result/ });
const field = (page: Page) => page.getByRole("textbox", { name: "Your document" });
const steps = (page: Page) => page.getByRole("list", { name: "Steps" }).getByRole("heading", { level: 3 });

async function choose(page: Page, step: string, action: string) {
  await page.getByRole("button", { name: `Move or remove ${step}` }).click();
  await page.getByRole("button", { name: action, exact: true }).click();
}

test("the sample's result is in the first screen (R7)", async ({ page }, { project }) => {
  await open(page, "/json");
  await expect(result(page)).toContainText("export interface Member {");
  const box = (await result(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThan(project.name === "phone" ? 844 : 768);
});

test("steps are added, reordered and removed, and the recipe is saved (R8)", async ({ page }) => {
  await open(page, "/json");
  await page.getByRole("button", { name: "Sort keys" }).click();
  await page.getByRole("button", { name: "Minify", exact: true }).click();
  await expect(steps(page)).toHaveText(["Paste", "Repair", "Query", "Sort keys", "Minify"]);
  await choose(page, "Sort keys", "Move up");
  await choose(page, "Query", "Remove");
  await expect(steps(page)).toHaveText(["Paste", "Repair", "Sort keys", "Minify"]);
  await expect(result(page)).toContainText('{"active":true,"address":{"city":"London","zip":"00123"}');

  await field(page).fill('{ "password": "hunter2" }');
  await page.getByRole("button", { name: "Save this recipe" }).click();
  await page.getByRole("textbox", { name: "Its name" }).fill("Sorted and small");
  await page.keyboard.press("Enter");
  await page.reload();
  await expect(steps(page)).toHaveText(["Paste", "Repair", "Sort keys", "Minify"]);
  await expect(page.getByRole("button", { name: /^Sorted and small/ })).toHaveAttribute("aria-current", "true");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("hunter2");
});

test("the keyboard stays with a step that moves, and with what a message was about (R15)", async ({ page }) => {
  await open(page, "/json");
  const handle = page.getByRole("button", { name: "Move or remove Repair" });
  for (const way of ["Move down", "Move up"]) {
    await handle.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: way }).press("Enter");
    await expect(handle).toBeFocused();
  }
  await expect(steps(page)).toHaveText(["Paste", "Repair", "Query", "To TypeScript"]);

  await field(page).fill("[1]");
  await page.getByRole("button", { name: "Clear", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(field(page)).toHaveValue("[1]");
  await expect(page.getByRole("button", { name: "Clear", exact: true })).toBeFocused();
});

test("a step is dragged to its place (R8)", async ({ page }, { project }) => {
  test.skip(project.name === "phone", "a mouse's way");
  await open(page, "/json");
  const from = (await page.getByRole("button", { name: "Move or remove Repair" }).boundingBox())!;
  const onto = (await card(page, "Query").boundingBox())!;
  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(x, onto.y + onto.height - 10, { steps: 8 });
  await expect(steps(page)).toHaveText(["Paste", "Query", "Repair", "To TypeScript"]);
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Move up" })).toBeHidden();
  await expect(card(page, "Paste").getByRole("status")).toContainText("Line 1, column 3");
  await expect(card(page, "Query")).toContainText("Waits for step 1");
});

test("a step that fails names its line and pauses those under it (R8)", async ({ page }) => {
  await open(page, "/json");
  await field(page).fill('{\n  "members": [\n    { "price" 60 }\n  ]\n}');
  await expect(card(page, "Repair").getByRole("status")).toContainText("Line 3, column 15");
  await expect(card(page, "Query")).toContainText("Waits for step 2");
  await expect(card(page, "To TypeScript")).toContainText("Waits for step 2");
  await expect(result(page)).toHaveCount(0);
});

test("a link carries the recipe and nothing of the document (R8)", async ({ page, context, browser }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/json");
  await field(page).fill("name,password\nAda,hunter2\n");
  await page.getByRole("textbox", { name: "Query" }).fill("$[*].name");
  await page.getByRole("button", { name: "To YAML" }).click();
  await expect(result(page)).toContainText("- Ada");
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("Link copied. It holds the steps, and nothing of your document.")).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(decodeURIComponent(link)).not.toMatch(/hunter2|Ada|password/);

  const other = await browser.newContext({ serviceWorkers: "block" });
  const visitor = await other.newPage();
  await open(visitor, link);
  await expect(steps(visitor)).toHaveText(["Paste", "Repair", "Query", "To YAML"]);
  await expect(visitor.getByRole("textbox", { name: "Query" })).toHaveValue("$[*].name");
  await other.close();
});

test("a remembered document is there on the next visit, and gone when that is switched off", async ({ page }) => {
  await open(page, "/json");
  await page.getByRole("checkbox", { name: "Remember my document" }).check();
  await field(page).fill('{ "mine": 1 }');
  await page.reload();
  await expect(field(page)).toHaveValue('{ "mine": 1 }');
  await page.getByRole("checkbox", { name: "Remember my document" }).uncheck();
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("mine");
});

test("the painted text lies exactly under the typed one", async ({ page }) => {
  await open(page, "/json");
  await field(page).fill(`{\t"é": "${"wide ".repeat(60)}",\n${'"line": 1,\n'.repeat(80)}"end": true }`);
  const [typed, painted] = await field(page).evaluate((area: HTMLTextAreaElement) => {
    const paint = area.previousElementSibling as HTMLElement;
    return [area, paint].map((one) => {
      const { fontFamily, fontSize, lineHeight, letterSpacing, padding, tabSize } = getComputedStyle(one);
      const { x, y } = one.getBoundingClientRect();
      return { fontFamily, fontSize, lineHeight, letterSpacing, padding, tabSize, x, y, width: one.scrollWidth };
    });
  });
  expect(typed).toEqual(painted);
  // The frame scrolls, and the field in it never does by itself.
  expect(await field(page).evaluate((area) => [area.scrollTop, area.scrollHeight - area.clientHeight])).toEqual([0, 0]);
});

test("a long document stays quick to type in", async ({ page }) => {
  await open(page, "/json");
  // Four to a line: Chrome 161, which Playwright installs in CI, takes 12 seconds to fill any text
  // field with 40,000 lines. Chrome 159 and 162 do not, so go back to one a line once CI is past 161.
  const rows = Array.from({ length: 40_000 }, (_, id) => {
    const isLineStart = id % 4 === 0;
    return `${isLineStart ? "\n" : ""}  { "id": ${id}, "name": "Member ${id}", "price": ${id % 100} }`;
  });
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "members.json",
      mimeType: "application/json",
      buffer: Buffer.from(`{ "members": [${rows.join(",")}\n] }`),
    });
  await expect(card(page, "Query")).toContainText("19,600 of 40,000 kept", { timeout: 15_000 });
  const slowest = await field(page).evaluate(async (element: HTMLTextAreaElement) => {
    const times: number[] = [];
    element.setSelectionRange(0, 0);
    for (let i = 0; i < 4; i += 1) {
      const start = performance.now();
      element.focus();
      document.execCommand("insertText", false, " ");
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      times.push(performance.now() - start);
    }
    return Math.max(...times);
  });
  expect(slowest).toBeLessThan(500);
});
