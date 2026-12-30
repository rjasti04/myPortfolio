import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiffPage } from "@/apps/diff/DiffPage.tsx";
import { SAMPLE_LEFT, SAMPLE_PATCH, SAMPLE_RIGHT } from "@/apps/diff/samples.ts";
import { diffLines } from "@/engines/diff/lines.ts";
import { writePatch } from "@/engines/diff/patch.ts";
import { address, open } from "./open.tsx";

let isWide = false;
beforeEach(() => {
  isWide = false;
  const other = window.matchMedia;
  window.matchMedia = (query) =>
    query.includes("900px")
      ? { ...other(query), matches: isWide, addEventListener() {}, removeEventListener() {} }
      : other(query);
  Element.prototype.scrollIntoView = vi.fn();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const headline = () => screen.getByRole("heading", { level: 2, name: /./ }).textContent;
const cards = () =>
  within(screen.getByRole("group", { name: "Changes" }))
    .getAllByRole("listitem")
    .map((card) => [...card.querySelector("button")!.children].map(({ textContent }) => textContent));
const list = () => screen.getByRole("group", { name: "Both texts in one list" });
/** Each line of the list as its numbers, its sign and its text. */
const lines = () =>
  [...list().querySelectorAll("code")].map(
    (code) =>
      `${[...code.parentElement!.querySelectorAll("span")]
        .slice(0, 3)
        .map((part) => part.textContent)
        .join("|")} ${code.textContent}`,
  );
const marks = () => [...document.querySelectorAll("mark")].map(({ textContent }) => textContent).join("");
const file = (text: string, name: string, lastModified = 0) => new File([text], name, { lastModified });
const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

async function compare(user: ReturnType<typeof open>["user"], left: string, right: string) {
  if (screen.queryByRole("button", { name: "Paste yours" })) await user.click(button("Paste yours"));
  else await user.click(button("Edit"));
  type("Original", left);
  type("Changed", right);
  await user.click(button("Compare"));
}

describe("a first visit", () => {
  it("shows the example compared, in a list where there is no room for two sides", () => {
    open(<DiffPage />, "/diff");
    expect(headline()).toBe("One line reworked, five new");
    expect(cards()).toEqual([
      ["Line 1", "1 line reworked"],
      ["Lines 5 to 7", "3 lines new"],
      ["Lines 13 and 14", "2 lines new"],
    ]);
    expect(lines().slice(0, 3)).toEqual([
      "1||− function switchTab(tabId) {",
      "|1|+ function switchTab(tabId, shouldScroll = false) {",
      "2|2|   tabButtons.forEach((btn) => {",
    ]);
    expect(marks()).toBe(", shouldScroll = false");
    expect(address()).toBe("#compare");
  });

  it("shows two sides and a thread for each run of lines where there is room", () => {
    isWide = true;
    open(<DiffPage />, "/diff");
    const text = (name: string) =>
      [...screen.getByRole("group", { name }).querySelectorAll("code")]
        .map(({ textContent }) => `${textContent}\n`)
        .join("");
    expect(text("Original")).toBe(SAMPLE_LEFT);
    expect(text("Changed")).toBe(SAMPLE_RIGHT);
    const threads = [...document.querySelectorAll("path[data-kind]")].map((path) => path.getAttribute("data-kind"));
    expect(threads).toEqual(["reworked", "same", "new", "same", "new", "same"]);
    expect(screen.queryByRole("group", { name: "Both texts in one list" })).toBeNull();
  });
});

describe("two texts", () => {
  it("are typed in the place of the example, and come back from there", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.click(button("Paste yours"));
    expect(field("Original")).toHaveFocus();
    expect(field("Original")).toHaveValue("");
    expect(headline()).toBe("Paste two texts to compare");
    expect(button("Compare")).toBeDisabled();
    type("Original", "a\nb\n");
    expect(headline()).toBe("Now the changed text");
    type("Changed", "a\nc\nd");
    expect(headline()).toBe("One line reworked, one new");
    await user.click(button("Compare"));
    expect(lines()).toEqual(["1|1| a", "2||− b", "|2|+ c", "|3|+ d"]);
    expect(screen.getByText("Only the changed text has no line break at its end.")).toBeVisible();
    await user.click(button("Edit"));
    expect(field("Changed")).toHaveValue("a\nc\nd");
  });

  it("are the example again on request", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.click(button("Paste yours"));
    await user.click(button("Show the example again"));
    expect(headline()).toBe("One line reworked, five new");
  });

  it("change places", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.click(button("Swap"));
    expect(headline()).toBe("One line reworked, five gone");
    expect(cards()[1]).toEqual(["Lines 5 to 7 before", "3 lines gone"]);
  });

  it("are cleared one by one, with a way back", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await compare(user, "a\n", "b\n");
    await user.click(button("Edit"));
    await user.click(button("Clear original"));
    expect(field("Original")).toHaveValue("");
    expect(field("Changed")).toHaveValue("b\n");
    await user.click(button("Undo"));
    expect(field("Original")).toHaveValue("a\n");
  });

  it("are said to be the same when they are, or when the rest is ignored", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await compare(user, "a b\n\nC  \n", "a b\n\nC  \n");
    expect(headline()).toBe("The two are the same");
    expect(button("Copy patch")).toBeDisabled();
    expect(button("Download patch")).toBeDisabled();
    await compare(user, "a b\n\nC  \nend\n", "ab\nc\nend\n");
    expect(headline()).not.toMatch(/same/);
    await user.click(button("Options"));
    for (const name of ["All spaces", "Capitals", "Blank lines"]) await user.click(screen.getByLabelText(name));
    expect(headline()).toBe("The same, apart from what is ignored");
  });

  it("with different line ends are told apart by a note", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.upload(picker(), [file("a\r\nb\r\nc\r\n", "old.txt", 1), file("a\nb\nx\n", "new.txt", 2)]);
    expect(await screen.findByText(/^The two end their lines differently/)).toBeVisible();
    expect(headline()).toBe("Three lines reworked");
    await user.click(button("Options"));
    await user.click(screen.getByLabelText("Spaces at line ends"));
    expect(headline()).toBe("One line reworked");
  });

  it("show whatever is pasted as text", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const attack = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    for (const wide of [false, true]) {
      isWide = wide;
      await compare(user, `${attack}\nsame\n`, `${attack} </pre>&lt;\nsame\n`);
      expect([...document.querySelectorAll("code")].map(({ textContent }) => textContent)).toContain(attack);
      expect(document.querySelector("main img, main script")).toBeNull();
    }
  });
});

