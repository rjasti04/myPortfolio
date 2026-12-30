/**
 * Compares two texts by line: Myers' algorithm in its linear-space form, then hunks.
 *
 * Three things stand between a visitor's paste and a frozen tab. The lines the two
 * share at the start and the end are set aside first. The search is metered. When
 * the meter runs out, a histogram takes over: it anchors on the rarest line both
 * sides hold, which gives a good result, not the shortest one. `algorithm` says
 * which one answered, and the page says so too.
 *
 * Lines are compared by a key, never by themselves, so that an option such as
 * `ignoreWhitespace` changes what counts as equal and nothing about what is shown.
 */

export type ChangeType = "equal" | "insert" | "delete" | "replace";
type OpType = Exclude<ChangeType, "replace">;

/** A run of one kind, as half-open ranges into the two sequences. */
export interface Op {
  type: OpType;
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** A part of a line, and whether it differs from the other side's. */
export interface Span {
  start: number;
  end: number;
  changed: boolean;
}

export interface Change {
  type: ChangeType;
  leftStart: number;
  leftLines: string[];
  rightStart: number;
  rightLines: string[];
  /** One entry for each pair of lines of a `replace`; null shows the pair as whole lines. */
  refine?: ({ left: Span[]; right: Span[] } | null)[];
}

export interface Hunk {
  leftStart: number;
  leftCount: number;
  rightStart: number;
  rightCount: number;
  changes: Change[];
  header?: string;
}

export interface Side {
  lines: string[];
  /** The last line has no newline after it. */
  noEol: boolean;
}

export interface Stats {
  additions: number;
  deletions: number;
  modifications: number;
}

export type Algorithm = "myers" | "histogram" | "patch";

export interface DiffResult {
  changes: Change[];
  hunks: Hunk[];
  algorithm: Algorithm;
  identical: boolean;
  stats: Stats;
  left: Side;
  right: Side;
}

export interface KeyOptions {
  trimTrailing?: boolean;
  ignoreWhitespace?: boolean;
  ignoreCase?: boolean;
}

export interface SequenceOptions {
  maxWork?: number;
  /** Is told the steps the search took. */
  onWork?: (work: number) => void;
  forceHistogram?: boolean;
}

export interface DiffOptions extends KeyOptions, SequenceOptions {
  ignoreBlankLines?: boolean;
  context?: number;
}

interface Meter {
  work: number;
  limit: number;
}

type Keys = readonly string[];

/**
 * Inner k-loop steps allowed across all middle-snake searches for one diff
 * before the histogram fallback takes over. Tuned so the worst case costs a
 * visitor a fraction of a second rather than a frozen tab; `options.maxWork`
 * overrides it, and the tests use a deliberately tiny value to force the
 * fallback path on small inputs.
 */
const DEFAULT_MAX_WORK = 2_000_000;

/**
 * Appended to the comparison key of a final line that has no newline after it,
 * when the other side's final line does. See `diffLines`.
 */
const NO_EOL_MARKER = "\u0000\u0000no-newline-at-eof";

/** Recursion guard for the histogram fallback on adversarial input. Every second step takes a quarter off at least. */
const MAX_HISTOGRAM_DEPTH = 100;

/** Lines this long stop being worth a character-level refinement pass. */
export const MAX_REFINE_LENGTH = 2000;

/** Thrown internally when the Myers meter trips. Never escapes this module. */
const WORK_EXCEEDED = Symbol("diff:work-exceeded");

/**
 * Split text into lines, dropping the terminators but remembering whether the
 * last line had one.
 *
 * Splitting on `\n` alone leaves a `\r` at the end of every line of a CRLF
 * file, which is deliberate: those files genuinely differ byte for byte from
 * their LF twins, so the default diff says so. `trimTrailing` is what makes
 * the two compare equal, because `\r` is trailing whitespace — one option,
 * not a special case.
 */
export function splitLines(text: string): Side {
  if (text.length === 0) return { lines: [], noEol: false };
  const lines = text.split("\n");
  const noEol = lines[lines.length - 1] !== "";
  if (!noEol) lines.pop();
  return { lines, noEol };
}

/**
 * Derive the comparison key for a line. The rendered text is always the
 * original; only equality testing sees this.
 */
export function lineKey(line: string, options: KeyOptions = {}): string {
  let key = line;
  if (options.trimTrailing) {
    // Not a pattern: over a long run of spaces inside the line, one starts again at every space.
    let end = key.length;
    while (end > 0 && " \t\r".includes(key[end - 1]!)) end -= 1;
    key = key.slice(0, end);
  }
  if (options.ignoreWhitespace) key = key.replace(/\s+/g, "");
  if (options.ignoreCase) key = key.toLowerCase();
  return key;
}

/**
 * Myers' middle snake over `a[aLo..aHi)` and `b[bLo..bHi)`.
 *
 * Returns the snake bounding the middle of an optimal edit script, together
 * with the edit distance `d` that found it. `vf` and `vb` are caller-owned
 * scratch arrays so the recursion allocates once rather than per call.
 *
 * Only indices in `[-d-1, d+1]` are ever read and every index in `[-d, d]` is
 * written each round, so values left behind by a previous call at other
 * offsets can never be reached. That is why only the two seeds below need
 * clearing between calls.
 */
function middleSnake(
  a: Keys,
  b: Keys,
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  vf: Int32Array,
  vb: Int32Array,
  offset: number,
  meter: Meter,
) {
  const n = aHi - aLo;
  const m = bHi - bLo;
  const delta = n - m;
  const odd = (delta & 1) === 1;
  const max = Math.ceil((n + m) / 2) + 1;

  vf[offset + 1] = 0;
  vb[offset + 1] = 0;

  for (let d = 0; d <= max; d++) {
    meter.work += d + 1;
    if (meter.work > meter.limit) throw WORK_EXCEEDED;

    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && vf[offset + k - 1]! < vf[offset + k + 1]!)
          ? vf[offset + k + 1]!
          : vf[offset + k - 1]! + 1;
      let y = x - k;
      const xStart = x;
      const yStart = y;
      while (x < n && y < m && a[aLo + x] === b[bLo + y]) {
        x++;
        y++;
      }
      vf[offset + k] = x;
      if (odd && delta - k >= -(d - 1) && delta - k <= d - 1) {
        if (x + vb[offset + (delta - k)]! >= n) {
          return {
            d: 2 * d - 1,
            xStart: aLo + xStart,
            yStart: bLo + yStart,
            xEnd: aLo + x,
            yEnd: bLo + y,
          };
        }
      }
    }

    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && vb[offset + k - 1]! < vb[offset + k + 1]!)
          ? vb[offset + k + 1]!
          : vb[offset + k - 1]! + 1;
      let y = x - k;
      const xStart = x;
      const yStart = y;
      while (x < n && y < m && a[aHi - 1 - x] === b[bHi - 1 - y]) {
        x++;
        y++;
      }
      vb[offset + k] = x;
      if (!odd && delta - k >= -d && delta - k <= d) {
        if (x + vf[offset + (delta - k)]! >= n) {
          return {
            d: 2 * d,
            xStart: aHi - x,
            yStart: bHi - y,
            xEnd: aHi - xStart,
            yEnd: bHi - yStart,
          };
        }
      }
    }
  }

  // Unreachable: `max` is chosen so a solution is always found by then.
  return null;
}

