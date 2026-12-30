/** What the live pages saved and the links they made, recorded from them before they were replaced (R2, R3). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as cron from "@/apps/cron/state.ts";
import * as crypto from "@/apps/crypto/state.ts";

type Recorded = Record<string, { storage: Record<string, string>; link: string }>;
const recorded = JSON.parse(readFileSync("tests/carry-over/cron-crypto.json", "utf8")) as Record<
  "cron" | "crypto",
  Recorded
>;

const store = (storage: Record<string, string>) => {
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
};
const open = (link: string) => {
  const { search, hash } = new URL(link);
  return [search, hash.slice(1)] as const;
};

describe("Cron & Regex", () => {
  it.each(Object.entries(recorded.cron))("reads what the page saved with the %s open", (_, { storage }) => {
    store(storage);
    const live = JSON.parse(storage["rj-inspector:state"]!) as Record<string, string>;
    expect(cron.readSaved()).toEqual({
      tab: live.activeTab,
      expr: live.cronExpr,
      zone: "",
      pattern: live.regexPattern,
      flags: live.regexFlags,
      text: live.regexText,
    });
  });

  it.each(Object.entries(recorded.cron))("opens its link to the %s, and makes the same one", (_, { storage, link }) => {
    const opened = cron.readLink(...open(link), cron.FIRST_VISIT);
    store(storage);
    const { tab, ...saved } = cron.readSaved();
    expect(opened.tab).toBe(tab);
    if (tab === "cron") expect(opened.expr).toBe(saved.expr);
    else expect(opened).toMatchObject({ pattern: saved.pattern, flags: saved.flags, text: saved.text });
    expect(cron.writeLink(opened, "https://rjasti.com/cron")).toBe(link);
  });

  it("starts afresh from storage that is not its own, and from a link that says nothing", () => {
    for (const value of ["", "null", "[1]", '"text"', '{"activeTab":7,"cronExpr":{},"cronZone":"Mars/Base"}']) {
      localStorage.setItem("rj-inspector:state", value);
      expect(cron.readSaved(), value).toEqual(cron.FIRST_VISIT);
    }
    expect(cron.readLink("?tz=Mars/Base&x=1", "nowhere", cron.FIRST_VISIT)).toEqual(cron.FIRST_VISIT);
  });

  it("opens the view a link is for, also where its #name was lost", () => {
    const saved = { ...cron.FIRST_VISIT, tab: "regex" as const };
    expect(cron.readLink("?expr=0+0+*+*+*", "", saved)).toMatchObject({ tab: "cron", expr: "0 0 * * *" });
    expect(cron.readLink("?pattern=a", "", cron.FIRST_VISIT)).toMatchObject({ tab: "regex", pattern: "a" });
    expect(cron.readLink("", "regex", cron.FIRST_VISIT).tab).toBe("regex");
  });

  it("keeps what was saved when a link was cut short", () => {
    const saved = { ...cron.FIRST_VISIT, expr: "0 0 * * *", pattern: "a+" };
    expect(cron.readLink("?expr=", "", saved)).toEqual(saved);
    expect(cron.readLink("?pattern=&flags=g", "", saved)).toEqual(saved);
  });

  it("opens a pattern shared with no flags and no text as it was", () => {
    const shared = { ...cron.FIRST_VISIT, tab: "regex" as const, pattern: "a", flags: "", text: "" };
    expect(cron.readLink(...open(cron.writeLink(shared, "https://rjasti.com/cron")), cron.FIRST_VISIT)).toEqual(shared);
  });

  it("carries a time zone only once one is chosen", () => {
    const chosen = { ...cron.FIRST_VISIT, zone: "Asia/Tokyo" };
    const link = cron.writeLink(chosen, "https://rjasti.com/cron");
    expect(cron.readLink(...open(link), cron.FIRST_VISIT).zone).toBe("Asia/Tokyo");
    expect(cron.writeLink(cron.FIRST_VISIT, "https://rjasti.com/cron")).not.toContain("tz=");
  });

  it("leaves a long text out of its link", () => {
    const link = cron.writeLink(
      { ...cron.FIRST_VISIT, tab: "regex", text: "a".repeat(2000) },
      "https://rjasti.com/cron",
    );
    expect(new URL(link).searchParams.has("text")).toBe(false);
  });
});

describe("Crypto & Encoders", () => {
  /** The digests had a view of their own, and are now in the first one. */
  const tabNow = (tab: string) => (tab === "hasher" ? "encoders" : tab);

  it.each(Object.entries(recorded.crypto))("reads what the page saved with %s open", (tab, { storage }) => {
    store(storage);
    expect(crypto.readSaved()).toEqual({ ...crypto.FIRST_VISIT, tab: tabNow(tab) });
  });

  it.each(Object.entries(recorded.crypto))("opens its link to %s, and makes the same one", (tab, { link }) => {
    const opened = crypto.readLink(...open(link), crypto.FIRST_VISIT);
    const params = new URL(link).searchParams;
    expect(opened).toMatchObject({
      tab: tabNow(tab),
      format: params.get("format"),
      marked: params.get("format"),
      kind: params.get("gen"),
      count: Number(params.get("batch")),
      length: Number(params.get("len")),
    });
    expect(crypto.writeLink(opened, "https://rjasti.com/crypto")).toBe(link.replace(/#.*/, `#${tabNow(tab)}`));
  });

  it("drops what the page does not offer", () => {
    const opened = crypto.readLink("?format=rot13&gen=coin&batch=1000000&len=5#x", "constructor", crypto.FIRST_VISIT);
    expect(opened).toEqual(crypto.FIRST_VISIT);
    localStorage.setItem("rj-crypto:preferences", '{"lastTab":"toString","isUppercase":"yes"}');
    expect(crypto.readSaved()).toEqual(crypto.FIRST_VISIT);
  });
});
