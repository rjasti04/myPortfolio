import { describe, expect, it } from "vitest";
import {
  bookmarklet,
  describeLink,
  firstHttpsUrl,
  linkFromMessage,
  linkName,
  sharedLink,
  withoutShare,
} from "@/domain/share";

describe("what a share target brings", () => {
  it("takes the first https link from url, then text, then title", () => {
    expect(firstHttpsUrl({ url: "https://a.example/1", text: "https://b.example/2" })).toBe("https://a.example/1");
    expect(firstHttpsUrl({ url: "", text: "Look: https://b.example/2 now", title: "x" })).toBe("https://b.example/2");
    expect(firstHttpsUrl({ url: "http://a.example", text: null, title: "https://c.example/3" })).toBe(
      "https://c.example/3",
    );
    expect(firstHttpsUrl({ url: "javascript:alert(1)", text: "none" })).toBeNull();
  });

  it("carries the title and the text along, no longer than the API takes them", () => {
    const search = new URLSearchParams({ text: `https://a.example/1 ${"x".repeat(200_100)}`, title: "T".repeat(400) });
    const link = sharedLink(`?${search}`);
    expect(link).toMatchObject({ url: "https://a.example/1", via: "share_target", title: "T".repeat(300) });
    expect(link !== "nothing" && link?.text).toHaveLength(200_000);
  });

  it("knows the extension, a share without a link, and no share", () => {
    expect(sharedLink("?url=https://a.example/1&source=extension")).toEqual({
      url: "https://a.example/1",
      via: "extension",
    });
    expect(sharedLink("?title=Hello")).toBe("nothing");
    expect(sharedLink("?mail=connected")).toBeNull();
  });

  it("leaves the rest of the address alone", () => {
    const address = { pathname: "/hunter/", search: "?url=a&mail=connected&source=extension&text=b", hash: "#x" };
    expect(withoutShare(address)).toBe("/hunter/?mail=connected#x");
    expect(withoutShare({ pathname: "/hunter/", search: "?url=a", hash: "" })).toBe("/hunter/");
  });
});

describe("what a bookmarklet sends", () => {
  const opener = {} as Window;
  const event = (data: unknown, { source = opener, origin = "https://jobs.example" } = {}) =>
    ({ data, source, origin }) as MessageEvent<unknown>;
  const posting = { type: "hunter-link", url: "https://jobs.example/1", title: " Data Engineer " };

  it("is taken from the opener, about its own host", () => {
    const sent = event({ ...posting, text: "Selected", apply_href: "https://ats.example/apply" });
    expect(linkFromMessage(sent, opener)).toEqual({
      url: "https://jobs.example/1",
      via: "bookmarklet",
      title: "Data Engineer",
      text: "Selected",
      apply_href: "https://ats.example/apply",
    });
  });

  it.each([
    ["another window", event(posting, { source: {} as Window }), opener],
    ["a window without an opener", event(posting), null],
    ["another host", event({ ...posting, url: "https://other.example/1" }), opener],
    ["another kind of message", event({ ...posting, type: "other" }), opener],
    ["a script", event({ ...posting, url: "javascript:alert(1)" }), opener],
    ["text", event("hunter-link"), opener],
    ["nothing", event(null), opener],
  ])("is not believed from %s", (_, message, from) => {
    expect(linkFromMessage(message, from)).toBeNull();
  });

  it("goes without an apply link that is no web address", () => {
    expect(linkFromMessage(event({ ...posting, apply_href: "javascript:alert(1)" }), opener)).not.toHaveProperty(
      "apply_href",
    );
  });

  it("goes to this page and to its origin only", () => {
    const href = bookmarklet("https://rjasti.com/hunter/");
    expect(href).toMatch(/^javascript:/);
    const code = decodeURIComponent(href.slice("javascript:".length));
    expect(code).toContain('window.open("https://rjasti.com/hunter/"');
    expect(code).toContain('const o="https://rjasti.com"');
    expect(code).toContain("w.postMessage(m,o)");
    expect(code).not.toContain("'*'");
    // It is a program, not merely text.
    expect(() => new Function(code)).not.toThrow();
  });
});

describe("what is said about a link", () => {
  const link = { url: "https://jobs.example/1", via: "paste" } as const;

  it("names the job and the next thing to do", () => {
    expect(linkName(link)).toBe("Job at jobs.example");
    expect(linkName({ ...link, title: " Data Engineer " })).toBe("Data Engineer");
    const queued = { created: true, application_id: "1", status: "queued", block_reason: null };
    expect(describeLink(queued, "Data Engineer")).toBe("Added Data Engineer. Next: Tailor your resume for this job.");
    expect(
      describeLink({ ...queued, created: false, status: "needs_input", block_reason: "jd_text_required" }, "X"),
    ).toBe("Already tracked: X, Needs your input. Next: Paste the job description");
  });
});
