/** A chat as this browser stores it. The live page uses the same key and shape. */

export interface Message {
  text: string;
  sender: "user" | "bot";
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  latencyMsTotal: number;
  /** A reply that was stopped reports no time, so the average is over these. */
  timedTurns: number;
}

export interface Conversation {
  /** This browser's key. It is when the chat began, or "remote-" and the server's key. */
  id: string;
  /** The server's key, a UUID. One chat is one row there, however many turns it has. */
  conversationId: string;
  title: string;
  messages: readonly Message[];
  createdAt?: number;
  updatedAt?: number;
  usage?: Usage;
  /** The account it belongs to. A chat begun without signing in has none. */
  ownerId?: string | null;
  /** Listed by the server. Its messages are fetched when it is opened. */
  remote?: boolean;
  hydrated?: boolean;
  messageCount?: number;
}

const MAX_CONVERSATIONS = 50;

function newConversationId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Safari before 15.4, and a page that is not served over HTTPS. Math.random() is not
  // an option: the same id twice would merge two people's chats on the server.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export function newConversation(): Conversation {
  const now = Date.now();
  return {
    id: String(now),
    conversationId: newConversationId(),
    title: "New chat",
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export const titleFrom = (question: string): string => question.slice(0, 30) + (question.length > 30 ? "..." : "");

/** A chat from before the two times were stored still has the one in its id. */
export function lastUsed({ updatedAt, createdAt, id }: Conversation): number {
  const time = updatedAt || createdAt || Number(id);
  return Number.isFinite(time) ? time : 0;
}

export const newestFirst = (a: Conversation, b: Conversation): number => lastUsed(b) - lastUsed(a);

/** True for a chat of which only the title is here. */
export const isStub = ({ remote, hydrated }: Conversation): boolean => Boolean(remote && !hydrated);

/** It becomes part of an address, where "." and ".." would name another one. */
const isKey = (value: unknown): value is string => typeof value === "string" && /^[\w-]+$/.test(value);

const isMessage = (value: unknown): value is Message => typeof (value as Message | null)?.text === "string";

/** Anything may be in storage. What is not a chat is left out, and a chat gets what it lacks. */
export function parseConversations(stored: string | null): Conversation[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stored ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return (rows as (Partial<Conversation> | null)[])
    .filter((row) => Boolean(row && typeof row === "object" && row.id))
    .map((row) => ({
      ...row,
      id: String(row?.id),
      conversationId: isKey(row?.conversationId) ? row.conversationId : newConversationId(),
      title: String(row?.title || "New chat"),
      messages: Array.isArray(row?.messages) ? row.messages.filter(isMessage) : [],
    }));
}

/** What the list was when this tab last read or wrote it: each chat's JSON, by id. */
export type Snapshot = ReadonlyMap<string, string>;

export const snapshotOf = (list: readonly Conversation[]): Snapshot =>
  new Map(list.map((row) => [row.id, JSON.stringify(row)]));

/**
 * Two tabs hold the same list, and each writes all of it. A chat that only one of
 * them changed is taken from there. Of one that both changed, the later stays. One
 * that a tab deleted goes, unless this tab has changed it since.
 */
export function mergeConversations(
  mine: readonly Conversation[],
  theirs: readonly Conversation[],
  before: Snapshot,
): Conversation[] {
  const stored = new Map(theirs.map((row) => [row.id, row]));
  const merged = mine.flatMap((row) => {
    const was = before.get(row.id);
    const isChangedHere = JSON.stringify(row) !== was;
    const other = stored.get(row.id);
    if (!other) return isChangedHere ? [row] : [];
    // A title alone never takes the place of the messages.
    if (isStub(row) !== isStub(other)) return [isStub(row) ? other : row];
    const isChangedThere = JSON.stringify(other) !== was;
    return isChangedThere && (!isChangedHere || lastUsed(other) > lastUsed(row)) ? [other] : [row];
  });
  const here = new Set(mine.map(({ id }) => id));
  // What this tab had, and has no longer, was deleted here.
  merged.push(...theirs.filter(({ id }) => !here.has(id) && !before.has(id)));

  // A chat the server lists, and another tab has in full, is there twice.
  const complete = new Set(merged.filter((row) => !isStub(row)).map(({ conversationId }) => conversationId));
  return merged.filter((row) => !(isStub(row) && complete.has(row.conversationId))).sort(newestFirst);
}

/**
 * Storage has a limit, so the list has one too. Chats that the server can list
 * again go first: any other may be nowhere else.
 */
export function capConversations(list: readonly Conversation[], activeId: string): readonly Conversation[] {
  const overflow = list.length - MAX_CONVERSATIONS;
  if (overflow <= 0) return list;
  const evicted = new Set(
    list
      .filter((row) => isStub(row) && row.id !== activeId)
      .sort((a, b) => lastUsed(a) - lastUsed(b))
      .slice(0, overflow),
  );
  return list.filter((row) => !evicted.has(row)).slice(0, MAX_CONVERSATIONS);
}

const DAY_MS = 86_400_000;

/** Days begin at local midnight: "Yesterday" is the day the visitor remembers, not 24 hours ago. */
function periodOf(time: number, today: number): string {
  if (time >= today) return "Today";
  if (time >= today - DAY_MS) return "Yesterday";
  if (time >= today - 7 * DAY_MS) return "Previous 7 days";
  if (time >= today - 30 * DAY_MS) return "Previous 30 days";
  return "Older";
}

/** Newest first, and only the periods that have any. */
export function groupByPeriod(list: readonly Conversation[]): [period: string, chats: Conversation[]][] {
  const today = new Date().setHours(0, 0, 0, 0);
  const groups = new Map<string, Conversation[]>();
  for (const row of [...list].sort(newestFirst)) {
    const period = periodOf(lastUsed(row), today);
    groups.set(period, [...(groups.get(period) ?? []), row]);
  }
  return [...groups];
}
