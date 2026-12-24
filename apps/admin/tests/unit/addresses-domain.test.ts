/** R12's rules without the page: every live address, and where it leads. */
import { describe, expect, it } from "vitest";
import { intoApp, movedTo, tabOf, tabPath } from "@/domain/addresses";
import { formatNumber, formatPercent, niceCeiling, plural, relativeTime, toDate, updatedText } from "@/domain/format";

const at = (pathname: string, hash = "", search = "") => movedTo({ pathname, search, hash });

describe("the live page's addresses", () => {
  it("lead each tab's fragment to its path", () => {
    expect(at("/", "#overview")).toBe("/");
    expect(at("/", "#visitors")).toBe("/visitors");
    expect(at("/", "#users")).toBe("/users");
    expect(at("/", "#inbox")).toBe("/inbox");
    expect(at("/", "#theme")).toBe("/theme");
    expect(at("/", "#logs")).toBe("/logs");
  });

  it("keep Logs' filters, and only Logs'", () => {
    expect(at("/", "#logs?service=httpd&level=ERROR")).toBe("/logs?service=httpd&level=ERROR");
    expect(at("/", "#logs?q=a?b")).toBe("/logs?q=a?b");
    expect(at("/", "#users?service=httpd")).toBe("/users");
  });

  it("lead admin.html and index.html in, with or without a tab", () => {
    expect(at("/admin.html")).toBe("/");
    expect(at("/admin.html", "#users")).toBe("/users");
    expect(at("/index.html", "#logs?level=WARNING")).toBe("/logs?level=WARNING");
    expect(at("/admin.html", "#nothing")).toBe("/");
  });

  it("leave the app's own addresses alone", () => {
    expect(at("/")).toBeNull();
    expect(at("/", "#nothing")).toBeNull();
    expect(at("/users")).toBeNull();
    expect(at("/logs", "", "?level=ERROR")).toBeNull();
  });

  it("bring the page in from beside its folder", () => {
    expect(intoApp({ pathname: "/admin.html", search: "", hash: "#logs?level=ERROR" })).toBe(
      "/admin/#logs?level=ERROR",
    );
    expect(intoApp({ pathname: "/admin", search: "", hash: "" })).toBe("/admin/");
    expect(intoApp({ pathname: "/admin/", search: "", hash: "" })).toBeNull();
  });

  it("name each tab by its path", () => {
    expect(tabPath("overview")).toBe("/");
    expect(tabPath("logs")).toBe("/logs");
    expect(tabOf("/")).toBe("overview");
    expect(tabOf("/visitors")).toBe("visitors");
    expect(tabOf("/visitors/")).toBe("visitors");
    expect(tabOf("/elsewhere")).toBeNull();
  });
});

describe("figures", () => {
  it("are written as the live page writes them", () => {
    expect(formatNumber(1234)).toBe("1,234");
    expect(formatNumber(null)).toBe("0");
    expect(formatPercent(0.1234)).toBe("12.3%");
    expect(formatPercent(0.5, 0)).toBe("50%");
    expect(plural(1, "session")).toBe("1 session");
    expect(plural(2, "session")).toBe("2 sessions");
  });

  it("read a naive time from the API as UTC", () => {
    expect(toDate("2026-12-24T09:00:00")?.toISOString()).toBe("2026-12-24T09:00:00.000Z");
    expect(toDate("2026-12-24T09:00:00+01:00")?.toISOString()).toBe("2026-12-24T08:00:00.000Z");
    expect(toDate("not a time")).toBeNull();
  });

  it("say how long ago", () => {
    const now = Date.parse("2026-12-24T09:00:00Z");
    expect(relativeTime("2026-12-24T08:59:30Z", now)).toBe("just now");
    expect(relativeTime("2026-12-24T08:55:00Z", now)).toBe("5 min ago");
    expect(relativeTime("2026-12-24T06:00:00Z", now)).toBe("3 h ago");
    expect(relativeTime("2026-12-20T09:00:00Z", now)).toBe("4 d ago");
    expect(relativeTime(null, now)).toBe("—");
  });

  it("say nothing of an update that has not happened", () => {
    expect(updatedText(0)).toBe("");
    expect(updatedText(Date.parse("2026-12-24T09:41:00Z"))).toMatch(/^Updated /);
  });

  it("round an axis up to a clean ceiling", () => {
    expect(niceCeiling(0)).toBe(1);
    expect(niceCeiling(3)).toBe(4);
    expect(niceCeiling(7)).toBe(8);
    expect(niceCeiling(9)).toBe(10);
    expect(niceCeiling(130)).toBe(200);
    expect(niceCeiling(1000)).toBe(1000);
  });
});
