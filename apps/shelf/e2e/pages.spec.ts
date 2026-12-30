/** What holds for every page on the shelf. */
import { accessibilityProblems, everyView, expect, holdScript, open, sideways, test, VIEWS } from "./support.ts";

const isPhone = (project: string) => project === "phone";

for (const [path, tabs] of Object.entries(VIEWS)) {
  test(`${path} opens its first view, and each view by its name (R1)`, async ({ page }) => {
    await open(page, path);
    await expect(page).toHaveURL(`${path}#${tabs[0]}`);
    for (const tab of tabs) {
      await open(page, `${path}?x=${tab}#${tab}`);
      await expect(page).toHaveURL(new RegExp(`#${tab}$`));
      if (tabs.length === 1) continue;
      await expect(page.locator(`#tab-${tab}`)).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tabpanel")).toBeVisible();
    }
  });
}

test("the short and the old addresses open the part that does the job (R1)", async ({ page }) => {
  await page.goto("/regex");
  await expect(page).toHaveURL("/cron#regex");
  await expect(page.getByRole("textbox", { name: /Regular expression/ })).toBeVisible();
  await page.goto("/encode");
  await expect(page).toHaveURL("/crypto#encoders");
  await page.goto("/crypto#hasher");
  await expect(page.getByRole("region", { name: "Digests" })).toBeVisible();
  await page.goto("/yaml");
  await expect(page).toHaveURL("/json#recipe");
  await expect(page.getByRole("region", { name: "Result, YAML" })).toBeVisible();
  await page.goto("/jsonpath");
  await expect(page).toHaveURL("/json#recipe");
  await expect(page.getByRole("textbox", { name: "Query" })).toBeVisible();
  await page.goto("/patch");
  await expect(page).toHaveURL("/diff#patch");
  await expect(page.getByRole("textbox", { name: "Patch" })).toBeVisible();
  for (const path of Object.keys(VIEWS)) {
    await page.goto(`${path}#about`);
    await expect(page.getByRole("dialog", { name: "How it works" })).toBeVisible();
  }
});

for (const address of everyView) {
  test(`${address} has no serious accessibility problem, light or dark (R15)`, async ({ page }) => {
    await open(page, address);
    expect(await accessibilityProblems(page)).toEqual([]);
    await page.getByRole("button", { name: "Switch between light and dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await accessibilityProblems(page)).toEqual([]);
  });

  test(`${address} does not scroll sideways at any width (R16)`, async ({ page }, { project }) => {
    test.skip(isPhone(project.name), "sets its own widths");
    await open(page, address);
    for (const width of [320, 390, 768, 1024, 1360]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await sideways(page), `at ${width}`).toBe(0);
    }
  });

  test(`${address} has targets a finger can hit (R15)`, async ({ page }, { project }) => {
    test.skip(!isPhone(project.name), "a touch screen's rule");
    await open(page, address);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("a[href], button, select, summary, input, textarea")].flatMap((element) => {
        // A box in a label is hit through its label.
        const target = element.closest("label") ?? element;
        const { width, height } = target.getBoundingClientRect();
        const isHidden = !element.checkVisibility() || element.matches(".skip-link, [type=file]");
        if (isHidden || (width >= 43.5 && height >= 43.5)) return [];
        return [`${element.getAttribute("aria-label") ?? element.textContent} ${width}x${height}`];
      }),
    );
    expect(small).toEqual([]);
  });
}

