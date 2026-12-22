/** The two pages the dist tests compare: what is live, and what this app builds. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

export const liveHtml = read("../../../../frontend/index.html");
export const builtHtml = read("../../dist/index.html");

export const parse = (html: string): Document => new JSDOM(html, { url: "https://rjasti.com/" }).window.document;

export interface Node {
  tag: string;
  attributes: Record<string, string>;
  children: (Node | string)[];
}

const URL_ATTRIBUTES = new Set(["href", "src", "action"]);
const LOCAL = "https://rjasti.com/";

/** The same file has a content hash in one page, a folder in the other, or neither. */
function sameFile(url: string): string {
  if (!url.startsWith(LOCAL)) return url;
  return url
    .slice(LOCAL.length)
    .replace(/^assets\/(.+)-[\w-]{8}(\.\w+)$/, "$1$2")
    .replace(/^(fonts|js)\//, "");
}

function normalise(name: string, value: string, base: string): string {
  if (name === "class") return value.trim().split(/\s+/).sort().join(" ");
  if (name === "srcset" || name === "imagesrcset") {
    return value
      .split(",")
      .map((candidate) => {
        const [url = "", width] = candidate.trim().split(/\s+/);
        return `${sameFile(new URL(url, base).href)} ${width}`;
      })
      .join(", ");
  }
  if (name === "style") return value.replace(/\s+/g, "").replace(/;$/, "").toLowerCase();
  if (URL_ATTRIBUTES.has(name) && !value.startsWith("#")) return sameFile(new URL(value, base).href);
  return value.replace(/\s+/g, " ").trim();
}

/** An element as plain data, without what cannot matter: comments, attribute order, source whitespace. */
export function describeElement(element: Element): Node {
  const attributes: Record<string, string> = {};
  for (const { name, value } of [...element.attributes].sort((a, b) => a.name.localeCompare(b.name))) {
    const normal = normalise(name, value, element.ownerDocument.baseURI);
    if (name !== "class" || normal) attributes[name] = normal;
  }
  const children: (Node | string)[] = [];
  let text = "";
  const flush = () => {
    const clean = text.replace(/[ \t\r\n]+/g, " ").trim();
    if (clean) children.push(clean);
    text = "";
  };
  for (const child of element.childNodes) {
    if (child.nodeType === 3) text += child.nodeValue;
    else if (child.nodeType === 1) {
      flush();
      children.push(describeElement(child as Element));
    }
  }
  flush();
  return { tag: element.tagName.toLowerCase(), attributes, children };
}
