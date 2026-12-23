/**
 * The built page against the live one (spec R5, R6): the same elements, ids,
 * classes, ARIA, text and links, in the same order.
 *
 * A difference has to be listed here with its reason, and a listed difference
 * that no longer exists fails too, so the lists can only shrink.
 */
import { describe, expect, it } from "vitest";
import { builtHtml, describeElement, liveHtml, parse } from "./pages";

const live = parse(liveHtml);
const built = parse(builtHtml);

/** On the live page and not needed here. */
const REPLACED: Record<string, string> = {
  "script[src='vendor/purify.min.js']": "an npm package, bundled with the chat",
  "script[src='vendor/marked.min.js']": "an npm package, bundled with the chat",
  "script[src='./js/app-logic.js']": "part of the app's own bundle",
  "script[src='./js/auth-ui.js']": "part of the app's own bundle",
  "script[src='./js/main.js']": "part of the app's own bundle",
};

const HEAD_REPLACED: Record<string, string> = {
  'link[rel="preload"][as="style"]': "the stylesheet link is itself in the head",
  "#admin-css": "loaded by the Activity tab that needs it",
  'link[rel="stylesheet"][href="./auth-modal.css"]': "bundled into the one stylesheet",
  'link[rel="stylesheet"][href="fonts.css"]': "bundled into the one stylesheet",
};

/** Corrected or written differently here. Applied to the live page, so the comparison still covers the element. */
function applyFixes(document: Document) {
  // A label on a plain div is ignored by screen readers.
  const chips = document.getElementById("terminal-chips");
  expect(chips?.hasAttribute("role"), "the live page has this fix now: drop it here").toBe(false);
  chips?.setAttribute("role", "group");
  // The time on show includes the server's: nothing is taken off it.
  const latency = document.querySelector(".act-chain-latency");
  expect(latency?.getAttribute("title"), "the live page has this fix now: drop it here").toMatch(
    /, minus server time$/,
  );
  latency?.setAttribute("title", "Round-trip time of the last API request");
  // React writes the value of a field it controls. An empty one is the same as none.
  for (const id of ["sidebar-search-input", "chat-input", "act-search-input"]) {
    const field = document.getElementById(id);
    expect(field?.getAttribute("value"), `the live #${id} has a value now: drop it here`).toBeNull();
    field?.setAttribute("value", "");
  }
}

function removeListed(document: Document, listed: Record<string, string>) {
  for (const selector of Object.keys(listed)) {
    const found = document.querySelectorAll(selector);
    expect(found, `${selector} is listed as a difference but is not on the live page`).toHaveLength(1);
    found[0]?.remove();
  }
}

describe("body", () => {
  removeListed(live, REPLACED);
  applyFixes(live);
  const root = built.getElementById("root");
  root?.replaceWith(...root.childNodes);

  const liveBody = describeElement(live.body);
  const builtBody = describeElement(built.body);

  it("has the same top-level elements in the same order", () => {
    const outline = (node: typeof liveBody) =>
      node.children.map((child) =>
        typeof child === "string" ? child : `${child.tag}#${child.attributes.id ?? child.attributes.class ?? ""}`,
      );
    expect(outline(builtBody)).toEqual(outline(liveBody));
  });

  it.each(liveBody.children.map((child, index) => [index, child] as const))("element %i matches", (index, child) => {
    expect(builtBody.children[index]).toEqual(child);
  });
});

/** Dropped by both builds: only a page served from the source folder uses an API on this machine. */
const LOOPBACK = " http://localhost:8000 http://127.0.0.1:8000";

describe("head", () => {
  removeListed(live, HEAD_REPLACED);

  it("has the same title", () => {
    expect(built.title).toBe(live.title);
  });

  it("has the same metadata, apart from the local API addresses in the policy", () => {
    const metadata = (document: Document) =>
      [...document.head.querySelectorAll("meta")].map((meta) =>
        JSON.stringify(describeElement(meta).attributes).replace(LOOPBACK, ""),
      );
    expect(built.head.innerHTML).not.toContain(LOOPBACK);
    expect(metadata(built)).toEqual(metadata(live));
  });

  it("has the same links: canonical, icons, launch images, manifest and preloads", () => {
    const links = (document: Document) =>
      [...document.head.querySelectorAll('link:not([rel="stylesheet"])')]
        .map((link) => JSON.stringify(describeElement(link).attributes))
        .sort();
    expect(links(built)).toEqual(links(live));
  });

  it("has the same structured data", () => {
    const data = (document: Document) =>
      JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent ?? "null");
    expect(data(built)).toEqual(data(live));
    expect(data(built)["@graph"]).toHaveLength(3);
  });
});
