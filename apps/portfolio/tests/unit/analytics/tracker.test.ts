import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goToHash } from "../browser";
import {
  type Call,
  calls,
  callsTo,
  close,
  open,
  pathsOf,
  reopen,
  reply,
  sentEvents,
  showPage,
  startServer,
  VISIT,
} from "./server";

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const kept = () => sessionStorage.getItem("rj_session_id");
const heartbeats = () => callsTo("/heartbeat");

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  close();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("a visit", () => {
  it("begins with the first page, and says little about the visitor", async () => {
    startServer();
    vi.setSystemTime(1_700_000_000_000);
    const agent = `Mozilla/5.0 (iPhone) Mobile ${"x".repeat(600)}`;
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    await open();
    await wait(2000);
    const [begun] = callsTo("/sessions");
    expect(begun).toMatchObject({ method: "POST", body: { user_agent: agent.slice(0, 500), device_type: "mobile" } });
    expect({ ...sessionStorage }).toEqual({
      rj_session_id: "new-1",
      rj_session_token: "token-1",
      rj_session_started_at: "1700000000000",
    });
    expect(sentEvents()).toEqual([
      expect.objectContaining({ session_id: "new-1", event_type: "page_view", event_data: { referrer: "" } }),
    ]);
  });

  it.each([
    ["Mozilla/5.0 (iPad; CPU OS 12_0) Mobile", "tablet"],
    ["Mozilla/5.0 (Linux; Android 13; SM-X200)", "tablet"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari", "mobile"],
    ["Mozilla/5.0 (X11; Linux x86_64) Chrome/140", "desktop"],
  ])("tells the kind of device from %s", async (agent, kind) => {
    startServer();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    await open();
    await wait(0);
    expect(callsTo("/sessions")[0]?.body).toMatchObject({ device_type: kind });
  });

  it("goes on over a reload", async () => {
    startServer();
    sessionStorage.setItem("rj_session_started_at", "1700000000000");
    await reopen();
    await wait(2000);
    expect(callsTo("/sessions")).toEqual([]);
    expect(sentEvents()).toEqual([
      expect.objectContaining({ event_type: "page_view", event_data: { referrer: "", is_reload: true } }),
    ]);
    expect(sessionStorage.getItem("rj_session_started_at")).toBe("1700000000000");
  });

  it("begins anew where only its id was kept", async () => {
    startServer();
    sessionStorage.setItem("rj_session_id", VISIT);
    await open();
    await wait(0);
    expect(kept()).toBe("new-1");
  });

  it("begins once, however many parts wait for it", async () => {
    startServer();
    const { ensureVisit } = await open();
    await Promise.all([ensureVisit(), ensureVisit()]);
    await ensureVisit();
    expect(callsTo("/sessions")).toHaveLength(1);
  });

  it.each([
    ["blocked", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["refused", () => reply(429)],
  ])("holds nothing up where it is %s", async (_how, answer) => {
    startServer(answer);
    const { ensureVisit, trackEvent } = await open();
    await expect(ensureVisit()).resolves.toBeUndefined();
    trackEvent("click");
    await wait(4000);
    expect(kept()).toBeNull();
    expect(callsTo("/events/bulk")).toEqual([]);
  });

  it("is kept alive every minute, and when the visitor comes back", async () => {
    startServer();
    await reopen();
    await wait(1000);
    expect(heartbeats()).toEqual([
      expect.objectContaining({
        method: "PATCH",
        path: expect.stringMatching(new RegExp(`/sessions/${VISIT}/heartbeat$`)),
        headers: { "Content-Type": "application/json", "X-Session-Token": "token" },
      }),
    ]);
    await wait(59_000);
    expect(heartbeats()).toHaveLength(2);
    showPage("visible");
    await wait(100);
    showPage("visible");
    await wait(250);
    expect(heartbeats()).toHaveLength(3);
  });

  it("is first kept alive a second after it began, however slow the server was to begin it", async () => {
    let begin: (response: Response) => void = () => {};
    startServer(({ path }) => {
      if (path.endsWith("/sessions")) return new Promise((resolve) => (begin = resolve));
      return path.includes("lost") && path.endsWith("/heartbeat") ? reply(404) : undefined;
    });
    const beats = () => heartbeats().map(({ path }) => path.split("/").at(-2));
    await open();
    await wait(5000);
    begin(reply(201, { session_id: "lost", session_token: "token" }));
    await wait(999);
    expect(beats()).toEqual([]);
    await wait(1);
    expect(beats()).toEqual(["lost"]);
    await wait(5000);
    begin(reply(201, { session_id: "next", session_token: "token" }));
    await wait(1000);
    expect(beats()).toEqual(["lost", "next"]);
    await wait(58_999);
    expect(beats()).toHaveLength(2);
    await wait(1);
    expect(beats()).toEqual(["lost", "next", "next"]);
  });

  it("is replaced once when the server has forgotten it, though two heartbeats hear so", async () => {
    const answers: ((response: Response) => void)[] = [];
    const isLost = ({ path }: Call) => path.endsWith(`${VISIT}/heartbeat`);
    startServer((call) => (isLost(call) ? new Promise((resolve) => answers.push(resolve)) : undefined));
    await reopen();
    showPage("visible");
    await wait(300);
    showPage("visible");
    await wait(300);
    expect(answers).toHaveLength(2);
    answers[0]?.(reply(404));
    await wait(0);
    expect(kept()).toBe("new-1");
    answers[1]?.(reply(404));
    await wait(0);
    expect(kept()).toBe("new-1");
    expect(callsTo("/sessions")).toHaveLength(1);
    expect(localStorage.getItem(`rj_event_queue:${VISIT}`)).toBeNull();
  });

  it("ends when the page goes", async () => {
    startServer();
    await reopen();
    window.dispatchEvent(new Event("pagehide"));
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      path: expect.stringMatching(new RegExp(`/sessions/${VISIT}/end$`)),
      headers: { "X-Session-Token": "token" },
      body: { end_reason: "tab_closed_or_hidden" },
      keepalive: true,
    });
  });
});

