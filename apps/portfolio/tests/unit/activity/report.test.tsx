/** The tab about everybody's visits, with its controls and its calendar. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  all,
  answerReport,
  button,
  byId,
  daysAgo,
  forget,
  held,
  open,
  refuse,
  REPORT,
  reportAsked,
  tabNamed,
  textsOf,
  unreachable,
} from "./page";

const overview = (own: Partial<typeof REPORT.overview>) => ({ ...REPORT.overview, ...own });
const locations = (own: Partial<typeof REPORT.locations>) => ({ ...REPORT.locations, ...own });
const panel = () => byId("app-act-overview");
const updated = () => byId("app-act-updated").textContent;
const DAILY = REPORT.overview.daily_events;
const refresh = () => button("Refresh app activity");
const custom = () => byId<HTMLButtonElement>("app-act-custom-btn");
const pressed = () => textsOf('#app-act-window [aria-pressed="true"]');
/** A card by its title, as its parts read. */
const card = (title: string) => screen.getByRole("heading", { name: title }).closest(".admin-card") as HTMLElement;
const barsIn = (title: string) =>
  all(".admin-bar", card(title)).map((bar) => textsOf(".admin-bar-label, .admin-bar-value, .admin-bar-detail", bar));
const tiles = () => all(".admin-kpis .admin-kpi").map((tile) => textsOf(".admin-kpi-value, .admin-kpi-hint", tile));

