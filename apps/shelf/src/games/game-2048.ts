/**
 * 2048: slide the grid, merge equal tiles, reach 2048.
 *
 * The rules are `collapse()` and `move()`, pure, so that the awkward cases are
 * tested: four equal tiles make two, and a tile made by a merge does not merge
 * again in the same move. Below them is drawing.
 */
import { FONT, fitCanvas, roundRect, type Box } from "./canvas.ts";
import { bindSwipe, type Direction } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "2048",
  name: "2048",
  tagline: "Slide, merge, and chase the tile.",
  controls: "Arrow keys, WASD, or swipe",
  rules: "Merging two equal tiles scores their sum. The run ends when the board is full and nothing can merge.",
} as const;

const SIZE = 4;
/** Seconds a slide takes. Short enough that fast play never waits behind it. */
const SLIDE_DURATION = 0.1;

/**
 * Colours by log2 of the value, the last for everything above it. Each has its
 * own ink: the ramp runs from light to dark, and no one ink is legible on all.
 */
const TILE_COLOURS = [
  { fill: "#56cbf5", ink: "#0e2f3d" },
  { fill: "#2fd6c4", ink: "#0b312d" },
  { fill: "#a5d94a", ink: "#20300b" },
  { fill: "#ffc933", ink: "#3a2a05" },
  { fill: "#ffa22e", ink: "#3a2205" },
  { fill: "#ff7a3d", ink: "#3d1e05" },
  { fill: "#f7594f", ink: "#fff6ec" },
  { fill: "#f0468a", ink: "#fff6ec" },
  { fill: "#d451d8", ink: "#fff6ec" },
  { fill: "#a05ee8", ink: "#fff6ec" },
  { fill: "#6c7bff", ink: "#fff6ec" },
];

export const emptyGrid = (): number[] => Array.from({ length: SIZE * SIZE }, () => 0);

interface Step {
  from: number;
  to: number;
  merged: boolean;
}

/**
 * Collapses one line towards index 0. Returns the line, the points scored, and
 * where each tile went, which is what lets a slide be drawn.
 */
export function collapse(line: readonly number[]): { line: number[]; score: number; moves: Step[] } {
  const filled = line.flatMap((value, index) => (value ? [{ value, index }] : []));
  const result: number[] = [];
  const moves: Step[] = [];
  let score = 0;

  for (let i = 0; i < filled.length; i += 1) {
    const current = filled[i]!;
    const next = filled[i + 1];
    const target = result.length;
    // A merge takes both tiles and steps past the second, so a merged tile never merges again in this move.
    if (next && next.value === current.value) {
      const value = current.value * 2;
      result.push(value);
      score += value;
      moves.push({ from: current.index, to: target, merged: true }, { from: next.index, to: target, merged: true });
      i += 1;
    } else {
      result.push(current.value);
      moves.push({ from: current.index, to: target, merged: false });
    }
  }
  while (result.length < line.length) result.push(0);
  return { line: result, score, moves };
}

/** The cells of one line, ordered so that index 0 is the way the tiles go. */
function lineCells(direction: Direction, offset: number): number[] {
  const forward = Array.from({ length: SIZE }, (_, i) => i);
  switch (direction) {
    case "left":
      return forward.map((i) => offset * SIZE + i);
    case "right":
      return forward.map((i) => offset * SIZE + (SIZE - 1 - i));
    case "up":
      return forward.map((i) => i * SIZE + offset);
    default:
      return forward.map((i) => (SIZE - 1 - i) * SIZE + offset);
  }
}

export interface Journey {
  from: number;
  to: number;
  value: number;
  merged: boolean;
}

/**
 * One move. Returns the grid, the points, whether anything moved (a move that
 * changes nothing must not add a tile) and where each tile went.
 */
export function move(grid: readonly number[], direction: Direction) {
  const next = emptyGrid();
  const journeys: Journey[] = [];
  let score = 0;
  let moved = false;

  for (let offset = 0; offset < SIZE; offset += 1) {
    const cells = lineCells(direction, offset);
    const line = cells.map((cell) => grid[cell]!);
    const collapsed = collapse(line);
    collapsed.line.forEach((value, i) => {
      next[cells[i]!] = value;
    });
    score += collapsed.score;
    for (const { from, to, merged } of collapsed.moves) {
      const fromCell = cells[from]!;
      const toCell = cells[to]!;
      if (fromCell !== toCell) moved = true;
      journeys.push({ from: fromCell, to: toCell, value: line[from]!, merged });
    }
  }
  return { grid: next, score, moved, journeys };
}

/** True while some move would change the board. */
export function hasMoves(grid: readonly number[]): boolean {
  if (grid.some((value) => value === 0)) return true;
  return (["left", "up"] as const).some((direction) => move(grid, direction).moved);
}

/** Puts a 2 (90%) or a 4 (10%) on a random empty cell. Changes the grid, and returns the cell, or -1. */
export function spawn(grid: number[], random: () => number = Math.random): number {
  const empty = grid.flatMap((value, index) => (value ? [] : [index]));
  if (!empty.length) return -1;
  const cell = empty[Math.floor(random() * empty.length)]!;
  grid[cell] = random() < 0.9 ? 2 : 4;
  return cell;
}

export interface State {
  grid: number[];
  /** Tiles on their way, and the cells that pop when they land. */
  sliding: Journey[];
  popping: Set<number>;
  time: number;
}

