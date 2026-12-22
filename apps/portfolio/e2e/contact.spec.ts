import { answer, API, expect, hydrated, type Page, test } from "./support";

const FORMSUBMIT = "https://formsubmit.co/ajax/*";
const MESSAGE = "Hi Rajeev - no agenda, I just wanted to say: hello.";

async function openForm(page: Page): Promise<void> {
  await page.goto("/#contact");
  await hydrated(page, "#contact-form");
}

/** The openers are hidden on a phone held upright, where they would push the fields off the screen. */
async function fillIn(page: Page, isMobile: boolean): Promise<void> {
  await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
  await page.getByLabel("Email", { exact: true }).fill("ada@example.com");
  const opener = page.getByRole("button", { name: "Just saying hi" });
  if (isMobile) {
    await expect(opener).toBeHidden();
    await page.getByLabel("Message", { exact: true }).fill(MESSAGE);
    return;
  }
  await opener.click();
  await page.keyboard.type("hello.");
}

/** Answers a request that the browser asks permission for first, as it does for JSON to another origin. */
async function answerPosts(page: Page, url: string, status = 200): Promise<unknown[]> {
  const bodies: unknown[] = [];
  await page.route(url, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type" },
      });
      return;
    }
    bodies.push(route.request().postDataJSON());
    await answer(route, {}, status);
  });
  return bodies;
}

test("a message is checked, sent once, and thanked for", async ({ page, isMobile, problems }) => {
  const own = await answerPosts(page, `${API}/contact`);
  const relayed = await answerPosts(page, FORMSUBMIT);
  await openForm(page);
  const send = page.getByRole("button", { name: "Send message" });
  await send.click();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  await expect(page.locator(".form-error-message[data-active]")).toHaveCount(3);
  await expect(page.locator("#contact-status")).toHaveText("Fix the highlighted fields, then send again.");

  await fillIn(page, isMobile);
  await expect(page.locator(".form-error-message[data-active]")).toHaveCount(0);
  await send.click();
  await expect(page.locator("#contact-status")).toHaveText("Message sent. Thanks for reaching out.");
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  expect(own).toEqual([
    {
      name: "Ada Lovelace",
      email: "ada@example.com",
      message: MESSAGE,
      _honey: "",
    },
  ]);
  expect(relayed).toEqual([]);
  expect(problems).toEqual([]);
});

test("a message still gets through when the API is down", async ({ page, isMobile }) => {
  const relayed = await answerPosts(page, FORMSUBMIT);
  await page.route(`${API}/contact`, (route) => route.abort());
  await openForm(page);
  await fillIn(page, isMobile);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("#contact-status")).toHaveText("Message sent. Thanks for reaching out.");
  expect(relayed).toHaveLength(1);
});

test("the address is copied", async ({ page, context, isMobile, problems }) => {
  test.skip(isMobile, "the same code, and the permission is per browser");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openForm(page);
  const copy = page.getByRole("button", { name: "Copy email address to clipboard" });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("inboxtorj@gmail.com");
  await expect(copy).toHaveText("Copy");
  expect(problems).toEqual([]);
});
