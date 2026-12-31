/**
 * Snake: eat, grow, and stay out of your own way. The one game where the danger
 * is the trail you left, so the board gets harder because of what you did.
 *
 * Three rules carry it, pure and tested:
 * - `step`: the tail leaves its cell on the tick the head enters, so chasing
 *   your own tail is legal. Testing the head before the tail moves ends runs
 *   on moves that were never fatal.
 * - `isReversal`: a turn back through the neck is refused, not obeyed. Turns
 *   are queued, and two quick presses inside a tick would otherwise be right-then-left.
 * - `spawnFood`: picks from the free cells, rather than guessing until one is
 *   free, which takes hundreds of guesses to find the last free cell of 289.
 */
import { fitCanvas, fitWorld, roundRect, type Box } from "./canvas.ts";
import { bindSwipe, type Direction } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "snake",
  name: "Snake",
  tagline: "Eat, grow, and stay out of your own way.",
  controls: "Arrow keys, WASD, or swipe",
  rules: "A point per apple, and the tail grows with each one. Hitting a wall or your own tail ends the run.",
} as const;

export const COLUMNS = 17;
export const ROWS = 17;
const CELL = 24;
const WORLD = { width: COLUMNS * CELL, height: ROWS * CELL };

export interface Cell {
  x: number;
  y: number;
}

export const DIRECTIONS: Record<Direction, Cell> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Seconds per tick: fast enough to stay tense, with a floor so it stays playable. */
export const tickFor = (eaten: number) => Math.max(0.075, 0.185 - eaten * 0.0055);

/** Three cells mid-board, already heading right. */
export const startBody = (): Cell[] => [
  { x: 9, y: 8 },
  { x: 8, y: 8 },
  { x: 7, y: 8 },
];

/** True when `next` would send the head back through the neck. */
export const isReversal = (current: Cell, next: Cell) => current.x + next.x === 0 && current.y + next.y === 0;

const sameCell = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;

/** Every cell the snake is not on. */
export function freeCells(body: readonly Cell[]): Cell[] {
  const taken = new Set(body.map(({ x, y }) => `${x},${y}`));
  const free: Cell[] = [];
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLUMNS; x += 1) if (!taken.has(`${x},${y}`)) free.push({ x, y });
  }
  return free;
}

/** A free cell, or null once the snake covers the board, which is the win. */
export function spawnFood(body: readonly Cell[], random: () => number = Math.random): Cell | null {
  const free = freeCells(body);
  return free.length ? free[Math.floor(random() * free.length)]! : null;
}

/**
 * One tick: the body that results, whether the food was taken, and whether the
 * run ended. The tail goes first when nothing was eaten, and the head is tested
 * against what is left.
 */
export function step(body: readonly Cell[], direction: Cell, food: Cell | null) {
  const head = { x: body[0]!.x + direction.x, y: body[0]!.y + direction.y };
  const ate = Boolean(food) && sameCell(head, food!);
  const kept = ate ? body : body.slice(0, -1);
  const dead =
    head.x < 0 || head.y < 0 || head.x >= COLUMNS || head.y >= ROWS || kept.some((cell) => sameCell(cell, head));
  return { body: [head, ...kept], ate, dead };
}

export interface State {
  body: Cell[];
  /** Where each cell was on the tick before: the drawing slides between the two. */
  previous: Cell[];
  direction: Cell;
  food: Cell | null;
  /** How far into the tick, from 0 to 1. */
  progress: number;
  isFinished: boolean;
  flash: number;
}

/** The head's colour first, walking towards cyan down the body. */
const hueAt = (index: number) => 88 + Math.min(index * 4, 96);