function drawTile(context: CanvasRenderingContext2D, x: number, y: number, size: number, value: number, scale = 1) {
  const inset = (size * (1 - scale)) / 2;
  const colour = TILE_COLOURS[Math.min(Math.log2(value) - 1, TILE_COLOURS.length - 1)]!;
  roundRect(context, x + inset, y + inset, size * scale, size * scale, size * 0.16 * scale, colour.fill);
  // A light band across the top is all the moulded plastic there is.
  roundRect(
    context,
    x + inset + size * 0.1 * scale,
    y + inset + size * 0.08 * scale,
    size * 0.8 * scale,
    size * 0.16 * scale,
    size * 0.08 * scale,
    "rgba(255, 255, 255, 0.26)",
  );
  context.fillStyle = colour.ink;
  // Long numbers shrink, or 131072 runs past the edge.
  const digits = String(value).length;
  context.font = `700 ${Math.round((size * scale) / Math.max(2.1, digits * 0.72))}px ${FONT}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(value), x + size / 2, y + size / 2 + 1);
}

export function draw(context: CanvasRenderingContext2D, box: Box, state: State, reduceMotion: boolean): void {
  // The board is square: the smaller side, so a box held short by its height letterboxes.
  const width = Math.min(box.width, box.height);
  const originX = (box.width - width) / 2;
  const originY = (box.height - width) / 2;
  const gap = Math.max(5, width * 0.022);
  const cell = (width - gap * (SIZE + 1)) / SIZE;
  const at = (index: number) => ({
    x: originX + gap + (index % SIZE) * (cell + gap),
    y: originY + gap + Math.floor(index / SIZE) * (cell + gap),
  });

  context.fillStyle = "#241d1b";
  context.fillRect(0, 0, box.width, box.height);
  roundRect(context, originX, originY, width, width, width * 0.05, "#1d1614");
  for (let index = 0; index < SIZE * SIZE; index += 1) {
    const { x, y } = at(index);
    roundRect(context, x, y, cell, cell, cell * 0.16, "#302724");
  }

  const progress = Math.min(state.time / SLIDE_DURATION, 1);
  if (progress < 1) {
    // Mid-slide only the travellers are drawn, so a merged pair is never drawn on top of its result.
    const eased = 1 - (1 - progress) ** 3;
    for (const { from, to, value } of state.sliding) {
      const start = at(from);
      const end = at(to);
      drawTile(context, start.x + (end.x - start.x) * eased, start.y + (end.y - start.y) * eased, cell, value);
    }
    return;
  }
  state.grid.forEach((value, index) => {
    if (!value) return;
    const { x, y } = at(index);
    // New and merged tiles pop for a moment after they land.
    const pop =
      state.popping.has(index) && !reduceMotion
        ? 1 + 0.12 * (1 - Math.min((state.time - SLIDE_DURATION) / 0.09, 1))
        : 1;
    drawTile(context, x, y, cell, value, Math.min(pop, 1.1));
  });
}

/** The cartridge's still: a board some way into a run. */
const scene = (): State => ({
  grid: [2, 0, 4, 0, 4, 16, 2, 0, 32, 64, 16, 8, 512, 256, 128, 32],
  sliding: [],
  popping: new Set(),
  time: 1,
});

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const state: State = { grid: emptyGrid(), sliding: [], popping: new Set(), time: SLIDE_DURATION };
  let score = 0;
  let isFinished = false;
  let hasReachedTarget = false;
  spawn(state.grid, host.random);
  spawn(state.grid, host.random);

  function attempt(direction: Direction) {
    if (isFinished || state.time < SLIDE_DURATION) return;
    const outcome = move(state.grid, direction);
    if (!outcome.moved) return;
    state.sliding = outcome.journeys.filter(({ from, to, merged }) => from !== to || merged);
    state.popping = new Set(outcome.journeys.filter(({ merged }) => merged).map(({ to }) => to));
    state.grid = outcome.grid;
    score += outcome.score;
    host.setScore(score);
    const spawned = spawn(state.grid, host.random);
    if (spawned >= 0) state.popping.add(spawned);
    if (outcome.score) audio.blip(Math.min(Math.log2(outcome.score), 12));
    state.time = reduceMotion ? SLIDE_DURATION : 0;
    if (!hasReachedTarget && state.grid.some((value) => value >= 2048)) {
      hasReachedTarget = true;
      audio.fanfare();
    }
    if (!hasMoves(state.grid)) {
      isFinished = true;
      audio.gameOver();
      host.gameOver(score);
    }
  }

  const release = bindSwipe(canvas, host.isBlocked, { onSwipe: attempt });
  return {
    update(dt: number) {
      state.time += dt;
    },
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state, reduceMotion);
    },
    press(control: string) {
      attempt(control as Direction);
    },
    release() {},
    snapshot: (): State => ({ ...structuredClone(state), time: 1 }),
    destroy: release,
  };
}

export const game2048: Game = {
  meta,
  controls: [
    { id: "up", label: "Slide up", place: "up", mode: "repeat" },
    { id: "left", label: "Slide left", place: "left", mode: "repeat" },
    { id: "right", label: "Slide right", place: "right", mode: "repeat" },
    { id: "down", label: "Slide down", place: "down", mode: "repeat" },
  ],
  keys: {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
    a: "left",
    d: "right",
    w: "up",
    s: "down",
  },
  once: [],
  waits: true,
  hint: null,
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene(), true),
};