describe("what a visit records", () => {
  const events = async () => {
    await wait(2000);
    return sentEvents()
      .slice(1)
      .map(({ event_type, event_data }) => [event_type, event_data]);
  };

  it("has each press of a control, without its words", async () => {
    startServer();
    document.body.innerHTML = `
      <p>Text</p>
      <button id="named"><i></i>Private words</button>
      <a href="https://example.com/path?q=secret">Away</a>
      <div data-track="card"><b>Card</b></div>`;
    document.addEventListener("click", (event) => event.preventDefault(), { once: true, capture: true });
    await reopen();
    for (const selector of ["p", "i", "a", "b"]) fireEvent.click(document.querySelector(selector) as Element);
    expect(await events()).toEqual([
      ["click", { tag: "BUTTON", tracked: false, element_id_present: true }],
      ["click", { tag: "A", tracked: false, element_id_present: false, link_origin: "https://example.com" }],
      ["click", { tag: "DIV", tracked: true, element_id_present: false }],
    ]);
  });

  it("has each section an address leads to", async () => {
    startServer();
    await reopen();
    goToHash("#apps");
    expect(await events()).toEqual([["page_view", { hash: "#apps" }]]);
    expect(sentEvents().at(-1)?.page_path).toBe("/#apps");
  });

  it("has no token of a mailed link, in this page's address or the one before it", async () => {
    startServer();
    vi.spyOn(document, "referrer", "get").mockReturnValue("https://rjasti.com/?reset_token=secret");
    await reopen();
    // Opened in a tab that was already here, so nothing took the token out of the address.
    goToHash("#magic_token=secret");
    await wait(2000);
    expect(sentEvents().map(({ event_data }) => event_data)).toEqual([
      { referrer: "https://rjasti.com/", is_reload: true },
      { hash: "" },
    ]);
    expect(pathsOf(sentEvents())).toEqual(["/", "/"]);
  });

  it("has how far down the visitor read, each depth once", async () => {
    startServer();
    const root = document.documentElement;
    vi.spyOn(root, "scrollHeight", "get").mockReturnValue(1100);
    vi.spyOn(root, "clientHeight", "get").mockReturnValue(100);
    await reopen();
    for (const top of [100, 520, 1000, 0, 600]) {
      root.scrollTop = top;
      fireEvent.scroll(window);
      await wait(500);
    }
    root.scrollTop = 0;
    expect((await events()).map(([, data]) => data)).toEqual([25, 50, 75, 90, 100].map((percent) => ({ percent })));
  });

  it("has what happened before this code was there", async () => {
    startServer();
    vi.resetModules();
    const { trackEvent } = await import("@/lib/track");
    trackEvent("theme_change", { theme: "dark" });
    sessionStorage.setItem("rj_session_id", VISIT);
    sessionStorage.setItem("rj_session_token", "token");
    const { startAnalytics } = await import("@/features/analytics/tracker");
    const stop = startAnalytics();
    expect(await events()).toEqual([["theme_change", { theme: "dark" }]]);
    stop();
  });
});
