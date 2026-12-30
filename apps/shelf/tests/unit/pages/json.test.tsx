import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JsonPage } from "@/apps/json/JsonPage.tsx";
import { SAMPLE } from "@/apps/json/samples.ts";
import { address, kept, open } from "./open.tsx";

const field = () => screen.getByRole("textbox", { name: "Your document" });
const paste = (value: string, into = field()) => fireEvent.change(into, { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const card = (name: string) => within(screen.getByRole("region", { name }));
const titles = () => screen.getAllByRole("heading", { level: 3 }).map((title) => title.textContent);
const steps = () => titles().slice(1, titles().indexOf("Add a step"));
const result = () => screen.getByRole("region", { name: /^Result/ }).textContent;
const headline = () => screen.getByRole("heading", { level: 2, name: /\sout$/ }).textContent!.replace(/\u00a0/g, " ");
const stored = () => JSON.parse(localStorage.getItem("rj-json:preferences") ?? "{}") as Record<string, unknown>;

async function choose(user: ReturnType<typeof open>["user"], step: string, action: string) {
  await user.click(button(`Move or remove ${step}`));
  await user.click(button(action));
}

describe("a first visit", () => {
  it("shows the sample repaired, queried and turned into types", () => {
    open(<JsonPage />, "/json");
    expect(field()).toHaveValue(SAMPLE);
    expect(steps()).toEqual(["Repair", "Query", "To TypeScript"]);
    expect(headline()).toBe("Broken JSON in, TypeScript out");
    expect(card("Repair").getByText("5 changes made")).toBeVisible();
    expect(card("Repair").getByText("1:3")).toBeVisible();
    expect(card("Query").getByText("2 of 3 kept")).toBeVisible();
    expect(card("Query").getByRole("button", { name: "Grace, 45 (left out)" })).toBeVisible();
    expect(result()).toContain("export interface Member {\n  id: number;\n  name: string;\n  price: number;\n}");
    expect(address()).toBe("#recipe");
  });
});

describe("the document", () => {
  it("is recognised as JSON, YAML or CSV, and can be read as another", async () => {
    const { user } = open(<JsonPage />, "/json?do=format");
    paste("name: Ada\ntags:\n  - a\n");
    expect(card("Paste").getByText("YAML, 22 B")).toBeVisible();
    expect(JSON.parse(result()!)).toEqual({ name: "Ada", tags: ["a"] });
    paste("name;age\nAda;36\n");
    expect(headline()).toBe("CSV in, tidy JSON out");
    expect(JSON.parse(result()!)).toEqual([{ name: "Ada", age: 36 }]);
    await user.click(screen.getByRole("checkbox", { name: "Read numbers, true and false" }));
    expect(JSON.parse(result()!)).toEqual([{ name: "Ada", age: "36" }]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Cells are split by" }), "Commas");
    expect(JSON.parse(result()!)).toEqual([{ "name;age": "Ada;36" }]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Read as" }), "JSON");
    expect(card("Paste").getByText(/^Not valid JSON/)).toBeVisible();
  });

  it("comes from a file, by button or dropped, up to 5 MB", async () => {
    const { user } = open(<JsonPage />, "/json?do=minify");
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(picker, new File(['{ "a": 1 }'], "a.json"));
    await waitFor(() => expect(result()).toBe('{"a":1}\n'));
    const large = new File(["x".repeat(5 * 1024 * 1024 + 1)], "large.json");
    fireEvent.drop(field(), { dataTransfer: { files: [large], types: ["Files"] } });
    expect(await screen.findByText("large.json is 5.0 MB. The limit is 5 MB, so it was not opened.")).toBeVisible();
    expect(field()).toHaveValue('{ "a": 1 }');
  });

  it("is cleared with a way back", async () => {
    const { user } = open(<JsonPage />, "/json");
    paste("[1]");
    await user.click(button("Clear"));
    expect(field()).toHaveValue("");
    expect(card("Repair").getByText("Waits for a document")).toBeVisible();
    await user.click(button("Undo"));
    expect(field()).toHaveValue("[1]");
  });

  it("shows whatever is pasted as text", async () => {
    const { user } = open(<JsonPage />, "/json?do=query:$[*]&do=format");
    const attack = '["<img src=x onerror=alert(1)>", {"<script>": "</pre><b>bold"}]';
    paste(attack);
    await user.click(button("Pick from the document"));
    await user.click(button("Open all"));
    expect(document.querySelectorAll("img, script, #root b, pre b")).toHaveLength(0);
    expect(result()).toContain('"<img src=x onerror=alert(1)>"');
  });
});

describe("a step", () => {
  it("that fails names its line and holds up those under it", () => {
    open(<JsonPage />, "/json?do=repair&do=query:a&do=format");
    paste('{\n  "a": 1,\n  "b" "c"\n}');
    expect(card("Repair").getByRole("status")).toHaveTextContent(/^Line 3, column 7: /);
    expect(card("Repair").getByText("Stopped here")).toBeVisible();
    expect(card("Query").getByText("Waits for step 2")).toBeVisible();
    expect(card("Format").getByText("Waits for step 2")).toBeVisible();
    expect(screen.queryByRole("region", { name: /^Result/ })).toBeNull();
  });

  it("can be added where a broken document needs it", async () => {
    const { user } = open(<JsonPage />, "/json?do=minify");
    expect(card("Paste").getByRole("status")).toHaveTextContent("Line 1, column 3: ");
    await user.click(button("Repair it"));
    expect(steps()).toEqual(["Repair", "Minify"]);
    expect(result()).toContain('{"team":"Platform"');
  });

  it("is added, moved and removed, each with a way back", async () => {
    const { user } = open(<JsonPage />, "/json");
    await user.click(button("Sort keys"));
    expect(steps()).toEqual(["Repair", "Query", "Sort keys", "To TypeScript"]);
    await choose(user, "Sort keys", "Move up");
    expect(steps()).toEqual(["Repair", "Sort keys", "Query", "To TypeScript"]);
    expect(button("Move or remove Sort keys")).toHaveFocus();
    await choose(user, "Query", "Move down");
    expect(steps()).toEqual(["Repair", "Sort keys", "To TypeScript", "Query"]);
    expect(card("Query").getByRole("status")).toHaveTextContent("TypeScript, which holds no data");
    await choose(user, "Query", "Remove");
    expect(steps()).toEqual(["Repair", "Sort keys", "To TypeScript"]);
    expect(screen.getByRole("list", { name: "Steps" })).toHaveFocus();
    await user.click(button("Undo"));
    expect(steps()).toEqual(["Repair", "Sort keys", "To TypeScript", "Query"]);
    await user.click(button("Move or remove Repair"));
    expect(button("Move up")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Move up" })).toBeNull();
  });

  it("follows the pointer that drags it", () => {
    open(<JsonPage />, "/json");
    // Cards 100 high, one under the other, in whatever order they are by then.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at = [...(this.parentElement?.children ?? [])].indexOf(this);
      return new DOMRect(0, at * 100, 100, 100);
    });
    const handle = button("Move or remove Repair");
    fireEvent.pointerDown(handle, { button: 0, clientY: 150 });
    fireEvent.pointerMove(window, { clientY: 360 });
    expect(steps()).toEqual(["Query", "To TypeScript", "Repair"]);
    fireEvent.pointerMove(window, { clientY: 240 });
    expect(steps()).toEqual(["Query", "Repair", "To TypeScript"]);
    fireEvent.pointerUp(window);
    fireEvent.click(handle);
    expect(screen.queryByRole("button", { name: "Move up" })).toBeNull();
    fireEvent.pointerMove(window, { clientY: 150 });
    expect(steps()).toEqual(["Query", "Repair", "To TypeScript"]);
  });

  it("shows what it hands on when asked", async () => {
    const { user } = open(<JsonPage />, "/json");
    await choose(user, "Query", "Show what it hands on");
    expect(JSON.parse(screen.getByRole("region", { name: "What Query hands on" }).textContent!)).toHaveLength(2);
    await choose(user, "Query", "Hide what it hands on");
    expect(screen.queryByRole("region", { name: "What Query hands on" })).toBeNull();
  });

  it("copies and downloads what comes out", async () => {
    const { user, copied } = open(<JsonPage />, "/json?do=repair&do=csv");
    const files: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    paste('[{"a":1,"b":{"c":"x, y"}}]');
    await user.click(button("Copy result"));
    expect(copied).toEqual(['a,b.c\n1,"x, y"\n']);
    await user.click(button("Download"));
    expect(files).toEqual(["result.csv"]);
  });
});

describe("a query", () => {
  it("is picked from the document, in either way to write a path", async () => {
    const { user } = open(<JsonPage />, "/json?do=repair&do=query:&do=minify");
    await user.click(button("Pick from the document"));
    const tree = within(screen.getByRole("list", { name: "The document" }));
    const branch = tree.getByRole("button", { name: "Members of members" });
    branch.focus();
    await user.keyboard("{ArrowRight}");
    expect(branch).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{ArrowRight}{ArrowLeft}");
    expect(branch).toHaveAttribute("aria-expanded", "false");
    await user.click(branch);
    await user.click(tree.getByRole("button", { name: "Members of 1" }));
    await user.click(tree.getByRole("button", { name: 'name "Alan"' }));
    expect(screen.getByRole("textbox", { name: "Query" })).toHaveValue("$.members[1].name");
    expect(result()).toBe('"Alan"\n');
    await user.selectOptions(screen.getByRole("combobox", { name: "Paths as" }), "Dots");
    await user.click(tree.getByRole("button", { name: "price 80" }));
    expect(screen.getByRole("textbox", { name: "Query" })).toHaveValue("members[1].price");
    expect(stored().dialect).toBe("dot");
  });

  it("copies the path to a match, and draws a hundred at most", async () => {
    const { user, copied } = open(<JsonPage />, "/json?do=query:$[*].id");
    paste(JSON.stringify(Array.from({ length: 150 }, (_, id) => ({ id }))));
    const matches = within(screen.getByRole("list", { name: "Matches" }));
    expect(matches.getAllByRole("button")).toHaveLength(13);
    await user.click(matches.getByRole("button", { name: "3" }));
    expect(copied).toEqual(["$[3].id"]);
    await user.click(matches.getByRole("button", { name: "Show 88 more" }));
    expect(matches.getAllByRole("button")).toHaveLength(100);
    expect(matches.getByText("and 50 more")).toBeVisible();
  });

  it("offers examples while there is none, and where one cannot be read", async () => {
    const { user } = open(<JsonPage />, "/json?do=repair&do=query:&do=minify");
    await user.click(button("$..price"));
    expect(result()).toBe("[120,80,45]\n");
    paste("members[", screen.getByRole("textbox", { name: "Query" }));
    expect(card("Query").getByRole("status")).toHaveTextContent(/^Column 9: /);
    expect(button("members[0].name")).toBeVisible();
  });

  it("opens a large document a part at a time", async () => {
    const { user } = open(<JsonPage />, "/json?do=query:");
    paste(JSON.stringify(Array.from({ length: 6000 }, (_, id) => id)));
    await user.click(button("Pick from the document"));
    const tree = within(screen.getByRole("list", { name: "The document" }));
    expect(tree.getAllByRole("listitem")).toHaveLength(202);
    fireEvent.click(button("Show 200 more of 5,800"));
    expect(tree.getAllByRole("listitem")).toHaveLength(402);
    fireEvent.click(button("Open all"));
    expect(screen.getByText("More than 5,000 members. Open the branches one by one.")).toBeVisible();
  });
});

describe("comparing", () => {
  it("sets the document against another, whatever order its keys are in", async () => {
    const { user, copied } = open(<JsonPage />, "/json#compare");
    expect(steps()).toEqual(["Repair", "Compare with"]);
    expect(card("Compare with").getByText("3 changed, 6 removed")).toBeVisible();
    const other = screen.getByRole("textbox", { name: "The other document" });
    paste('{"b": 2, "a": 1}');
    paste("a: 1\nb: 2\n", other);
    expect(card("Compare with").getByText("They say the same")).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "Ignore the order of keys" }));
    expect(card("Compare with").getByText(/changed|added/)).toBeVisible();
    await user.click(button("Copy differences"));
    expect(copied[0]).toMatch(/^--- a\/first\.json\n\+\+\+ b\/other\.json\n@@ /);
    paste("", other);
    expect(card("Compare with").getByText("Waits for the other document")).toBeVisible();
  });

  it("lets the two documents change places, and back", async () => {
    const { user } = open(<JsonPage />, "/json?do=compare");
    const other = screen.getByRole("textbox", { name: "The other document" });
    paste('{"a": 1}');
    paste('{"a": 2}', other);
    await user.click(button("Swap"));
    expect(field()).toHaveValue('{"a": 2}');
    expect(other).toHaveValue('{"a": 1}');
    await user.click(button("Undo"));
    expect(field()).toHaveValue('{"a": 1}');
    expect(other).toHaveValue('{"a": 2}');
  });

  it("numbers a line on both sides", () => {
    open(<JsonPage />, "/json?do=compare");
    paste('{"a": 1, "c": 3}');
    paste('{"a": 1, "b": 2, "c": 3}', screen.getByRole("textbox", { name: "The other document" }));
    const lines = screen.getByRole("region", { name: "Differences" }).querySelectorAll("[data-type]");
    const numbers = [...lines].map((line) => [...line.children].slice(0, 2).map((number) => number.textContent));
    expect(numbers).toContainEqual(["3", "4"]);
    expect(numbers).toContainEqual(["", "3"]);
  });

  it("never keeps the other document", async () => {
    const { user } = open(<JsonPage />, "/json#compare");
    await user.click(screen.getByRole("checkbox", { name: "Remember my document" }));
    paste('{"secret": "other"}', screen.getByRole("textbox", { name: "The other document" }));
    paste('{"mine": 1}');
    await waitFor(() => expect(kept()).toContain("mine"));
    expect(kept()).not.toContain("secret");
  });
});