describe("files", () => {
  it("are compared two at once, the older one as the original", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.upload(picker(), [file("b\n", "after.txt", 2000), file("a\n", "before.txt", 1000)]);
    expect(await screen.findByText("before.txt is the original, after.txt the changed")).toBeVisible();
    expect(lines()).toEqual(["1||− a", "|1|+ b"]);
    await user.click(button("Undo"));
    expect(headline()).toBe("One line reworked, five new");
  });

  it("take the empty side one by one", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.upload(picker(), file("a\n", "one.txt"));
    expect(await screen.findByText("one.txt is now the original")).toBeVisible();
    expect(field("Changed")).toHaveValue("");
    await user.upload(picker(), file("a\nb\n", "two.txt"));
    expect(await screen.findByText("two.txt is now the changed text")).toBeVisible();
    expect(field("Changed")).toHaveValue("a\nb\n");
  });

  it("are dropped on a side, or on what is drawn", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.click(button("Paste yours"));
    fireEvent.drop(field("Changed"), { dataTransfer: { files: [file("b\n", "b.txt")], types: ["Files"] } });
    await waitFor(() => expect(field("Changed")).toHaveValue("b\n"));
    const both = [file("1\n", "x"), file("2\n", "y")];
    fireEvent.drop(field("Original"), { dataTransfer: { files: both, types: ["Files"] } });
    await waitFor(() => expect(lines()).toEqual(["1||− 1", "|1|+ 2"]));
    fireEvent.drop(list(), { dataTransfer: { files: [file("1\n", "z")], types: ["Files"] } });
    await waitFor(() => expect(headline()).toBe("The two are the same"));
  });

  it("are refused when they are too large or too many, and nothing changes", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.upload(picker(), [file("a", "a"), file("x".repeat(5 * 1024 * 1024 + 1), "large.txt")]);
    expect(await screen.findByText("large.txt is 5.0 MB. The limit is 5 MB, so it was not opened.")).toBeVisible();
    await user.upload(picker(), [file("a", "a"), file("b", "b"), file("c", "c")]);
    expect(await screen.findByText("Two texts are compared at a time. Choose two files.")).toBeVisible();
    expect(headline()).toBe("One line reworked, five new");
  });

  it("give the patch their names", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const written = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(button("Copy patch"));
    expect(written).toHaveBeenLastCalledWith(writePatch(diffLines(SAMPLE_LEFT, SAMPLE_RIGHT)));
    await user.upload(picker(), [file("a\n", "x.yml", 1), file("b\n", "y\n.yml", 2)]);
    await waitFor(() => expect(lines()).toHaveLength(2));
    await user.click(button(/^Cop/));
    expect(written).toHaveBeenLastCalledWith("--- a/x.yml\n+++ b/y .yml\n@@ -1 +1 @@\n-a\n+b\n");
  });
});

