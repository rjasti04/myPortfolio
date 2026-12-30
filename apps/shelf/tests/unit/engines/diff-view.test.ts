import { describe, expect, it } from "vitest";
import { diffLines, type DiffOptions } from "@/engines/diff/lines.ts";
import { parsePatch, patchToView, writePatch } from "@/engines/diff/patch.ts";
import { refineChanges, refineLinePair, wordsOf } from "@/engines/diff/refine.ts";
import {
  cardsOf,
  extentsOf,
  firstRows,
  headlineOf,
  looksLikeProse,
  ribbonOf,
  sectionsOf,
  sectionsOfPatch,
  type Section,
} from "@/engines/diff/view.ts";

const compare = (left: string[], right: string[], options?: DiffOptions) =>
  diffLines(left.join("\n") + "\n", right.join("\n") + "\n", options);
const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);
const drawn = (sections: Section[]) =>
  sections.map(({ fold, bands }) => [
    fold && `${fold.lines}${fold.isOpen ? " open" : ""}`,
    ...bands.map(
      ({ kind, leftStart, leftLines, rightStart, rightLines }) =>
        `${kind} ${leftStart}+${leftLines.length} ${rightStart}+${rightLines.length}`,
    ),
  ]);

describe("the sections of a comparison", () => {
  it("shows three unchanged lines around a change and folds the rest", () => {
    const { changes } = compare(numbered(1, 30), [...numbered(1, 14), "new", ...numbered(15, 30)]);
    expect(drawn(sectionsOf(changes, new Set()))).toEqual([
      ["11", "same 11+3 11+3", "new 14+0 14+1", "same 14+3 15+3"],
      ["13"],
    ]);
    expect(drawn(sectionsOf(changes, new Set([0, 2])))).toEqual([
      ["11 open", "same 0+14 0+14", "new 14+0 14+1", "same 14+3 15+3"],
      ["13 open", "same 17+13 18+13"],
    ]);
  });

  it("does not fold three lines to save none", () => {
    const { changes } = compare(numbered(1, 9), ["new", ...numbered(1, 9), "end"]);
    expect(drawn(sectionsOf(changes, new Set()))).toEqual([[null, "new 0+0 0+1", "same 0+9 1+9", "new 9+0 10+1"]]);
  });

  it("sets as many lines opposite each other as there are, and calls the others new or gone", () => {
    const more = compare(["a", "b", "z"], ["c", "d", "e", "f", "z"]);
    expect(drawn(sectionsOf(more.changes, new Set()))).toEqual([
      [null, "reworked 0+2 0+2", "new 2+0 2+2", "same 2+1 4+1"],
    ]);
    const fewer = compare(["a", "b", "c", "z"], ["d", "z"]);
    expect(drawn(sectionsOf(fewer.changes, new Set()))).toEqual([
      [null, "reworked 0+1 0+1", "gone 1+2 1+0", "same 3+1 1+1"],
    ]);
  });

  it("holds every line of both sides once all is open, whatever is ignored", () => {
    const left = ["a", "", "", "b", ...numbered(1, 20), "  c", "d", ""];
    const right = ["a", "b", "", ...numbered(1, 9), "x", ...numbered(12, 20), "c", "", "D", "e"];
    for (const options of [{}, { ignoreBlankLines: true }, { ignoreWhitespace: true, ignoreCase: true }]) {
      const { changes } = compare(left, right, options);
      const bands = sectionsOf(changes, new Set(changes.keys())).flatMap(({ bands }) => bands);
      expect(bands.flatMap(({ leftLines }) => leftLines)).toEqual(left);
      expect(bands.flatMap(({ rightLines }) => rightLines)).toEqual(right);
      let [atLeft, atRight] = [0, 0];
      for (const { leftStart, leftLines, rightStart, rightLines } of bands) {
        if (leftLines.length) expect(leftStart).toBe(atLeft);
        if (rightLines.length) expect(rightStart).toBe(atRight);
        atLeft += leftLines.length;
        atRight += rightLines.length;
      }
    }
  });

  it("folds two texts that are the same whole", () => {
    const { changes } = compare(numbered(1, 10), numbered(1, 10));
    expect(drawn(sectionsOf(changes, new Set()))).toEqual([["10"]]);
  });
});

describe("a long comparison", () => {
  const { changes } = compare(numbered(1, 50), [...numbered(1001, 1040), ...numbered(1, 10)]);
  const sections = sectionsOf(changes, new Set());

  it("is cut to so many rows, and says how many lines are left out", () => {
    const all = firstRows(sections, 10_000);
    expect(all).toEqual({ sections, rest: 0 });
    const rows = (shown: Section[]) =>
      shown
        .flatMap(({ bands }) => bands)
        .reduce(
          (sum, { kind, leftLines, rightLines }) =>
            sum + (kind === "same" ? leftLines.length : leftLines.length + rightLines.length),
          0,
        );
    for (const limit of [1, 7, 30, 55]) {
      const cut = firstRows(sections, limit);
      expect(rows(cut.sections)).toBeLessThanOrEqual(limit);
      expect(rows(cut.sections) + cut.rest).toBe(rows(sections));
    }
  });

  it("tells how far down each change begins", () => {
    const { changes } = compare(numbered(1, 60), numbered(1, 60).with(9, "x").toSpliced(30, 2).toSpliced(50, 0, "y"));
    const sections = sectionsOf(changes, new Set([0]));
    const cards = cardsOf(sections);
    expect(cards).toHaveLength(3);
    for (const { id, rowsAbove } of cards) {
      const drawn = (limit: number) =>
        firstRows(sections, limit)
          .sections.flatMap(({ bands }) => bands)
          .some(({ change }) => change === id);
      expect(drawn(rowsAbove)).toBe(false);
      expect(drawn(rowsAbove + 2)).toBe(true);
    }
  });
});

