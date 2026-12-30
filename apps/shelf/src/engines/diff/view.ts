/**
 * What the page draws of a comparison or of a patch: runs of lines of one kind, in
 * sections with the unchanged parts between them folded away, a card for each change,
 * a sentence for them all, and the ribbons that join the two sides.
 */

import type { Change, Hunk, Stats } from "./lines.ts";

export type Kind = "same" | "reworked" | "new" | "gone";

/** A run of lines of one kind. Only `same` and `reworked` have lines on both sides, and as many on each. */
export interface Band {
  kind: Kind;
  /** The change it is part of, by its place among them. Null for lines that are the same. */
  change: number | null;
  leftStart: number;
  leftLines: readonly string[];
  rightStart: number;
  rightLines: readonly string[];
  marks: NonNullable<Change["refine"]>;
}

/** Unchanged lines that are folded away. Opened, they are the first lines of the section. */
export interface Fold {
  id: number;
  lines: number;
  isOpen: boolean;
}

export interface Section {
  id: number;
  fold: Fold | null;
  /** In a patch: the place it starts at, with what Git says is around it. */
  place: string | null;
  bands: Band[];
}

export interface ChangeCard {
  id: number;
  kinds: Kind[];
  title: string;
  says: string;
  /** Rows of the page above it, unfolded parts included. */
  rowsAbove: number;
}

/** Unchanged lines shown on each side of a change, as in a patch. */
const CONTEXT = 3;
/** Fewer lines are not worth a click. */
const FEWEST_FOLDED = 4;

/** A change as bands: the lines that stand opposite each other are reworked, and the rest is new or gone. */
function bandsOf(change: Change, id: number | null): Band[] {
  const { type, leftStart, rightStart, leftLines, rightLines, refine = [] } = change;
  const band = (kind: Kind, from: number, leftTo: number, rightTo: number): Band => ({
    kind,
    change: id,
    leftStart: leftStart + Math.min(from, leftLines.length),
    leftLines: leftLines.slice(from, leftTo),
    rightStart: rightStart + Math.min(from, rightLines.length),
    rightLines: rightLines.slice(from, rightTo),
    marks: kind === "reworked" ? refine : [],
  });
  if (type === "equal") return [band("same", 0, leftLines.length, rightLines.length)];
  const paired = type === "replace" ? Math.min(leftLines.length, rightLines.length) : 0;
  const bands: Band[] = [];
  if (paired > 0) bands.push(band("reworked", 0, paired, paired));
  if (leftLines.length > paired) bands.push(band("gone", paired, leftLines.length, paired));
  if (rightLines.length > paired) bands.push(band("new", paired, paired, rightLines.length));
  return bands;
}

/**
 * Adds a change under those above it. The engine may give two changes with nothing
 * unchanged between them, which to a reader are one: they share a number, and what is
 * of one kind and next to each other becomes one band.
 */
function addTo(bands: Band[], more: Band[]): void {
  for (const band of more) {
    const last = bands.at(-1);
    const isNext =
      last?.kind === band.kind &&
      last.change === band.change &&
      last.leftStart + last.leftLines.length === band.leftStart &&
      last.rightStart + last.rightLines.length === band.rightStart;
    if (!isNext) {
      bands.push(band);
      continue;
    }
    bands[bands.length - 1] = {
      ...last,
      leftLines: [...last.leftLines, ...band.leftLines],
      rightLines: [...last.rightLines, ...band.rightLines],
      // Pairs without marks of their own keep the later ones in their places.
      marks: band.marks.length
        ? [...last.leftLines.map((_, index) => last.marks[index] ?? null), ...band.marks]
        : last.marks,
    };
  }
}

const partOf = (change: Change, from: number, to: number): Change => ({
  ...change,
  leftStart: change.leftStart + from,
  leftLines: change.leftLines.slice(from, to),
  rightStart: change.rightStart + from,
  rightLines: change.rightLines.slice(from, to),
});