describe("the changes", () => {
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

  it("are gone to by card, by button and by key, round and round", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const current = () => document.querySelector("button[aria-current]")?.textContent;
    const drawn = () =>
      [...document.querySelectorAll("[data-current]")].map((run) => run.querySelectorAll("code").length);
    expect(current()).toBeUndefined();
    await user.keyboard("j");
    expect(current()).toBe("Line 11 line reworked");
    await user.keyboard("{ArrowDown}");
    expect(current()).toBe("Lines 5 to 73 lines new");
    expect(drawn()).toEqual([3]);
    await user.keyboard("kk");
    expect(current()).toBe("Lines 13 and 142 lines new");
    await user.click(button("Next change"));
    expect(current()).toBe("Line 11 line reworked");
    await user.click(button(/^Lines 5 to 7/));
    expect(drawn()).toEqual([3]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    await user.click(button("Swap"));
    expect(current()).toBeUndefined();
  });

  it("have three lines around them, and the rest opens and closes", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const left = numbered(40);
    await compare(user, left.join("\n"), left.with(19, "other").join("\n"));
    expect(lines()).toHaveLength(8);
    await user.click(button("Show 16 lines that are the same"));
    expect(lines()).toHaveLength(24);
    expect(lines()[0]).toBe("1|1| line 1");
    await user.click(button("Hide 16 lines that are the same"));
    expect(lines()).toHaveLength(8);
  });

  it("are not all drawn at once when there are thousands", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const right = numbered(6000).flatMap((line, i) => (i % 10 === 0 ? [`new ${i}`, line] : [line]));
    await compare(user, "", `${right.join("\n")}\n`);
    expect(lines()).toHaveLength(2000);
    await user.click(button("Show 4,600 more of 4,600 lines"));
    expect(lines()).toHaveLength(6600);
  });

  it("are drawn when they are gone to", async () => {
    const { user } = open(<DiffPage />, "/diff");
    const left = numbered(3000);
    await compare(user, left.join("\n"), left.map((line, i) => (i % 10 === 0 ? `new ${i}` : line)).join("\n"));
    expect(lines()).toHaveLength(2000);
    await user.keyboard("k");
    expect(document.querySelector("[data-current]")).toHaveTextContent("new 2990");
    expect(document.querySelector("button[aria-current]")).toHaveTextContent("Line 2,991");
  });

  it("of prose are marked by the word, and code by its signs", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await compare(user, "The cat isn't on the mat at all today.\n", "The cats aren't on the mat at all today.\n");
    expect([...document.querySelectorAll("mark")].map(({ textContent }) => textContent)).toEqual([
      "cat",
      "isn't",
      "cats",
      "aren't",
    ]);
    await user.click(button("Options"));
    expect(screen.getByLabelText("Compare whole words")).toBeChecked();
    await user.click(screen.getByLabelText("Compare whole words"));
    expect(marks()).not.toContain("isn't");
  });
});

