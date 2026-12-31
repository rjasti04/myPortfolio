/**
 * Overview (R14), ported from `frontend/tests/admin-overview.test.js`: the panels each
 * account holds and no others, each loading, failing and retrying on its own, and only the
 * latest window painting.
 */
import { fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ClientErrorGroup } from "@/api/types";
import { toIsoDate } from "@/domain/window";
import { superuser } from "../stand-in";
import { heading, later, open, screen, settle, status, waitFor } from "./page";

const today = () => new Date().toISOString().slice(0, 10);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const FIXTURES = {
  overview: () => ({
    window_days: 30,
    sessions: 12,
    distinct_ips: 9,
    active_sessions: 1,
    devices: [
      { device: "desktop", count: 8 },
      { device: "mobile", count: 4 },
    ],
    event_types: [
      { type: "page_view", count: 40 },
      { type: "click", count: 12 },
    ],
    // Today, as the UTC day the chart counts by: a fixed date would age out of the window.
    daily_events: [{ day: today(), count: 20 }],
  }),
  funnel: () => ({
    window_days: 30,
    total_hits: 40,
    steps: [{ path: "/#resume", hits: 25, sessions: 8, share: 0.62 }],
    transitions: [{ from: "/#resume", to: "/#contact", weight: 6 }],
  }),
  locations: () => ({
    window_days: 30,
    total_visitors: 9,
    located_visitors: 7,
    locations: [
      {
        city: "Charlotte",
        region: "North Carolina",
        country: "United States",
        country_code: "US",
        visitors: 4,
        sessions: 6,
      },
      { city: null, region: "Virginia", country: "United States", country_code: "US", visitors: 2, sessions: 2 },
      // GeoJS's answer is third-party text.
      {
        city: "<b>Paris</b>",
        region: "Ile-de-France",
        country: "France",
        country_code: "FR",
        visitors: 1,
        sessions: 1,
      },
    ],
  }),
  llm: () => ({
    window_days: 30,
    turns: 20,
    input_tokens: 5000,
    output_tokens: 1800,
    cache_read_tokens: 400,
    cache_creation_tokens: 100,
    cache_hits: 15,
    cache_hit_rate: 0.75,
    mean_latency_ms: 812.4,
    by_model: [{ model_id: "test-model", turns: 20, input_tokens: 5000, output_tokens: 1800 }],
  }),
  errors: () => ({
    total: 9,
    groups: [
      {
        name: "TypeError",
        message: "Cannot read properties of null (reading 'x')",
        path: "/#resume",
        count: 7,
        sessions: 3,
        last_seen: minutesAgo(5),
        stack_head: "TypeError: x\n    at render (main.js:1:2)",
      },
      {
        name: "Error",
        message: "Load failed",
        path: "/",
        count: 2,
        sessions: 1,
        last_seen: minutesAgo(0),
        stack_head: "",
      },
    ] satisfies ClientErrorGroup[],
  }),
};

type Panel = keyof typeof FIXTURES;
const route = (panel: Panel) => `GET /admin/analytics/${panel}`;

/** Every panel answers its fixture, with `patch` laid over the named ones. */
const allPanels = (patch: Partial<Record<Panel, unknown>> = {}) =>
  Object.fromEntries(
    (Object.keys(FIXTURES) as Panel[]).map((panel) => [route(panel), patch[panel] ?? FIXTURES[panel]()]),
  );

const analytics = (sent: { route: string }[]) =>
  sent.filter(({ route: asked }) => asked.startsWith("GET /admin/")).map(({ route: asked }) => asked);

/** A panel, by the start of its name: the name also carries its meta. */
const panel = (name: string) => screen.getByRole("region", { name: new RegExp(`^${name}`) });
const findPanel = (name: string) => screen.findByRole("region", { name: new RegExp(`^${name}`) });

