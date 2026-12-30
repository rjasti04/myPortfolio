import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { API_MESSAGES, READINESS_MESSAGES } from "@/api/messages";
import { COMMAND_NAV_ITEMS } from "@/layout/nav";

const SRC = resolve(__dirname, "..");

function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Attributes and keys whose value a person never reads. */
const NOT_COPY = new Set(["className", "to", "href", "id", "key", "htmlFor", "keywords", "accessorKey"]);

function nameOf(node: ts.Node | undefined): string {
  if (node && (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node))) return node.name.getText();
  return "";
}

/** Every string a person could read: JSX text, and literals that look like words, not keys or paths. */
function copyIn(path: string): { line: number; text: string }[] {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; text: string }[] = [];
  const add = (node: ts.Node, text: string) => {
    const words = text.replace(/\s+/g, " ").trim();
    if (words) found.push({ line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: words });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if ((ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) && NOT_COPY.has(nameOf(node))) return;
    // `value="…"` on a tab or an option is its key; the words stand beside it.
    if (ts.isJsxAttribute(node) && nameOf(node) === "value") return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isStringLiteralLike(node)) {
      const isPath = node.text.startsWith("/");
      if (!isPath && (/\s/.test(node.text) || /^[A-Z]/.test(node.text) || ts.isJsxAttribute(node.parent)))
        add(node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("…");
      if (!text.startsWith("/")) add(node, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const COPY = sourceFiles().flatMap((path) => copyIn(path).map((hit) => ({ ...hit, path: path.slice(SRC.length + 1) })));
const hits = (pattern: RegExp) =>
  COPY.filter(({ text }) => pattern.test(text)).map(({ path, line, text }) => `${path}:${line} ${text}`);

describe("Words on screen (R9)", () => {
  it("reads the app's text at all", () => {
    expect(COPY.length).toBeGreaterThan(500);
    expect(hits(/^New strategy$/).length).toBeGreaterThan(3);
  });

  it('says "strategy", never "deployment"', () => {
    expect(hits(/deployment/i)).toEqual([]);
    expect(Object.values(API_MESSAGES).filter((text) => /deployment/i.test(text))).toEqual([]);
    expect(Object.values(READINESS_MESSAGES).filter((text) => /deployment/i.test(text))).toEqual([]);
  });

  it('calls creating one "New strategy" everywhere', () => {
    expect(COMMAND_NAV_ITEMS.find((item) => item.to === "/new")?.label).toBe("New strategy");
    // "Create strategy" is the last button of that page, where the thing is made.
    expect(hits(/^(add|create|start|make)\b.*\bstrategy$/i).filter((hit) => !hit.endsWith("Create strategy"))).toEqual(
      [],
    );
  });

  it("prints no step code and no ADR number", () => {
    expect(hits(/\b(DEF|PRG|TST|CAP|RUN)\b|\bADR-\d+/)).toEqual([]);
  });
});
