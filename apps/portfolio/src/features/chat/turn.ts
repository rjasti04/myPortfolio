/** One question and its reply. */
import { apiReady } from "@shared/api-client/base.ts";
import { announce } from "@/app/announcer";
import { currentSection } from "@/app/route";
import { accountView, showPanel } from "@/features/account/view";
import { ensureVisit } from "@/features/analytics/tracker";
import { visitHeaders } from "@/features/analytics/visit";
import { hasOpenLayer } from "@/lib/layers";
import { createStore } from "@/lib/store";
import { type Conversation, isStub, type Message, titleFrom, type Usage } from "./conversation";
import { activeChat, addNote, changeChat, dropFailures, openChat } from "./history";
import { accountId, ask as askApi, isSignedIn } from "./session";
import { setModel, setReachable } from "./status";
import { type Metrics, readFrames } from "./stream";
import { estimateTokens } from "./tokens";
import { openWidget } from "./widget";

export const FREE_MESSAGES = 6;
/** A longer chat is summed up before it is sent. */
const SUM_UP_ABOVE_TOKENS = 6000;
/** How often the page shows what has arrived. */
const SHOW_EVERY_MS = 100;

/** What the page shows of a turn that is under way. */
interface Reply {
  text: string;
  /** The server has answered, though perhaps without a word so far. */
  hasBegun: boolean;
}

const reply = createStore<Reply | null>(null);
export const useReply = reply.useValue;
export const isBusy = (): boolean => reply.get() !== null;

/**
 * The server keeps the messages it is sent in place of those it has. So a saved chat
 * takes no question before its own are here, or the question would be all that is left.
 */
export const canAsk = (): boolean => !isBusy() && !isStub(activeChat());

interface Turn {
  chatId: string;
  controller: AbortController;
  /** All of the reply so far. */
  text: string;
  /** What stands for the messages before the reply, once they were summed up. */
  summedUp: readonly Message[] | null;
  metrics: Metrics | null;
}

let running: Turn | null = null;

/** Ends the turn, and shows its reply as one of the messages from then on. */
function finish({ chatId, text, summedUp, metrics }: Turn, ending = ""): void {
  running = null;
  if (text) {
    const answer: Message = { text: text + ending, sender: "bot" };
    changeChat(chatId, ({ messages, usage }) => ({
      messages: [...(summedUp ?? messages), answer],
      usage: addUsage(usage, metrics),
    }));
    // The messages are others now, so the transcript starts afresh.
    if (summedUp) openChat(chatId);
    announce("Response received");
  }
  reply.set(null);
}

/** Stops the reply. What has arrived of it is kept. */
export function stop(): void {
  const turn = running;
  if (!turn) return;
  turn.controller.abort();
  finish(turn, "\n\n*(Generation stopped)*");
}

const NOTHING_USED: Usage = { inputTokens: 0, outputTokens: 0, latencyMsTotal: 0, timedTurns: 0 };

function addUsage(usage = NOTHING_USED, metrics: Metrics | null): Usage {
  const { input_tokens = 0, output_tokens = 0, latency_ms } = metrics ?? {};
  return {
    inputTokens: usage.inputTokens + input_tokens,
    outputTokens: usage.outputTokens + output_tokens,
    latencyMsTotal: usage.latencyMsTotal + (latency_ms ?? 0),
    timedTurns: usage.timedTurns + (typeof latency_ms === "number" ? 1 : 0),
  };
}

export const countQuestions = ({ messages }: Conversation): number =>
  messages.filter(({ sender }) => sender === "user").length;

/** Puts a question to the assistant in the chat on show. */
export async function sendQuestion(question: string): Promise<void> {
  if (!canAsk()) return;
  addQuestion(question);
  await takeTurn(question);
}

/** Asks for another reply in place of the last one. */
export async function regenerate(): Promise<void> {
  const { id, messages } = activeChat();
  const earlier = messages.slice(0, -1);
  const question = earlier.at(-1);
  if (!canAsk() || messages.at(-1)?.sender !== "bot" || question?.sender !== "user") return;
  changeChat(id, () => ({ messages: earlier }));
  await takeTurn(question.text);
}

/** Sends a question again that failed. It is in the chat already, unless others came after it. */
export async function retry(question: string): Promise<void> {
  if (!canAsk()) return;
  dropFailures();
  const last = activeChat().messages.at(-1);
  if (last?.sender !== "user" || last.text !== question) addQuestion(question);
  await takeTurn(question);
}

function addQuestion(text: string): void {
  changeChat(activeChat().id, ({ messages, title }) => ({
    messages: [...messages, { text, sender: "user" }],
    title: messages.length ? title : titleFrom(text),
    updatedAt: Date.now(),
  }));
}

/** The server saves what an account asks, so the chat is that account's from here on. */
const claim = (chatId: string) => changeChat(chatId, ({ ownerId }) => ({ ownerId: accountId() ?? ownerId }));

