/**
 * Stack: drop a sliding block onto the tower without overhang.
 *
 * A drop trims what hangs past the block below, and the next block is as wide
 * as what was left. Miss entirely, or shrink past landing, and the run ends.
 * Perfect drops walk up a pentatonic scale and slowly give width back, the
 * only way a long run stays alive. `place()` holds the geometry and is tested.
 */
import { fitCanvas, fitWorld, roundRect, type Box } from "./canvas.ts";
import { bindSwipe } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "stack",
  name: "Stack",
  tagline: "Trim the overhang. Perfect drops give width back.",
  controls: "Space, click, or tap to drop",
  rules:
    "A point per block landed, and a perfect drop hands back the width you lost. Missing the stack entirely ends the run.",
} as const;

const WORLD = { width: 360, height: 560 };
const BLOCK_HEIGHT = 26;
const BASE_WIDTH = 168;
/** Within this many units of a clean edge counts as perfect, and snaps flush. */
export const PERFECT_TOLERANCE = 4;
/** Narrower than this, a block cannot be landed on, which ends the run. */
const MIN_WIDTH = 9;
/** Width given back per perfect drop, once a streak has begun. */
const PERFECT_REWARD = 6;
const REWARD_AFTER = 3;

export interface Block {
  x: number;
  width: number;
}

/**
 * Resolves a drop of `moving` onto `base`: the block that stays, the offcut
 * that falls, and whether the drop was perfect or missed.
 */
export function place(base: Block, moving: Block, tolerance = PERFECT_TOLERANCE) {
  const delta = moving.x - base.x;
  // A near miss snaps flush. Without it a perfect drop would be out of reach on a touch screen.
  if (Math.abs(delta) <= tolerance) {
    return { x: base.x, width: base.width, sliced: null, isPerfect: true, isMissed: false };
  }
  const left = Math.max(base.x, moving.x);
  const right = Math.min(base.x + base.width, moving.x + moving.width);
  const width = right - left;
  if (width <= 0) return { x: moving.x, width: 0, sliced: { ...moving }, isPerfect: false, isMissed: true };
  const sliced: Block =
    delta > 0 ? { x: right, width: moving.x + moving.width - right } : { x: moving.x, width: left - moving.x };
  return { x: left, width, sliced, isPerfect: false, isMissed: false };
}

/** How fast the block slides, in world units a second, at a height. */
export const speedFor = (height: number) => Math.min(320, 108 + height * 3.6);

interface Debris extends Block {
  y: number;
  velocity: number;
  spin: number;
}

export interface State {
  tower: Block[];
  moving: (Block & { direction: 1 | -1 }) | null;
  debris: Debris[];
  cameraY: number;
  flash: number;
}

/** The colour walks round with height, so the tower climbs as a rainbow. */
const hueAt = (index: number) => (18 + index * 11) % 360;

function drawBlock(context: CanvasRenderingContext2D, block: Block, row: number, hue: number, alpha = 1, spin = 0) {
  const y = WORLD.height - 60 - row * BLOCK_HEIGHT;
  context.save();
  context.globalAlpha = alpha;
  if (spin) {
    context.translate(block.x + block.width / 2, y + BLOCK_HEIGHT / 2);
    context.rotate(spin);
    context.translate(-(block.x + block.width / 2), -(y + BLOCK_HEIGHT / 2));
  }
  roundRect(context, block.x, y, Math.max(block.width, 1), BLOCK_HEIGHT - 3, 7, `hsl(${hue}, 88%, 60%)`);
  roundRect(context, block.x + 4, y + 3, Math.max(block.width - 8, 1), 5, 3, "rgba(255, 255, 255, 0.3)");
  context.restore();
}

export function draw(context: CanvasRenderingContext2D, box: Box, state: State): void {
  const { scale, x, y } = fitWorld(box, WORLD);
  // The sky runs to the canvas's corners, so a canvas of another shape is not letterboxed.
  const bleedX = x / scale;
  const bleedY = y / scale;
  const sky: [number, number, number, number] = [-bleedX, -bleedY, WORLD.width + bleedX * 2, WORLD.height + bleedY * 2];

  context.save();
  context.translate(x, y);
  context.scale(scale, scale);
  const gradient = context.createLinearGradient(0, 0, 0, WORLD.height);
  gradient.addColorStop(0, "#4a1f7a");
  gradient.addColorStop(0.6, "#2b2b7d");
  gradient.addColorStop(1, "#123a5c");
  context.fillStyle = gradient;
  context.fillRect(...sky);
  if (state.flash > 0) {
    context.fillStyle = `rgba(255, 233, 150, ${(state.flash / 0.22) * 0.22})`;
    context.fillRect(...sky);
  }

  const rowOf = (index: number) => index - state.cameraY;
  state.tower.forEach((block, index) => {
    const row = rowOf(index);
    if (row >= -2 && row <= 24) drawBlock(context, block, row, hueAt(index));
  });
  for (const piece of state.debris)
    drawBlock(context, piece, rowOf(piece.y), hueAt(Math.round(piece.y)), 0.65, piece.spin);
  if (state.moving) drawBlock(context, state.moving, rowOf(state.tower.length), hueAt(state.tower.length));
  context.restore();
}

