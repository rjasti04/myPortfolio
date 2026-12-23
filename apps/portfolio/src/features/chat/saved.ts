/** The chats a signed-in visitor has on the server, and what becomes of the ones here when an account comes or goes. */
import { apiReady } from "@shared/api-client/base.ts";
import { AUTH_CHANGED } from "@shared/auth/tokens.ts";
import { confirmAction } from "@/app/confirm";
import { type Conversation, isStub, type Message, newestFirst } from "./conversation";
import {
  activeChat,
  addNote,
  changeChat,
  currentHistory,
  failToLoad,
  LIST_KEY,
  readAgain,
  removeChat,
  save,
} from "./history";
import { accountId, ask, isSignedIn } from "./session";
import { isBusy, stop } from "./turn";

interface SavedChat {
  id: string;
  title?: string | null;
  created_at?: string;
  updated_at?: string;
  message_count?: number;
}

interface SavedMessage {
  role: string;
  content: unknown;
}

const timeOf = (stamp?: string): number => Date.parse(stamp ?? "") || Date.now();

/** Adds the titles of the account's chats. Their messages come when one is opened. */
async function listSaved(): Promise<void> {
  if (!isSignedIn()) return;
  const owner = accountId();
  try {
    await apiReady();
    const response = await ask("/chat/history");
    if (!response.ok) return;
    const body = (await response.json()) as { conversations?: SavedChat[] } | null;
    // Somebody else may have signed in by now, and these are not theirs.
    if (accountId() !== owner) return;
    const saved = Array.isArray(body?.conversations) ? body.conversations : [];
    if (!saved.length) return;

    const byKey = new Map(saved.map((row) => [row.id, row]));
    const here = currentHistory().conversations.map((chat) => {
      const row = byKey.get(chat.conversationId);
      if (!row) return chat;
      byKey.delete(chat.conversationId);
      // This copy is the fuller one, and may have a title of the visitor's own.
      return {
        ...chat,
        updatedAt: Math.max(chat.updatedAt ?? 0, timeOf(row.updated_at)),
        ownerId: owner ?? chat.ownerId,
      };
    });
    const stubs = [...byKey.values()].map(
      (row): Conversation => ({
        id: `remote-${row.id}`,
        conversationId: row.id,
        title: row.title || "Conversation",
        messages: [],
        createdAt: timeOf(row.created_at),
        updatedAt: timeOf(row.updated_at),
        remote: true,
        ownerId: owner,
        messageCount: row.message_count ?? 0,
      }),
    );
    save([...here, ...stubs].sort(newestFirst));
  } catch (error) {
    // The chats of this browser are on show already. This only adds to them.
    console.warn("Could not load saved conversations:", error);
  }
}

const loading = new Set<string>();

/** Fetches the messages of the chat on show, if only its title is here. */
export async function loadMessages(): Promise<void> {
  const chat = activeChat();
  const { id, conversationId } = chat;
  if (!isStub(chat) || loading.has(id)) return;
  if (!isSignedIn()) return failToLoad(id, "Sign in to load this chat.");
  loading.add(id);
  const owner = accountId();
  try {
    await apiReady();
    const response = await ask(`/chat/history/${encodeURIComponent(conversationId)}`);
    // Deleted on another device.
    if (response.status === 404) return removeChat(id);
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const { messages } = (await response.json()) as { messages?: SavedMessage[] };
    if (!Array.isArray(messages)) throw new Error("No messages in the answer");
    if (accountId() !== owner) {
      // These are not for the account that is signed in by now, so it asks for itself.
      loading.delete(id);
      return await loadMessages();
    }
    changeChat(id, ({ ownerId }) => ({
      ownerId: owner ?? ownerId,
      messages: messages.map(
        ({ role, content }): Message => ({
          text: String(content ?? ""),
          sender: role === "assistant" ? "bot" : "user",
        }),
      ),
      hydrated: true,
      remote: false,
    }));
  } catch (error) {
    console.warn("Could not load a saved conversation:", error);
    failToLoad(id, "This chat couldn't be loaded. Try again.");
  } finally {
    loading.delete(id);
  }
}

/** True once the server no longer has what the path names. */
async function deleteSaved(path: string): Promise<boolean> {
  try {
    await apiReady();
    const { ok, status } = await ask(path, { method: "DELETE" });
    // One that was never saved is as gone as one that was deleted.
    return ok || status === 404;
  } catch (error) {
    console.warn("Could not delete the server copy:", error);
    return false;
  }
}

/**
 * Here first, because that is what the visitor asked for and it cannot fail. The
 * server's copy goes too, or the next listing would bring the chat back.
 */
export async function deleteChat(
  { id, conversationId, title }: Conversation,
  /** The row with the focus has gone from the page. */
  onRemoved: () => void,
): Promise<void> {
  if (isBusy()) return;
  const agreed = await confirmAction({
    title: "Delete this chat?",
    body: `"${title}" and its messages will be removed from this browser. This cannot be undone.`,
    confirmLabel: "Delete",
  });
  if (!agreed) return;
  removeChat(id);
  onRemoved();
  if (!isSignedIn() || (await deleteSaved(`/chat/history/${encodeURIComponent(conversationId)}`))) return;
  addNote({
    kind: "notice",
    text: "Deleted on this device. The saved copy couldn't be removed from your account and may reappear. Try again in a moment.",
  });
}

export async function deleteAllChats(): Promise<void> {
  if (isBusy()) return;
  const wasSignedIn = isSignedIn();
  const count = currentHistory().conversations.length;
  const where = wasSignedIn ? "this browser and from your account on every device" : "this browser";
  const agreed = await confirmAction({
    title: "Delete all chats?",
    body: `All ${count} chat${count === 1 ? "" : "s"} will be removed from ${where}. This cannot be undone.`,
    confirmLabel: "Delete all chats",
  });
  if (!agreed) return;
  save([]);
  // One request for all of them: the server can have more than are listed here.
  if (!wasSignedIn || (await deleteSaved("/chat/history"))) return;
  addNote({
    kind: "notice",
    text: "Cleared on this device. Your saved chats couldn't be deleted from the server and may reappear. Try again in a moment.",
  });
}

/**
 * Takes away the chats of any account but the one signed in, so that the next
 * person at this browser does not find them. Chats begun without signing in stay.
 */
function dropForeign(): void {
  const owner = accountId();
  // An account that cannot be read says nothing about whose these are.
  if (isSignedIn() && !owner) return;
  const isForeign = (chat: Conversation) =>
    // A stub without an owner was listed before owners were stored. Only an account has those.
    owner ? Boolean(chat.ownerId) && chat.ownerId !== owner : Boolean(chat.ownerId || chat.remote);
  const { conversations } = currentHistory();
  if (!conversations.some(isForeign)) return;
  if (isForeign(activeChat())) stop();
  save(
    currentHistory()
      .conversations.filter((chat) => !isForeign(chat))
      .sort(newestFirst),
  );
}

export function startHistory(): () => void {
  const onAuthChange = () => {
    dropForeign();
    void listSaved();
  };
  const onStorage = ({ key }: StorageEvent) => {
    if (key !== LIST_KEY) return;
    const { view } = currentHistory();
    readAgain();
    // That tab may not know yet that somebody signed out here.
    dropForeign();
    if (currentHistory().view.id !== view.id) stop();
  };
  onAuthChange();
  window.addEventListener(AUTH_CHANGED, onAuthChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AUTH_CHANGED, onAuthChange);
    window.removeEventListener("storage", onStorage);
  };
}