describe("the words for a change", () => {
  it("counts lines, in words where that is easy to read", () => {
    const say = (modifications: number, additions: number, deletions: number) =>
      headlineOf({ modifications, additions, deletions });
    expect(say(1, 5, 0)).toBe("One line reworked, five new");
    expect(say(0, 0, 2)).toBe("Two lines gone");
    expect(say(12, 1, 1400)).toBe("Twelve lines reworked, one new, 1,400 gone");
    expect(say(0, 0, 0)).toBe("");
  });

  it("names each change by its lines", () => {
    const left = ["a", ...numbered(1, 5), "gone 1", "gone 2", ...numbered(6, 10), "b", "c"];
    const right = ["A", ...numbered(1, 5), ...numbered(6, 10), "B", "C", "D", "E"];
    const cards = cardsOf(sectionsOf(compare(left, right).changes, new Set()));
    expect(cards.map(({ title, says }) => [title, says])).toEqual([
      ["Line 1", "1 line reworked"],
      ["Lines 7 and 8 before", "2 lines gone"],
      ["Lines 12 to 15", "2 lines reworked, 2 new"],
    ]);
  });
});

describe("a patch", () => {
  it("is drawn as its hunks, each with its place, and the same changes as the comparison", () => {
    const left = numbered(1, 60);
    const right = left.with(4, "other").toSpliced(40, 1).toSpliced(50, 0, "more");
    const compared = compare(left, right);
    const read = parsePatch(writePatch(compared).replace(/@@$/m, "@@ function draw() {"));
    const sections = sectionsOfPatch(patchToView(read).hunks);
    expect(sections.map(({ place }) => place)).toEqual([
      "From line 2, in function draw() {",
      "From line 38",
      "From line 48",
    ]);
    const cards = (from: Section[]) => cardsOf(from).map(({ id, title, says }) => [id, title, says]);
    expect(cards(sections)).toEqual(cards(sectionsOf(compared.changes, new Set())));
  });
});

describe("the ribbons", () => {
  it("join the lines the engine paired, and begin new ones at a point", () => {
    const { changes } = compare(["a", "b", "c", "z"], ["A", "b", "c", "new", "newer", "z"]);
    const { bands } = sectionsOf(changes, new Set())[0]!;
    expect(bands.map(({ kind }) => kind)).toEqual(["reworked", "same", "new", "same"]);
    expect(extentsOf(bands, 10)).toEqual([
      { left: [0, 10], right: [0, 10] },
      { left: [10, 30], right: [10, 30] },
      { left: [30, 30], right: [30, 50] },
      { left: [30, 40], right: [50, 60] },
    ]);
    expect(ribbonOf({ left: [30, 30], right: [30, 50] }, 100)).toBe("M0 29C50 29 50 30 100 30V50C50 50 50 31 0 31Z");
  });

  it("leave no gap and never cross", () => {
    const left = ["a", "b", "c", ...numbered(1, 5), "x", "y", ...numbered(6, 8)];
    const right = ["b", "C", ...numbered(1, 5), "p", "q", "r", ...numbered(6, 8), "end"];
    const { bands } = sectionsOf(compare(left, right).changes, new Set())[0]!;
    const extents = extentsOf(bands, 24);
    for (const [index, { left, right }] of extents.entries()) {
      const above = extents[index - 1] ?? { left: [0, 0], right: [0, 0] };
      expect([left[0], right[0]]).toEqual([above.left[1], above.right[1]]);
    }
    expect(extents.at(-1)).toMatchObject({ left: [0, 0].with(0, extents.at(-1)!.left[0]).with(1, 13 * 24) });
  });
});

describe("prose", () => {
  it("is told from code and data", () => {
    const prose = [
      "It was the best of times, it was the worst of times.\n\nIt was the age of wisdom.",
      "Die Straße war leer, und niemand kam an diesem Abend vorbei.",
      "# Release notes\n\nThis release makes the page faster and fixes two bugs.\nSee below for what is new.",
    ];
    for (const text of prose) expect(looksLikeProse(text), text).toBe(true);
    const code = [
      "",
      "const a = 1;\nfunction draw(it) {\n  return it.a;\n}",
      '{ "a": 1 }',
      "name: Ada\nrole: staff member of the core team",
      "a,b,c\n1,2,3",
      "SELECT a FROM b WHERE c = 1;",
      "def run(self):\n    return self.value",
    ];
    for (const text of code) expect(looksLikeProse(text), text).toBe(false);
  });

  it("is compared by whole words, in any language", () => {
    expect(wordsOf("Isn’t über-cool: déjà vu").map(({ text }) => text)).toEqual([
      ...["Isn’t", " ", "über-cool", ":", " ", "déjà", " ", "vu"],
    ]);
    const marked = (line: string, spans: { start: number; end: number; changed: boolean }[]) =>
      spans.filter(({ changed }) => changed).map(({ start, end }) => line.slice(start, end));
    const [left, right] = ["Die Straße war leer.", "Die Straßen war voll."];
    const pair = refineLinePair(left, right, { byWord: true })!;
    expect(marked(left, pair.left)).toEqual(["Straße", "leer"]);
    expect(marked(right, pair.right)).toEqual(["Straßen", "voll"]);
  });

  it("marks the words of a paragraph too long for a line of code", () => {
    const left = `${"many words here ".repeat(200)}then the end`;
    const { changes } = diffLines(left, left.replace("then", "and"));
    expect(refineChanges(changes)[0]!.refine).toEqual([null]);
    expect(refineChanges(changes, { byWord: true })[0]!.refine![0]!.left.filter(({ changed }) => changed)).toHaveLength(
      1,
    );
  });
});