/** The sections of a comparison. A fold is named by the place of its unchanged run. */
export function sectionsOf(changes: readonly Change[], opened: ReadonlySet<number>): Section[] {
  const sections: Section[] = [{ id: 0, fold: null, place: null, bands: [] }];
  let id = -1;
  for (const [index, change] of changes.entries()) {
    const { bands } = sections.at(-1)!;
    if (change.type !== "equal") {
      if (index === 0 || changes[index - 1]!.type === "equal") id += 1;
      addTo(bands, bandsOf(change, id));
      continue;
    }
    // With blank lines ignored the two sides of an unchanged run may differ in length.
    const isEven = change.leftLines.length === change.rightLines.length;
    const lines = change.leftLines.length;
    const before = index === 0 ? 0 : CONTEXT;
    const after = index === changes.length - 1 ? 0 : CONTEXT;
    const folded = lines - before - after;
    if (folded < FEWEST_FOLDED || !isEven) {
      bands.push(...bandsOf(change, null));
      continue;
    }
    if (before) bands.push(...bandsOf(partOf(change, 0, before), null));
    const isOpen = opened.has(index);
    const rest = partOf(change, isOpen ? before : lines - after, lines);
    const section = { id: index + 1, fold: { id: index, lines: folded, isOpen }, place: null };
    sections.push({ ...section, bands: rest.leftLines.length ? bandsOf(rest, null) : [] });
  }
  return sections.filter(({ fold, bands }) => fold || bands.length);
}

/** The sections of a patch, which holds its hunks and nothing of what is between them. */
export function sectionsOfPatch(hunks: readonly Hunk[]): Section[] {
  let id = -1;
  return hunks.map(({ changes, leftStart, rightStart, header }, index) => {
    const line = (changes.some(({ rightLines }) => rightLines.length) ? rightStart : leftStart) + 1;
    const around = header?.trim();
    const bands: Band[] = [];
    for (const [at, change] of changes.entries()) {
      const isChange = change.type !== "equal";
      if (isChange && (at === 0 || changes[at - 1]!.type === "equal")) id += 1;
      addTo(bands, bandsOf(change, isChange ? id : null));
    }
    const place = `From line ${line.toLocaleString("en")}${around ? `, in ${around}` : ""}`;
    return { id: index, fold: null, place, bands };
  });
}

const rowsIn = ({ leftLines, rightLines, kind }: Band) =>
  kind === "same" ? Math.max(leftLines.length, rightLines.length) : leftLines.length + rightLines.length;