describe("recipes", () => {
  it("are saved under a name, taken up again and removed, and never hold the document", async () => {
    const { user, copied } = open(<JsonPage />, "/json");
    paste('{"password": "hunter2"}');
    await user.click(button("Minify"));
    expect(steps()).toEqual(["Repair", "Query", "Minify"]);
    await user.click(button("Save this recipe"));
    await user.keyboard("Just a line{Enter}");
    expect(button(/^Just a line/)).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(button("Save this recipe")).toHaveFocus());
    await user.click(button(/^API reply to types/));
    expect(steps()).toEqual(["Repair", "Query", "To TypeScript"]);
    await user.click(button(/^Just a line/));
    expect(steps()).toEqual(["Repair", "Query", "Minify"]);
    await user.click(button("Copy link"));
    expect(new URL(copied[0]!).search).toContain("do=minify");
    expect(copied[0]).not.toContain("hunter2");
    expect(kept()).not.toContain("hunter2");
    await user.click(button("Remove the recipe Just a line"));
    expect(screen.queryByRole("button", { name: /^Just a line/ })).toBeNull();
    await user.click(button("Undo"));
    expect(button(/^Just a line/)).toBeVisible();
    expect(stored().recipes).toHaveLength(1);
  });

  it("open from a link, which says how the document is read too", () => {
    open(<JsonPage />, "/json?do=sort&do=yaml&read=csv&cells=tab&types=text");
    paste("b\ta\n1\t2\n");
    expect(result()).toBe('- a: "2"\n  b: "1"\n');
    expect(steps()).toEqual(["Sort keys", "To YAML"]);
  });

  it("hold twenty steps at most, so that none is lost from a link", async () => {
    const { user } = open(<JsonPage />, `/json?${Array(20).fill("do=sort").join("&")}`);
    expect(steps()).toHaveLength(20);
    await user.click(button("Query"));
    expect(steps()).toHaveLength(20);
    expect(screen.getByText("A recipe holds 20 steps at most.")).toBeVisible();
  });

  it("leave the address when they are changed", async () => {
    const { user } = open(<JsonPage />, "/json?do=repair&do=yaml");
    expect(address()).toBe("?do=repair&do=yaml#recipe");
    await user.click(button("Sort keys"));
    expect(address()).toBe("#recipe");
  });
});

