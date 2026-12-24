import type { ContactMessage } from "@/domain/inbox";
import {
  accessibilityProblems,
  answer,
  API,
  expect,
  heading,
  type Page,
  sideways,
  styleElements,
  test,
} from "./support";

const MARKUP = '<img src=x onerror="window.__pwned=1"><b>Hello</b>';

const message = (patch: Partial<ContactMessage>): ContactMessage => ({
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  name: "Ada Visitor",
  email: "ada+jobs@example.com",
  message: `${MARKUP} I would like to talk about a role on your team, when you have a moment this week.`,
  status: "sent",
  created_at: new Date(Date.now() - 3_600_000).toISOString(),
  delivered_at: new Date(Date.now() - 3_590_000).toISOString(),
  archived_at: null,
  ...patch,
});

/**
 * The contact routes over three messages (emailed, sending, email failed), archiving and
 * deleting as the server does. Routed by the page, so it is asked before the support handler.
 */
async function inboxApi(page: Page) {
  let messages = [
    message({}),
    message({
      id: "aaaaaaaa-0000-4000-8000-000000000002",
      name: "Pending Pat",
      email: "pat@example.com",
      message: "Short note.",
      status: "pending",
      delivered_at: null,
    }),
    message({
      id: "aaaaaaaa-0000-4000-8000-000000000003",
      name: "",
      // Long and unbroken, as an address can be: it must not push the page sideways.
      email: "a.very.long.address.with.no.place.to.break.at.all@subdomain.example.com",
      message: "x".repeat(400),
      status: "failed",
      delivered_at: null,
    }),
  ];
  const writes: string[] = [];
  await page.route(
    (url) => url.href.startsWith(`${API}/admin/contact`),
    async (route) => {
      const sent = route.request();
      const method = sent.method();
      const url = new URL(sent.url());
      const id = url.pathname.split("/").at(-1);
      if (method === "OPTIONS") return answer(route, {});
      if (method === "PATCH") {
        writes.push(`PATCH ${id} ${sent.postData()}`);
        const target = messages.find((item) => item.id === id);
        if (!target) return answer(route, { detail: "Message not found." }, 404);
        target.archived_at = (sent.postDataJSON() as { archived: boolean }).archived ? new Date().toISOString() : null;
        return answer(route, target);
      }
      if (method === "DELETE") {
        writes.push(`DELETE ${id}`);
        messages = messages.filter((item) => item.id !== id);
        return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": "*" } });
      }
      const isArchivedShown = url.searchParams.get("include_archived") === "true";
      const items = messages.filter((item) => isArchivedShown || !item.archived_at);
      return answer(route, { total: items.length, items });
    },
  );
  return writes;
}

async function openInbox(page: Page) {
  await page.goto("inbox");
  await expect(heading(page, "Inbox")).toBeVisible();
  await expect(page.getByRole("list", { name: "Contact messages, newest first" })).toBeVisible();
}

const item = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name }) });

for (const theme of ["light", "dark"]) {
  test(`the inbox and its question are accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await inboxApi(page);
    await openInbox(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("h1")).toHaveCount(1);
    await item(page, "Ada Visitor").locator("summary").click();
    await page.getByRole("button", { name: "Show archived" }).click();
    await expect(page.getByRole("button", { name: "Show archived" })).toHaveAttribute("aria-pressed", "true");
    expect(await accessibilityProblems(page), "inbox").toEqual([]);

    await page.getByRole("button", { name: "Delete the message from Pending Pat" }).click();
    await expect(page.getByRole("alertdialog", { name: "Delete this message?" })).toBeVisible();
    expect(await accessibilityProblems(page), "question").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete the message from Pending Pat" })).toBeFocused();
    expect(await styleElements(page)).toBe(0);
    expect(problems).toEqual([]);
  });
}

test("archives, deletes after the question, and keeps the visitor's markup as text", async ({ page, problems }) => {
  const writes = await inboxApi(page);
  await openInbox(page);
  const ada = item(page, "Ada Visitor");
  await expect(ada.getByText(MARKUP).first()).toBeVisible();
  await expect(page.locator("main li img, main li b")).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(ada.getByRole("link", { name: "Reply to Ada Visitor by email" })).toHaveAttribute(
    "href",
    "mailto:ada%2Bjobs%40example.com?subject=Re%3A%20your%20message%20on%20rjasti.com",
  );
  await expect(item(page, "No name given").getByText("Email failed")).toBeVisible();
  await expect(item(page, "Pending Pat").getByText("Sending")).toBeVisible();

  await page.getByRole("button", { name: "Archive the message from Ada Visitor" }).click();
  await expect(page.getByText("Message archived.")).toBeVisible();
  await expect(ada).toHaveCount(0);

  await page.getByRole("button", { name: "Delete the message from Pending Pat" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete message" }).click();
  await expect(page.getByText("Message deleted.")).toBeVisible();
  await expect(item(page, "Pending Pat")).toHaveCount(0);
  expect(writes).toEqual([
    'PATCH aaaaaaaa-0000-4000-8000-000000000001 {"archived":true}',
    "DELETE aaaaaaaa-0000-4000-8000-000000000002",
  ]);
  expect(problems).toEqual([]);
});

test("the inbox does not scroll sideways at 360 pixels, a message open", async ({ page, problems }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await inboxApi(page);
  await openInbox(page);
  await item(page, "No name given").locator("summary").click();
  await item(page, "Ada Visitor").locator("summary").click();
  expect(await sideways(page)).toBe(0);
  expect(problems).toEqual([]);
});