/** The first rows of a long comparison, and how many lines that leaves out. */
export function firstRows(sections: readonly Section[], limit: number): { sections: Section[]; rest: number } {
  const shown: Section[] = [];
  let left = limit;
  let rest = 0;
  for (const section of sections) {
    const bands: Band[] = [];
    for (const band of section.bands) {
      const rows = rowsIn(band);
      if (rows <= left) {
        bands.push(band);
        left -= rows;
        continue;
      }
      const perSide = band.kind === "reworked" ? Math.floor(left / 2) : left;
      if (perSide > 0) {
        const cut = { leftLines: band.leftLines.slice(0, perSide), rightLines: band.rightLines.slice(0, perSide) };
        bands.push({ ...band, ...cut });
      }
      rest += rows - (band.kind === "reworked" ? perSide * 2 : perSide);
      left = 0;
    }
    if (rest === 0 || bands.length) shown.push({ ...section, bands });
  }
  return { sections: shown, rest };
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const inWords = (n: number) => WORDS[n] ?? n.toLocaleString("en");

/** `One line reworked, five new`. */
export function headlineOf({ modifications, additions, deletions }: Stats): string {
  const parts = [
    [modifications, "reworked"],
    [additions, "new"],
    [deletions, "gone"],
  ] as const;
  const said = parts
    .filter(([n]) => n > 0)
    .map(([n, what], index) => `${inWords(n)}${index === 0 ? (n === 1 ? " line" : " lines") : ""} ${what}`)
    .join(", ");
  return said && said[0]!.toUpperCase() + said.slice(1);
}

function rangeOf(start: number, lines: number): string {
  const [first, last] = [start + 1, start + lines].map((line) => line.toLocaleString("en"));
  if (lines === 1) return `Line ${first}`;
  return lines === 2 ? `Lines ${first} and ${last}` : `Lines ${first} to ${last}`;
}

/** A card for each change, in order. A change is named by its lines as they are now, or as they were when none are left. */
export function cardsOf(sections: readonly Section[]): ChangeCard[] {
  const cards: ChangeCard[] = [];
  let rows = 0;
  let rowsAbove = 0;
  let bands: Band[] = [];
  const close = () => {
    const [first] = bands;
    if (!first) return;
    const size = (side: "leftLines" | "rightLines") => bands.reduce((sum, band) => sum + band[side].length, 0);
    const isGone = size("rightLines") === 0;
    const parts = (["reworked", "new", "gone"] as const).flatMap((kind) => {
      const lines = bands
        .filter((band) => band.kind === kind)
        .reduce((sum, { leftLines, rightLines }) => sum + Math.max(leftLines.length, rightLines.length), 0);
      return lines ? [{ kind, lines }] : [];
    });
    cards.push({
      id: first.change!,
      kinds: parts.map(({ kind }) => kind),
      title: isGone
        ? `${rangeOf(first.leftStart, size("leftLines"))} before`
        : rangeOf(first.rightStart, size("rightLines")),
      says: parts
        .map(({ kind, lines }, index) => {
          const unit = index ? "" : lines === 1 ? " line" : " lines";
          return `${lines.toLocaleString("en")}${unit} ${kind}`;
        })
        .join(", "),
      rowsAbove,
    });
    bands = [];
  };
  for (const band of sections.flatMap(({ bands }) => bands)) {
    if (band.change === null || (bands[0] && bands[0].change !== band.change)) close();
    if (bands.length === 0) rowsAbove = rows;
    rows += rowsIn(band);
    if (band.change !== null) bands.push(band);
  }
  close();
  return cards;
}

/** Where a band begins and ends on each side, down its section. */
export interface Extent {
  left: readonly [number, number];
  right: readonly [number, number];
}

/** With every line as high as the next, which is so until one is wrapped. */
export function extentsOf(bands: readonly Band[], lineHeight: number): Extent[] {
  let [left, right] = [0, 0];
  return bands.map(({ leftLines, rightLines }) => {
    const from = [left, right] as const;
    left += leftLines.length * lineHeight;
    right += rightLines.length * lineHeight;
    return { left: [from[0], left], right: [from[1], right] };
  });
}

/** A side without lines is a point, wide enough to be seen. */
const ends = ([from, to]: readonly [number, number]) =>
  (from === to ? [from - 1, to + 1] : [from, to]) as [number, number];

/** The ribbon that joins a band's lines on the left to those on the right. */
export function ribbonOf({ left, right }: Extent, width: number): string {
  const [a, b] = ends(left);
  const [c, d] = ends(right);
  const middle = width / 2;
  return `M0 ${a}C${middle} ${a} ${middle} ${c} ${width} ${c}V${d}C${middle} ${d} ${middle} ${b} 0 ${b}Z`;
}

/** Text to read rather than to run: most lines hold several words, and few hold a program's signs. */
export function looksLikeProse(text: string): boolean {
  const lines = text
    .split("\n", 400)
    .filter((line) => line.trim())
    .slice(0, 200);
  const isWords = (line: string) =>
    (line.match(/\p{L}[\p{L}’'-]*/gu)?.length ?? 0) >= 5 &&
    !/[{}<>=;|\\$`]|\w\(|\)\s*$|^\s*(#!|\/\/|\/\*)|["']\s*:|^\s*[\w-]+:\s/.test(line);
  return lines.length > 0 && lines.filter(isWords).length / lines.length >= 0.6;
}