/**
 * Emit the edit script for a range known to need at most one insertion or one
 * deletion (`d <= 1`).
 *
 * Recursing on the middle snake is only safe while `d > 1` — at `d <= 1` the
 * snake can sit flush against a boundary and hand back a sub-range the same
 * size as its parent, which never terminates. Peeling the shared prefix and
 * suffix by hand settles those cases directly, and is the base case the
 * recursion below leans on.
 */
function emitTrivial(a: Keys, b: Keys, aLo: number, aHi: number, bLo: number, bHi: number, out: Op[]) {
  const n = aHi - aLo;
  const m = bHi - bLo;

  let p = 0;
  while (p < n && p < m && a[aLo + p] === b[bLo + p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && a[aHi - 1 - s] === b[bHi - 1 - s]) s++;

  if (p > 0) out.push({ type: "equal", aStart: aLo, aEnd: aLo + p, bStart: bLo, bEnd: bLo + p });
  if (aLo + p < aHi - s) {
    out.push({ type: "delete", aStart: aLo + p, aEnd: aHi - s, bStart: bLo + p, bEnd: bLo + p });
  }
  if (bLo + p < bHi - s) {
    out.push({ type: "insert", aStart: aHi - s, aEnd: aHi - s, bStart: bLo + p, bEnd: bHi - s });
  }
  if (s > 0) out.push({ type: "equal", aStart: aHi - s, aEnd: aHi, bStart: bHi - s, bEnd: bHi });
}

function myersRecurse(
  a: Keys,
  b: Keys,
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  vf: Int32Array,
  vb: Int32Array,
  offset: number,
  meter: Meter,
  out: Op[],
) {
  const n = aHi - aLo;
  const m = bHi - bLo;

  if (n === 0 && m === 0) return;
  if (n === 0) {
    out.push({ type: "insert", aStart: aLo, aEnd: aLo, bStart: bLo, bEnd: bHi });
    return;
  }
  if (m === 0) {
    out.push({ type: "delete", aStart: aLo, aEnd: aHi, bStart: bLo, bEnd: bLo });
    return;
  }

  const snake = middleSnake(a, b, aLo, aHi, bLo, bHi, vf, vb, offset, meter);
  if (!snake || snake.d <= 1) {
    emitTrivial(a, b, aLo, aHi, bLo, bHi, out);
    return;
  }

  myersRecurse(a, b, aLo, snake.xStart, bLo, snake.yStart, vf, vb, offset, meter, out);
  if (snake.xEnd > snake.xStart) {
    out.push({
      type: "equal",
      aStart: snake.xStart,
      aEnd: snake.xEnd,
      bStart: snake.yStart,
      bEnd: snake.yEnd,
    });
  }
  myersRecurse(a, b, snake.xEnd, aHi, snake.yEnd, bHi, vf, vb, offset, meter, out);
}

/** Steps for the lines between two anchors, where the exact search is tried again. */
const MAX_GAP_WORK = 20_000;

/** The longest run of pairs that climbs on both sides. They come in the order of `a`. */
function climbing(pairs: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  // For each length, the pair that ends such a run lowest, and for each pair the one before it.
  const ends: number[] = [];
  const before = new Int32Array(pairs.length);
  for (const [index, [, y]] of pairs.entries()) {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]![1] < y) low = middle + 1;
      else high = middle;
    }
    before[index] = low > 0 ? ends[low - 1]! : -1;
    ends[low] = index;
  }
  const run: (readonly [number, number])[] = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = before[index]!) run.push(pairs[index]!);
  return run.reverse();
}