for (const path of Object.keys(VIEWS)) {
  test(`${path} can be used with the keyboard alone (R15)`, async ({ page }, { project }) => {
    test.skip(isPhone(project.name), "a keyboard's rule");
    await open(page, path);
    const reached = new Set<string>();
    for (let i = 0; i < 240; i += 1) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(() => {
        const element = document.activeElement!;
        if (element === document.body) return "";
        // A field in a frame shows it on the frame.
        const frame = element.closest("[data-frame]") ?? element.parentElement!;
        const isSeen = [element, frame].some((shown) => {
          const { outlineStyle, outlineWidth } = getComputedStyle(shown);
          return outlineStyle !== "none" && parseFloat(outlineWidth) >= 2;
        });
        element.setAttribute("data-reached", String(isSeen));
        return element.outerHTML.slice(0, 200);
      });
      if (!id) break;
      reached.add(id);
    }
    const missed = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'a[href], button:not([tabindex="-1"], :disabled), select, summary, input, textarea',
        ),
      ]
        // One of a set of radio buttons is reached, and the arrow keys do the rest.
        .filter((element) => element.checkVisibility() && !element.matches("[type=file], [type=radio]"))
        .filter((element) => element.getAttribute("data-reached") !== "true")
        .map((element) => element.outerHTML.slice(0, 160)),
    );
    expect(missed).toEqual([]);
    expect(reached.size).toBeGreaterThan(10);
  });

  test(`${path} works with storage blocked`, async ({ page }, { project }) => {
    test.skip(isPhone(project.name), "the same on every screen");
    await page.addInitScript(() =>
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      }),
    );
    await open(page, path);
    const html = page.locator("html");
    const before = await html.getAttribute("data-theme");
    await page.getByRole("button", { name: "Switch between light and dark" }).click();
    await expect(html).not.toHaveAttribute("data-theme", before!);
    // Something the page would have kept.
    const [second, state] = {
      "/json": [page.getByRole("button", { name: /^CSV to tidy/ }), "aria-current"] as const,
      "/ucl": [
        page
          .getByRole("group", { name: /^Play-off 1,/ })
          .last()
          .getByRole("button")
          .first(),
        "aria-pressed",
      ] as const,
      "/worldcup": [page.getByRole("button", { name: "South Africa, RSA" }).last(), "aria-pressed"] as const,
      "/arcade": [page.getByRole("button", { name: /^Tetris,/ }), "aria-pressed"] as const,
    }[path] ?? [page.getByRole("tab").nth(1), "aria-selected"];
    await second.click();
    await expect(second).toHaveAttribute(state, "true");
  });

  test(`${path} takes the site's theme before it is painted`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    const release = await holdScript(page, path);
    await page.goto(path, { waitUntil: "commit" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const bar = page.locator('meta[name="theme-color"]');
    await expect(bar).toHaveAttribute("content", (await bar.getAttribute("data-dark"))!);
    release();
  });
}

test("a saved or linked page is not preceded by the default one", async ({ page }) => {
  const isHeld = () => page.locator("main").evaluate((main) => getComputedStyle(main).visibility === "hidden");
  const release = await holdScript(page, "/cron");
  await page.goto("/cron", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 2, name: /^Every 15 minutes/ })).toBeVisible();
  await page.goto("/cron?expr=0+0+*+*+*", { waitUntil: "commit" });
  await page.locator("main").waitFor({ state: "attached" });
  expect(await isHeld()).toBe(true);
  release();
  await expect(page.getByRole("heading", { level: 2, name: /midnight/i })).toBeVisible();
});

for (const [path, text, outcome] of [
  ["/cron", "0 9 * * 1", /^At 9:00 AM/],
  ["/crypto", "typed early", "dHlwZWQgZWFybHk="],
  ["/json", '[{ "price": 99, "early": true }]', "JSON, 32 B"],
] as const) {
  test(`${path} keeps what is typed before its script runs`, async ({ page }) => {
    const release = await holdScript(page, path);
    await page.goto(path, { waitUntil: "commit" });
    const field = page.locator("[data-main-input]");
    await field.fill(text);
    release();
    await expect(page).toHaveURL(/#\w+$/);
    await expect(field).toHaveValue(text);
    await expect(page.getByText(outcome).first()).toBeVisible();
  });
}

for (const address of everyView) {
  test(`${address} shows what is chosen in forced colours`, async ({ page }, { project }) => {
    test.skip(isPhone(project.name), "the same on every screen");
    await page.emulateMedia({ forcedColors: "active" });
    await open(page, address);
    // A bracket has nothing chosen until something is picked.
    if (address.endsWith("#bracket")) await page.getByRole("button", { name: "Fill the rest" }).click();
    const grounds = (selector: string) =>
      page.locator(selector).evaluateAll((all) => all.map((one) => getComputedStyle(one).backgroundColor));
    const on = await grounds('main [aria-pressed="true"], [aria-selected="true"], main [aria-current="true"]');
    const off = await grounds('main [aria-pressed="false"], [aria-selected="false"]');
    expect(new Set(on).size).toBe(1);
    expect(off).not.toContain(on[0]);
  });
}

test("the page can be read before its script runs", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  for (const path of Object.keys(VIEWS)) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("[data-main-input], [data-result]").filter({ visible: true }).first()).toBeVisible();
  }
  await context.close();
});
