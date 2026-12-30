import { expect, open, test, type Page } from "./support.ts";

const NOW = new Date("2026-01-05T04:48:00Z");
const expression = (page: Page) => page.getByRole("textbox", { name: "Cron expression" });

/** The middle of the ring at an hour, in the page. */
async function at(page: Page, hour: number) {
  const dial = page.getByRole("img", { name: /24-hour dial/ });
  await dial.scrollIntoViewIfNeeded();
  const box = (await dial.boundingBox())!;
  const turn = ((hour + 0.5) / 24) * 2 * Math.PI;
  const radius = (box.width / 500) * 170;
  return [box.x + box.width / 2 + radius * Math.sin(turn), box.y + box.height / 2 - radius * Math.cos(turn)] as const;
}

test("the sentence, the expression and the next run are in the first screen (R7)", async ({ page }, { project }) => {
  await page.clock.install({ time: NOW });
  await open(page, "/cron");
  const fold = project.name === "phone" ? 844 : 768;
  const bottomOf = async (name: string) => {
    const box = (await page.getByRole("heading", { name }).boundingBox())!;
    return box.y + box.height;
  };
  expect(await bottomOf("Every 15 minutes, from 9:00 AM to 5:45 PM, Monday through Friday")).toBeLessThan(fold);
  if (project.name === "desktop") {
    const next = (await page.getByText("Today, 9:00 AM").boundingBox())!;
    expect(next.y + next.height).toBeLessThan(fold);
  }
});

test("dragging around the ring sets the hours, past midnight too", async ({ page }) => {
  await open(page, "/cron?expr=0+9+*+*+*");
  const drag = async (hours: number[]) => {
    await page.mouse.move(...(await at(page, hours[0]!)));
    await page.mouse.down();
    for (const hour of hours.slice(1)) await page.mouse.move(...(await at(page, hour)), { steps: 4 });
    await page.mouse.up();
  };
  await drag([8, 10, 12, 13]);
  await expect(expression(page)).toHaveValue("0 8-13 * * *");
  await drag([22, 23, 0, 1]);
  await expect(expression(page)).toHaveValue("0 0,1,22,23 * * *");
});

test("one press on the ring adds an hour, and takes it away again", async ({ page }) => {
  await open(page, "/cron?expr=0+9+*+*+*");
  await page.mouse.click(...(await at(page, 14)));
  await expect(expression(page)).toHaveValue("0 9,14 * * *");
  await page.mouse.click(...(await at(page, 9)));
  await expect(expression(page)).toHaveValue("0 14 * * *");
  await page.mouse.click(...(await at(page, 14)));
  await expect(expression(page)).toHaveValue("0 14 * * *");
});

test("a finger can drag the ring, and scroll the page beside it", async ({ page }, { project }) => {
  test.skip(project.name !== "phone", "a touch screen's rule");
  await open(page, "/cron");
  const touch = (selector: string) =>
    page.locator(selector).evaluate((element) => getComputedStyle(element).touchAction);
  expect(await touch('svg[role="img"] path:last-child')).toBe("none");
  expect(await touch("main")).toBe("auto");
});

test("a shared link opens what was shared, and a change makes it the visitor's own", async ({ page }) => {
  await open(page, "/cron?expr=30+6+*+*+1&tz=Asia/Tokyo#cron");
  await expect(expression(page)).toHaveValue("30 6 * * 1");
  await expect(page.getByRole("combobox", { name: "On the clock of" })).toHaveValue("Asia/Tokyo");
  await page.getByRole("button", { name: "Tuesday" }).click();
  await expect(page).toHaveURL("/cron#cron");
  await page.reload();
  await expect(expression(page)).toHaveValue("30 6 * * 1,2");
});

test("a pattern that would never finish is stopped, and the page stays usable", async ({ page }) => {
  await open(page, `/cron?pattern=${encodeURIComponent("(a+)+$")}&flags=&text=${"a".repeat(40)}!#regex`);
  // The search is running, and the page answers.
  await page.getByRole("button", { name: "Switch between light and dark" }).click({ timeout: 900 });
  await expect(page.getByRole("heading", { name: "Too slow to finish" })).toBeVisible();
  await page.getByRole("button", { name: "Email address" }).click();
  await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
});

test("the marks lie on the text they mark", async ({ page }) => {
  await open(page, "/cron?pattern=bo&flags=g&text=ada+bo%0Abo#regex");
  await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
  const [field, marks] = await page.evaluate(() => {
    const measure = (element: Element) => {
      const { x, y, width } = element.getBoundingClientRect();
      const { font, lineHeight, letterSpacing, paddingLeft, paddingTop } = getComputedStyle(element);
      return { x, y, width, font, lineHeight, letterSpacing, paddingLeft, paddingTop };
    };
    const area = document.querySelector('[role="tabpanel"] textarea')!;
    return [measure(area), measure(area.previousElementSibling!)];
  });
  expect(marks).toEqual(field);
});