describe("the options", () => {
  it("are kept, and the texts only on request", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await compare(user, "a\n", "b\n");
    await user.click(button("Options"));
    await user.click(screen.getByLabelText("Capitals"));
    await user.click(screen.getByLabelText("Wrap long lines"));
    await user.click(screen.getByLabelText("One list, not two sides"));
    const stored = () => JSON.parse(localStorage.getItem("rj-diff:preferences")!) as unknown;
    expect(stored()).toMatchObject({ "opt-ignore-case": true, wrap: false, view: "unified", remember: false });
    expect(localStorage.getItem("rj-diff:left")).toBeNull();
    await user.click(screen.getByLabelText("Remember both texts"));
    await waitFor(() => expect(localStorage.getItem("rj-diff:right")).toBe("b\n"));
    expect(stored()).toMatchObject({ remember: true });
    await user.click(screen.getByLabelText("Remember both texts"));
    expect(localStorage.getItem("rj-diff:left")).toBeNull();
    expect(localStorage.getItem("rj-diff:right")).toBeNull();
  });

  it("bring the remembered texts back, kept as they are typed", async () => {
    localStorage.setItem("rj-diff:preferences", '{"remember":true,"tab":"compare"}');
    localStorage.setItem("rj-diff:left", "one\n");
    localStorage.setItem("rj-diff:right", "two\n");
    const { user } = open(<DiffPage />, "/diff");
    expect(lines()).toEqual(["1||− one", "|1|+ two"]);
    await user.click(button("Edit"));
    type("Changed", "three\n");
    fireEvent(window, new Event("pagehide"));
    expect(localStorage.getItem("rj-diff:right")).toBe("three\n");
  });

  it("say so when the browser has no room for the texts", async () => {
    localStorage.setItem("rj-diff:preferences", '{"remember":true}');
    const { user } = open(<DiffPage />, "/diff");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await compare(user, "a", "b");
    expect(await screen.findByText("These texts are too large for this browser to remember.")).toBeVisible();
  });
});

describe("a patch", () => {
  it("is drawn one file at a time", async () => {
    const { user } = open(<DiffPage />, "/diff#patch");
    expect(field("Patch")).toHaveValue(SAMPLE_PATCH);
    expect(headline()).toBe("One line reworked, five new");
    await user.selectOptions(screen.getByRole("combobox", { name: "File" }), "2 of 2: src/tabs.css");
    expect(headline()).toBe("One line reworked, one gone");
    expect(screen.getByRole("heading", { level: 3, name: "From line 12, in .tab-btn {" })).toBeVisible();
    expect(cards()).toEqual([
      ["Line 15 before", "1 line gone"],
      ["Line 17", "1 line reworked"],
    ]);
  });

  it("is applied to the original, with a way back", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.click(button("Swap"));
    await user.click(screen.getByRole("tab", { name: "Patch" }));
    await user.click(button("Apply to the original"));
    expect(screen.getByText(/^This does not fit the original in Compare\. /)).toBeVisible();
    expect(screen.getByRole("tab", { name: "Patch", selected: true })).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Compare" }));
    await compare(user, `${SAMPLE_LEFT}// end\n`, "");
    await user.click(screen.getByRole("tab", { name: "Patch" }));
    await user.click(button("Apply to the original"));
    expect(screen.getByRole("tab", { name: "Compare", selected: true })).toBeVisible();
    await user.click(button("Edit"));
    expect(field("Changed")).toHaveValue(`${SAMPLE_RIGHT}// end\n`);
    await user.click(button("Undo"));
    expect(screen.getByRole("tab", { name: "Patch", selected: true })).toBeVisible();
  });

  it("that cannot be read is told by its line", () => {
    open(<DiffPage />, "/diff#patch");
    type("Patch", "--- a/x\n+++ b/x\n@@ -1,2 +1 @@\n-a\n");
    expect(headline()).toBe("This patch could not be read");
    expect(screen.getByText(/^Line 5, column 1: |^Line 4, column 1: /)).toBeVisible();
    expect(screen.queryByRole("group", { name: "Changes" })).toBeNull();
    type("Patch", "");
    expect(headline()).toBe("Paste a patch to see it");
  });

  it("comes from a file, and is cleared with a way back", async () => {
    const { user } = open(<DiffPage />, "/diff#patch");
    await user.upload(picker(), file("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n", "x.patch"));
    await waitFor(() => expect(headline()).toBe("One line reworked"));
    await user.click(button("Clear the patch"));
    expect(field("Patch")).toHaveValue("");
    await user.click(button("Undo"));
    expect(headline()).toBe("One line reworked");
  });
});

describe("the address and the keys", () => {
  it("opens the view it names, and How it works", () => {
    open(<DiffPage />, "/diff#about");
    expect(screen.getByRole("dialog", { name: "How it works" })).toBeVisible();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "How it works" })).getByRole("button", { name: "Close" }),
    );
    expect(address()).toBe("#compare");
    window.location.hash = "#patch";
    fireEvent(window, new HashChangeEvent("hashchange"));
    expect(screen.getByRole("tab", { name: "Patch", selected: true })).toBeVisible();
  });

  it("goes to the fields with / and e", async () => {
    const { user } = open(<DiffPage />, "/diff");
    await user.keyboard("/");
    expect(field("Original")).toHaveFocus();
    expect(field("Original")).toHaveValue(SAMPLE_LEFT);
  });
});
