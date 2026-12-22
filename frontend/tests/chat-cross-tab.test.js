import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* Two tabs, one history (20261001-C1). Every tab held the whole list in
   memory and wrote it whole, so the last tab to save won: a conversation
   started in one tab vanished the next time an older tab saved a turn.

   "The other tab" here is what a browser shows one tab of another: a write
   straight to localStorage, and optionally the `storage` event it raises. A
   fresh document per test keeps each initChat()'s listeners to its own test. */

const HTML = `<!DOCTYPE html><html><body>
  <div id="chat-widget"><div id="chat-messages"></div></div>
  <div id="ai-sidebar-history"></div>
  <div id="ai-page-container"><div id="ai-page-messages"></div></div>
</body></html>`;

const STORAGE_KEY = "rj_chat_sessions";

function conversation(id, title, updatedAt) {
  return {
    id,
    conversationId: `00000000-0000-4000-8000-${id.padStart(12, "0")}`,
    title,
    messages: [],
    createdAt: updatedAt,
    updatedAt,
  };
}

describe("Chat history across tabs", () => {
  let dom;
  let initChat;

  function mount() {
    dom = new JSDOM(HTML, { url: "http://localhost:8080/" });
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
    // Signed out throughout: nothing here should reach the API.
    global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    ({ initChat } = await import("../js/chat.js"));
  });

  beforeEach(() => {
    mount();
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.HTMLElement;
    delete global.fetch;
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  const storedTitles = () =>
    stored()
      .map((session) => session.title)
      .sort();
  const railTitles = () =>
    [...document.querySelectorAll(".history-item-open")].map((button) => button.textContent).sort();

  async function start(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    initChat();
    await settle();
  }

  // The other tab writes the list it holds, whole - and the browser tells
  // this tab only when `announce` is set, so a save can be caught before the
  // event arrives.
  function otherTabSaves(list, { announce = false } = {}) {
    const oldValue = localStorage.getItem(STORAGE_KEY);
    const newValue = JSON.stringify(list);
    localStorage.setItem(STORAGE_KEY, newValue);
    if (announce) {
      window.dispatchEvent(new window.StorageEvent("storage", { key: STORAGE_KEY, oldValue, newValue }));
    }
    return newValue;
  }

  function rowFor(title) {
    return [...document.querySelectorAll(".history-item")].find(
      (item) => item.querySelector(".history-item-open")?.textContent === title,
    );
  }

  // A rename is this tab's simplest save: one field, one saveSessions().
  async function renameInRail(from, to) {
    rowFor(from).querySelector(".dropdown-item").click();
    const input = rowFor(from)?.querySelector("input") ?? document.querySelector(".history-item input");
    input.value = to;
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    await settle();
  }

  it("keeps a conversation another tab started when this tab saves", async () => {
    await start([conversation("1", "Mine", 1000)]);
    otherTabSaves([conversation("2", "Started in the other tab", 5000), ...stored()]);

    await renameInRail("Mine", "Mine, renamed");

    assert.deepEqual(storedTitles(), ["Mine, renamed", "Started in the other tab"]);
  });

  it("keeps an edit the other tab made to a conversation this tab did not touch", async () => {
    await start([conversation("1", "Alpha", 2000), conversation("2", "Beta", 1000)]);
    // A rename moves no clock, so this is only visible against what this
    // tab last read - not as a newer updatedAt.
    otherTabSaves(stored().map((s) => (s.id === "2" ? { ...s, title: "Beta, renamed over there" } : s)));

    await renameInRail("Alpha", "Alpha, renamed here");

    assert.deepEqual(storedTitles(), ["Alpha, renamed here", "Beta, renamed over there"]);
  });

  it("does not bring back a conversation the other tab deleted", async () => {
    await start([conversation("1", "Keep", 2000), conversation("2", "Deleted over there", 1000)]);
    otherTabSaves(stored().filter((s) => s.id !== "2"));

    await renameInRail("Keep", "Kept");

    assert.deepEqual(storedTitles(), ["Kept"]);
  });

  it("does not let the other tab bring back a conversation deleted here", async () => {
    await start([conversation("1", "Keep", 2000), conversation("2", "Delete me", 1000)]);
    // The other tab saves something unrelated, still holding the old list.
    otherTabSaves(stored().map((s) => (s.id === "1" ? { ...s, title: "Keep, renamed over there" } : s)));

    rowFor("Delete me").querySelectorAll(".dropdown-item")[1].click();
    await settle();
    document.querySelector(".confirm-modal-confirm").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await settle();

    assert.deepEqual(storedTitles(), ["Keep, renamed over there"]);
  });

  it("shows the other tab's save in this rail without a reload, and writes nothing back", async () => {
    await start([conversation("1", "Here", 1000)]);

    const written = otherTabSaves([conversation("2", "Over there", 5000), ...stored()], { announce: true });
    await settle();

    assert.deepEqual(railTitles(), ["Here", "Over there"]);
    assert.equal(localStorage.getItem(STORAGE_KEY), written, "listening must not echo a save back");
  });

  it("does not undo a save this tab made after the other tab's write", async () => {
    // A storage event can arrive after this tab has written something newer:
    // merging the event's older value reverted this tab's rename.
    await start([conversation("1", "Keep", 2000), conversation("2", "Delete me", 1000)]);
    const stale = otherTabSaves(stored().filter((s) => s.id !== "2"));
    await renameInRail("Keep", "Keep, renamed");

    window.dispatchEvent(new window.StorageEvent("storage", { key: STORAGE_KEY, newValue: stale }));
    await settle();

    assert.deepEqual(railTitles(), ["Keep, renamed"]);
    assert.deepEqual(storedTitles(), ["Keep, renamed"]);
  });

  it("does not take in an account's rows while this browser is signed out", async () => {
    // A tab that has not seen a sign-out yet still holds the account's
    // conversations and can write them back; the merge must not let them
    // settle here, which is what dropForeignSessions() exists to prevent.
    await start([conversation("1", "Anonymous chat", 1000)]);

    otherTabSaves([{ ...conversation("2", "Account chat", 5000), ownerId: "user-x" }, ...stored()], { announce: true });
    await settle();

    assert.deepEqual(railTitles(), ["Anonymous chat"]);
    assert.deepEqual(storedTitles(), ["Anonymous chat"], "and it is cleaned out of storage");
  });

  it("moves off a conversation the other tab deleted while it was open here", async () => {
    await start([conversation("1", "Open here", 2000), conversation("2", "Still here", 1000)]);
    assert.equal(document.querySelector(".history-item.active .history-item-open")?.textContent, "Open here");

    otherTabSaves(
      stored().filter((s) => s.id !== "1"),
      { announce: true },
    );
    await settle();

    assert.deepEqual(railTitles(), ["Still here"]);
    assert.equal(document.querySelector(".history-item.active .history-item-open")?.textContent, "Still here");
  });
});