describe("remembering the document", () => {
  it("is off, keeps what is typed while it is on, and forgets when it is off again", async () => {
    const { user } = open(<JsonPage />, "/json");
    paste('{"mine": 1}');
    expect(kept()).not.toContain("mine");
    await user.click(screen.getByRole("checkbox", { name: "Remember my document" }));
    await waitFor(() => expect(stored().document).toBe('{"mine": 1}'));
    paste('{"mine": 2}');
    fireEvent(window, new Event("pagehide"));
    expect(stored().document).toBe('{"mine": 2}');
    await user.click(screen.getByRole("checkbox", { name: "Remember my document" }));
    expect(kept()).not.toContain("mine");
  });

  it("says so when the browser has no room for it", async () => {
    const { user } = open(<JsonPage />, "/json");
    await user.click(screen.getByRole("checkbox", { name: "Remember my document" }));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    paste('{"mine": 1}');
    expect(await screen.findByText("This document is too large for this browser to remember.")).toBeVisible();
  });
});

describe("forgetting everything", () => {
  it("leaves nothing in the browser, and the document on the page", async () => {
    const { user } = open(<JsonPage />, "/json?do=repair&do=query:secret&do=minify");
    paste('{"mine": 1}');
    await user.click(screen.getByRole("checkbox", { name: "Remember my document" }));
    await user.click(button("Save this recipe"));
    await user.keyboard("My own{Enter}");
    await waitFor(() => expect(kept()).toContain("mine"));
    const before = kept();
    await user.click(button("Forget everything"));
    expect(window.localStorage).toHaveLength(0);
    expect(screen.getByRole("checkbox", { name: "Remember my document" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: /^My own/ })).toBeNull();
    expect(field()).toHaveValue('{"mine": 1}');
    fireEvent(window, new Event("pagehide"));
    expect(window.localStorage).toHaveLength(0);
    await user.click(button("Undo"));
    expect(kept()).toBe(before);
    expect(button(/^My own/)).toBeVisible();
    expect(steps()).toEqual(["Repair", "Query", "Minify"]);
  });
});

describe("How it works", () => {
  it("opens from the old About address, over the page", () => {
    open(<JsonPage />, "/json#about");
    const sheet = within(screen.getByRole("dialog", { name: "How it works" }));
    expect(sheet.getByText(/^5 MB per file/)).toBeVisible();
    expect(steps()).toEqual(["Repair", "Query", "To TypeScript"]);
  });
});
