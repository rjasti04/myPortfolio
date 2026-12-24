/**
 * Inbox's rules (R17), ported from `frontend/tests/admin-inbox.test.js`: the reply link, the
 * route and its page, the preview, and the step back from a page left empty.
 */
import { describe, expect, it } from "vitest";
import {
  type ContactMessage,
  inboxPath,
  lastFullOffset,
  PAGE_SIZE,
  PREVIEW_CHARS,
  preview,
  REPLY_SUBJECT,
  replyHref,
  senderName,
  senderOf,
} from "@/domain/inbox";

describe("replyHref", () => {
  it("is a fixed mailto: scheme with the address and the old page's subject encoded", () => {
    expect(REPLY_SUBJECT).toBe("Re: your message on rjasti.com");
    expect(replyHref("ada+jobs@example.com")).toBe(
      "mailto:ada%2Bjobs%40example.com?subject=Re%3A%20your%20message%20on%20rjasti.com",
    );
  });

  it("keeps an address that tries to add headers inside the address part", () => {
    const hostile = replyHref("a@b.c?bcc=evil@x.y&body=hi");
    expect(hostile.startsWith("mailto:a%40b.c%3Fbcc%3Devil%40x.y%26body%3Dhi?subject=")).toBe(true);
    expect(hostile.split("?")).toHaveLength(2);
    expect(hostile).not.toMatch(/[&]bcc=|[?&]body=/);
  });

  it("never takes its scheme from the address", () => {
    expect(replyHref("javascript:alert(1)").startsWith("mailto:javascript%3Aalert(1)?subject=")).toBe(true);
    expect(replyHref("x@y.z\r\nBcc: evil@x.y")).toBe(
      `mailto:x%40y.z%0D%0ABcc%3A%20evil%40x.y?subject=${encodeURIComponent(REPLY_SUBJECT)}`,
    );
    expect(new URL(replyHref("https://evil.example/")).protocol).toBe("mailto:");
  });
});

describe("the inbox's page", () => {
  it("asks for 50 at a time, archived ones left out unless asked", () => {
    expect(PAGE_SIZE).toBe(50);
    expect(inboxPath({ includeArchived: false, offset: 0 })).toBe(
      "/admin/contact?include_archived=false&limit=50&offset=0",
    );
    expect(inboxPath({ includeArchived: true, offset: 100 })).toBe(
      "/admin/contact?include_archived=true&limit=50&offset=100",
    );
  });

  it("steps back to the last page that has messages when one is left empty", () => {
    const empty = (total: number) => ({ total, items: [] });
    const one = { total: 51, items: [{ id: "m" } as ContactMessage] };
    expect(lastFullOffset(empty(50), 50)).toBe(0);
    expect(lastFullOffset(empty(101), 150)).toBe(100);
    expect(lastFullOffset(one, 50)).toBeNull();
    // The first page, an empty inbox, and a page still inside the total all stay.
    expect(lastFullOffset(empty(0), 50)).toBeNull();
    expect(lastFullOffset(empty(10), 0)).toBeNull();
    expect(lastFullOffset(empty(120), 50)).toBeNull();
  });
});

describe("preview", () => {
  it("shows the first 90 characters, trimmed, with an ellipsis when there is more", () => {
    expect(PREVIEW_CHARS).toBe(90);
    const exact = "a".repeat(90);
    expect(preview(exact)).toBe(exact);
    expect(preview(`${"b".repeat(85)}     tail`)).toBe(`${"b".repeat(85)}…`);
    expect(preview("c".repeat(91))).toBe(`${"c".repeat(90)}…`);
    expect(preview(null)).toBe("");
  });
});

describe("the sender", () => {
  it("is named, or said to have given no name", () => {
    expect(senderName({ name: "Ada" })).toBe("Ada");
    expect(senderName({ name: "" })).toBe("No name given");
    expect(senderOf({ name: "Ada", email: "a@example.com" })).toBe("Ada (a@example.com)");
    expect(senderOf({ name: "", email: "a@example.com" })).toBe("a@example.com");
  });
});
