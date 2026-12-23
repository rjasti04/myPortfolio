import { API, expect, hydrated, type Page, serve, test } from "./support";

const FORMSUBMIT = "https://formsubmit.co/ajax/*";
const MESSAGE = "Hi Rajeev - no agenda, I just wanted to say: hello.";

/** The account dialog has fields of the same names. */
const field = (page: Page, label: string) => page.locator("#contact-form").getByLabel(label, { exact: true });

async function openForm(page: Page): Promise<void> {
  await page.goto("/#contact");
  await hydrated(page, "#contact-form");
}

/** The openers are hidden on a phone held upright, where they would push the fields off the screen. */
async function fillIn(page: Page, isMobile: boolean): Promise<void> {
  await field(page, "Name").fill("Ada Lovelace");
  await field(page, "Email").fill("ada@example.com");
  const opener = page.getByRole("button", { name: "Just saying hi" });
  if (isMobile) {
    await expect(opener).toBeHidden();
    await field(page, "Message").fill(MESSAGE);
    return;
  }
  await opener.click();
  await page.keyboard.type("hello.");
}

test("a message is checked, sent once, and thanked for", async ({ page, isMobile, problems }) => {
  const own = await serve(page, `${API}/contact`);
  const relayed = await serve(page, FORMSUBMIT);
  await openForm(page);
  const send = page.getByRole("button", { name: "Send message" });
  await send.click();
  await expect(field(page, "Name")).toBeFocused();
  await expect(page.locator(".form-error-message[data-active]")).toHaveCount(3);
  await expect(page.locator("#contact-status")).toHaveText("Fix the highlighted fields, then send again.");

  await fillIn(page, isMobile);
  await expect(page.locator(".form-error-message[data-active]")).toHaveCount(0);
  await send.click();
  await expect(page.locator("#contact-status")).toHaveText("Message sent. Thanks for reaching out.");
  await expect(field(page, "Message")).toHaveValue("");
  expect(own.map((request) => request.postDataJSON() as unknown)).toEqual([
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
  const relayed = await serve(page, FORMSUBMIT);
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