export function draw(context: CanvasRenderingContext2D, box: Box, state: State, reduceMotion: boolean): void {
  const fit = fitWorld(box, WORLD);
  context.fillStyle = "#1d1440";
  context.fillRect(0, 0, box.width, box.height);
  context.save();
  context.translate(fit.x, fit.y);
  context.scale(fit.scale, fit.scale);

  // Nothing is painted past the board: its edge is the wall that kills, and open
  // ground drawn beyond it would lie about that.
  context.save();
  context.beginPath();
  context.roundRect(0, 0, WORLD.width, WORLD.height, 14);
  context.clip();
  const field = context.createLinearGradient(0, 0, 0, WORLD.height);
  field.addColorStop(0, "#2c1c56");
  field.addColorStop(1, "#151033");
  context.fillStyle = field;
  context.fillRect(0, 0, WORLD.width, WORLD.height);
  // A checkerboard says where the cells are without drawing a cage.
  context.fillStyle = "rgba(255, 255, 255, 0.035)";
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = y % 2; x < COLUMNS; x += 2) context.fillRect(x * CELL, y * CELL, CELL, CELL);
  }
  if (state.flash > 0) {
    context.fillStyle = `rgba(255, 233, 150, ${(state.flash / 0.3) * 0.2})`;
    context.fillRect(0, 0, WORLD.width, WORLD.height);
  }
  if (state.food) {
    const pulse = reduceMotion ? 0 : Math.sin(performance.now() / 220) * 1.6;
    const r = CELL / 2 - 4 + pulse;
    const cx = state.food.x * CELL + CELL / 2;
    const cy = state.food.y * CELL + CELL / 2;
    for (const [radius, fill, dx] of [
      [r + 4, "rgba(255, 95, 156, 0.35)", 0],
      [r, "#ffc933", 0],
      [r * 0.28, "rgba(255, 255, 255, 0.75)", -r * 0.3],
    ] as const) {
      context.fillStyle = fill;
      context.beginPath();
      context.arc(cx + dx, cy + dx, radius, 0, Math.PI * 2);
      context.fill();
    }
  }
  // Off before the snake: the one cell outside is the head of a run that just ended, shown over the wall it hit.
  context.restore();

  const { body, previous, direction } = state;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    const to = body[i]!;
    const from = previous[i] ?? to;
    const x = (from.x + (to.x - from.x) * state.progress) * CELL;
    const y = (from.y + (to.y - from.y) * state.progress) * CELL;
    const inset = i === 0 ? 1 : 2;
    // The head is lighter than the body: which end is which is what a player cannot work out late.
    const fill = state.isFinished && i === 0 ? "#ff5f9c" : `hsl(${hueAt(i)}, 78%, ${i === 0 ? 68 : 56}%)`;
    roundRect(context, x + inset, y + inset, CELL - inset * 2, CELL - inset * 2, i === 0 ? 9 : 7, fill);
    roundRect(context, x + inset + 3, y + inset + 2, CELL - inset * 2 - 6, 4, 2, "rgba(255, 255, 255, 0.22)");
    if (i === 0) {
      // Set in the leading face, so the head faces where it goes even on a straight body.
      const cx = x + CELL / 2 + direction.x * 4;
      const cy = y + CELL / 2 + direction.y * 4;
      context.fillStyle = "#15102e";
      for (const side of [-1, 1]) {
        context.beginPath();
        context.arc(cx + direction.y * side * 4.5, cy + direction.x * side * 4.5, 2.4, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  // The wall last, over everything: the line on this board a player must find at a glance.
  context.lineWidth = 3;
  context.strokeStyle = "rgba(176, 108, 240, 0.85)";
  context.beginPath();
  context.roundRect(1.5, 1.5, WORLD.width - 3, WORLD.height - 3, 13);
  context.stroke();
  context.restore();
}

/** The cartridge's still: a long snake rounding a corner towards an apple. */
function scene(): State {
  const body = [
    [10, 4],
    [9, 4],
    [8, 4],
    [7, 4],
    [6, 4],
    [6, 5],
    [6, 6],
    [5, 6],
    [4, 6],
    [3, 6],
    [2, 6],
    [2, 5],
    [2, 4],
    [2, 3],
  ].map(([x, y]) => ({ x: x!, y: y! }));
  return {
    body,
    previous: body,
    direction: DIRECTIONS.right,
    food: { x: 13, y: 11 },
    progress: 1,
    isFinished: false,
    flash: 0,
  };
}

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const body = startBody();
  const state: State = {
    body,
    previous: body,
    direction: DIRECTIONS.right,
    food: spawnFood(body, host.random),
    progress: 1,
    isFinished: false,
    flash: 0,
  };
  // At most two turns wait: rounding a corner is two presses inside one tick, and a third is a slip.
  const queued: Cell[] = [];
  let timer = 0;
  let score = 0;
  let isStarted = false;

  function turn(next: Cell) {
    if (state.isFinished) return;
    if (!isStarted) {
      isStarted = true;
      host.setHint(null);
      // The clock starts when the player does.
      timer = 0;
    }
    const from = queued[queued.length - 1] ?? state.direction;
    if (sameCell(from, next) || isReversal(from, next)) return;
    if (queued.length < 2) queued.push(next);
  }

  function end(hasWon = false) {
    state.isFinished = true;
    if (hasWon) audio.fanfare();
    else audio.gameOver();
    host.gameOver(score);
  }

  function tick() {
    if (queued.length) state.direction = queued.shift()!;
    const result = step(state.body, state.direction, state.food);
    state.previous = state.body;
    state.body = result.body;
    if (result.dead) {
      if (!reduceMotion) state.flash = 0.3;
      return end();
    }
    if (!result.ate) return;
    score += 1;
    host.setScore(score);
    // Every fifth apple gets the flourish, and every other a note that climbs with the score.
    if (score % 5 === 0) audio.fanfare();
    else audio.blip(Math.min(score, 12));
    if (!reduceMotion) state.flash = 0.16;
    state.food = spawnFood(state.body, host.random);
    // No free cell left: the snake covers the board, and the run ends on a win.
    if (!state.food) end(true);
  }

  const release = bindSwipe(canvas, host.isBlocked, { onSwipe: (direction) => turn(DIRECTIONS[direction]) });

  return {
    update(dt: number) {
      if (state.flash > 0) state.flash = Math.max(0, state.flash - dt);
      if (state.isFinished || !isStarted) return;
      timer += dt;
      const length = tickFor(score);
      // A slow frame can hold more than one tick at the top speed.
      while (!state.isFinished && timer >= length) {
        timer -= length;
        tick();
      }
      state.progress = state.isFinished || reduceMotion ? 1 : Math.min(timer / tickFor(score), 1);
    },
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state, reduceMotion);
    },
    press(control: string) {
      if (control in DIRECTIONS) turn(DIRECTIONS[control as Direction]);
    },
    release() {},
    snapshot: (): State => ({ ...structuredClone(state), previous: state.body, progress: 1, flash: 0 }),
    destroy: release,
  };
}

export const snake: Game = {
  meta,
  controls: [
    { id: "up", label: "Turn up", place: "up", mode: "repeat" },
    { id: "left", label: "Turn left", place: "left", mode: "repeat" },
    { id: "right", label: "Turn right", place: "right", mode: "repeat" },
    { id: "down", label: "Turn down", place: "down", mode: "repeat" },
  ],
  keys: {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    w: "up",
    s: "down",
    a: "left",
    d: "right",
  },
  once: [],
  waits: true,
  hint: "Swipe or press an arrow key to set off",
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene(), true),
};
