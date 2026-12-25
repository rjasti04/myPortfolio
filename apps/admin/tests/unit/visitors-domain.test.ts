/** Visitors' rules, ported from `frontend/js/admin-visitors.js` and its test. */
import { describe, expect, it } from "vitest";
import {
  CAVEATS,
  CAVEATS_TITLE,
  COLUMNS,
  deviceChip,
  ipActivityPath,
  isSort,
  locationText,
  PAGE_SIZE,
  PREFIX_PATTERN,
  SORTS,
  visitorsCaption,
  visitorsEmpty,
  visitorsMeta,
  visitorsTitle,
} from "@/domain/visitors";

const query = (path: string) => new URL(path, "https://rjasti.com/api/");

describe("the Visitors route", () => {
  it("asks for one page of a rolling window, in the old page's order", () => {
    const path = ipActivityPath(30, { sort: "last_seen", offset: 0, q: "" });
    expect(path).toBe("/admin/analytics/ip-activity?sort=last_seen&offset=0&limit=25&days=30");
    expect(query(path).searchParams.has("q")).toBe(false);
  });

  it("asks for a custom range by its two dates, with the prefix", () => {
    const path = ipActivityPath(
      { startDate: "2026-09-01", endDate: "2026-09-14" },
      { sort: "events", offset: 25, q: "203.0." },
    );
    const asked = query(path).searchParams;
    expect(asked.get("start_date")).toBe("2026-09-01");
    expect(asked.get("end_date")).toBe("2026-09-14");
    expect(asked.has("days")).toBe(false);
    expect(asked.get("q")).toBe("203.0.");
    expect(asked.get("offset")).toBe("25");
    expect(asked.get("sort")).toBe("events");
  });

  it("pages 25 addresses at a time", () => {
    expect(PAGE_SIZE).toBe(25);
  });

  it("takes the route's own prefix pattern", () => {
    const prefix = new RegExp(`^${PREFIX_PATTERN}$`);
    expect(prefix.test("203.0.113")).toBe(true);
    expect(prefix.test("2001:db8::")).toBe(true);
    expect(prefix.test("203.0.113.0/24")).toBe(false);
  });
});

describe("the Visitors words", () => {
  it("has the old page's sorts and columns, in order", () => {
    expect(SORTS).toEqual([
      ["last_seen", "Latest activity"],
      ["first_seen", "Newest addresses"],
      ["sessions", "Most sessions"],
      ["events", "Most events"],
    ]);
    expect(isSort("events")).toBe(true);
    expect(isSort("email")).toBe(false);
    expect(COLUMNS.map((column) => column.label)).toEqual([
      "IP address",
      "Location",
      "First seen",
      "Last seen",
      "Sessions",
      "Events",
      "Sign-ins",
      "Devices",
    ]);
  });

  it("has the old page's five caveats", () => {
    expect(CAVEATS_TITLE).toBe("How to read these figures");
    expect(CAVEATS).toHaveLength(5);
    expect(CAVEATS[0]).toMatch(/^One address is not one person/);
    expect(CAVEATS[4]).toMatch(/^Locations are approximate/);
  });

  it("names the table's population: anonymous sessions only", () => {
    expect(visitorsMeta({ total_ips: 3, total_events: 48 })).toBe("3 addresses · anonymous sessions only · 48 events");
    expect(visitorsMeta({ total_ips: 1, total_events: 1200 })).toBe(
      "1 address · anonymous sessions only · 1,200 events",
    );
    expect(visitorsCaption(30)).toBe("Visitor IP addresses, last 30 days");
  });

  it("says what a search found, or did not", () => {
    expect(visitorsTitle("")).toBe("Visitor addresses");
    expect(visitorsTitle("203.0.")).toBe("Addresses starting 203.0.");
    expect(visitorsEmpty("")).toBe("No sessions in this window.");
    expect(visitorsEmpty("203.0.")).toBe("No address with that prefix opened a session in this window.");
  });

  it("writes a location and the devices", () => {
    expect(
      locationText({ city: "Milton Keynes", region: "England", country: "United Kingdom", country_code: "GB" }),
    ).toBe("Milton Keynes, England, United Kingdom");
    expect(locationText({ city: null, region: "", country: null, country_code: null })).toBe("");
    expect(locationText(null)).toBe("");
    expect(deviceChip({ device: "desktop", count: 2 })).toBe("desktop ×2");
  });
});
