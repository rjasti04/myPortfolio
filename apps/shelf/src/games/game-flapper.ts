/**
 * Flapper: hold altitude through the gaps in the columns. A flappy-style game
 * with its own name and art: a glowing orb with a trail, and candy columns.
 *
 * `overlaps` is pure and tested: it is where an off-by-one is invisible on
 * screen and decides whether a run was fair.
 */
import { fitCanvas, fitWorld, roundRect, type Box } from "./canvas.ts";
import { bindSwipe } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "flapper",
  name: "Flapper",
  tagline: "One button. Mind the gap.",
  controls: "Space, click, or tap to flap",
  rules: "A point per gap cleared. Touching a pipe or the ground ends the run.",
} as const;

/**
 * The world is a fixed 400x600 and scaled to the canvas. Gravity tuned against
 * a pixel height would make a tall phone harder than a short laptop window.
 */
export const WORLD = { width: 400, height: 600 };

const GRAVITY = 1250;
const FLAP_VELOCITY = -390;
const SCROLL_SPEED = 165;
export const COLUMN_WIDTH = 62;
const COLUMN_SPACING = 210;
export const GAP_HEIGHT = 168;
/** Keeps a gap from opening flush against the ceiling or the floor. */
const GAP_MARGIN = 70;
const ORB_RADIUS = 13;
const ORB_X = 110;
const GROUND = 24;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Orb {
  x: number;
  y: number;
  r: number;
}

export interface Column {
  x: number;
  gapY: number;
  isPassed: boolean;
}

/** Whether the orb's box overlaps a rectangle. Strict, so grazing an edge is not a hit. */
export function overlaps(orb: Orb, rect: Rect): boolean {
  return (
    orb.x + orb.r > rect.x &&
    orb.x - orb.r < rect.x + rect.width &&
    orb.y + orb.r > rect.y &&
    orb.y - orb.r < rect.y + rect.height
  );
}

/** The two rectangles of a column, above and below its gap. */
export function columnRects(column: Pick<Column, "x" | "gapY">): [Rect, Rect] {
  return [
    { x: column.x, y: 0, width: COLUMN_WIDTH, height: column.gapY },
    {
      x: column.x,
      y: column.gapY + GAP_HEIGHT,
      width: COLUMN_WIDTH,
      height: WORLD.height - (column.gapY + GAP_HEIGHT),
    },
  ];
}

export function makeColumn(x: number, random: () => number = Math.random): Column {
  const span = WORLD.height - GAP_HEIGHT - GAP_MARGIN * 2;
  return { x, gapY: GAP_MARGIN + random() * span, isPassed: false };
}

export interface State {
  orb: Orb & { velocity: number };
  columns: Column[];
  trail: { x: number; y: number }[];
  groundOffset: number;
}