/** The cartridge's still: a tower some blocks high, the next one sliding in. */
function scene(): State {
  const tower = Array.from({ length: 9 }, (_, i) => ({ x: 96 + i * 4, width: BASE_WIDTH - i * 8 }));
  return { tower, moving: { x: 20, width: 96, direction: 1 }, debris: [], cameraY: 0, flash: 0 };
}

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const state: State = {
    tower: [{ x: (WORLD.width - BASE_WIDTH) / 2, width: BASE_WIDTH }],
    moving: null,
    debris: [],
    cameraY: 0,
    flash: 0,
  };
  let score = 0;
  let streak = 0;
  let isStarted = false;
  let isFinished = false;

  function nextBlock() {
    const previous = state.tower[state.tower.length - 1]!;
    // The side it comes from alternates, so the rhythm cannot be learnt by heart.
    const isFromLeft = state.tower.length % 2 === 0;
    state.moving = {
      x: isFromLeft ? 0 : WORLD.width - previous.width,
      width: previous.width,
      direction: isFromLeft ? 1 : -1,
    };
  }

  function end() {
    isFinished = true;
    state.moving = null;
    audio.gameOver();
    host.gameOver(score);
  }

  function drop() {
    const { moving } = state;
    if (isFinished || !moving) return;
    if (!isStarted) {
      isStarted = true;
      host.setHint(null);
    }
    const result = place(state.tower[state.tower.length - 1]!, moving);
    if (result.isMissed) {
      state.debris.push({ ...result.sliced!, y: state.tower.length, velocity: 0, spin: 0 });
      return end();
    }
    if (result.isPerfect) {
      streak += 1;
      audio.perfect(streak - 1);
      if (!reduceMotion) state.flash = 0.22;
      // Slow and capped: it lengthens a good run, and does not undo the trimming that is the game.
      if (streak >= REWARD_AFTER) {
        result.width = Math.min(BASE_WIDTH, result.width + PERFECT_REWARD);
        result.x = Math.max(0, Math.min(WORLD.width - result.width, result.x - PERFECT_REWARD / 2));
      }
    } else {
      streak = 0;
      audio.blip(-2);
      state.debris.push({ ...result.sliced!, y: state.tower.length, velocity: 0, spin: (host.random() - 0.5) * 3 });
    }
    state.tower.push({ x: result.x, width: result.width });
    score += result.isPerfect ? 2 : 1;
    host.setScore(score);
    if (result.width < MIN_WIDTH) return end();
    nextBlock();
  }

  const release = bindSwipe(canvas, host.isBlocked, { onTap: drop, onSwipe: drop });
  nextBlock();

  function update(dt: number) {
    if (state.flash > 0) state.flash = Math.max(0, state.flash - dt);
    for (const piece of state.debris) {
      piece.velocity += 900 * dt;
      piece.y -= (piece.velocity * dt) / BLOCK_HEIGHT;
      piece.spin *= 0.99;
    }
    state.debris = state.debris.filter((piece) => piece.y > -6);
    // The camera keeps the working row at one height, so the tower scrolls by instead of off the top.
    const target = Math.max(0, state.tower.length - 12);
    state.cameraY += (target - state.cameraY) * (reduceMotion ? 1 : 0.16);

    const { moving } = state;
    if (isFinished || !moving) return;
    moving.x += moving.direction * speedFor(state.tower.length) * dt;
    // Clamped first, so a long frame cannot leave the block outside and turn it back out again.
    if (moving.x <= 0) {
      moving.x = 0;
      moving.direction = 1;
    } else if (moving.x + moving.width >= WORLD.width) {
      moving.x = WORLD.width - moving.width;
      moving.direction = -1;
    }
  }

  return {
    update,
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state);
    },
    press: drop,
    release() {},
    snapshot: (): State => ({ ...structuredClone(state), debris: [], flash: 0 }),
    destroy: release,
  };
}

export const stack: Game = {
  meta,
  controls: [{ id: "drop", label: "Drop", place: "action", mode: "press" }],
  keys: { " ": "drop", ArrowDown: "drop", Enter: "drop", s: "drop" },
  once: [" "],
  waits: false,
  hint: "Tap, click or press Space to drop",
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene()),
};