/**
 * Histogram fallback.
 *
 * Anchors on the lines the two sides share that occur least often: a unique function
 * signature is a far better alignment point than the thousandth `}`. Every line that is
 * unique on both sides is an anchor at once, and what lies between two of them is searched
 * exactly where that is cheap, and anchored again where it is not. Without a unique line,
 * or where those took too little off (`isStuck`), the rarest one near the middle splits the
 * rest. Not minimal, but it never wanders.
 */
function histogramRecurse(
  a: Keys,
  b: Keys,
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  depth: number,
  isStuck: boolean,
  out: Op[],
) {
  const inA = positions(a, aLo, aHi);
  const inB = positions(b, bLo, bHi);
  const size = aHi - aLo;
  const unique: [number, number][] = [];
  let best: number | null = null;
  let bestScore = Infinity;
  for (let i = aLo; i < aHi; i++) {
    const there = inB.get(a[i]!);
    if (!there) continue;
    const count = inA.get(a[i]!)!.count + there.count;
    if (count === 2) unique.push([i, there.first]);
    // Any line of the middle half goes before the ones outside, and of two as rare the nearer.
    const distance = Math.abs(i - (aLo + aHi) / 2) / size;
    const score = (distance > 0.25 ? a.length + b.length : 0) + count + distance;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }

  if (best === null || depth > MAX_HISTOGRAM_DEPTH) {
    if (aHi > aLo) out.push({ type: "delete", aStart: aLo, aEnd: aHi, bStart: bLo, bEnd: bLo });
    if (bHi > bLo) out.push({ type: "insert", aStart: aHi, aEnd: aHi, bStart: bLo, bEnd: bHi });
    return;
  }

  const anchors =
    unique.length && !isStuck ? climbing(unique) : [[best, nearest(a, b, best, aLo, aHi, bLo, bHi)] as const];
  let [x, y] = [aLo, bLo];
  const search = (aTo: number, bTo: number) => gap(a, b, x, aTo, y, bTo, depth + 1, size, out);
  for (const [i, j] of anchors) {
    // The run of an anchor before this one may have gone past it.
    if (i < x || j < y) continue;
    search(i, j);
    [x, y] = [i, j];
    while (x < aHi && y < bHi && a[x] === b[y]) {
      x++;
      y++;
    }
    out.push({ type: "equal", aStart: i, aEnd: x, bStart: j, bEnd: y });
  }
  search(aHi, bHi);
}