export function draw(context: CanvasRenderingContext2D, box: Box, state: State): void {
  const { scale, x, y } = fitWorld(box, WORLD);
  // The world is 2:3 and the canvas rarely is, so sky and ground run past its edges
  // to the canvas's: otherwise the strip left over reads as a letterboxed video.
  const bleedX = x / scale;
  const bleedY = y / scale;

  context.save();
  context.translate(x, y);
  context.scale(scale, scale);

  const sky = context.createLinearGradient(0, 0, 0, WORLD.height);
  sky.addColorStop(0, "#4b2a9c");
  sky.addColorStop(0.55, "#3f6fd8");
  sky.addColorStop(1, "#22b5c9");
  context.fillStyle = sky;
  context.fillRect(-bleedX, -bleedY, WORLD.width + bleedX * 2, WORLD.height + bleedY * 2);

  for (const column of state.columns) {
    for (const rect of columnRects(column)) {
      roundRect(context, rect.x, rect.y, rect.width, rect.height, 10, "#e5306f");
      roundRect(context, rect.x + 9, rect.y + 8, 12, Math.max(rect.height - 26, 0), 6, "rgba(255, 255, 255, 0.22)");
      // A lip on the end that faces the gap, so the edge of the danger is plain.
      roundRect(context, rect.x - 5, rect.y === 0 ? rect.height - 16 : rect.y, rect.width + 10, 16, 7, "#ffc933");
    }
  }

  context.fillStyle = "#2b1b52";
  context.fillRect(-bleedX, WORLD.height - GROUND, WORLD.width + bleedX * 2, GROUND + bleedY);
  context.fillStyle = "#a5d94a";
  for (let at = -state.groundOffset - bleedX; at < WORLD.width + bleedX; at += 40) {
    context.fillRect(at, WORLD.height - GROUND, 20, 4);
  }

  state.trail.forEach((point, i) => {
    const fade = 1 - i / state.trail.length;
    context.globalAlpha = fade * 0.34;
    context.fillStyle = "#ffe066";
    context.beginPath();
    context.arc(point.x, point.y, ORB_RADIUS * fade * 0.8, 0, Math.PI * 2);
    context.fill();
  });
  context.globalAlpha = 1;

  const { orb } = state;
  context.fillStyle = "#ffc933";
  context.beginPath();
  context.arc(orb.x, orb.y, ORB_RADIUS, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "rgba(255, 255, 255, 0.8)";
  context.beginPath();
  context.arc(orb.x - 4, orb.y - 4, ORB_RADIUS * 0.34, 0, Math.PI * 2);
  context.fill();
  context.restore();
}

/** The cartridge's still: the orb rising through a gap. */
const scene = (): State => ({
  orb: { x: ORB_X, y: 250, r: ORB_RADIUS, velocity: 0 },
  columns: [
    { x: 30, gapY: 230, isPassed: true },
    { x: 240, gapY: 140, isPassed: false },
    { x: 450, gapY: 300, isPassed: false },
  ],
  trail: [],
  groundOffset: 12,
});

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const state: State = {
    orb: { x: ORB_X, y: WORLD.height / 2, r: ORB_RADIUS, velocity: 0 },
    columns: Array.from({ length: 4 }, (_, i) => makeColumn(WORLD.width + 60 + i * COLUMN_SPACING, host.random)),
    trail: [],
    groundOffset: 0,
  };
  let score = 0;
  let isStarted = false;
  let isFinished = false;

  function flap() {
    if (isFinished) return;
    if (!isStarted) {
      isStarted = true;
      host.setHint(null);
    }
    state.orb.velocity = FLAP_VELOCITY;
    audio.blip(7);
  }

  function end() {
    isFinished = true;
    audio.gameOver();
    host.gameOver(score);
  }

  const release = bindSwipe(canvas, host.isBlocked, { onTap: flap, onSwipe: flap });

  function update(dt: number) {
    if (isFinished) return;
    const { orb } = state;
    // Before the first flap the orb hovers: a run is not lost to gravity that began before the player did.
    if (!isStarted) {
      orb.y = WORLD.height / 2 + Math.sin(performance.now() / 320) * (reduceMotion ? 0 : 8);
      return;
    }
    orb.velocity += GRAVITY * dt;
    orb.y += orb.velocity * dt;
    state.groundOffset = (state.groundOffset + SCROLL_SPEED * dt) % 40;
    if (!reduceMotion) state.trail = [{ x: orb.x, y: orb.y }, ...state.trail].slice(0, 12);

    for (const column of state.columns) {
      column.x -= SCROLL_SPEED * dt;
      if (!column.isPassed && column.x + COLUMN_WIDTH < orb.x - orb.r) {
        column.isPassed = true;
        score += 1;
        host.setScore(score);
        audio.blip(Math.min(score, 12));
      }
    }
    // A column that leaves on the left comes back on the right, so there are always four.
    if (state.columns[0]!.x + COLUMN_WIDTH < -20) {
      const last = state.columns[state.columns.length - 1]!;
      state.columns.shift();
      state.columns.push(makeColumn(last.x + COLUMN_SPACING, host.random));
    }
    // The ceiling only stops the orb: every column hangs from it, so hugging the roof is paid
    // for at the next gap. The floor ends the run, or a player could rest on it.
    if (orb.y - orb.r <= 0) {
      orb.y = orb.r;
      orb.velocity = 0;
    }
    if (orb.y + orb.r >= WORLD.height - GROUND) return end();
    if (state.columns.some((column) => columnRects(column).some((rect) => overlaps(orb, rect)))) end();
  }

  return {
    update,
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state);
    },
    press: flap,
    release() {},
    snapshot: (): State => ({ ...structuredClone(state), trail: [] }),
    destroy: release,
  };
}

export const flapper: Game = {
  meta,
  controls: [{ id: "flap", label: "Flap", place: "action", mode: "press" }],
  keys: { " ": "flap", ArrowUp: "flap", w: "flap" },
  once: [" "],
  waits: true,
  hint: "Tap, click or press Space to flap",
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene()),
};
