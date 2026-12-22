import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Track } from "@/lib/track";

const thrown = (message: string, stack?: string) => Object.assign(new TypeError(message), stack ? { stack } : {});

let sent: Mock<Track>;
let errors: typeof import("@/app/errors");

/** Loads the code afresh: what was reported is kept for as long as the page is open. */
beforeEach(async () => {
  vi.resetModules();
  sent = vi.fn<Track>();
  (await import("@/lib/track")).sendEventsTo(sent);
  errors = await import("@/app/errors");
});

const reports = (): Record<string, unknown>[] => sent.mock.calls.map(([type, data]) => ({ type, ...data }));

describe("an error report", () => {
  it("says what broke and where, without the address's query", () => {
    window.history.replaceState(null, "", "/?magic_token=secret#apps");
    errors.reportProblem(thrown("Broken", ["a", "b", "c", "d", "e"].join("\n")), "init", "carousel");
    expect(reports()).toEqual([
      {
        type: "client_error",
        name: "TypeError",
        message: "Broken",
        stack_head: "a | b | c | d",
        path: "/#apps",
        source: "init",
        at: "carousel",
      },
    ]);
  });

  it("has a size the server takes", () => {
    errors.reportProblem(Object.assign(thrown("m".repeat(999), "s".repeat(999)), { name: "n".repeat(999) }), "init");
    const [report] = reports();
    expect([report?.name, report?.message, report?.stack_head].map((text) => String(text).length)).toEqual([
      100, 300, 500,
    ]);
  });

  it.each([
    ["text", "string", "text"],
    [undefined, "undefined", ""],
    [null, "object", ""],
    [{ code: 3 }, "object", "[object Object]"],
  ])("can be about %s, which is no Error", (value, name, message) => {
    errors.reportProblem(value, "init");
    expect(reports()).toEqual([expect.objectContaining({ name, message, stack_head: "" })]);
  });

  it("is made once for each error, and for ten at most", () => {
    for (let count = 0; count < 30; count += 1) errors.reportProblem(thrown(`Error ${count >> 1}`), "init");
    expect(reports()).toHaveLength(10);
  });

  it("never causes an error", () => {
    const hostile = {
      get message() {
        throw new Error("No");
      },
    };
    expect(() => errors.reportProblem(hostile, "init")).not.toThrow();
  });
});

describe("the page's own watch", () => {
  const listeners: [string, EventListener][] = [];

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const add = vi.spyOn(window, "addEventListener");
    errors.watchForErrors();
    for (const [type, listener] of add.mock.calls) listeners.push([type, listener as EventListener]);
    add.mockRestore();
    return () => {
      for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
      vi.restoreAllMocks();
    };
  });

  const reject = (reason: unknown) => {
    const event = Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason });
    act(() => void window.dispatchEvent(event));
    return event;
  };

  it("reports what nothing caught", () => {
    const error = thrown("Broken");
    window.dispatchEvent(new ErrorEvent("error", { error, message: "Broken", filename: "/a.js", lineno: 7 }));
    expect(reports()).toEqual([expect.objectContaining({ message: "Broken", source: "onerror", at: "/a.js:7" })]);
  });

  it("leaves the query out of the page's own address, which names a script in the page", () => {
    const page = "https://rjasti.com/?magic_token=secret";
    const error = thrown(`Failed at ${page}`, `at ${page}:3:1`);
    window.dispatchEvent(new ErrorEvent("error", { error, filename: page, lineno: 3 }));
    expect(JSON.stringify(reports())).not.toContain("secret");
    expect(reports()).toEqual([expect.objectContaining({ at: "https://rjasti.com/:3" })]);
  });

  it("tells the visitor when the network is why", async () => {
    const { default: Toasts } = await import("@/app/Toasts");
    render(<Toasts />);
    expect(reject(new Error("A bug")).defaultPrevented).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reject(thrown("Failed to fetch")).defaultPrevented).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent("Can't reach the server. Check your connection and try again.");
    expect(reports().map(({ source }) => source)).toEqual(["unhandledrejection", "unhandledrejection"]);
  });
});

describe("a part that breaks", () => {
  const Broken = () => {
    throw new Error("Broken");
  };
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  it("is reported, and leaves the rest of the page", async () => {
    const { Deferred } = await import("@/components/Deferred");
    render(
      <>
        <Deferred name="one" onError={<p>Something went wrong here.</p>}>
          <Broken />
        </Deferred>
        <Deferred name="two">
          <p>Fine</p>
        </Deferred>
      </>,
    );
    expect(screen.getByText("Something went wrong here.")).toBeInTheDocument();
    expect(screen.getByText("Fine")).toBeInTheDocument();
    expect(reports()).toEqual([expect.objectContaining({ message: "Broken", source: "init", at: "one" })]);
  });

  it("does not keep the other features of the page from starting", async () => {
    vi.doMock("@/features/analytics/tracker", () => ({ startAnalytics: () => undefined }));
    vi.doMock("@/app/shortcuts", () => ({
      startShortcuts: () => {
        throw new Error("No shortcuts");
      },
    }));
    const { default: AfterLoad } = await import("@/app/AfterLoad");
    const { unmount } = render(<AfterLoad />);
    expect(reports()).toContainEqual(expect.objectContaining({ message: "No shortcuts", at: "shortcuts" }));
    expect(document.documentElement).toHaveClass("reveals-armed");
    expect(screen.getByRole("button", { name: "Scroll to top" })).toBeInTheDocument();
    unmount();
    vi.doUnmock("@/app/shortcuts");
    vi.doUnmock("@/features/analytics/tracker");
  });
});