/** How often each line occurs in a part of a side, and where first. */
function positions(keys: Keys, from: number, to: number) {
  const found = new Map<string, { count: number; first: number }>();
  for (let i = from; i < to; i++) {
    const seen = found.get(keys[i]!);
    if (seen) seen.count++;
    else found.set(keys[i]!, { count: 1, first: i });
  }
  return found;
}

/** Of a line that repeats, the occurrence in `b` closest in relative position, so that it does not match halfway across the file. */
function nearest(a: Keys, b: Keys, i: number, aLo: number, aHi: number, bLo: number, bHi: number): number {
  const target = (i - aLo) / Math.max(aHi - aLo, 1);
  let best = -1;
  let bestDistance = Infinity;
  for (let j = bLo; j < bHi; j++) {
    if (b[j] !== a[i]) continue;
    const distance = Math.abs((j - bLo) / Math.max(bHi - bLo, 1) - target);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = j;
    }
  }
  return best;
}

/** What lies between two anchors: the lines at its ends that are the same, and the search for the rest. */
function gap(
  a: Keys,
  b: Keys,
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  depth: number,
  sizeBefore: number,
  out: Op[],
) {
  let [aFrom, bFrom, aTo, bTo] = [aLo, bLo, aHi, bHi];
  while (aFrom < aTo && bFrom < bTo && a[aFrom] === b[bFrom]) {
    aFrom++;
    bFrom++;
  }
  while (aTo > aFrom && bTo > bFrom && a[aTo - 1] === b[bTo - 1]) {
    aTo--;
    bTo--;
  }
  if (aFrom > aLo) out.push({ type: "equal", aStart: aLo, aEnd: aFrom, bStart: bLo, bEnd: bFrom });
  const found = exactly(a, b, aFrom, aTo, bFrom, bTo, MAX_GAP_WORK);
  // One by one: a spread of a very long list is more than a call can take.
  if (found) for (const op of found) out.push(op);
  else histogramRecurse(a, b, aFrom, aTo, bFrom, bTo, depth, aTo - aFrom > sizeBefore / 2, out);
  if (aTo < aHi) out.push({ type: "equal", aStart: aTo, aEnd: aHi, bStart: bTo, bEnd: bHi });
}

/** The shortest edit script, or null once finding it takes more than `limit` steps. */
function exactly(
  a: Keys,
  b: Keys,
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  limit: number,
  onWork?: (work: number) => void,
): Op[] | null {
  const size = aHi - aLo + (bHi - bLo);
  const scratch = new Int32Array(2 * (Math.ceil(size / 2) + 2) + 2);
  const found: Op[] = [];
  const meter = { work: 0, limit };
  try {
    const other = new Int32Array(scratch.length);
    myersRecurse(a, b, aLo, aHi, bLo, bHi, scratch, other, scratch.length >> 1, meter, found);
    return found;
  } catch (error) {
    if (error !== WORK_EXCEEDED) throw error;
    return null;
  } finally {
    onWork?.(meter.work);
  }
}

/** Fold neighbouring segments of the same type into one. */
function coalesce(ops: Op[]): Op[] {
  const merged: Op[] = [];
  for (const op of ops) {
    if (op.aEnd === op.aStart && op.bEnd === op.bStart) continue;
    const last = merged[merged.length - 1];
    if (last && last.type === op.type && last.aEnd === op.aStart && last.bEnd === op.bStart) {
      last.aEnd = op.aEnd;
      last.bEnd = op.bEnd;
    } else {
      merged.push({ ...op });
    }
  }
  return merged;
}

/**
 * Diff two arrays of comparison keys.
 *
 * Exported because `refine.ts` runs the very same algorithm at token
 * granularity inside a changed line — one engine, two scales.
 */
