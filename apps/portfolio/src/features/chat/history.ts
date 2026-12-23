/** The visitor's chats, and the one on show. localStorage keeps them, and another tab may write there too. */
import { readStorage, writeStorage } from "@/lib/storage";
import { createStore } from "@/lib/store";
import {
  capConversations,
  type Conversation,
  isStub,
  mergeConversations,
  newConversation,
  parseConversations,
  type Snapshot,
  snapshotOf,
} from "./conversation";

export const LIST_KEY = "rj_chat_sessions";
const ACTIVE_KEY = "rj_chat_active_session";

/** Something said in the transcript that is no part of the chat, so it is not stored. */
export interface Note {
  kind: "answer" | "notice" | "failure";
  text: string;
  /** It stands behind this many messages. */
  after: number;
  /** What a failure can send again. */
  question?: string;
}

/** One showing of a chat. Opening it again is another one, which starts without notes. */
export interface ChatView {
  key: number;
  /** The chat's id. */
  id: string;
  /** It was empty when it was opened, so the widget greets above whatever follows. */
  wasEmpty: boolean;
  notes: readonly Note[];
  /** Why the chat's messages could not be fetched. */
  loadError?: string;
}

interface History {
  /** Never empty. */
  conversations: readonly Conversation[];
  view: ChatView;
}

/** Null until it is read, as in the prerendered page. */
const history = createStore<History | null>(null);
export const useHistory = history.useValue;

let snapshot: Snapshot = new Map();
let lastStored: string | null = null;
let views = 0;

export function currentHistory(): History {
  return history.get() ?? load();
}

function viewOf(chat: Conversation): ChatView {
  writeStorage(ACTIVE_KEY, chat.id);
  return { key: ++views, id: chat.id, wasEmpty: chat.messages.length === 0 && !isStub(chat), notes: [] };
}

function load(): History {
  lastStored = readStorage(LIST_KEY);
  const stored = parseConversations(lastStored);
  snapshot = snapshotOf(stored);
  const first = stored[0] ?? newConversation();
  const active = stored.find(({ id }) => id === readStorage(ACTIVE_KEY)) ?? first;
  history.set({ conversations: stored.length ? stored : [first], view: viewOf(active) });
  // A new chat, or one that was stored without the server's key, has to be written.
  const now = currentHistory();
  if (JSON.stringify(now.conversations) !== lastStored) save(now.conversations);
  return currentHistory();
}

/** Takes in what another tab has written since this one last read or wrote the list. */
function foldIn(list: readonly Conversation[]): readonly Conversation[] {
  const stored = readStorage(LIST_KEY);
  if (stored === null || stored === lastStored) return list;
  const theirs = parseConversations(stored);
  const merged = mergeConversations(list, theirs, snapshot);
  lastStored = stored;
  snapshot = snapshotOf(theirs);
  return merged;
}

function write(list: readonly Conversation[]): void {
  const serialised = JSON.stringify(list);
  // Where it cannot be stored the chat still works until the page is closed.
  if (!writeStorage(LIST_KEY, serialised)) return;
  lastStored = serialised;
  snapshot = snapshotOf(list);
}

/** Shows a list. The chat on show stays unless it is gone from there. */
function show(list: readonly Conversation[]): void {
  const { view } = currentHistory();
  const active = list.find(({ id }) => id === view.id);
  history.set({ conversations: list, view: active ? view : viewOf(list[0] as Conversation) });
}

/** Stores a list and shows it. */
export function save(list: readonly Conversation[]): void {
  let next = capConversations(foldIn(list), currentHistory().view.id);
  if (!next.length) next = [newConversation()];
  write(next);
  show(next);
}

/** For when another tab has saved. Nothing is written back, or two tabs would echo each other. */
export function readAgain(): void {
  const { conversations } = currentHistory();
  const next = foldIn(conversations);
  if (next === conversations) return;
  if (next.length) show(next);
  else save(next);
}

export function openChat(id: string): void {
  const now = currentHistory();
  const chat = now.conversations.find((row) => row.id === id);
  if (chat) history.set({ ...now, view: viewOf(chat) });
}

export function startNewChat(): void {
  const chat = newConversation();
  save([chat, ...currentHistory().conversations]);
  openChat(chat.id);
}

/** Changes one chat. Nothing happens when it is gone: another tab can delete it at any time. */
export function changeChat(id: string, change: (chat: Conversation) => Partial<Conversation>): void {
  const { conversations } = currentHistory();
  if (!conversations.some((row) => row.id === id)) return;
  save(conversations.map((row) => (row.id === id ? { ...row, ...change(row) } : row)));
}

export const removeChat = (id: string): void => save(currentHistory().conversations.filter((row) => row.id !== id));

export function activeChat({ conversations, view } = currentHistory()): Conversation {
  return conversations.find(({ id }) => id === view.id) ?? (conversations[0] as Conversation);
}

/** Nothing has been said in it. */
export const isBlank = (now = currentHistory()): boolean => {
  const chat = activeChat(now);
  return !chat.messages.length && !now.view.notes.length && !isStub(chat);
};

function changeView(change: Partial<ChatView>): void {
  const now = currentHistory();
  history.set({ ...now, view: { ...now.view, ...change } });
}

export function addNote(note: Omit<Note, "after">): void {
  changeView({ notes: [...currentHistory().view.notes, { ...note, after: activeChat().messages.length }] });
}

/** Another try is about to take the place of what failed. */
export const dropFailures = (): void =>
  changeView({ notes: currentHistory().view.notes.filter(({ kind }) => kind !== "failure") });

/** Says why the messages could not be fetched, unless another chat is on show by now. */
export function failToLoad(id: string, loadError: string): void {
  if (currentHistory().view.id === id) changeView({ loadError });
}
