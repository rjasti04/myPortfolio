import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* A saved chat is listed by its title, and its messages are fetched when it is
   opened. The server stores the transcript it is sent in place of the one it
   has, so a question sent before they arrived - or after loading failed - went
   out alone and wiped the whole saved chat. */

const HTML = `<!DOCTYPE html><html><body>
  <p id="route-announcer" role="status" aria-live="polite"></p>
  <div id="chat-widget">
    <div id="chat-messages"></div>
    <form id="chat-form"><input id="chat-input" /></form>
  </div>
  <div id="ai-sidebar-history"></div>
  <button class="ai-suggestion-card" data-prompt="Suggested?"></button>
  <div id="ai-page-container">
    <div id="ai-page-messages"></div>
    <form id="ai-page-form"><textarea id="ai-page-input"></textarea></form>
  </div>
</body></html>`;

const STORAGE_KEY = "rj_chat_sessions";
const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const listed = {
  id: `remote-${KEY}`,
  conversationId: KEY,
  title: "Kafka",
  messages: [],
  createdAt: 1000,
  updatedAt: 3000,
  remote: true,
};
const local = {
  id: "2000",
  conversationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  title: "Local",
  messages: [
    { text: "Local?", sender: "user" },
    { text: "Local!", sender: "bot" },
  ],
  createdAt: 1000,
  updatedAt: 2000,
};
const loaded = {
  messages: [
    { role: "user", content: "Kafka?" },
    { role: "assistant", content: "Kafka!" },
  ],
};
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe("A saved chat whose messages are not here", () => {
  let initChat;
  let sent;
  let answerDetail;

  function mount() {
    const dom = new JSDOM(HTML, { url: "http://localhost:8080/" });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.HTMLElement = dom.window.HTMLElement;
    dom.window.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    dom.window.Element.prototype.scrollTo = function () {};
    dom.window.Element.prototype.scrollIntoView = function () {};
  }

  before(async () => {
    mount();
    global.requestAnimationFrame = (cb) => setTimeout(() => cb(0), 0);
    global.fetch = async (url, options = {}) => {
      const path = String(url);
      if (path.includes("/chat/stream")) {
        sent.push(JSON.parse(options.body));
        return json({}, 503);
      }
      if (path.includes(`/chat/history/${KEY}`)) return answerDetail();
      if (path.endsWith("/chat/history")) return json({ conversations: [] });
      return json({}, 404);
    };
    ({ initChat } = await import("../js/chat.js"));
  });

  beforeEach(() => {
    mount();
    sent = [];
    localStorage.setItem("rj_access_token", "token");
    localStorage.setItem(STORAGE_KEY, JSON.stringify([listed, local]));
  });

  after(() => {
    for (const name of ["window", "document", "localStorage", "HTMLElement", "fetch"]) delete global[name];
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const byId = (id) => document.getElementById(id);
  const transcript = () => byId("ai-page-messages").textContent;
  const announced = () => byId("route-announcer").textContent;
  const openRow = (title) =>
    [...document.querySelectorAll(".history-item-open")].find((row) => row.textContent === title).click();
  const contents = ({ messages }) => messages.map(({ content }) => content);

  function submit(place, text) {
    byId(`${place}-input`).value = text;
    byId(`${place}-form`).dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  }

  it("takes no question while they load, and then sends it with them", async () => {
    let answer;
    answerDetail = () => new Promise((resolve) => (answer = resolve));
    initChat();
    await settle();
    assert.match(transcript(), /Loading this chat/);

    submit("ai-page", "And Flink?");
    submit("chat", "Hello?");
    document.querySelector(".ai-suggestion-card").click();
    // Retry goes past the composers. No card is left in such a chat, so this one is made up.
    byId("ai-page-messages").insertAdjacentHTML("beforeend", '<button class="retry-btn" data-retry-text="Again?">');
    document.querySelector(".retry-btn").click();
    await settle();
    assert.deepEqual(sent, []);
    assert.equal(byId("ai-page-input").value, "And Flink?", "what was typed stays");
    assert.equal(byId("chat-input").value, "Hello?", "what was typed stays");
    assert.equal(announced(), "This chat is still loading.");

    answer(json(loaded));
    await settle();
    submit("ai-page", byId("ai-page-input").value);
    await settle();
    assert.deepEqual(sent.map(contents), [["Kafka?", "Kafka!", "And Flink?"]]);
    assert.equal(sent[0].conversation_id, KEY);
    assert.equal(byId("ai-page-input").value, "");
  });

  for (const [label, answer] of [
    ["was refused", json({}, 500)],
    ["came without them", json({})],
  ]) {
    it(`takes none when the answer ${label}, and other chats still do`, async () => {
      answerDetail = async () => answer;
      initChat();
      await settle();
      assert.match(transcript(), /couldn't be loaded/);

      submit("ai-page", "And Flink?");
      await settle();
      assert.deepEqual(sent, []);
      assert.equal(byId("ai-page-input").value, "And Flink?");
      assert.equal(announced(), "This chat couldn't be loaded. Try again.");

      openRow("Local");
      submit("ai-page", "And Flink?");
      await settle();
      assert.deepEqual(sent.map(contents), [["Local?", "Local!", "And Flink?"]]);
    });
  }

  /* A chat that comes up by itself was painted as loading with no request behind
     it, and would now refuse every question until the page was reloaded. */
  const jwt = (sub) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
  for (const [label, first, bringUp] of [
    [
      "the open one was deleted",
      local,
      async () => {
        const row = [...document.querySelectorAll(".history-item")].find((item) => item.textContent.includes("Local"));
        row.querySelector(".dropdown-item.danger").click();
        await settle();
        document.querySelector(".confirm-modal-confirm").click();
      },
    ],
    [
      "the one opened is gone from the server",
      { ...listed, id: "remote-gone", conversationId: "gone" },
      async () => {},
    ],
    [
      "the open one belongs to another account",
      { ...local, ownerId: "ann" },
      async () => {
        localStorage.setItem("rj_access_token", jwt("bob"));
        window.dispatchEvent(new window.Event("auth-changed"));
      },
    ],
  ]) {
    it(`loads by itself when ${label}`, async () => {
      localStorage.setItem("rj_access_token", jwt("ann"));
      localStorage.setItem(STORAGE_KEY, JSON.stringify([first, listed]));
      localStorage.setItem("rj_chat_active_session", first.id);
      answerDetail = async () => json(loaded);
      initChat();
      await settle();
      await bringUp();
      await settle();
      assert.match(transcript(), /Kafka!/);
      submit("ai-page", "And Flink?");
      await settle();
      assert.deepEqual(sent.map(contents), [["Kafka?", "Kafka!", "And Flink?"]]);
    });
  }

  it("does not come back because another tab has only the title", async () => {
    answerDetail = async () => json(loaded);
    initChat();
    await settle();
    const newValue = JSON.stringify([{ ...listed, updatedAt: 9000 }, local]);
    localStorage.setItem(STORAGE_KEY, newValue);
    window.dispatchEvent(new window.StorageEvent("storage", { key: STORAGE_KEY, newValue }));
    await settle();
    assert.match(transcript(), /Kafka!/);
    submit("ai-page", "And Flink?");
    await settle();
    assert.deepEqual(sent.map(contents), [["Kafka?", "Kafka!", "And Flink?"]]);
  });
});
