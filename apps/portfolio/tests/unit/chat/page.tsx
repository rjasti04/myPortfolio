/** The API, the page around the chat, and what a test looks for in it. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Conversation, Message } from "@/features/chat/conversation";
import type { SectionId } from "@/content/sections";
import { readStorage, writeStorage } from "@/lib/storage";

const API = "http://localhost:8000";
export const LIST_KEY = "rj_chat_sessions";
const ACTIVE_KEY = "rj_chat_active_session";
export const RAIL_KEY = "rj_sidebar_hidden";

type Answer = object | ((init: RequestInit) => Response | Promise<Response>);

/** The API, one answer for each "METHOD /path". A path without one is refused. */
export let answers: Record<string, Answer>;
const request = vi.fn<typeof fetch>();
export const refuse = (status: number) => () => new Response("{}", { status });

const callsTo = (route: string) =>
  request.mock.calls.filter(([url, init]) => `${init?.method ?? "GET"} ${String(url).replace(API, "")}` === route);
/** What was sent to a path, in order. */
export const sentTo = (route: string) =>
  callsTo(route).map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : null));
export const headersTo = (route: string) => callsTo(route).map(([, init]) => new Headers(init?.headers));
/** The questions and replies of each request for a reply. */
export const askedFor = () =>
  (sentTo("POST /chat/stream") as { messages: { role: string; content: string }[] }[]).map(({ messages }) =>
    messages.map(({ content }) => content),
  );

/** A reply whose parts come when the test says so. */
export function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });
  const isAborted = { current: false };
  const write = (text: string) => act(async () => controller.enqueue(new TextEncoder().encode(text)));
  return {
    isAborted,
    answer: ({ signal }: RequestInit) => {
      signal?.addEventListener("abort", () => {
        isAborted.current = true;
        controller.error(new DOMException("Aborted", "AbortError"));
      });
      return new Response(body);
    },
    write,
    send: (...frames: object[]) => write(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")),
    end: () => act(async () => controller.close()),
    drop: () => act(async () => controller.error(new TypeError("network error"))),
  };
}

/** A whole reply at once. */
export const says = (text: string, metrics?: object) => () =>
  new Response(
    [{ text }, ...(metrics ? [{ type: "metrics", metrics }] : [])]
      .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
      .join(""),
  );

/** An answer that never comes. It ends as the browser ends it when the request is given up. */
export const silence = ({ signal }: RequestInit) =>
  new Promise<Response>((_, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });

const ids = ["a", "b", "c", "d", "e", "f"].map((digit) => `${digit.repeat(8)}-aaaa-4aaa-8aaa-${digit.repeat(12)}`);
export const uuid = (index: number) => ids[index] as string;

/** One time for every stored chat, so that their order never hangs on the millisecond each was made in. */
const OPENED = Date.now();

/** A stored chat that holds one question and its reply. */
export const chat = (title: string, own: Partial<Conversation> = {}): Conversation => ({
  id: title,
  conversationId: `id-of-${title}`,
  title,
  messages: [
    { text: `${title}?`, sender: "user" },
    { text: `${title}!`, sender: "bot" },
  ],
  createdAt: OPENED - 60_000,
  updatedAt: OPENED - 60_000,
  ...own,
});

export const questions = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) => ({ text: `question ${index + 1}`, sender: "user" }));

export const keep = (...chats: object[]) => localStorage.setItem(LIST_KEY, JSON.stringify(chats));
export const kept = (): Conversation[] => JSON.parse(localStorage.getItem(LIST_KEY) ?? "[]");
/** Another tab writes the list, and the browser tells this one. */
export const keepElsewhere = (...chats: object[]) =>
  act(async () => {
    keep(...chats);
    window.dispatchEvent(new StorageEvent("storage", { key: LIST_KEY }));
  });

export const tokenOf = (account: string) => `h.${btoa(JSON.stringify({ sub: account }))}.s`;
/** Signs in or out the way the account dialog does, in the browser's storage. */
export function setAccount(account: string | null): void {
  if (account) {
    localStorage.setItem("rj_access_token", tokenOf(account));
    localStorage.setItem("rj_refresh_token", "refresh");
  } else {
    localStorage.removeItem("rj_access_token");
    localStorage.removeItem("rj_refresh_token");
  }
}
export const changeAccount = (account: string | null) =>
  act(async () => {
    setAccount(account);
    window.dispatchEvent(new CustomEvent("auth-changed"));
  });

const timers: number[] = [];

