import { describe, expect, it } from "vitest";
import { pagePath, withoutQueries } from "@/lib/private";

describe("what is recorded of an address", () => {
  it.each([
    ["/", "/"],
    ["/#apps", "/#apps"],
    ["/#apps/dev-tools", "/#apps/dev-tools"],
    ["/?s=shared#ai", "/#ai"],
    ["/#reset_token=aaa.bbb.ccc", "/"],
    ["/#verify_token=aaa.bbb.ccc", "/"],
    ["/#magic_token=aaa.bbb.ccc", "/"],
  ])("of the page %s, it is %s", (address, recorded) => {
    window.history.replaceState(null, "", address);
    expect(pagePath()).toBe(recorded);
  });

  it.each([
    ["", ""],
    ["https://www.example.com/", "https://www.example.com/"],
    ["https://rjasti.com/?magic_token=secret", "https://rjasti.com/"],
    ["at f (https://rjasti.com/?a=1:10:5) | at g (/b.js:2:1)", "at f (https://rjasti.com/) | at g (/b.js:2:1)"],
    [
      "f@https://rjasti.com/a.js:10:5 | g@https://rjasti.com/#magic_token=x:3:1",
      "f@https://rjasti.com/a.js:10:5 | g@https://rjasti.com/",
    ],
    ["Is a?.b there?", "Is a?.b there?"],
  ])("in the text %j, it is %j", (text, recorded) => {
    expect(withoutQueries(text)).toBe(recorded);
  });
});

it("keeps every unit test off the network", async () => {
  await expect(fetch("https://example.invalid/")).rejects.toThrow("unit tests have no network");
});
