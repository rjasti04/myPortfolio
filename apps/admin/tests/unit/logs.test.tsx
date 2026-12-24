/**
 * Logs (R20), ported from `frontend/tests/admin-logs.test.js`: the toolbar that is never
 * rebuilt, each filter and its check, the 300 ms pause, the filters in the address (and the old
 * `#logs?…` one), the order of answers, the live tail and every step of its back-off, stopping
 * while hidden, on leaving the tab and on session end, rows and drawers, the cap and Load
 * older, the request drill-down, the summary, the states, and every log string as text.
 */
import { fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogEntry, LogsPage } from "@/domain/logs";
import { adminRoutes } from "../answers";
import { tokenFor } from "../stand-in";
import { act, address, fromAnotherTab, heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const ROUTE = "GET /admin/logs";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

const entry = (id: string, patch: Partial<LogEntry> = {}): LogEntry => ({
  id,
  timestamp: "2026-11-03T12:00:00Z",
  service: "fastapi",
  level: "INFO",
  message: `message ${id}`,
  host: null,
  request_id: null,
  raw: null,
  ...patch,
});

const page = (logs: LogEntry[], patch: Partial<LogsPage> = {}): LogsPage => ({
  status: "connected",
  detail: null,
  key: "logs:list",
  total_buffered: 48211,
  scanned: logs.length,
  oldest_scanned_at: "2026-11-03T11:00:00Z",
  has_more: false,
  next_cursor: null,
  gap: false,
  summary: [],
  summary_scanned: 1000,
  logs,
  ...patch,
});

/** What the route answers next: a body, a `Response`, or a promise of one. */
let respond: (sent: Sent) => unknown;

/** Moves the clock on, and lets what that set off arrive. */
const tick = async (ms: number) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
};

async function logs(address = "/logs", first: unknown = page([entry("e3"), entry("e2"), entry("e1")])) {
  respond = () => first;
  const view = await open(address, { ...adminRoutes(), [ROUTE]: (sent: Sent) => respond(sent) });
  await heading("Logs");
  const person = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await settle();
  return { ...view, person, calls: () => view.to(ROUTE), last: () => view.to(ROUTE).at(-1) as Sent };
}

const list = () => screen.queryByRole("list", { name: "Log entries, newest first" });
const rows = () => (list() ? within(list() as HTMLElement).getAllByRole("listitem") : []);
const messages = () => rows().map((row) => row.querySelector("[data-message]")?.textContent);
const region = () => screen.getByRole("region", { name: "Log entries" });
const search = () => screen.getByRole("searchbox", { name: "Search logs" });
const liveButton = () => screen.getByRole("button", { name: "Live tail" });
const filterButton = (group: "service" | "level", name: string) =>
  within(
    screen.getByRole("group", { name: group === "service" ? "Filter by service" : "Filter by minimum level" }),
  ).getByRole("button", { name });
const notice = () => region().querySelector("[role=status], [role=alert]")?.textContent ?? null;
const rowOf = (id: string) => rows().find((row) => row.dataset.id === id) as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  delete (document as { hidden?: boolean }).hidden;
});

