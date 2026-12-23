import { afterEach, describe, expect, it, vi } from "vitest";
import {
  capConversations,
  type Conversation,
  groupByPeriod,
  lastUsed,
  mergeConversations,
  newConversation,
  parseConversations,
  snapshotOf,
  titleFrom,
} from "@/features/chat/conversation";
import { estimateTokens } from "@/features/chat/tokens";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const chat = (id: string, updatedAt = 1000, own: Partial<Conversation> = {}): Conversation => ({
  id,
  conversationId: `server-${id}`,
  title: id,
  messages: [{ text: "hello", sender: "user" }],
  updatedAt,
  ...own,
});
const stub = (id: string, updatedAt = 1000) => chat(id, updatedAt, { messages: [], remote: true });
const idsOf = (list: readonly Conversation[]) => list.map(({ id }) => id);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a chat", () => {
  it("has a key that the server accepts, also where the browser has no randomUUID", () => {
    expect(newConversation().conversationId).toMatch(UUID);
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(255) });
    expect(newConversation().conversationId).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });

  it("is named after its first question", () => {
    expect(titleFrom("What is Kafka?")).toBe("What is Kafka?");
    expect(titleFrom("What does Rajeev do as a Principal Data Engineer?")).toBe("What does Rajeev do as a Princ...");
  });

  it("was last used when it says, or when it began", () => {
    expect(lastUsed(chat("7", 9))).toBe(9);
    expect(lastUsed(chat("7", 0, { createdAt: 8 }))).toBe(8);
    expect(lastUsed(chat("7", 0))).toBe(7);
    expect(lastUsed(chat("remote-x", 0))).toBe(0);
  });
});

describe("what is stored", () => {
  it.each([null, "", "null", "5", '"text"', "{}", "[", '{"length": 2}'])("is no chat when it is %j", (stored) => {
    expect(parseConversations(stored)).toEqual([]);
  });

  it("is read chat by chat, without what is none", () => {
    const list = parseConversations(
      JSON.stringify([null, 5, "text", {}, chat("kept"), { id: "old", messages: [null, { sender: "bot" }] }]),
    );
    expect(list[0]).toEqual(chat("kept"));
    expect(list[1]).toEqual({
      id: "old",
      title: "New chat",
      messages: [],
      conversationId: expect.stringMatching(UUID),
    });
    expect(list).toHaveLength(2);
  });

  it.each([".", "..", "a/b", "", 5])("gets another key for the server when it is %j", (conversationId) => {
    const [read] = parseConversations(JSON.stringify([{ ...chat("kept"), conversationId }]));
    expect(read?.conversationId).toMatch(UUID);
  });
});

describe("two tabs", () => {
  const before = [chat("one"), chat("two")];
  const merge = (mine: Conversation[], theirs: Conversation[]) =>
    mergeConversations(mine, theirs, snapshotOf(before)).map(({ id, title }) => `${id}: ${title}`);

  it("each add a chat, and both stay", () => {
    expect(merge([...before, chat("mine", 5000)], [...before, chat("theirs", 4000)])).toEqual([
      "mine: mine",
      "theirs: theirs",
      "one: one",
      "two: two",
    ]);
  });

  it("each change another chat, and both changes stay", () => {
    expect(
      merge([chat("one", 1000, { title: "mine" }), chat("two")], [chat("one"), chat("two", 1000, { title: "theirs" })]),
    ).toEqual(["one: mine", "two: theirs"]);
  });

  it("change the same chat, and the later change stays", () => {
    const mine = [chat("one", 2000, { title: "mine" })];
    expect(merge(mine, [chat("one", 3000, { title: "theirs" })])).toEqual(["one: theirs"]);
    expect(merge(mine, [chat("one", 1500, { title: "theirs" })])).toEqual(["one: mine"]);
    expect(merge(mine, [chat("one", 2000, { title: "theirs" })])).toEqual(["one: mine"]);
  });

  it("have one with its messages and one by its title, and the messages stay", () => {
    const full = { ...chat("one", 2000), conversationId: "server-one" };
    const listed = { ...stub("one", 9000), conversationId: "server-one" };
    const seen = snapshotOf([full]);
    expect(mergeConversations([full], [listed], seen)).toEqual([full]);
    expect(mergeConversations([listed], [full], seen)).toEqual([full]);
  });

  it("delete a chat, and it is gone unless the other has gone on with it", () => {
    expect(merge(before, [chat("two")])).toEqual(["two: two"]);
    expect(merge([chat("two")], before)).toEqual(["two: two"]);
    expect(merge([chat("one", 2000, { title: "mine" }), chat("two")], [chat("two")])).toEqual([
      "one: mine",
      "two: two",
    ]);
  });

  it("have a chat once that the server lists and one of them holds in full", () => {
    const listed = { ...stub("remote-three", 9000), conversationId: "server-three" };
    expect(merge([listed, ...before], [...before, chat("three", 2000)])).toEqual([
      "three: three",
      "one: one",
      "two: two",
    ]);
  });
});

describe("a long list", () => {
  it("loses what the server can list again first, the oldest before the others", () => {
    const own = Array.from({ length: 49 }, (_, index) => chat(`own-${index}`, 10));
    const list = [stub("s1", 300), stub("s2", 100), stub("s3", 200), ...own];
    expect(idsOf(capConversations(list, "s2")).slice(0, 2)).toEqual(["s2", "own-0"]);
    expect(capConversations(list, "s2")).toHaveLength(50);
    expect(idsOf(capConversations([...own, chat("more"), chat("last")], "own-0")).at(-1)).toBe("more");
  });

  it("is grouped by the visitor's own days", () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 15, 9, 30) });
    const at = (day: number, hour = 12, month = 5) => new Date(2026, month, day, hour).getTime();
    const list = [
      chat("old", at(1, 12, 1)),
      chat("late yesterday", at(14, 23)),
      chat("this morning", at(15, 0)),
      chat("last week", at(8, 0)),
      chat("now", at(15, 9)),
      chat("last month", at(1, 12, 5)),
    ];
    expect(groupByPeriod(list).map(([period, chats]) => [period, ...idsOf(chats)])).toEqual([
      ["Today", "now", "this morning"],
      ["Yesterday", "late yesterday"],
      ["Previous 7 days", "last week"],
      ["Previous 30 days", "last month"],
      ["Older", "old"],
    ]);
  });
});

it("a text's cost is estimated as on the live page", () => {
  expect(estimateTokens("")).toBe(0);
  expect(estimateTokens("hello world")).toBe(4);
  expect(estimateTokens("See https://rjasti.com/ now!")).toBe(7 + 1 + 3 + 10);
  expect(estimateTokens("```js\nx\n```")).toBe(3 + 1 + 3 + 50);
});
