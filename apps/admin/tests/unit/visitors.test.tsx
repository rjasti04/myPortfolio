/**
 * Visitors (R15), ported from `frontend/tests/admin-visitors.test.js`: one row per address,
 * the old page's sorts, columns and caveats, 25 a page, and nothing that links an address to an
 * account.
 */
import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { IpActivityItem } from "@/api/types";
import { superuser } from "../stand-in";
import { heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const ROUTE = "GET /admin/analytics/ip-activity";

const row = (patch: Partial<IpActivityItem> = {}): IpActivityItem => ({
  ip_address: "203.0.113.8",
  first_seen_at: "2026-09-01T10:00:00Z",
  last_seen_at: "2026-09-27T10:00:00Z",
  is_new: false,
  sessions: 3,
  live: false,
  devices: [
    { device: "desktop", count: 2 },
    { device: "mobile", count: 1 },
  ],
  events: 12,
  share: 0.25,
  sign_ins: 2,
  last_sign_in_at: "2026-09-26T10:00:00Z",
  is_loopback: false,
  ...patch,
});

const page = (items: IpActivityItem[], patch = {}) => ({
  window_days: 30,
  total_events: 48,
  total_ips: items.length,
  offset: 0,
  limit: 25,
  sort: "last_seen",
  items,
  ...patch,
});

async function visitors(answer: unknown, account = superuser(["visitor_ips"])) {
  const view = await open("/visitors", { [ROUTE]: answer }, { account });
  await heading("Visitors");
  return view;
}

/** Each body row, as `{ column: text }`. */
function rows(): Record<string, string>[] {
  const table = screen.getByRole("table");
  const headers = within(table)
    .getAllByRole("columnheader")
    .map((cell) => cell.textContent ?? "");
  return [...table.querySelectorAll("tbody tr")].map((tr) =>
    Object.fromEntries([...tr.children].map((cell, index) => [headers[index], cell.textContent?.trim() ?? ""])),
  );
}

const asked = (sent: Sent[]) => sent.filter(({ route }) => route === ROUTE);

describe("Visitors", () => {
  it("lists each address in full, with its figures and tags", async () => {
    const { sent } = await visitors(
      page([
        row(),
        row({ ip_address: "198.51.100.4", is_new: true, live: true, sign_ins: 0, last_sign_in_at: null }),
        row({ ip_address: "127.0.0.1", is_loopback: true }),
      ]),
    );
    await screen.findByRole("table");

    const [request] = asked(sent);
    expect(request?.query.get("days")).toBe("30");
    expect(request?.query.get("sort")).toBe("last_seen");
    expect(request?.query.get("offset")).toBe("0");
    expect(request?.query.get("limit")).toBe("25");
    expect(request?.query.has("q")).toBe(false);

    const [first, second, third] = rows();
    expect(first?.["IP address"]).toBe("203.0.113.8");
    expect(first?.Sessions).toBe("3");
    expect(first?.Events).toMatch(/^12.*25\.0%$/);
    expect(first?.["Sign-ins"]).toMatch(/^2last /);
    expect(first?.Devices).toBe("desktop ×2mobile ×1");
    expect(second?.["IP address"]).toMatch(/^198\.51\.100\.4.*Live.*New/);
    expect(second?.["Sign-ins"]).toBe("—");
    expect(third?.["IP address"]).toMatch(/Proxy/);
    expect(screen.getByRole("table", { name: "Visitor IP addresses, last 30 days" })).toBeInTheDocument();
    // The population is narrower than Overview's Distinct IPs: every session, signed in or not.
    expect(screen.getByRole("region", { name: /^Visitor addresses/ })).toHaveTextContent(
      "3 addresses · anonymous sessions only · 48 events",
    );
  });

  it("has the old page's columns and caveats, and nothing that names an account", async () => {
    const { sent } = await visitors(page([row()]));
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["IP address", "Location", "First seen", "Last seen", "Sessions", "Events", "Sign-ins", "Devices"]);
    const caveats = screen.getByText("How to read these figures").closest("details");
    expect(caveats).not.toBeNull();
    expect(caveats?.querySelectorAll("li")).toHaveLength(5);
    expect(caveats).toHaveTextContent(/One address is not one person/);
    expect(table).not.toHaveTextContent(/@|user|account/i);
    expect(within(table).queryByRole("link")).toBeNull();
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me", ROUTE]);
  });

  it("shows an approximate location as plain text", async () => {
    const { container } = await visitors(
      page([
        row({ location: { city: "Milton Keynes", region: "England", country: "United Kingdom", country_code: "GB" } }),
        row({ ip_address: "198.51.100.4", location: null }),
        row({ ip_address: "192.0.2.1", location: { city: null, region: "", country: null, country_code: null } }),
        row({
          ip_address: "192.0.2.2",
          location: { city: "<img src=x onerror=alert(1)>", region: null, country: "France", country_code: "FR" },
        }),
      ]),
    );
    await screen.findByRole("table");
    expect(rows().map((cells) => cells.Location)).toEqual([
      "Milton Keynes, England, United Kingdom",
      "—",
      "—",
      "<img src=x onerror=alert(1)>, France",
    ]);
    expect(container.querySelector("tbody img")).toBeNull();
  });

  it("searches by prefix and sorts through the API, the search surviving the sort", async () => {
    const { sent, user } = await visitors(page([row()]));
    await screen.findByRole("table");
    await user.type(screen.getByRole("searchbox", { name: "Filter by IP address prefix" }), "203.0.");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(asked(sent).at(-1)?.query.get("q")).toBe("203.0."));
    await screen.findByRole("region", { name: /^Addresses starting 203\.0\./ });

    await user.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "events");
    await waitFor(() => expect(asked(sent).at(-1)?.query.get("sort")).toBe("events"));
    expect(asked(sent).at(-1)?.query.get("q")).toBe("203.0.");
  });

  it("says how many addresses arrived, in a line, rather than reading the table out", async () => {
    // The results were one live region: each page or search read the whole table out.
    await visitors(page([row(), row({ ip_address: "198.51.100.9" })]));
    const table = await screen.findByRole("table");
    expect(table.closest("[aria-live]")).toBeNull();
    await waitFor(() => expect(screen.getByText(/^2 addresses$/)).toHaveAttribute("role", "status"));
  });

  it("pages through the API, 25 at a time, and starts again for a new window", async () => {
    const answer = ({ query }: Sent) => {
      const offset = Number(query.get("offset"));
      return page([row({ ip_address: `203.0.113.${offset + 1}` })], { total_ips: 30, offset });
    };
    const { sent, user } = await visitors(answer);
    const pager = await screen.findByRole("navigation", { name: "addresses pages" });
    expect(pager).toHaveTextContent("1–25 of 30");

    await user.click(within(pager).getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(asked(sent).at(-1)?.query.get("offset")).toBe("25"));
    await screen.findByText("203.0.113.26");
    expect(screen.getByRole("navigation", { name: "addresses pages" })).toHaveTextContent("26–30 of 30");

    await user.click(screen.getByRole("button", { name: "7 days" }));
    await waitFor(() => expect(asked(sent).at(-1)?.query.get("days")).toBe("7"));
    expect(asked(sent).at(-1)?.query.get("offset")).toBe("0");
  });

  it("says so when nothing opened a session, or nothing matched", async () => {
    const { user } = await visitors(page([]));
    await screen.findByText("No sessions in this window.");
    expect(screen.queryByRole("table")).toBeNull();

    await user.type(screen.getByRole("searchbox", { name: "Filter by IP address prefix" }), "10.");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("No address with that prefix opened a session in this window.");
  });

  it("shows a failure with Retry rather than an empty table", async () => {
    const { routes, user } = await visitors(status(500));
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("Could not load this panel.");
    expect(screen.queryByRole("table")).toBeNull();

    routes[ROUTE] = page([row()]);
    await user.click(within(failure).getByRole("button", { name: "Retry" }));
    await screen.findByRole("table");
    expect(rows()).toHaveLength(1);
  });

  it("paints only the latest window when an earlier one answers last", async () => {
    const slow = later<void>();
    const answer = async ({ query }: Sent) => {
      const days = query.get("days");
      if (days === "90") await slow.answer;
      return page([row({ ip_address: `198.51.100.${days}` })]);
    };
    const { user } = await visitors(answer);
    await screen.findByText("198.51.100.30");
    await user.click(screen.getByRole("button", { name: "90 days" }));
    await user.click(screen.getByRole("button", { name: "7 days" }));
    await screen.findByText("198.51.100.7");
    slow.give();
    await settle();
    expect(screen.getByText("198.51.100.7")).toBeInTheDocument();
    expect(screen.queryByText("198.51.100.90")).toBeNull();
  });

  it("is the first tab of a superuser holding visitor IP activity alone", async () => {
    const { sent } = await open("/", { [ROUTE]: page([row()]) }, { account: superuser(["visitor_ips"]) });
    await heading("Visitors");
    await screen.findByRole("table");
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me", ROUTE]);
  });
});