export function diffSequences(
  a: Keys,
  b: Keys,
  options: SequenceOptions = {},
): { ops: Op[]; algorithm: "myers" | "histogram" } {
  const prefix: Op[] = [];
  const suffix: Op[] = [];

  let aLo = 0;
  let bLo = 0;
  let aHi = a.length;
  let bHi = b.length;

  while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
    aLo++;
    bLo++;
  }
  if (aLo > 0) prefix.push({ type: "equal", aStart: 0, aEnd: aLo, bStart: 0, bEnd: bLo });

  while (aHi > aLo && bHi > bLo && a[aHi - 1] === b[bHi - 1]) {
    aHi--;
    bHi--;
  }
  if (aHi < a.length) {
    suffix.push({ type: "equal", aStart: aHi, aEnd: a.length, bStart: bHi, bEnd: b.length });
  }

  const exact = options.forceHistogram
    ? null
    : exactly(a, b, aLo, aHi, bLo, bHi, options.maxWork ?? DEFAULT_MAX_WORK, options.onWork);
  const middle: Op[] = exact ?? [];
  if (!exact) histogramRecurse(a, b, aLo, aHi, bLo, bHi, 0, false, middle);
  const algorithm = exact ? "myers" : "histogram";

  return { ops: coalesce([...prefix, ...middle, ...suffix]), algorithm };
}

/**
 * Pair each run of deletions with the run of insertions that follows it, so the
 * viewer can show them side by side and the refiner can highlight what actually
 * moved inside the line.
 */
function toChanges(ops: Op[], leftLines: string[], rightLines: string[]): Change[] {
  const changes: Change[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.type === "equal") {
      changes.push({
        type: "equal",
        leftStart: op.aStart,
        leftLines: leftLines.slice(op.aStart, op.aEnd),
        rightStart: op.bStart,
        rightLines: rightLines.slice(op.bStart, op.bEnd),
      });
      continue;
    }
    const next = ops[i + 1];
    // Myers is free to emit the insertion first, and does when the inserted run
    // is the shorter of the two. Either order is one replacement to a reader,
    // so both are paired — otherwise an identical edit renders as a replace or
    // as a separate add and remove depending on the relative run lengths.
    const pairable =
      next && ((op.type === "delete" && next.type === "insert") || (op.type === "insert" && next.type === "delete"));
    if (pairable) {
      const remove = op.type === "delete" ? op : next;
      const add = op.type === "insert" ? op : next;
      changes.push({
        type: "replace",
        leftStart: remove.aStart,
        leftLines: leftLines.slice(remove.aStart, remove.aEnd),
        rightStart: add.bStart,
        rightLines: rightLines.slice(add.bStart, add.bEnd),
      });
      i++;
      continue;
    }
    changes.push({
      type: op.type,
      leftStart: op.aStart,
      leftLines: leftLines.slice(op.aStart, op.aEnd),
      rightStart: op.bStart,
      rightLines: rightLines.slice(op.bStart, op.bEnd),
    });
  }
  return changes;
}

/**
 * Group changes into hunks carrying `context` unchanged lines either side,
 * merging any two whose context would otherwise overlap or abut.
 */
export function buildHunks(changes: Change[], context = 3): Hunk[] {
  const interesting: number[] = [];
  changes.forEach((change, index) => {
    if (change.type !== "equal") interesting.push(index);
  });
  if (interesting.length === 0) return [];

  const groups: { from: number; to: number }[] = [];
  for (const index of interesting) {
    const previous = groups[groups.length - 1];
    if (previous) {
      // Equal lines sitting between the two changes; they merge when that gap
      // is small enough that both would render its context anyway.
      let gap = 0;
      for (let i = previous.to + 1; i < index; i++) gap += changes[i]!.leftLines.length;
      if (gap <= context * 2) {
        previous.to = index;
        continue;
      }
    }
    groups.push({ from: index, to: index });
  }

  return groups.map((group) => {
    const parts: Change[] = [];
    const before = changes[group.from - 1];
    if (before && before.type === "equal" && context > 0) {
      const take = Math.min(context, before.leftLines.length);
      parts.push({
        type: "equal",
        leftStart: before.leftStart + before.leftLines.length - take,
        leftLines: before.leftLines.slice(before.leftLines.length - take),
        rightStart: before.rightStart + before.rightLines.length - take,
        rightLines: before.rightLines.slice(before.rightLines.length - take),
      });
    }
    for (let i = group.from; i <= group.to; i++) parts.push(changes[i]!);
    const after = changes[group.to + 1];
    if (after && after.type === "equal" && context > 0) {
      const take = Math.min(context, after.leftLines.length);
      parts.push({
        type: "equal",
        leftStart: after.leftStart,
        leftLines: after.leftLines.slice(0, take),
        rightStart: after.rightStart,
        rightLines: after.rightLines.slice(0, take),
      });
    }

    const first = parts[0]!;
    const leftCount = parts.reduce((sum, part) => sum + part.leftLines.length, 0);
    const rightCount = parts.reduce((sum, part) => sum + part.rightLines.length, 0);
    return {
      leftStart: first.leftStart,
      leftCount,
      rightStart: first.rightStart,
      rightCount,
      changes: parts,
    };
  });
}