describe("Logs' toolbar", () => {
  it("keeps the same search box, and the focus, through a search, a filter and an expand", async () => {
    const { person, last } = await logs("/logs", page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
    const box = search();
    await person.click(box);
    await person.type(box, "boom");
    await tick(300);
    await waitFor(() => expect(last().query.get("query")).toBe("boom"));
    await waitFor(() => expect(messages()).toEqual(["message e2", "message e1"]));
    expect(search()).toBe(box);
    expect(document.activeElement).toBe(box);

    const httpd = filterButton("service", "httpd");
    await person.click(httpd);
    await settle();
    expect(last().query.get("service")).toBe("httpd");
    expect(search()).toBe(box);
    expect(document.activeElement).toBe(httpd);
    expect(httpd).toHaveAttribute("aria-pressed", "true");

    await person.click(screen.getByRole("button", { name: "Show details" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide details" }));
    expect(search()).toBe(box);
  });

  it("searches 300 ms after the last key, at once on Enter, and holds up to 200 characters", async () => {
    const { calls, last } = await logs();
    const box = search();
    expect(box).toHaveAttribute("maxlength", "200");
    const before = calls().length;
    fireEvent.change(box, { target: { value: "time" } });
    await tick(150);
    fireEvent.change(box, { target: { value: "timeout" } });
    await tick(200);
    expect(calls()).toHaveLength(before);
    await tick(120);
    await waitFor(() => expect(last().query.get("query")).toBe("timeout"));
    expect(calls()).toHaveLength(before + 1);

    fireEvent.change(box, { target: { value: "  gone  " } });
    fireEvent.keyDown(box, { key: "Enter" });
    await settle();
    expect(last().query.get("query")).toBe("gone");
    await tick(400);
    expect(calls()).toHaveLength(before + 2);
  });

  it("sends text typed but not yet searched with the filter that interrupted it", async () => {
    const { person, last } = await logs();
    fireEvent.change(search(), { target: { value: "half" } });
    await person.click(filterButton("level", "Error+"));
    await settle();
    expect(last().query.get("level")).toBe("ERROR");
    expect(last().query.get("query")).toBe("half");
  });

  it("resets every filter and lands on the first one", async () => {
    const { person } = await logs("/logs?service=httpd&level=ERROR&q=boom&rid=abc-1");
    expect(search()).toHaveValue("boom");
    await person.click(screen.getByRole("button", { name: "Reset" }));
    await settle();
    expect(address()).toBe("/admin/logs");
    expect(search()).toHaveValue("");
    expect(document.activeElement).toBe(filterButton("service", "All"));
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });
});

describe("Logs' filters in the address", () => {
  it("are read from the old #logs?… address, and written back by replacing it", async () => {
    const { person, calls } = await logs("/#logs?service=httpd&level=ERROR&q=timeout&rid=abc-1");
    expect(address()).toBe("/admin/logs?service=httpd&level=ERROR&q=timeout&rid=abc-1");
    const [first] = calls();
    expect(first?.query.get("service")).toBe("httpd");
    expect(first?.query.get("level")).toBe("ERROR");
    expect(first?.query.get("query")).toBe("timeout");
    expect(first?.query.get("request_id")).toBe("abc-1");
    expect(first?.query.get("limit")).toBe("100");
    expect(search()).toHaveValue("timeout");
    expect(filterButton("service", "httpd")).toHaveAttribute("aria-pressed", "true");
    expect(filterButton("level", "Error+")).toHaveAttribute("aria-pressed", "true");

    const length = window.history.length;
    await person.click(filterButton("service", "Alembic"));
    await settle();
    expect(address()).toBe("/admin/logs?service=alembic&level=ERROR&q=timeout&rid=abc-1");
    fireEvent.change(search(), { target: { value: "boom" } });
    await tick(320);
    await waitFor(() => expect(address()).toBe("/admin/logs?service=alembic&level=ERROR&q=boom&rid=abc-1"));
    expect(window.history.length).toBe(length);
  });

  it("leave out a value that fails its check", async () => {
    const { calls } = await logs(`/logs?service=evil&level=LOUD&rid=%3Cscript%3E&q=${"x".repeat(250)}`);
    const [first] = calls();
    expect(first?.query.has("service")).toBe(false);
    expect(first?.query.has("level")).toBe(false);
    expect(first?.query.has("request_id")).toBe(false);
    expect(first?.query.get("query")).toBe("x".repeat(200));
    expect(filterButton("service", "All")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Logs' answers", () => {
  it("drop a superseded filter's answer", async () => {
    const { person } = await logs();
    const slow = later<unknown>();
    const fast = later<unknown>();
    respond = ({ query }) => (query.get("service") === "httpd" ? slow.answer : fast.answer);
    await person.click(filterButton("service", "httpd"));
    await person.click(filterButton("service", "Alembic"));
    fast.give(page([entry("a1", { service: "alembic", message: "alembic line" })]));
    await settle();
    slow.give(page([entry("h1", { service: "httpd", message: "httpd line" })]));
    await settle();
    expect(messages()).toEqual(["alembic line"]);
    expect(filterButton("service", "Alembic")).toHaveAttribute("aria-pressed", "true");
  });

  it("apply a filter clicked while a live-tail poll is in flight, and drop the poll", async () => {
    const { person, calls } = await logs();
    await person.click(liveButton());
    const poll = later<unknown>();
    respond = ({ query }) => (query.has("after") ? poll.answer : page([entry("f1", { message: "fastapi only" })]));
    await tick(3000);
    expect(calls().at(-1)?.query.get("after")).toBe("e3");
    await person.click(filterButton("service", "FastAPI"));
    await settle();
    poll.give(page([entry("stale", { message: "from the poll" })]));
    await settle();
    expect(messages()).toEqual(["fastapi only"]);
    expect(calls().filter(({ query }) => query.get("service") === "fastapi" && !query.has("after"))).toHaveLength(1);
  });
});

describe("Logs' live tail", () => {
  it("drops a poll that comes back after Refresh painted the newest page", async () => {
    const { person } = await logs();
    await person.click(liveButton());
    const poll = later<unknown>();
    respond = ({ query }) => (query.has("after") ? poll.answer : page([entry("n1", { message: "refreshed" })]));
    await tick(3000);
    await person.click(screen.getByRole("button", { name: "Refresh this tab" }));
    await waitFor(() => expect(messages()).toEqual(["refreshed"]));
    poll.give(page([entry("stale", { message: "from the poll" })]));
    await settle();
    expect(messages()).toEqual(["refreshed"]);
  });

  it("asks every 3 s with after=<newest id>, and puts what is new on top", async () => {
    const { person, last } = await logs();
    const box = search();
    await person.click(liveButton());
    expect(liveButton()).toHaveAttribute("aria-pressed", "true");
    expect(liveButton()).toHaveAttribute("title", "Pause live tail");
    expect(liveButton()).toHaveTextContent(/^Live tail$/);
    respond = () => page([entry("e5"), entry("e4")]);
    await tick(3000);
    expect(last().query.get("after")).toBe("e3");
    expect(messages().slice(0, 3)).toEqual(["message e5", "message e4", "message e3"]);
    expect(search()).toBe(box);
    respond = () => page([]);
    await tick(3000);
    expect(last().query.get("after")).toBe("e5");

    await person.click(liveButton());
    expect(liveButton()).toHaveAttribute("aria-pressed", "false");
    expect(liveButton()).toHaveAttribute("title", "Start live tail");
  });

  it("keeps the focus in the search box while the rows repaint", async () => {
    const { person } = await logs();
    await person.click(liveButton());
    const box = search();
    await person.click(box);
    fireEvent.change(box, { target: { value: "half a wo" } });
    respond = () => page([entry("e4")]);
    await tick(3000);
    await waitFor(() => expect(messages()[0]).toBe("message e4"));
    expect(document.activeElement).toBe(box);
    expect(box).toHaveValue("half a wo");
  });

  it("asks for nothing while the page is hidden, and carries on when it is back", async () => {
    const { person, calls } = await logs();
    await person.click(liveButton());
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    const before = calls().length;
    await tick(3000);
    await tick(3000);
    expect(calls()).toHaveLength(before);
    delete (document as { hidden?: boolean }).hidden;
    await tick(3000);
    expect(calls()).toHaveLength(before + 1);
  });

  it("keeps the rows and backs off 3, 6, 12 and 30 s, then reloads on a gap and carries on", async () => {
    const { person, calls, last } = await logs();
    await person.click(liveButton());
    respond = () => status(500);
    const steps: string[] = [];
    for (const wait of [3000, 3000, 6000, 12000, 30000]) {
      const before = calls().length;
      await tick(wait - 1000);
      expect(calls(), `nothing is asked before the ${wait / 1000} s are up`).toHaveLength(before);
      await tick(1000);
      expect(calls()).toHaveLength(before + 1);
      steps.push(notice()?.match(/Retrying in (\d+) s/)?.[1] ?? "");
      expect(rows()).toHaveLength(3);
    }
    expect(steps).toEqual(["3", "6", "12", "30", "30"]);
    expect(notice()).toBe("Live tail could not refresh: The logs request failed (500). Retrying in 30 s.");

    respond = ({ query }) => (query.has("after") ? page([], { gap: true }) : page([entry("n2"), entry("n1")]));
    await tick(30000);
    await waitFor(() => expect(messages()).toEqual(["message n2", "message n1"]));
    expect(notice()).toBeNull();
    expect(calls().at(-1)?.query.has("after")).toBe(false);
    respond = () => page([]);
    await tick(3000);
    expect(last().query.get("after")).toBe("n2");
  });

  it("says when the store itself is down, and keeps the rows", async () => {
    const { person } = await logs();
    await person.click(liveButton());
    respond = () => page([], { status: "error", detail: "Log store unreachable." });
    await tick(3000);
    expect(notice()).toBe("Live tail could not refresh: Log store unreachable. Retrying in 3 s.");
    expect(rows()).toHaveLength(3);
  });

  it("stops when the tab is left", async () => {
    const { person, calls } = await logs();
    await person.click(liveButton());
    await person.click(screen.getByRole("link", { name: "Overview" }));
    await heading("Overview");
    const before = calls().length;
    await tick(10000);
    expect(calls()).toHaveLength(before);
  });

  it("stops when the session ends", async () => {
    const { person, calls } = await logs();
    await person.click(liveButton());
    localStorage.removeItem("rj_access_token");
    await fromAnotherTab("rj_access_token");
    await screen.findByRole("heading", { name: /sign in|log in|signed out/i });
    const before = calls().length;
    await tick(10000);
    expect(calls()).toHaveLength(before);
  });

  it("never paints a poll that comes back after the session changed", async () => {
    const { person } = await logs();
    await person.click(liveButton());
    const poll = later<unknown>();
    respond = ({ query }) => (query.has("after") ? poll.answer : page([entry("fresh", { message: "fresh page" })]));
    await tick(3000);
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    await fromAnotherTab("rj_access_token");
    await heading("Logs");
    await waitFor(() => expect(messages()).toEqual(["fresh page"]));
    poll.give(page([entry("stale", { message: "from the last session" })]));
    await settle();
    await tick(6000);
    expect(messages()).toEqual(["fresh page"]);
  });
});

describe("Logs holds new entries", () => {
  it("while a drawer is open, and brings them in on request with the drawer still open", async () => {
    const { person } = await logs("/logs", page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
    await person.click(screen.getByRole("button", { name: "Show details" }));
    await person.click(liveButton());
    respond = () => page([entry("e3")]);
    await tick(3000);
    const held = screen.getByRole("button", { name: "1 new entry" });
    expect(messages()[0]).toBe("message e2");
    await person.click(held);
    expect(messages()[0]).toBe("message e3");
    expect(screen.queryByRole("button", { name: "1 new entry" })).toBeNull();
    expect(document.activeElement).toBe(region());
    const kept = rowOf("e2");
    expect(kept.querySelector("pre")).not.toBeNull();
    expect(within(kept).getByRole("button", { name: "Hide details" })).toHaveAttribute("aria-expanded", "true");
  });

  it("while the list is scrolled down, and when the drawer closes lets them in", async () => {
    const { person } = await logs("/logs", page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
    Object.defineProperty(region(), "scrollTop", { value: 120, writable: true });
    await person.click(liveButton());
    respond = () => page([entry("e4")]);
    await tick(3000);
    expect(screen.getByRole("button", { name: "1 new entry" })).toBeVisible();
    expect(messages()[0]).toBe("message e2");
    region().scrollTop = 0;
    await person.click(screen.getByRole("button", { name: "Show details" }));
    await person.click(screen.getByRole("button", { name: "Hide details" }));
    expect(messages()[0]).toBe("message e4");
  });
});

describe("Logs' rows", () => {
  it("are list items, with an expand button only when there is more, and a drawer beside it", async () => {
    const { person } = await logs("/logs", page([entry("e2", { host: "ip-10-0-0-1", raw: { pid: 7 } }), entry("e1")]));
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void copied.push(text) },
      configurable: true,
    });
    const [withDetails, plain] = rows() as [HTMLElement, HTMLElement];
    expect(withDetails.closest("ol")).not.toBeNull();
    expect(withDetails).not.toHaveAttribute("tabindex");
    expect(within(plain).queryByRole("button", { name: "Show details" })).toBeNull();
    const expand = within(withDetails).getByRole("button", { name: "Show details" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    await person.click(expand);
    const drawer = document.getElementById(expand.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(withDetails.contains(drawer)).toBe(true);
    expect(expand.contains(drawer)).toBe(false);
    expect(drawer).toHaveTextContent("Host ip-10-0-0-1");
    expect(JSON.parse(drawer.querySelector("pre")?.textContent ?? "")).toEqual({ pid: 7 });
    expect(rows()[1]).toBe(plain);

    await person.click(within(drawer).getByRole("button", { name: "Copy JSON" }));
    await person.click(within(plain).getByRole("button", { name: "Copy this line" }));
    expect((JSON.parse(copied[0] ?? "{}") as LogEntry).id).toBe("e2");
    expect(copied[1]).toMatch(/fastapi INFO message e1/);
    await waitFor(() => expect(screen.getByText("Copied", { selector: ".sr-only" })).toBeInTheDocument());

    await person.click(expand);
    expect(withDetails.querySelector("pre")).toBeNull();
  });

  // A thousand rows take jsdom a while to draw on a busy machine.
  it("caps the list at 1,000, and says so", { timeout: 45_000 }, async () => {
    const many = Array.from({ length: 1000 }, (_, i) => entry(`r${1000 - i}`));
    const { person } = await logs("/logs", page(many, { has_more: true, next_cursor: "1.0123456789abcdef" }));
    await person.click(liveButton());
    respond = () => page([entry("r1002"), entry("r1001")]);
    await tick(3000);
    expect(rows()).toHaveLength(1000);
    expect(rows()[0]?.dataset.id).toBe("r1002");
    expect(screen.getByText(/Showing the newest 1,000 entries/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
  });

  it("writes the date and a 24-hour clock, and a dash for no time", async () => {
    const iso = new Date(Date.now() - 86_400_000 * 5).toISOString();
    await logs("/logs", page([entry("past", { timestamp: iso }), entry("none", { timestamp: null })]));
    const time = rowOf("past").querySelector("time") as HTMLTimeElement;
    const date = new Date(iso);
    const clock = date.toLocaleTimeString(undefined, {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    expect(time.dateTime).toBe(date.toISOString());
    expect(time).toHaveTextContent(
      `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${clock}`,
    );
    expect(rowOf("none").querySelector("time")).toBeNull();
    expect(rowOf("none")).toHaveTextContent("—");
  });
});

describe("Logs' states", () => {
  it("shows three loading lines under a toolbar that already works, then marks a reload busy", async () => {
    const first = later<unknown>();
    await logs("/logs", first.answer);
    expect(screen.getByText("Loading logs…")).toBeInTheDocument();
    expect(region().querySelectorAll(".animate-pulse")).toHaveLength(3);
    expect(search()).toBeEnabled();
    first.give(page([entry("e1")]));
    await waitFor(() => expect(messages()).toEqual(["message e1"]));

    const next = later<unknown>();
    respond = () => next.answer;
    fireEvent.click(filterButton("level", "Error+"));
    await waitFor(() => expect(region()).toHaveAttribute("aria-busy", "true"));
    expect(messages()).toEqual(["message e1"]);
    next.give(page([entry("e9")]));
    await waitFor(() => expect(region()).not.toHaveAttribute("aria-busy"));
    expect(messages()).toEqual(["message e9"]);
  });

  it("names a failed request, and Retry asks again", async () => {
    const { person } = await logs("/logs", status(500));
    expect(await screen.findByText("Logs unavailable")).toBeVisible();
    expect(screen.getByText("The logs request failed (500).")).toBeVisible();
    respond = () => page([entry("back")]);
    await person.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(messages()).toEqual(["message back"]));
  });

  it.each([
    [
      page([], { status: "error", detail: "Log store unreachable." }),
      "Log store unavailable",
      "Log store unreachable.",
    ],
    [
      page([], { status: "unconfigured", detail: "Log store is switched off (LOGS_REDIS_URL=off)." }),
      "Log store unavailable",
      "switched off",
    ],
    [page([], { status: "empty", total_buffered: 0 }), "Valkey connected · buffer empty", "buffer is empty"],
  ])("names the store's state", async (answer, title, detail) => {
    await logs("/logs", answer);
    expect(screen.getAllByText(title)[0]).toBeVisible();
    expect(region()).toHaveTextContent(detail);
  });

  it("says how far a filtered miss searched, and offers Load older", async () => {
    const { person } = await logs();
    respond = () => page([], { scanned: 5000, has_more: true, next_cursor: "1.0123456789abcdef" });
    await person.click(filterButton("service", "httpd"));
    await settle();
    expect(region()).toHaveTextContent(
      "No entries match in the newest 5,000 searched. Load older to search further back.",
    );
    expect(screen.getByRole("button", { name: "Load older" })).toBeVisible();
  });
});

describe("Logs' Load older", () => {
  it("pages with before=<next_cursor> and the filters, appending, and keeps the focus in the list", async () => {
    const { person, last } = await logs(
      "/logs?level=WARNING",
      page([entry("e2"), entry("e1")], { has_more: true, next_cursor: "7.0123456789abcdef" }),
    );
    const box = search();
    respond = () => page([entry("e0")], { has_more: false });
    await person.click(screen.getByRole("button", { name: "Load older" }));
    await settle();
    expect(last().query.get("before")).toBe("7.0123456789abcdef");
    expect(last().query.get("level")).toBe("WARNING");
    expect(messages()).toEqual(["message e2", "message e1", "message e0"]);
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
    expect(document.activeElement).toBe(region());
    expect(search()).toBe(box);
  });

  it("says when an older page failed, and keeps the rows", async () => {
    const { person } = await logs("/logs", page([entry("e1")], { has_more: true, next_cursor: "7.0123456789abcdef" }));
    respond = () => status(503);
    await person.click(screen.getByRole("button", { name: "Load older" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load older entries: The logs request failed (503).",
    );
    expect(messages()).toEqual(["message e1"]);
  });
});

describe("Logs' request drill-down", () => {
  it("filters to a request, shows a pill that clears it, and moves the focus with it", async () => {
    const { person, last } = await logs("/logs", page([entry("e1", { request_id: "9f2c1a7e-55b1" }), entry("e0")]));
    expect(within(rowOf("e0")).queryByRole("button", { name: /Show only request/ })).toBeNull();
    await person.click(within(rowOf("e1")).getByRole("button", { name: "Show only request 9f2c1a7e-55b1" }));
    await settle();
    expect(last().query.get("request_id")).toBe("9f2c1a7e-55b1");
    expect(address()).toBe("/admin/logs?rid=9f2c1a7e-55b1");
    expect(screen.getByText("Request 9f2c1a7e…")).toBeVisible();
    const clear = screen.getByRole("button", { name: "Clear the request filter" });
    expect(document.activeElement).toBe(clear);
    await person.click(clear);
    await settle();
    expect(last().query.has("request_id")).toBe(false);
    expect(screen.queryByText("Request 9f2c1a7e…")).toBeNull();
    expect(document.activeElement).toBe(search());
  });
});

describe("Logs' summary", () => {
  it("shows the store and turns each service's count into a filter", async () => {
    const { person, last } = await logs(
      "/logs",
      page([entry("e1")], {
        summary: [
          { service: "httpd", warnings: 2, errors: 3 },
          { service: "fastapi", warnings: 1, errors: 0 },
        ],
      }),
    );
    expect(screen.getByText("Valkey connected · 48,211 buffered")).toBeVisible();
    expect(screen.getByText("Newest 1,000:")).toBeVisible();
    await person.click(screen.getByRole("button", { name: "httpd · 3 errors, 2 warnings" }));
    await settle();
    expect(last().query.get("service")).toBe("httpd");
    expect(last().query.get("level")).toBe("ERROR");
    await person.click(screen.getByRole("button", { name: "FastAPI · 1 warning" }));
    await settle();
    expect(last().query.get("service")).toBe("fastapi");
    expect(last().query.get("level")).toBe("WARNING");
  });

  it("says when the newest entries hold no warnings or errors", async () => {
    await logs("/logs", page([entry("e1")], { summary: [] }));
    expect(screen.getByText("no warnings or errors")).toBeVisible();
  });
});

describe("Logs and log data", () => {
  it("writes hostile strings as text everywhere, the drawer and the summary included", async () => {
    const hostile = '<img src=x onerror="window.__xss=1">';
    const { person, container } = await logs(
      "/logs",
      page(
        [
          entry("x1", {
            message: hostile,
            host: hostile,
            request_id: "abc",
            raw: { payload: "<script>window.__xss2=1</script>" },
          }),
        ],
        { summary: [{ service: "fastapi", warnings: 0, errors: 1 }] },
      ),
    );
    await person.click(screen.getByRole("button", { name: "Show details" }));
    const flags = window as { __xss?: number; __xss2?: number };
    expect(flags.__xss).toBeUndefined();
    expect(flags.__xss2).toBeUndefined();
    expect(container.querySelector("main img, main script")).toBeNull();
    expect(rowOf("x1").querySelector("[data-message]")?.textContent).toBe(hostile);
    expect(rowOf("x1")).toHaveTextContent(`Host ${hostile}`);
    expect(container.querySelector("main a[href*='x1'], main a[href*='abc']")).toBeNull();
  });
});