/** A headline figure, by its label. */
const figure = (label: string) => {
  const name = screen
    .getAllByText(label, { selector: "span" })
    .find((node) => node.closest("#content") && !node.closest("section"));
  if (!name?.parentElement) throw new Error(`No figure ${label}`);
  return name.parentElement;
};

/** Opens Overview as the admin, unless told otherwise, and waits for the headline figures. */
async function overview(answers = allPanels(), options?: Parameters<typeof open>[2]) {
  const page = await open("/", answers, options);
  await heading("Overview");
  return page;
}

/** Picks a custom range through the window picker. */
async function pickRange(user: ReturnType<typeof userEvent.setup>, days: number) {
  const end = new Date();
  const start = new Date(end.getTime() - (days - 1) * 86_400_000);
  await user.click(screen.getByRole("button", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("From"), { target: { value: toIsoDate(start) } });
  fireEvent.change(screen.getByLabelText("To"), { target: { value: toIsoDate(end) } });
  await user.click(screen.getByRole("button", { name: "Apply" }));
}

describe("Overview", () => {
  it("paints every panel for the admin, headline figures first", async () => {
    const { sent } = await overview();
    await screen.findByText("812 ms");
    const titles = screen.getAllByRole("heading", { level: 2 }).map((node) => node.firstChild?.textContent);
    expect(titles).toEqual([
      "Traffic",
      "Client errors",
      "Event mix",
      "Devices",
      "Where visitors go",
      "Visitors by city",
      "AI usage",
    ]);
    expect(within(figure("Sessions")).getByText("12")).toBeInTheDocument();
    expect(within(figure("Distinct IPs")).getByText("9")).toBeInTheDocument();
    expect(within(figure("Live now")).getByText("1")).toBeInTheDocument();
    expect(within(figure("Events")).getByText("52")).toBeInTheDocument();
    expect(figure("Events")).toHaveTextContent("4.3 per session");
    expect(panel("Where visitors go")).toHaveTextContent("/#resume");
    expect(panel("Where visitors go")).toHaveTextContent("62% · then /#contact");
    expect(panel("Where visitors go")).toHaveTextContent("40 page events");
    expect(panel("AI usage")).not.toHaveTextContent("Cache hit rate");
    expect(panel("AI usage")).toHaveTextContent("Amazon Bedrock");
    expect(analytics(sent).sort()).toEqual((Object.keys(FIXTURES) as Panel[]).map(route).sort());
  });

  it("names the population the Distinct IPs figure counts", async () => {
    await overview();
    await screen.findByText("All sessions, signed in or not");
  });

  it("asks the overview route alone to compare, every panel for the same window", async () => {
    const { to, sent, user } = await overview();
    await screen.findByText("812 ms");
    const [asked] = to(route("overview"));
    expect(asked?.query.get("compare")).toBe("true");
    expect(asked?.query.get("days")).toBe("30");
    expect(sent.filter(({ query }) => query.has("compare"))).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "90 days" }));
    await waitFor(() => expect(sent.filter(({ query }) => query.get("days") === "90")).toHaveLength(5));
  });

  it("puts a change on Sessions, Distinct IPs and Events, never on Live now", async () => {
    const answers = allPanels({
      overview: { ...FIXTURES.overview(), previous: { sessions: 10, distinct_ips: 0, events: 52 } },
    });
    await overview(answers);
    expect(await screen.findByText("+20% vs previous 30 days")).toBeInTheDocument();
    expect(figure("Sessions")).toHaveTextContent("+20% vs previous 30 days");
    expect(figure("Distinct IPs")).toHaveTextContent("New");
    expect(figure("Events")).toHaveTextContent("No change");
    expect(figure("Live now")).not.toHaveTextContent(/vs previous|New|No change/);
  });

  it("shows no change at all when the answer has no previous window", async () => {
    await overview();
    await screen.findByText("812 ms");
    expect(screen.queryByText(/vs previous/)).toBeNull();
  });

  it('says "previous period" for a custom range, and asks for its city counts as well', async () => {
    const answers = allPanels({
      overview: { ...FIXTURES.overview(), previous: { sessions: 24, distinct_ips: 9, events: 52 } },
    });
    const { user, to } = await overview(answers);
    await screen.findByText(/vs previous 30 days/);
    await pickRange(user, 14);
    expect(await screen.findByText("\u221250% vs previous period")).toBeInTheDocument();
    await waitFor(() => expect(to(route("locations")).some(({ query }) => query.has("start_date"))).toBe(true));
    const places = panel("Visitors by city");
    await within(places).findByText("Charlotte");
    expect(places).toHaveTextContent("7 of 9 located");
  });

  it("explains a refused custom range with the live sentence and no Retry", async () => {
    const { user } = await overview(allPanels({ locations: status(422) }));
    // The same status over the 30-day window is a real failure, with Retry.
    const places = await findPanel("Visitors by city");
    await within(places).findByRole("button", { name: "Retry" });
    await pickRange(user, 14);
    await waitFor(() =>
      expect(panel("Visitors by city")).toHaveTextContent(
        "City counts are shown for the preset windows, not a custom range.",
      ),
    );
    expect(within(panel("Visitors by city")).queryByRole("button")).toBeNull();
    expect(within(panel("Visitors by city")).queryByRole("alert")).toBeNull();
  });

  it("explains a refused window too short for city counts instead of failing it", async () => {
    const { user, to } = await overview(allPanels({ locations: status(422) }));
    await screen.findByText("812 ms");
    await pickRange(user, 3);
    await waitFor(() =>
      expect(panel("Visitors by city")).toHaveTextContent("City counts are shown for windows of 7 days or more."),
    );
    expect(within(panel("Visitors by city")).queryByRole("button")).toBeNull();
    expect(to(route("locations")).some(({ query }) => query.get("end_date") !== null)).toBe(true);
  });

  it("reports any other city failure as the panel's own, with Retry, even over a custom range", async () => {
    const { user, routes, to } = await overview(allPanels({ locations: status(500) }));
    await screen.findByText("812 ms");
    await pickRange(user, 3);
    const places = panel("Visitors by city");
    const failure = await within(places).findByRole("alert");
    expect(failure).toHaveTextContent("Could not load this panel.");
    expect(places).not.toHaveTextContent("City counts are shown");

    routes[route("locations")] = FIXTURES.locations();
    const asked = to(route("locations")).length;
    await user.click(within(failure).getByRole("button", { name: "Retry" }));
    await within(panel("Visitors by city")).findByText("Charlotte");
    expect(to(route("locations"))).toHaveLength(asked + 1);
  });

  it("makes Distinct IPs open Visitors only for an account that may", async () => {
    const answers = {
      ...allPanels(),
      "GET /admin/analytics/ip-activity": {
        window_days: 30,
        total_events: 0,
        total_ips: 0,
        offset: 0,
        limit: 25,
        sort: "last_seen",
        items: [],
      },
    };
    const { user } = await overview(answers);
    const button = await screen.findByRole("button", { name: /^Distinct IPs.*Open the Visitors tab$/ });
    expect(screen.getAllByRole("button", { name: /Open the Visitors tab/ })).toHaveLength(1);
    await user.click(button);
    const title = await heading("Visitors");
    await waitFor(() => expect(title).toHaveFocus());
  });

  it("keeps Distinct IPs a plain figure for an account without Visitors", async () => {
    await overview(allPanels(), { account: superuser(["owner_analytics"]) });
    await screen.findByText("All sessions, signed in or not");
    expect(screen.queryByRole("button", { name: /Distinct IPs/ })).toBeNull();
  });

  it("draws the trend as one keyboard stop that reads each day out", async () => {
    const { user } = await overview();
    const plot = await screen.findByRole("group", { name: /^Events per day, .+ in total/ });
    expect(plot).toHaveAttribute("aria-roledescription", "chart");
    expect(plot).toHaveAttribute("tabindex", "0");
    expect(panel("Traffic")).toHaveTextContent("Events per day");
    expect(panel("Traffic")).toHaveTextContent("Today");
    plot.focus();
    await user.keyboard("{Home}");
    expect(panel("Traffic").querySelector("[aria-live]")).toHaveTextContent(/: \d+ events?$/);
  });

  it("splits sessions by device, the leader in large", async () => {
    await overview();
    const devices = await findPanel("Devices");
    await waitFor(() => expect(devices).toHaveTextContent("67%of sessions on desktop"));
    const legend = within(devices)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(legend).toEqual(["desktop867%", "mobile433%"]);
  });

  it("writes a place name from GeoJS as text, and counts visitors per place", async () => {
    const { container } = await overview();
    const places = await findPanel("Visitors by city");
    await within(places).findByText("Charlotte");
    expect(container.querySelector("b")).toBeNull();
    const rows = within(places)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Charlotte4North Carolina, United States · 6 sessions",
      "Virginia2United States · 2 sessions",
      "<b>Paris</b>1Ile-de-France, France · 1 session",
    ]);
    expect(within(places).getByText("Charlotte")).toHaveAttribute("title", "Charlotte, North Carolina, United States");
    expect(places).toHaveTextContent("7 of 9 located");
    expect(places).toHaveTextContent("2 visitors have no stored location yet.");
  });

  it("shows an empty state rather than bars when no visitor has a place", async () => {
    await overview(
      allPanels({ locations: { window_days: 30, total_visitors: 5, located_visitors: 0, locations: [] } }),
    );
    const places = await findPanel("Visitors by city");
    await within(places).findByText("None of this window's visitors has a stored location yet.");
    expect(places).toHaveTextContent("0 of 5 located");
    expect(within(places).queryByRole("listitem")).toBeNull();
  });

  it("reports a failed panel under its own title, leaves the others, and retries it alone", async () => {
    const { routes, to, user } = await overview(allPanels({ llm: status(500) }));
    const ai = await findPanel("AI usage");
    expect(await within(ai).findByRole("alert")).toHaveTextContent("Could not load this panel.");
    expect(panel("Event mix")).toHaveTextContent("Page views");
    expect(panel("Client errors")).toHaveTextContent("Load failed");

    routes[route("llm")] = FIXTURES.llm();
    await user.click(within(ai).getByRole("button", { name: "Retry" }));
    await within(ai).findByText("812 ms");
    expect(within(ai).queryByRole("alert")).toBeNull();
    expect(to(route("llm"))).toHaveLength(2);
    expect(to(route("overview"))).toHaveLength(1);
  });

  it("says in one line that it has updated, rather than reading every figure out again", async () => {
    // Overview was one live region: a refresh read the whole page out.
    const { user } = await overview();
    await screen.findByText("812 ms");
    expect(document.querySelector("#content [aria-live]:not(figure *)")).toBeNull();
    const said = () => screen.getAllByRole("status").find((node) => node.classList.contains("sr-only"));
    await waitFor(() => expect(said()).toHaveTextContent(/^Overview updated$/));

    await user.click(screen.getByRole("button", { name: "Refresh this tab" }));
    await waitFor(() => expect(said()).toHaveTextContent(/^Overview updated$/));
  });

  it("says Couldn't load on the figures when the overview fails, never zeroes", async () => {
    await overview(allPanels({ overview: status(500) }));
    await waitFor(() => expect(screen.getAllByText("Couldn't load")).toHaveLength(4));
    expect(within(figure("Sessions")).getByText("—")).toBeInTheDocument();
    for (const name of ["Traffic", "Devices", "Event mix"]) {
      expect(within(panel(name)).getByRole("alert")).toHaveTextContent("Could not load this panel.");
    }
    await within(panel("AI usage")).findByText("812 ms");
  });

  it("paints only the latest window when an earlier one answers last", async () => {
    const slow = later<void>();
    const answers = {
      ...allPanels(),
      [route("overview")]: async ({ query }: { query: URLSearchParams }) => {
        const days = Number(query.get("days"));
        if (days === 90) await slow.answer;
        return { ...FIXTURES.overview(), sessions: 1000 + days };
      },
    };
    const { user } = await overview(answers);
    await screen.findByText("1,030");
    await user.click(screen.getByRole("button", { name: "90 days" }));
    await user.click(screen.getByRole("button", { name: "7 days" }));
    await screen.findByText("1,007");
    slow.give();
    await settle();
    expect(screen.getByText("1,007")).toBeInTheDocument();
    expect(screen.queryByText("1,090")).toBeNull();
  });

  it("does not page a card that fits, and pages one that does not, five at a time", async () => {
    const many = Array.from({ length: 7 }, (_, index) => ({ type: `event_${index + 1}`, count: (7 - index) * 10 }));
    const { user } = await overview(allPanels({ overview: { ...FIXTURES.overview(), event_types: many } }));
    const mix = await findPanel("Event mix");
    await within(mix).findByText("event_1");
    expect(within(panel("Where visitors go")).queryByRole("navigation")).toBeNull();

    const labels = () =>
      within(mix)
        .getAllByRole("listitem")
        .map((item) => item.firstChild?.firstChild?.textContent);
    expect(mix).toHaveTextContent("1–5 of 7");
    expect(labels()).toEqual(["event_1", "event_2", "event_3", "event_4", "event_5"]);
    expect(within(mix).getByRole("button", { name: "Previous events" })).toBeDisabled();

    await user.click(within(mix).getByRole("button", { name: "Next events" }));
    expect(mix).toHaveTextContent("6–7 of 7");
    expect(labels()).toEqual(["event_6", "event_7"]);
    expect(within(mix).getByRole("button", { name: "Next events" })).toBeDisabled();

    await user.click(within(mix).getByRole("button", { name: "Previous events" }));
    expect(labels()).toEqual(["event_1", "event_2", "event_3", "event_4", "event_5"]);
  });

  it("lists client error groups with counts, sessions and the window total", async () => {
    await overview();
    const errors = await findPanel("Client errors");
    await within(errors).findByText("Load failed");
    expect(errors).toHaveTextContent("9 errors");
    const [first, second] = within(errors).getAllByRole("listitem");
    if (!first || !second) throw new Error("two groups");
    expect(first).toHaveTextContent("Cannot read properties of null (reading 'x')");
    expect(within(first).getByText("TypeError · /#resume")).toBeInTheDocument();
    expect(first).toHaveTextContent("7 occurrences");
    expect(first).toHaveTextContent("3 sessions · last seen 5 min ago");
    expect(first.querySelector("time[datetime]")).not.toBeNull();
    expect(second).toHaveTextContent("1 session · last seen just now");

    const stack = first.querySelector("details");
    expect(stack).not.toHaveAttribute("open");
    expect(within(first).getByText("Stack trace")).toBeInTheDocument();
    expect(first.querySelector("pre")?.textContent).toBe("TypeError: x\n    at render (main.js:1:2)");
    expect(second.querySelector("pre")).toBeNull();
    expect(second).toHaveTextContent("No stack was recorded.");
  });

  it("keeps an HTML payload in an error group as text", async () => {
    const payload = '<img src=x onerror="window.__pwned=1">';
    const group = {
      name: "<b>Boom</b>",
      message: payload,
      path: "/<script>",
      count: 1,
      sessions: 1,
      last_seen: minutesAgo(0),
      stack_head: payload,
    };
    const { container } = await overview(allPanels({ errors: { total: 1, groups: [group] } }));
    const errors = await findPanel("Client errors");
    await within(errors).findByText("<b>Boom</b> · /<script>");
    expect(within(errors).getAllByText(payload)).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
    expect(errors.querySelector("b, script")).toBeNull();
    expect(errors.querySelector("pre")?.textContent).toBe(payload);
    expect(within(errors).getByText("<b>Boom</b> · /<script>")).toBeInTheDocument();
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("shows an empty state when the window has no client errors", async () => {
    await overview(allPanels({ errors: { total: 0, groups: [] } }));
    const errors = await findPanel("Client errors");
    await within(errors).findByText("No client errors in this window.");
    expect(errors).toHaveTextContent("0 errors");
  });

  it("pages a long error list five groups at a time", async () => {
    const groups = Array.from({ length: 12 }, (_, index) => ({
      name: "Error",
      message: `failure ${index + 1}`,
      path: "/",
      count: 12 - index,
      sessions: 1,
      last_seen: minutesAgo(0),
      stack_head: "Error",
    }));
    const { user } = await overview(allPanels({ errors: { total: 78, groups } }));
    const errors = await findPanel("Client errors");
    await within(errors).findByText("failure 1");
    const messages = () =>
      within(errors)
        .getAllByText(/^failure \d+$/)
        .map((node) => node.textContent);
    expect(messages()).toEqual(["failure 1", "failure 2", "failure 3", "failure 4", "failure 5"]);
    await user.click(within(errors).getByRole("button", { name: "Next errors" }));
    expect(messages()[0]).toBe("failure 6");
  });

  it("lists every model's turns and tokens at once, as live, with no pager", async () => {
    const byModel = Array.from({ length: 6 }, (_, index) => ({
      model_id: `us.anthropic.model-${index + 1}-v1:0`,
      turns: 10 - index,
      input_tokens: 100,
      output_tokens: 50,
    }));
    await overview(allPanels({ llm: { ...FIXTURES.llm(), by_model: byModel } }));
    const ai = await findPanel("AI usage");
    await within(ai).findByText("model-1");
    expect(within(ai).getByText("model-1")).toHaveAttribute("title", "us.anthropic.model-1-v1:0");
    expect(within(ai).getByText("model-6")).toBeInTheDocument();
    const rows = within(ai).getAllByRole("row").slice(1, -1);
    expect(rows).toHaveLength(6);
    const cells = rows.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent));
    expect(cells).toEqual(byModel.map(({ turns }) => [String(turns), "100", "50"]));
    expect(within(ai).queryByRole("navigation")).toBeNull();
    expect(ai).toHaveTextContent("Input tokens");
    expect(ai).toHaveTextContent("5,000");
  });

  it("asks a client error report holder for the errors alone, and draws no figures", async () => {
    const { sent } = await overview(allPanels(), { account: superuser(["client_errors"]) });
    await within(await findPanel("Client errors")).findByText("Load failed");
    await settle();
    expect(analytics(sent)).toEqual([route("errors")]);
    expect(screen.queryByText("Sessions")).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
  });

  it("asks an owner analytics holder for the four aggregates, never the errors", async () => {
    const { sent } = await overview(allPanels(), { account: superuser(["owner_analytics"]) });
    await screen.findByText("812 ms");
    await settle();
    expect(analytics(sent).sort()).toEqual(
      ["funnel", "llm", "locations", "overview"].map((key) => route(key as Panel)),
    );
    expect(screen.queryByRole("region", { name: /^Client errors/ })).toBeNull();
  });

  it("never asks a visitor IP activity holder for Overview at all", async () => {
    const { sent } = await open(
      "/",
      {
        "GET /admin/analytics/ip-activity": {
          window_days: 30,
          total_events: 0,
          total_ips: 0,
          offset: 0,
          limit: 25,
          sort: "last_seen",
          items: [],
        },
      },
      { account: superuser(["visitor_ips"]) },
    );
    await heading("Visitors");
    await settle();
    expect(analytics(sent)).toEqual(["GET /admin/analytics/ip-activity"]);
  });
});