async function takeTurn(question: string): Promise<void> {
  const chat = activeChat();
  if (!isSignedIn() && countQuestions(chat) > FREE_MESSAGES) {
    addNote({ kind: "answer", text: "You've used your free messages. Sign in to keep chatting." });
    showPanel("login");
    return;
  }

  claim(chat.id);
  const controller = new AbortController();
  const turn: Turn = { chatId: chat.id, controller, text: "", summedUp: null, metrics: null };
  running = turn;
  reply.set({ text: "", hasBegun: false });
  try {
    await ensureVisit();
    await apiReady();
    if (controller.signal.aborted) return;
    turn.summedUp = await sumUp(chat.messages, controller.signal);
    if (controller.signal.aborted) return;
    const ending = await receive(turn, await request(chat, turn));
    if (controller.signal.aborted) return;
    if (!turn.text.trim()) throw new Refusal("No reply came back.");
    finish(turn, ending);
  } catch (error) {
    // Stopped, which has ended the turn already.
    if (controller.signal.aborted) return;
    console.error("Chat API Error:", error);
    fail(question, error);
  }
}

/** A failure that says for itself what the visitor can do. */
class Refusal extends Error {}

const jsonHeaders = () => ({ "Content-Type": "application/json", ...visitHeaders() });

/** As the API wants them. It refuses a blank one. */
const payloadOf = (messages: readonly Message[]) =>
  messages
    .filter(({ text }) => text.trim())
    .map(({ text, sender }) => ({ role: sender === "bot" ? "assistant" : "user", content: text.trim() }));

async function request(chat: Conversation, { summedUp, controller }: Turn): Promise<Response> {
  // Somebody may have signed in since the turn began.
  claim(chat.id);
  let response: Response;
  try {
    response = await askApi("/chat/stream", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        messages: payloadOf(summedUp ?? chat.messages),
        stream: true,
        conversation_id: chat.conversationId,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (!controller.signal.aborted) setReachable(false);
    throw error;
  }
  setReachable(true);
  if (response.ok) return response;
  if (response.status === 401 && !isSignedIn()) {
    showPanel("login");
    throw new Refusal("You have used the free messages for this browser. Sign in to keep chatting.");
  }
  throw new Refusal(whyRefused(response.status));
}

function whyRefused(status: number): string {
  if (status === 429) return "The assistant is handling too many requests right now. Try again in a moment.";
  if (status === 400 || status === 422) {
    return "That message could not be sent. It may be too long - try shortening it.";
  }
  if (status === 401 || status === 403) return "Sign in to continue this chat.";
  if (status >= 500) return "The assistant is temporarily unavailable. Try again in a moment.";
  return "That message didn't send. Try again.";
}

/** Shows the reply while it arrives. Returns what to add to one that ended too soon. */
async function receive(turn: Turn, response: Response): Promise<string> {
  const { signal } = turn.controller;
  let timer: number | undefined;
  const show = () => {
    timer = undefined;
    reply.set({ text: turn.text, hasBegun: true });
  };
  show();
  try {
    for await (const { text, metrics, error } of readFrames(response)) {
      if (signal.aborted) return "";
      if (error) {
        console.error("Stream payload error:", error);
        turn.text += "\n\n*(The assistant stopped early. Try again.)*";
        return "";
      }
      if (metrics) {
        turn.metrics = metrics;
        setModel(metrics.model_id);
      }
      if (text) {
        turn.text += text;
        timer ??= window.setTimeout(show, SHOW_EVERY_MS);
      }
    }
    return "";
  } catch (error) {
    if (signal.aborted || !turn.text) throw error;
    console.error("Stream reading error:", error);
    return "\n\n*(Reply cut short - the connection dropped.)*";
  } finally {
    window.clearTimeout(timer);
  }
}

/** The whole of a long chat no longer fits, so a summary stands for all but the last question. */
async function sumUp(messages: readonly Message[], signal: AbortSignal): Promise<readonly Message[] | null> {
  const last = messages.at(-1);
  const earlier = payloadOf(messages.slice(0, -1));
  const tokens = messages.reduce((sum, { text }) => sum + estimateTokens(text), 0);
  if (!last || !earlier.length || tokens <= SUM_UP_ABOVE_TOKENS) return null;
  try {
    const response = await askApi("/chat/summarize", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ messages: earlier }),
      signal,
    });
    if (!response.ok) return null;
    const { summary } = (await response.json()) as { summary: string };
    return [{ text: "Summarize our conversation so far.", sender: "user" }, { text: summary, sender: "bot" }, last];
  } catch (error) {
    if (!signal.aborted) console.error("Failed to summarize context:", error);
    return null;
  }
}

function fail(question: string, error: unknown): void {
  running = null;
  reply.set(null);
  const text =
    error instanceof Refusal ? error.message : "Could not reach the assistant. Check your connection and try again.";
  addNote({ kind: "failure", text, question });
  // On the AI page the visitor is reading it already. A dialog that is open, such as the one to
  // sign in, would be out of reach below the chat.
  if (currentSection() !== "ai" && !hasOpenLayer() && !accountView().isOpen) openWidget();
}
