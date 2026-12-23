import { accessibilityProblems, answerAfterPreflight, API, expect, hydrated, type Page, serve, test } from "./support";

const STREAM = `${API}/chat/stream`;
const field = (page: Page) => page.locator("#ai-page-input");
const messages = (page: Page) => page.locator("#ai-page-messages .chat-message");
const widget = (page: Page) => page.getByRole("dialog", { name: "Chat with Rajeev's AI" });

async function open(page: Page, hash: string): Promise<void> {
  await page.goto(`/${hash}`);
  await hydrated(page, "#ai-page-input");
  await hydrated(page, "#chat-toggle-btn");
  await hydrated(page, "#scroll-to-top");
}

/** Answers every question with this text, all at once. */
async function answerWith(page: Page, text: string, status = 200): Promise<void> {
  await page.route(STREAM, async (route) => {
    if (route.request().method() === "OPTIONS") return void (await answerAfterPreflight(route, {}));
    return route.fulfill({
      status,
      body: `data: ${JSON.stringify({ text })}\n\n`,
      headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "text/event-stream" },
    });
  });
}

/** Has the assistant say only what the test tells it to, when it does. A routed answer always comes as a whole. */
async function speakFor(page: Page): Promise<{ say: (text: string) => Promise<void>; end: () => Promise<void> }> {
  await page.addInitScript((address) => {
    const realFetch = window.fetch;
    window.fetch = (input, init) => {
      if (input !== address) return realFetch(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          Object.assign(window, {
            say: (text: string) => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`)),
            end: () => controller.close(),
          });
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("stopped", "AbortError")));
        },
      });
      return Promise.resolve(new Response(body));
    };
  }, STREAM);
  type Speaker = Window & { say?: (text: string) => void; end?: () => void };
  return {
    say: async (text) => {
      await page.waitForFunction(() => (window as Speaker).say);
      await page.evaluate((words) => (window as Speaker).say?.(words), text);
    },
    end: () => page.evaluate(() => (window as Speaker).end?.()),
  };
}

/** Puts chats into the browser, once, before the page loads. */
const keep = (page: Page, chats: { title: string; messages?: number; isOld?: boolean }[]) =>
  page.addInitScript((list) => {
    if (localStorage.getItem("rj_chat_sessions")) return;
    const rows = list.map(({ title, messages = 2 }, index) => ({
      id: title,
      conversationId: `00000000-0000-4000-8000-00000000000${index}`,
      title,
      updatedAt: Date.now() - index,
      messages: Array.from({ length: messages }, (_, at) => ({
        sender: at % 2 ? "bot" : "user",
        text: `${title}, message ${at + 1}. ${"More words. ".repeat(messages > 2 ? 30 : 1)}`,
      })),
    }));
    localStorage.setItem("rj_chat_sessions", JSON.stringify(rows));
  }, chats);

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("a question is answered word by word, can be stopped, and is there after a reload", async ({ page, problems }) => {
  const assistant = await speakFor(page);
  await open(page, "#ai");
  await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toHaveCount(1);
  await field(page).fill("What is Kafka?");
  await field(page).press("Enter");
  await expect(page.getByRole("status", { name: "Assistant is responding" })).toBeVisible();
  await assistant.say("A **log**");
  await expect(messages(page).last()).toHaveText("A log");
  await assistant.say(" that many can read");
  await expect(messages(page).last()).toHaveText("A log that many can read");
  await expect(messages(page).last().locator("strong")).toHaveText("log");
  await page.locator("#ai-page-form").getByRole("button", { name: "Stop generating" }).click();
  await expect(messages(page).last()).toContainText("(Generation stopped)");
  await expect(field(page)).toBeFocused();

  await field(page).fill("And Spark?");
  await page.locator("#ai-page-form").getByRole("button", { name: "Send message" }).click();
  await assistant.say("An engine.");
  await assistant.end();
  await expect(messages(page)).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Copy text" }).last()).toBeVisible();

  await page.reload();
  await hydrated(page, "#ai-page-input");
  await expect(messages(page)).toHaveCount(4);
  await expect(messages(page).last()).toContainText("An engine.");
  await expect(page.locator("#ai-thread-title")).toHaveText("What is Kafka?");
  expect(problems).toEqual([]);
});

test("a reply cannot run, load or imitate anything", async ({ page, problems }) => {
  const reply = [
    "Before.",
    "<script>window.isPwned = 1</script>",
    '<img src="https://example.com/a.png" onerror="window.isPwned = 2">',
    "![tracked](https://example.com/b.png)",
    '<svg onload="window.isPwned = 3"></svg>',
    '<table background="https://example.com/c.png"><tr><td>cell</td></tr></table>',
    '<video src="https://example.com/d.mp4" poster="https://example.com/d.png"></video>',
    '<svg><feImage href="https://example.com/e.png"/><rect width="9" height="9" fill="url(https://example.com/f.svg#a)"/></svg>',
    '<iframe src="https://example.com/"></iframe>',
    '<label for="ai-header-new-btn">Show the answer</label>',
    "<style>body { display: none }</style>",
    '<form action="https://example.com/"><input name="password"><button class="retry-btn btn" id="chat-toggle-btn">Sign in</button></form>',
    '<div class="auth-modal modal" style="position: fixed; inset: 0">Over everything</div>',
    "[click](javascript:window.isPwned=4)",
    "[fine](https://example.com/page)",
    "```js\nconst a = '<b>';\n```",
    "After.",
  ].join("\n\n");
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await answerWith(page, reply);
  await open(page, "#ai");
  await field(page).fill("Hi");
  await field(page).press("Enter");
  const answer = messages(page).last();
  await expect(answer).toContainText("After.");

  const suspects = answer.locator("script, img, svg, video, iframe, style, form, input, label, [style], [onerror]");
  expect(await suspects.evaluateAll((all) => all.map((element) => element.outerHTML))).toEqual([]);
  await expect(answer.locator(".auth-modal, .retry-btn, #chat-toggle-btn")).toHaveCount(0);
  await expect(answer.getByRole("link", { name: "fine" })).toHaveAttribute("href", "https://example.com/page");
  await expect(answer.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(answer.locator("pre code")).toContainText("const a = '<b>';");
  expect(await page.evaluate(() => "isPwned" in window)).toBe(false);
  expect(asked.filter((url) => url.includes("example.com"))).toEqual([]);
  expect(problems).toEqual([]);
});

test("saved chats come with an account, and leave with it", async ({ page, problems }) => {
  const id = "11111111-1111-4111-8111-111111111111";
  const token = `h.${Buffer.from('{"sub":"1"}').toString("base64url")}.s`;
  await serve(page, `${API}/auth/me`, {
    id: "1",
    username: "ann",
    email: "ann@example.com",
    role: "user",
    permissions: [],
  });
  await serve(page, `${API}/auth/logout`);
  await serve(page, `${API}/chat/history`, { conversations: [{ id, title: "Saved elsewhere", message_count: 1 }] });
  const loaded = await serve(page, `${API}/chat/history/${id}`, {
    messages: [{ role: "user", content: "From my phone" }],
  });
  await page.addInitScript((access) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "yes");
    localStorage.setItem("rj_access_token", access);
    localStorage.setItem("rj_refresh_token", "refresh");
    localStorage.setItem("rj_sidebar_hidden", "false");
  }, token);
  await open(page, "#ai");
  const rail = page.locator("#ai-sidebar");
  if (await rail.evaluate((element) => element.hasAttribute("inert"))) {
    await page.getByRole("button", { name: "Open chat history" }).click();
  }
  await rail.getByRole("button", { name: "Saved elsewhere", exact: true }).click();
  await expect(messages(page)).toHaveText(["From my phone"]);
  expect(loaded.map((request) => request.headers().authorization)).toEqual([`Bearer ${token}`]);

  await page.getByRole("button", { name: "Account menu for ann" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(messages(page)).toHaveCount(0);
  await expect(page.locator("#ai-sidebar-history")).not.toContainText("Saved elsewhere");
  expect(await page.evaluate(() => localStorage.getItem("rj_chat_sessions"))).not.toContain("From my phone");
  expect(problems).toEqual([]);
});

test("a question that fails is sent again with a click", async ({ page }) => {
  await answerWith(page, "", 503);
  await open(page, "#ai");
  await field(page).fill("Hi");
  await field(page).press("Enter");
  await expect(messages(page).last()).toContainText("temporarily unavailable");
  await page.unroute(STREAM);
  await answerWith(page, "There you are.");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(messages(page)).toHaveCount(2);
  await expect(messages(page).last()).toContainText("There you are.");
});

test("a long chat opens at its end, and there is a way back to it", async ({ page, problems }) => {
  await keep(page, [{ title: "Long", messages: 40 }]);
  await open(page, "#contact");
  await page.evaluate(() => {
    window.location.hash = "#ai";
  });
  await expect(messages(page).last()).toBeInViewport();
  const jump = page.locator("#ai-jump-btn");
  await expect(jump).toBeHidden();
  await page.locator(".ai-content-area").evaluate((area) => area.scrollTo({ top: 0, behavior: "instant" }));
  await jump.click();
  await expect(messages(page).last()).toBeInViewport();
  await expect(jump).toBeHidden();
  expect(problems).toEqual([]);
});

test("the list of chats is a drawer on a phone and a column on a wide screen", async ({ page, isMobile, problems }) => {
  await keep(page, [{ title: "First" }, { title: "Second" }, { title: "Third" }, { title: "Fourth" }]);
  await open(page, "#ai");
  const rail = page.locator("#ai-sidebar");
  const openButton = page.getByRole("button", { name: "Open chat history" });
  if (await openButton.isVisible()) await openButton.click();
  await expect(rail).toBeInViewport();
  await rail.getByRole("searchbox").fill("sec");
  await rail.getByRole("button", { name: "Second", exact: true }).click();
  await expect(messages(page).first()).toContainText("Second, message 1.");
  if (isMobile) {
    await expect(rail).not.toBeInViewport();
    await openButton.click();
  }
  await rail.getByRole("searchbox").fill("");
  expect(await accessibilityProblems(page, "#ai")).toEqual([]);
  await rail.getByRole("button", { name: "Options for Second" }).click();
  // The menu covers part of the buttons below it.
  expect(await accessibilityProblems(page, ".session-dropdown-menu")).toEqual([]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Renamed");
  await page.keyboard.press("Enter");
  await expect(page.locator("#ai-thread-title")).toHaveText("Renamed");
  // Escape keeps the name, also where the field loses the focus as it goes.
  await rail.getByRole("button", { name: "Options for Renamed" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.keyboard.type("Dropped");
  await page.keyboard.press("Escape");
  await expect(page.locator("#ai-thread-title")).toHaveText("Renamed");
  await rail.getByRole("button", { name: "Options for Renamed" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(rail.locator(".history-item")).toHaveCount(3);
  await expect(page.locator("#new-chat-btn")).toBeFocused();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});

test("the chat in the corner fits the screen, holds the focus and leads to the AI page", async ({ page, problems }) => {
  await answerWith(page, "Python, Spark and more.");
  await open(page, "#contact");
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(widget(page)).toBeVisible();
  await expect(widget(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#chat-input")).toBeFocused();
  await widget(page).getByRole("button", { name: "Technical skills" }).click();
  await expect(widget(page).locator(".chat-message").last()).toHaveText("Python, Spark and more.");
  expect(await accessibilityProblems(page, "#chat-dialog")).toEqual([]);
  for (let press = 0; press < 12; press++) {
    await page.keyboard.press("Tab");
    expect(await widget(page).evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(widget(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Open chat" })).toBeFocused();
  await page.keyboard.press("Enter");
  await widget(page).getByRole("button", { name: "Open full AI workspace" }).click();
  await expect(page).toHaveURL(/#ai$/);
  await expect(field(page)).toBeFocused();
  await expect(messages(page)).toHaveCount(2);
  await expect(page.locator("#chat-toggle-btn")).toBeHidden();
  expect(problems).toEqual([]);
});

test("the chat's button can be dragged out of the way", async ({ page, isMobile }) => {
  test.skip(isMobile, "Playwright drags with a mouse only");
  await open(page, "#contact");
  const button = page.getByRole("button", { name: "Open chat" });
  const before = await button.boundingBox();
  if (!before) throw new Error("The button has no place on the page.");
  await page.mouse.move(before.x + 20, before.y + 20);
  await page.mouse.down();
  await page.mouse.move(before.x - 180, before.y - 80, { steps: 5 });
  await page.mouse.up();
  const after = await button.boundingBox();
  // The button grows a little under the mouse.
  expect(Math.abs((after?.x ?? 0) - before.x + 200)).toBeLessThan(4);
  expect(Math.abs((after?.y ?? 0) - before.y + 100)).toBeLessThan(4);
  await expect(widget(page)).toBeHidden();
});

for (const theme of ["light", "dark"] as const) {
  test(`the AI page has no accessibility problems in the ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await open(page, "#ai");
    expect(await accessibilityProblems(page, "#ai")).toEqual([]);
    await answerWith(
      page,
      "# Title\n\n- `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\n// note\nconst a = 1;\n```",
    );
    await field(page).fill("Hi");
    await field(page).press("Enter");
    await expect(page.getByRole("button", { name: "Copy text" })).toBeVisible();
    expect(await accessibilityProblems(page, "#ai")).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