/** Diff two documents. */
export function diffLines(leftText: string, rightText: string, options: DiffOptions = {}): DiffResult {
  const context = options.context ?? 3;
  const left = splitLines(leftText);
  const right = splitLines(rightText);

  // `ignoreBlankLines` cannot be folded into the key — a blank line has to be
  // removed from the comparison entirely, not made equal to its neighbours —
  // so the sequences are filtered and the surviving indices remembered.
  const keep = (lines: string[]) => {
    const indices: number[] = [];
    lines.forEach((line, index) => {
      if (options.ignoreBlankLines && line.trim() === "") return;
      indices.push(index);
    });
    return indices;
  };
  const leftKept = keep(left.lines);
  const rightKept = keep(right.lines);

  const leftKeys = leftKept.map((index) => lineKey(left.lines[index]!, options));
  const rightKeys = rightKept.map((index) => lineKey(right.lines[index]!, options));

  // "Final line, with no newline after it" is part of what a line *is*, and a
  // pair of documents that differ only in a trailing newline are not the same
  // document — git shows that change, and so must this.
  //
  // The marker goes on each side's own final line whenever that side lacks a
  // terminator, independently of the other. Marking only when the two flags
  // disagree is not enough: two files can both end without a newline while
  // ending on *different* lines, and the shared line that is last in one but
  // not the other still has to compare unequal, or the emitted patch cannot
  // round-trip.
  if (left.noEol && leftKeys.length > 0) leftKeys[leftKeys.length - 1] += NO_EOL_MARKER;
  if (right.noEol && rightKeys.length > 0) rightKeys[rightKeys.length - 1] += NO_EOL_MARKER;

  const { ops, algorithm } = diffSequences(leftKeys, rightKeys, options);

  // Map filtered positions back onto real line numbers. With no blank-line
  // filtering this is the identity, which is the usual path.
  const remap = (op: Op): Op => ({
    type: op.type,
    aStart: op.aStart < leftKept.length ? leftKept[op.aStart]! : left.lines.length,
    aEnd: op.aEnd < leftKept.length ? leftKept[op.aEnd]! : left.lines.length,
    bStart: op.bStart < rightKept.length ? rightKept[op.bStart]! : right.lines.length,
    bEnd: op.bEnd < rightKept.length ? rightKept[op.bEnd]! : right.lines.length,
  });
  const realOps = options.ignoreBlankLines ? coalesce(ops.map(remap)) : ops;

  const changes = toChanges(realOps, left.lines, right.lines);

  let additions = 0;
  let deletions = 0;
  let modifications = 0;
  for (const change of changes) {
    if (change.type === "insert") additions += change.rightLines.length;
    else if (change.type === "delete") deletions += change.leftLines.length;
    else if (change.type === "replace") {
      modifications += Math.min(change.leftLines.length, change.rightLines.length);
      additions += Math.max(0, change.rightLines.length - change.leftLines.length);
      deletions += Math.max(0, change.leftLines.length - change.rightLines.length);
    }
  }

  return {
    changes,
    hunks: buildHunks(changes, context),
    algorithm,
    identical: changes.every((change) => change.type === "equal"),
    stats: { additions, deletions, modifications },
    left: { lines: left.lines, noEol: left.noEol },
    right: { lines: right.lines, noEol: right.noEol },
  };
}