beforeEach(() => {
  // The modules of a page outlive its test, and the heartbeat of its visit would be sent in the next one.
  const { setTimeout } = window;
  const remembered = (...given: Parameters<typeof setTimeout>) => {
    const timer = setTimeout(...given);
    timers.push(timer);
    return timer;
  };
  vi.spyOn(window, "setTimeout").mockImplementation(remembered as unknown as typeof globalThis.setTimeout);
  answers = {
    "GET /health": {},
    "POST /sessions": { session_id: "visit", session_token: "visit-token" },
    "GET /chat/history": { conversations: [] },
  };
  request.mockImplementation(async (url, init = {}) => {
    const reply = answers[`${init.method ?? "GET"} ${String(url).replace(API, "")}`];
    if (!reply) return new Response("{}", { status: 404 });
    return typeof reply === "function" ? reply(init) : new Response(JSON.stringify(reply));
  });
  vi.stubGlobal("fetch", request);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  timers.splice(0).forEach((timer) => window.clearTimeout(timer));
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  request.mockReset();
});

/** Loads the page afresh, as the browser does, in one of its sections and with the list of chats open. */
export async function open(section: SectionId = "ai", active?: string) {
  if (active) localStorage.setItem(ACTIVE_KEY, active);
  if (!readStorage(RAIL_KEY)) writeStorage(RAIL_KEY, "false");
  vi.resetModules();
  const [{ navigate }, { Section }, { RouteAnnouncer }, ai, widget, { ConfirmDialog }, { accountView }, chatAsk] =
    await Promise.all([
      import("@/app/route"),
      import("@/components/Section"),
      import("@/app/RouteAnnouncer"),
      import("@/sections/ai/AiSection"),
      import("@/features/chat/ChatWidget"),
      import("@/app/ConfirmDialog"),
      import("@/features/account/view"),
      import("@/features/chat/ask"),
    ]);
  navigate(section);
  await act(async () => {
    render(
      <>
        <RouteAnnouncer />
        <main>
          <Section id="home">
            <button type="button">Elsewhere</button>
          </Section>
          <Section id="ai">
            <ai.default />
          </Section>
        </main>
        <widget.default />
        <ConfirmDialog />
      </>,
    );
  });
  return {
    user: userEvent.setup(),
    goTo: (next: SectionId) => act(async () => navigate(next)),
    accountDialog: () => (accountView().isOpen ? accountView().panel : null),
    askFromTerminal: (question: string) => act(async () => void chatAsk.askAssistant(question)),
  };
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const pageInput = () => byId<HTMLTextAreaElement>("ai-page-input");
export const sendButton = () => byId<HTMLButtonElement>("ai-page-send-btn");
export const widgetInput = () => byId<HTMLInputElement>("chat-input");
export const toggle = () => byId<HTMLButtonElement>("chat-toggle-btn");
export const isWidgetOpen = () => !byId("chat-dialog").classList.contains("hidden");

const textOf = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  for (const extra of copy.querySelectorAll(".msg-actions, button")) extra.remove();
  return copy.textContent?.trim();
};
/** What the transcript shows, from its beginning: questions, replies and notes. */
export const transcript = (place: "ai-page-messages" | "chat-messages" = "ai-page-messages") =>
  [...byId(place).children].map(textOf);
/** The same, once it is this. */
export const shows = (...texts: string[]) => waitFor(() => expect(transcript()).toEqual(texts));
export const announced = () => byId("route-announcer").textContent;

/** The titles in the list of chats. */
export const listed = () => [...document.querySelectorAll(".history-item-open")].map((row) => row.textContent);
export const current = () => document.querySelector(".history-item.active .history-item-open")?.textContent;
export const row = (title: string) => within(byId("ai-sidebar-history")).getByRole("button", { name: title });
export const inRail = (name: string) => within(byId("ai-sidebar")).getByRole("button", { name });

type User = ReturnType<typeof userEvent.setup>;
export async function askOnPage(user: User, question: string) {
  await user.type(pageInput(), question);
  await user.keyboard("{Enter}");
}
export async function chooseInMenu(user: User, title: string, item: "Rename" | "Delete") {
  await user.click(inRail(`Options for ${title}`));
  await user.click(screen.getByRole("menuitem", { name: item }));
}
export async function agree(user: User, answer: "Delete" | "Delete all chats" | "Cancel") {
  const question = await screen.findByRole("alertdialog");
  await user.click(within(question).getByRole("button", { name: answer }));
}