describe("the tabs", () => {
  it("begin with App activity", async () => {
    await open();
    expect(tabNamed("App activity")).toHaveAttribute("aria-selected", "true");
    expect(tabNamed("Session activity")).toHaveAttribute("tabindex", "-1");
    expect(byId("act-panel-app")).toBeVisible();
    expect(byId("act-panel-session")).not.toBeVisible();
  });

  it("are gone through with the arrow keys", async () => {
    const { user } = await open();
    act(() => tabNamed("App activity").focus());
    await user.keyboard("{ArrowRight}");
    expect(tabNamed("Session activity")).toHaveFocus();
    expect(byId("act-panel-session")).toBeVisible();
    expect(byId("act-panel-app")).not.toBeVisible();
    // They belong to the report alone.
    expect(byId("app-act-controls")).not.toBeVisible();
    await user.keyboard("{ArrowRight}");
    expect(tabNamed("App activity")).toHaveFocus();
    expect(byId("app-act-controls")).toBeVisible();
    await user.keyboard("{ArrowLeft}");
    expect(tabNamed("Session activity")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(tabNamed("App activity")).toHaveFocus();
    await user.keyboard("{End}");
    expect(tabNamed("Session activity")).toHaveFocus();
  });
});

describe("the report", () => {
  it("is asked for when the visitor comes to it, and not again on the way back", async () => {
    const { user, goTo } = await open();
    expect(reportAsked()).toEqual(["funnel?days=30", "llm?days=30", "locations?days=28", "overview?days=30"]);
    forget();
    await user.click(tabNamed("Session activity"));
    await user.click(tabNamed("App activity"));
    await goTo("home");
    await goTo("activity");
    expect(reportAsked()).toEqual([]);
  });

  it("is not asked for by a visitor who looks at the visit alone", async () => {
    await open("session");
    expect(reportAsked()).toEqual([]);
    expect(byId("app-act-controls")).not.toBeVisible();
  });

  it("shows its figures", async () => {
    await open();
    expect(tiles()).toEqual([
      ["12", "Browser tabs that opened the site"],
      ["9", "All sessions, signed in or not"],
      ["1", "Sessions still sending a heartbeat"],
      ["52", "4.3 per session"],
    ]);
    expect(barsIn("Event mix")).toEqual([
      ["Page views", "40"],
      ["Clicks", "12"],
    ]);
    expect(barsIn("Where visitors go")).toEqual([["/#resume", "25", "62% · then /#contact"]]);
    expect(barsIn("AI usage")).toEqual([["claude-haiku-4-5-20251001", "20", "5,000 in · 1,800 out"]]);
    expect(textsOf(".admin-stats .admin-kpi-value")).toEqual(["20", "812 ms", "5,000", "1,800"]);
    expect(updated()).toMatch(/^Updated \d+:\d\d/);
    expect(textsOf(".admin-kpi--live .admin-kpi-label")).toEqual(["Live now"]);
  });

  it("is read out once it is whole", async () => {
    const all = held(REPORT.overview);
    answerReport({ overview: all.answer });
    await open();
    expect(panel()).toHaveAttribute("aria-live", "polite");
    expect(panel()).toHaveAttribute("aria-busy", "true");
    expect(panel()).toHaveTextContent("");
    await all.release();
    expect(panel()).not.toHaveAttribute("aria-busy");
    expect(tiles()).toHaveLength(4);
  });

  it("says where there is nothing to show", async () => {
    answerReport({
      overview: overview({ active_sessions: 0, sessions: 0, devices: [], event_types: [], daily_events: [] }),
      funnel: { steps: [], transitions: [], total_hits: 0 },
      locations: locations({ total_visitors: 0, located_visitors: 0, locations: [] }),
      llm: { turns: 0, mean_latency_ms: null, input_tokens: 0, output_tokens: 0, by_model: [] },
    });
    await open();
    expect(textsOf(".admin-empty")).toEqual([
      "No events in this window.",
      "No sessions in this window.",
      "No events in this window.",
      "No navigation recorded in this window.",
      "No visitors in this window.",
    ]);
    expect(textsOf(".admin-stats .admin-kpi-value")).toEqual(["0", "—", "0", "0"]);
    expect(all(".admin-kpi--live")).toEqual([]);
  });

  it("splits the visits by device, each with a colour of its own", async () => {
    answerReport({
      overview: overview({
        devices: [
          { device: "mobile", count: 9 },
          { device: "desktop", count: 3 },
          { device: "tablet", count: 0 },
        ],
      }),
    });
    await open();
    expect(textsOf(".admin-split-hero span")).toEqual(["75%", "of sessions on mobile"]);
    expect(textsOf(".admin-legend-item")).toEqual(["mobile975%", "desktop325%"]);
    expect(all(".admin-legend-swatch").map(({ className }) => className.split("--")[1])).toEqual([
      "secondary",
      "accent",
    ]);
  });

  it("turns the pages of a long list, and the keyboard keeps its place", async () => {
    const event_types = Array.from({ length: 7 }, (_, index) => ({ type: `event_${index + 1}`, count: 70 - index }));
    answerReport({ overview: overview({ event_types }) });
    const { user } = await open();
    const events = within(card("Event mix"));
    const names = () => barsIn("Event mix").map(([name]) => name);
    expect(names()).toEqual(["event_1", "event_2", "event_3", "event_4", "event_5"]);
    expect(events.getByRole("button", { name: "Previous events" })).toBeDisabled();
    await user.click(events.getByRole("button", { name: "Next events" }));
    expect(names()).toEqual(["event_6", "event_7"]);
    expect(card("Event mix")).toHaveTextContent("6–7 of 7");
    expect(events.getByRole("button", { name: "Next events" })).toBeDisabled();
    expect(events.getByRole("button", { name: "Previous events" })).toHaveFocus();
    // All pages have one scale.
    expect(all(".admin-bar-fill", card("Event mix"))[0]?.style.width).toMatch(/^92\./);
    expect(within(card("Where visitors go")).queryByRole("navigation")).toBeNull();
    // A new report begins at its first page, and the keyboard stays with the card.
    await act(async () => fireEvent.click(refresh()));
    await waitFor(() => expect(names()).toHaveLength(5));
    expect(events.getByRole("button", { name: "Next events" })).toHaveFocus();
  });

  it("can hold a day or a device that is no text, and the rest is still there", async () => {
    const odd = { devices: [{ device: null, count: 3 }], daily_events: [{ day: null, count: 5 }, ...DAILY] };
    answerReport({ overview: overview(odd as unknown as object) });
    await open();
    expect(all(".admin-legend-swatch")[0]).toHaveClass("admin-split-seg--muted");
    expect(textsOf(".admin-trend-stat dd")[0]).toBe("21");
    expect(barsIn("Event mix")).toHaveLength(2);
  });
});

describe("the traffic", () => {
  const plot = () => screen.getByRole("group", { name: /^Events per/ });
  const spoken = () => all(".admin-trend [aria-live]")[0]?.textContent;
  const tip = () => textsOf(".admin-trend-tip span, .admin-trend-tip strong");

  it("is one stop for the Tab key, and is read out day by day", async () => {
    const { user } = await open();
    expect(textsOf(".admin-trend-stat dd")).toEqual(["21", "1", "20 · Jun 17"]);
    expect(plot()).toHaveAccessibleName(
      "Events per day, May 19 to Jun 17: 21 in total, busiest Jun 17 with 20. Use the arrow keys to read each day.",
    );
    expect(plot()).toHaveAttribute("aria-roledescription", "chart");
    expect(all(".admin-trend-col")).toHaveLength(30);
    act(() => plot().focus());
    expect(spoken()).toBe("Jun 17: 20 events");
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(spoken()).toBe("Jun 14: 1 event");
    expect(tip()).toEqual(["1 event", "Jun 14"]);
    await user.keyboard("{Home}{ArrowLeft}");
    expect(spoken()).toBe("May 19: 0 events");
    expect(all(".admin-trend-col")[0]).toHaveClass("is-active");
    await user.keyboard("{End}{ArrowRight}");
    expect(spoken()).toBe("Jun 17: 20 events");
    act(() => plot().blur());
    expect(tip()).toEqual([]);
  });

  it("starts over with a new report, where the keyboard was", async () => {
    const { user } = await open();
    act(() => plot().focus());
    await user.keyboard("{Home}");
    await act(async () => fireEvent.click(refresh()));
    await waitFor(() => expect(tip()).toEqual([]));
    expect(spoken()).toBe("");
    expect(plot()).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(spoken()).toBe("Jun 16: 0 events");
  });

  it("shows the day below the pointer", async () => {
    await open();
    const area = all(".admin-trend-cols")[0] as HTMLElement;
    area.getBoundingClientRect = () => ({ left: 100, width: 300 }) as DOMRect;
    const point = (clientX: number) => fireEvent(plot(), new MouseEvent("pointermove", { bubbles: true, clientX }));
    point(399);
    expect(tip()).toEqual(["20 events", "Jun 17"]);
    point(100);
    expect(tip()).toEqual(["0 events", "May 19"]);
    fireEvent(plot(), new MouseEvent("pointerout", { bubbles: true }));
    expect(tip()).toEqual([]);
  });

  it("of a year has a column for each week", async () => {
    const { user } = await open();
    await user.click(button("1 year"));
    expect(all(".admin-trend-col")).toHaveLength(53);
    expect(card("Traffic")).toHaveTextContent("Events per week");
    expect(textsOf(".admin-trend-x span")).toEqual(["Jun 2025", "Dec 2025", "Today"]);
  });
});

describe("the visitors by city", () => {
  const places = () => card("Visitors by city");

  it("are named by the smallest part that is known, as text", async () => {
    await open();
    expect(barsIn("Visitors by city")).toEqual([
      ["Charlotte", "4", "North Carolina, United States · 6 sessions"],
      ["Virginia", "2", "United States · 2 sessions"],
      ["<b>Osaka</b>", "1", "Japan · 1 session"],
    ]);
    expect(all("b", panel())).toEqual([]);
    expect(all(".admin-bar-label", places())[0]?.title).toBe("Charlotte, North Carolina, United States");
    expect(places()).toHaveTextContent("7 of 9 located · last 28 days");
    expect(places()).toHaveTextContent("Approximate, from IP address. 2 visitors have no stored location yet.");
  });

  it("leave out what goes without saying", async () => {
    answerReport({ locations: locations({ window_days: 30, located_visitors: 9 }) });
    await open();
    expect(places()).not.toHaveTextContent("last");
    expect(places()).not.toHaveTextContent("Approximate");
  });

  it("can all be without a place", async () => {
    answerReport({ locations: locations({ located_visitors: 0, locations: [] }) });
    await open();
    expect(places()).toHaveTextContent("None of this window's visitors has a stored location yet.");
    expect(places()).toHaveTextContent("0 of 9 located");
  });

  it("are asked for in whole weeks", async () => {
    const { user } = await open();
    for (const [name, days] of [
      ["7 days", 7],
      ["90 days", 91],
      ["1 year", 364],
    ] as const) {
      forget();
      await user.click(button(name));
      expect(reportAsked()).toContain(`locations?days=${days}`);
    }
  });
});

describe("a part that could not be loaded", () => {
  const failed = () => textsOf(".admin-card--error .admin-card-title");

  it("says so, and is loaded again on request", async () => {
    answerReport({ llm: refuse(500) });
    const { user } = await open();
    expect(failed()).toEqual(["AI usage"]);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load this panel.");
    expect(updated()).toMatch(/^Updated/);
    answerReport({});
    await user.click(button("Retry"));
    await waitFor(() => expect(failed()).toEqual([]));
    expect(updated()).toMatch(/^Updated/);
    expect(refresh()).toHaveFocus();
  });

  it("is no zero, and gives the report no time", async () => {
    answerReport({ overview: refuse(500), funnel: refuse(500), locations: refuse(500), llm: unreachable });
    await open();
    expect(tiles()).toEqual(Array.from({ length: 4 }, () => ["—", "Couldn't load"]));
    expect(failed()).toEqual(["Traffic", "Devices", "Event mix", "Where visitors go", "Visitors by city", "AI usage"]);
    expect(updated()).toBe("");
  });

  it("is a failure where the server denies it, and the others stay", async () => {
    answerReport({ llm: refuse(403) });
    await open();
    expect(failed()).toEqual(["AI usage"]);
    expect(button("Retry")).toBeEnabled();
    expect(tiles()[0]?.[0]).toBe("12");
  });

  it("is a failure for the cities of a preset too", async () => {
    answerReport({ locations: refuse(422) });
    await open();
    expect(failed()).toEqual(["Visitors by city"]);
  });
});

describe("the controls", () => {
  it("choose the last so many days, and load each choice once", async () => {
    const { user } = await open();
    expect(pressed()).toEqual(["30 days"]);
    forget();
    await user.click(button("7 days"));
    expect(pressed()).toEqual(["7 days"]);
    expect(reportAsked()).toEqual(["funnel?days=7", "llm?days=7", "locations?days=7", "overview?days=7"]);
    forget();
    await user.click(button("7 days"));
    expect(reportAsked()).toEqual([]);
  });

  it("show the last choice, whichever answer is here first", async () => {
    const { user } = await open();
    const slow = held(overview({ sessions: 1090 }));
    answerReport({ overview: slow.answer });
    await user.click(button("90 days"));
    answerReport({ overview: overview({ sessions: 1007 }) });
    await user.click(button("7 days"));
    expect(tiles()[0]?.[0]).toBe("1,007");
    await slow.release();
    expect(tiles()[0]?.[0]).toBe("1,007");
    expect(panel()).toHaveAttribute("data-busy", "false");
  });

  it("load the report again", async () => {
    const { user } = await open();
    forget();
    const slow = held(overview({ sessions: 13 }));
    answerReport({ overview: slow.answer });
    await user.click(refresh());
    expect(refresh()).toHaveAttribute("aria-busy", "true");
    expect(refresh()).toHaveFocus();
    await user.click(refresh());
    expect(reportAsked()).toHaveLength(4);
    // The figures from before stay until the new ones are here.
    expect(tiles()[0]?.[0]).toBe("12");
    await slow.release();
    expect(tiles()[0]?.[0]).toBe("13");
    expect(refresh()).not.toHaveAttribute("aria-busy");
  });
});

describe("the calendar", () => {
  const dialog = () => screen.getByRole("dialog", { name: "Custom date range picker" });
  const day = (date: string) => all(`[data-date="${date}"]`)[0] as HTMLButtonElement;
  const summary = () => textsOf(".admin-calendar-summary")[0];
  const month = () => textsOf(".admin-calendar-title")[0];
  const marked = (name: string) => textsOf(`.admin-calendar-day.${name}`);
  type User = Awaited<ReturnType<typeof open>>["user"];
  /** Its code comes with the first press. */
  const pressCustom = async (user: User) => {
    await user.click(custom());
    await screen.findByRole("dialog");
  };
  const openCalendar = async () => {
    const { user } = await open();
    await pressCustom(user);
    return user;
  };

  it("opens beside its button and takes the keyboard", async () => {
    const user = await openCalendar();
    expect(custom()).toHaveAttribute("aria-expanded", "true");
    expect(dialog().parentElement?.parentElement).toBe(document.body);
    expect(month()).toBe("June 2026");
    expect(summary()).toBe("Select start date");
    // Today is June 17th, a Wednesday. The month begins on a Monday.
    expect(day("2026-06-17")).toHaveFocus();
    expect(day("2026-06-17")).toHaveAccessibleName("Wednesday, June 17, 2026");
    expect(all(".admin-calendar-spacer")).toHaveLength(1);
    expect(all(".admin-calendar-day")).toHaveLength(30);
    expect(marked("is-today")).toEqual(["17"]);
    expect(marked("is-disabled")).toHaveLength(13);
    expect(button("Apply")).toBeDisabled();
    // Tab stays in it: from the last control to the first one.
    act(() => button("Cancel").focus());
    await user.tab();
    expect(button("Previous month")).toHaveFocus();
    expect(document.querySelector("main")?.closest("[inert]")).not.toBeNull();
  });

  it.each(["{Escape}", "Cancel", "the backdrop"])("closes on %s, and chooses nothing", async (how) => {
    const user = await openCalendar();
    forget();
    await user.click(day("2026-06-01"));
    await user.click(day("2026-06-10"));
    if (how === "{Escape}") await user.keyboard(how);
    else await user.click(how === "Cancel" ? button("Cancel") : (all(".admin-calendar-backdrop")[0] as Element));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(custom()).toHaveFocus();
    expect(custom()).toHaveAttribute("aria-expanded", "false");
    expect(custom()).toHaveTextContent("Custom");
    expect(reportAsked()).toEqual([]);
    await pressCustom(user);
    expect(summary()).toBe("Select start date");
  });

  it("chooses a period by its two ends", async () => {
    answerReport({ locations: refuse(422) });
    const user = await openCalendar();
    await user.click(day("2026-06-03"));
    expect(summary()).toBe("From Jun 3 · Select end date");
    expect(day("2026-06-03")).toHaveAttribute("aria-pressed", "true");
    expect(button("Apply")).toBeDisabled();
    await user.hover(day("2026-06-06"));
    expect(marked("is-in-range")).toEqual(["4", "5"]);
    await user.click(day("2026-06-12"));
    expect(summary()).toBe("Jun 3 – Jun 12 (10 days)");
    expect([marked("is-selected-start"), marked("is-selected-end")]).toEqual([["3"], ["12"]]);
    expect(marked("is-in-range")).toHaveLength(8);

    forget();
    await user.click(button("Apply"));
    expect(screen.queryByRole("dialog")).toBeNull();
    const dates = "start_date=2026-06-03&end_date=2026-06-12";
    expect(reportAsked()).toEqual(["funnel", "llm", "locations", "overview"].map((part) => `${part}?${dates}`));
    expect(custom()).toHaveTextContent("Jun 3 – Jun 12");
    expect(custom()).toHaveFocus();
    expect(pressed()).toEqual(["Jun 3 – Jun 12"]);
    expect(card("Visitors by city")).toHaveTextContent(
      "City counts are shown for the preset windows, not a custom range.",
    );
    expect(within(card("Visitors by city")).queryByRole("button")).toBeNull();

    // It begins with that period the next time.
    await pressCustom(user);
    expect(summary()).toBe("Jun 3 – Jun 12 (10 days)");
    expect(day("2026-06-03")).toHaveFocus();
    // And a preset ends it.
    await user.keyboard("{Escape}");
    await user.click(button("30 days"));
    expect(custom()).toHaveTextContent("Custom");
    expect(pressed()).toEqual(["30 days"]);
  });

  it("begins again after a whole period, and before an earlier start", async () => {
    const user = await openCalendar();
    await user.click(day("2026-06-10"));
    await user.click(day("2026-06-08"));
    expect(summary()).toBe("From Jun 8 · Select end date");
    await user.click(day("2026-06-08"));
    expect(summary()).toBe("Jun 8 (1 day)");
    await user.click(day("2026-06-09"));
    expect(summary()).toBe("From Jun 9 · Select end date");
  });

  it("explains that a few days are too short for cities", async () => {
    answerReport({ locations: refuse(422) });
    const user = await openCalendar();
    await user.click(day("2026-06-10"));
    await user.click(day("2026-06-12"));
    await user.click(button("Apply"));
    expect(card("Visitors by city")).toHaveTextContent("City counts are shown for windows of 7 days or more.");
  });

  it("goes through the months up to this one", async () => {
    const user = await openCalendar();
    expect(button("Next month")).toBeDisabled();
    await user.click(button("Previous month"));
    expect(month()).toBe("May 2026");
    expect(all(".admin-calendar-day")).toHaveLength(31);
    for (let count = 0; count < 5; count++) await user.click(button("Previous month"));
    expect(month()).toBe("December 2025");
    for (let count = 0; count < 6; count++) await user.click(button("Next month"));
    expect(month()).toBe("June 2026");
    // The button that it was on is off now.
    expect(button("Previous month")).toHaveFocus();
  });

  it("offers no more days than the server reports on", async () => {
    const user = await openCalendar();
    for (let count = 0; count < 12; count++) await user.click(button("Previous month"));
    await user.click(day("2025-06-17"));
    for (let count = 0; count < 12; count++) await user.click(button("Next month"));
    expect(day("2026-06-17")).toBeDisabled();
    await user.click(day("2026-06-16"));
    expect(summary()).toBe("Jun 17, 2025 – Jun 16, 2026 (365 days)");
    // The days after it can be a start again.
    expect(day(daysAgo(0))).toBeEnabled();
  });

  it("goes back to the last 30 days", async () => {
    const user = await openCalendar();
    await user.click(day("2026-06-01"));
    await user.click(day("2026-06-10"));
    await user.click(button("Apply"));
    await pressCustom(user);
    forget();
    await user.click(button("Reset"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pressed()).toEqual(["30 days"]);
    expect(reportAsked()).toHaveLength(4);
  });

  describe("stands", () => {
    const placed = async (button: Partial<DOMRect>, height: number) => {
      const { user } = await open();
      custom().getBoundingClientRect = () => button as DOMRect;
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: height });
      try {
        await pressCustom(user);
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
      }
      const { top, left, width } = dialog().style;
      return [top, left, width].map(parseFloat);
    };

    // The window is 1024 by 768 here.
    it("below its button, their right sides in line", async () => {
      expect(await placed({ top: 200, bottom: 230, right: 900 }, 360)).toEqual([238, 580, 320]);
    });

    it("above it where there is no room below", async () => {
      expect(await placed({ top: 500, bottom: 530, right: 1020 }, 360)).toEqual([132, 692, 320]);
    });

    it("in the window where there is room on neither side", async () => {
      expect(await placed({ top: 300, bottom: 330, right: 200 }, 500)).toEqual([256, 12, 320]);
    });

    it("from the top of a window that is lower than it is", async () => {
      expect(await placed({ top: 300, bottom: 330, right: 200 }, 900)).toEqual([12, 12, 320]);
      expect(dialog()).toHaveStyle({ overflowY: "auto" });
    });
  });
});
