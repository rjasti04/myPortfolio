/**
 * Breaker: clear the wall, and choose the angle while you do it. Where the ball
 * meets the paddle decides where it goes, so a run is steered, not survived.
 *
 * Three rules carry it, pure and tested:
 * - `contactAxis`: which axis a hit reflects on, by which the ball is less deep
 *   on. Deciding by position sends a ball that clipped a corner through it.
 * - `paddleBounce`: the aim, from where on the paddle the ball struck, capped
 *   short of flat, or the ball pings along a row for ever.
 * - `sliceCount`: how finely a frame's travel is tested. A ball that moves
 *   further than its radius between two tests can pass a brick unseen.
 */
import { fitCanvas, fitWorld, roundRect, type Box } from "./canvas.ts";
import { bindPointerTrack, bindSwipe } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "breaker",
  name: "Breaker",
  tagline: "Clear the wall. The angle is yours to pick.",
  controls: "Arrow keys, drag, or tap to serve",
  rules: "Every brick scores, and the deeper rows score more. Losing your third ball ends the run.",
} as const;

/** A fixed 400x600 world, scaled to the canvas, for the reason Flapper has one. */
export const WORLD = { width: 400, height: 600 };

export const COLUMNS = 8;
export const ROWS = 6;
const WALL_TOP = 92;
const BRICK_HEIGHT = 22;
const BRICK_WIDTH = WORLD.width / COLUMNS;
/** Taken off each brick when it is drawn, so the wall reads as bricks and not a slab. */
const BRICK_INSET = 3;

const PADDLE_HEIGHT = 13;
const PADDLE_Y = WORLD.height - 46;
const PADDLE_WIDTH = 84;
/** Taken off the paddle per wall cleared, down to the narrowest it gets. */
const PADDLE_SHRINK = 8;
const PADDLE_MIN_WIDTH = 52;
/** World units a second the keys steer at. A drag is a position, not a speed. */
const PADDLE_SPEED = 520;

export const BALL_RADIUS = 7;
const BASE_SPEED = 290;
export const MAX_SPEED = 520;
export const LIVES = 3;

/** The top rows are worth more, which is the reason to dig a channel up one side. */
const ROW_POINTS = [7, 6, 5, 3, 2, 1];
const ROW_COLOURS = ["#ff5f9c", "#ff8a3d", "#ffc933", "#a5d94a", "#2fd6c4", "#56cbf5"];

/**
 * How far from straight up the paddle can send the ball: just under 60 degrees.
 * At 90 a ball in a gap of the wall bounces from side to side and never comes down.
 */
export const MAX_BOUNCE_ANGLE = 1.02;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The ball's speed after `broken` bricks. It climbs across walls, then holds. */
export const speedFor = (broken: number) => Math.min(MAX_SPEED, BASE_SPEED + broken * 2.2);

/** How many pieces a frame's travel is tested in, so no piece is longer than the radius. */
export const sliceCount = (speed: number, dt: number, radius = BALL_RADIUS) =>
  Math.max(1, Math.ceil((speed * dt) / radius));

/** Keeps a paddle of this width inside the world, whatever moved it. */
export const clampPaddle = (x: number, width: number) => clamp(x, 0, WORLD.width - width);

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Brick extends Rect {
  row: number;
}

export interface Ball {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
}

/** A whole wall, ROWS by COLUMNS, in world units. */
export function buildWall(): Brick[] {
  const bricks: Brick[] = [];
  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      bricks.push({
        x: column * BRICK_WIDTH,
        y: WALL_TOP + row * BRICK_HEIGHT,
        width: BRICK_WIDTH,
        height: BRICK_HEIGHT,
        row,
      });
    }
  }
  return bricks;
}

/**
 * The axis a contact reflects on, or null for none. Strict, so grazing an edge
 * is not a hit. An exact corner resolves vertically: the bricks are three times
 * wider than tall, and the other reading sends the ball along the row.
 */
export function contactAxis(ball: Pick<Ball, "x" | "y" | "r">, rect: Rect): "x" | "y" | null {
  const depthX = ball.r + rect.width / 2 - Math.abs(ball.x - (rect.x + rect.width / 2));
  const depthY = ball.r + rect.height / 2 - Math.abs(ball.y - (rect.y + rect.height / 2));
  if (depthX <= 0 || depthY <= 0) return null;
  return depthX < depthY ? "x" : "y";
}

/**
 * The velocity the ball leaves the paddle with: the same speed, aimed by where
 * it struck. Reflecting its own `vy` would be a game with no aim: the paddle a wall.
 */
export function paddleBounce(ball: Ball, paddle: Rect): { vx: number; vy: number } {
  const speed = Math.hypot(ball.vx, ball.vy);
  const offset = clamp((ball.x - (paddle.x + paddle.width / 2)) / (paddle.width / 2), -1, 1);
  const angle = offset * MAX_BOUNCE_ANGLE;
  // cos is positive across the capped range, so the ball always goes up.
  return { vx: Math.sin(angle) * speed, vy: -Math.cos(angle) * speed };
}

export interface State {
  bricks: Brick[];
  paddle: Rect;
  ball: Ball;
  trail: { x: number; y: number }[];
  lives: number;
  flash: number;
}

export function draw(context: CanvasRenderingContext2D, box: Box, state: State): void {
  const fit = fitWorld(box, WORLD);
  context.fillStyle = "#1b1540";
  context.fillRect(0, 0, box.width, box.height);
  context.save();
  context.translate(fit.x, fit.y);
  context.scale(fit.scale, fit.scale);

  // Clipped to the world, as Snake is: three of its edges are walls the ball bounces off.
  context.save();
  context.beginPath();
  context.roundRect(0, 0, WORLD.width, WORLD.height, 14);
  context.clip();
  const field = context.createLinearGradient(0, 0, 0, WORLD.height);
  field.addColorStop(0, "#241a4e");
  field.addColorStop(1, "#12102e");
  context.fillStyle = field;
  context.fillRect(0, 0, WORLD.width, WORLD.height);
  if (state.flash > 0) {
    context.fillStyle = `rgba(255, 95, 156, ${(state.flash / 0.3) * 0.26})`;
    context.fillRect(0, 0, WORLD.width, WORLD.height);
  }
  for (const brick of state.bricks) {
    const x = brick.x + BRICK_INSET;
    const y = brick.y + BRICK_INSET;
    const width = brick.width - BRICK_INSET * 2;
    roundRect(context, x, y, width, brick.height - BRICK_INSET * 2, 6, ROW_COLOURS[brick.row]!);
    roundRect(context, x + 4, y + 3, width - 8, 4, 2, "rgba(255, 255, 255, 0.32)");
  }
  // The balls left, as pips in the corner: a count that belongs to one game belongs on its board.
  context.fillStyle = "rgba(255, 250, 242, 0.5)";
  for (let i = 0; i < state.lives - 1; i += 1) {
    context.beginPath();
    context.arc(16 + i * 17, WORLD.height - 16, 5, 0, Math.PI * 2);
    context.fill();
  }
  const { ball, paddle, trail } = state;
  trail.forEach((point, index) => {
    context.fillStyle = `rgba(255, 233, 150, ${0.24 * (1 - index / trail.length)})`;
    context.beginPath();
    context.arc(point.x, point.y, ball.r * (1 - index / (trail.length * 1.6)), 0, Math.PI * 2);
    context.fill();
  });
  roundRect(context, paddle.x, paddle.y, paddle.width, paddle.height, PADDLE_HEIGHT / 2, "#ffc933");
  roundRect(context, paddle.x + 6, paddle.y + 3, paddle.width - 12, 4, 2, "rgba(255, 255, 255, 0.42)");
  context.fillStyle = "#fffaf2";
  context.beginPath();
  context.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "rgba(86, 203, 245, 0.55)";
  context.beginPath();
  context.arc(ball.x - 2, ball.y + 2, ball.r * 0.45, 0, Math.PI * 2);
  context.fill();
  context.restore();

  // The boundary last: the line the ball answers to.
  context.lineWidth = 3;
  context.strokeStyle = "rgba(86, 203, 245, 0.85)";
  context.beginPath();
  context.roundRect(1.5, 1.5, WORLD.width - 3, WORLD.height - 3, 13);
  context.stroke();
  context.restore();
}

const newPaddle = (): Rect => ({
  x: (WORLD.width - PADDLE_WIDTH) / 2,
  y: PADDLE_Y,
  width: PADDLE_WIDTH,
  height: PADDLE_HEIGHT,
});

/** The cartridge's still: a wall with a channel dug in it, the ball rising from the paddle. */
function scene(): State {
  const gone = new Set(["3,4", "4,3", "4,4", "4,5", "5,4", "5,5", "6,5", "3,5"]);
  return {
    bricks: buildWall().filter(({ x, row }) => !gone.has(`${x / BRICK_WIDTH},${row}`)),
    paddle: { ...newPaddle(), x: 170 },
    ball: { x: 190, y: 330, r: BALL_RADIUS, vx: 0, vy: 0 },
    trail: [],
    lives: LIVES,
    flash: 0,
  };
}

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const state: State = {
    bricks: buildWall(),
    paddle: newPaddle(),
    ball: { x: 0, y: 0, r: BALL_RADIUS, vx: 0, vy: 0 },
    trail: [],
    lives: LIVES,
    flash: 0,
  };
  const { ball, paddle } = state;
  let score = 0;
  let broken = 0;
  /** -1, 0 or 1 from the keys or the pad. A drag sets the paddle outright and clears it. */
  let steer = 0;
  let isServed = false;
  let isFinished = false;

  /** Parks the ball on the paddle. The serve is the player's, not the clock's. */
  function rest() {
    isServed = false;
    ball.x = paddle.x + paddle.width / 2;
    ball.y = paddle.y - ball.r - 1;
    ball.vx = 0;
    ball.vy = 0;
    state.trail = [];
    host.setHint(breaker.hint);
  }

  function serve() {
    if (isFinished || isServed) return;
    isServed = true;
    host.setHint(null);
    // A slight random lean: served straight up, the first wall is cleared from the middle out every time.
    const angle = (host.random() - 0.5) * 0.5;
    const speed = speedFor(broken);
    ball.vx = Math.sin(angle) * speed;
    ball.vy = -Math.cos(angle) * speed;
  }

  function loseBall() {
    state.lives -= 1;
    if (!reduceMotion) state.flash = 0.3;
    if (state.lives <= 0) {
      isFinished = true;
      audio.gameOver();
      host.gameOver(score);
      return;
    }
    audio.blip(-9);
    rest();
  }

  function hitBrick(index: number, axis: "x" | "y") {
    const brick = state.bricks[index]!;
    // Stepped clear of the brick on the axis it reflected on, or the next step hits it again.
    if (axis === "x") {
      ball.vx = -ball.vx;
      ball.x = ball.x < brick.x + brick.width / 2 ? brick.x - ball.r : brick.x + brick.width + ball.r;
    } else {
      ball.vy = -ball.vy;
      ball.y = ball.y < brick.y + brick.height / 2 ? brick.y - ball.r : brick.y + brick.height + ball.r;
    }
    state.bricks.splice(index, 1);
    broken += 1;
    score += ROW_POINTS[brick.row]!;
    host.setScore(score);
    audio.blip((ROWS - brick.row) * 2);
    if (state.bricks.length) return;
    // The wall comes back whole, so the pressure comes from a narrower paddle and the speed already bought.
    audio.fanfare();
    state.bricks = buildWall();
    paddle.width = Math.max(PADDLE_MIN_WIDTH, paddle.width - PADDLE_SHRINK);
    paddle.x = clampPaddle(paddle.x, paddle.width);
    rest();
  }

  /** One slice of the ball's travel. */
  function advance(dt: number) {
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    if (ball.x - ball.r < 0) {
      ball.x = ball.r;
      ball.vx = Math.abs(ball.vx);
    } else if (ball.x + ball.r > WORLD.width) {
      ball.x = WORLD.width - ball.r;
      ball.vx = -Math.abs(ball.vx);
    }
    if (ball.y - ball.r < 0) {
      ball.y = ball.r;
      ball.vy = Math.abs(ball.vy);
    }
    // Only on the way down, or a ball climbing out of a contact is caught again and driven back in.
    if (ball.vy > 0 && contactAxis(ball, paddle)) {
      const bounced = paddleBounce(ball, paddle);
      ball.vx = bounced.vx;
      ball.vy = bounced.vy;
      ball.y = paddle.y - ball.r;
      audio.blip(0);
      return;
    }
    // One brick per slice: reflecting off two at once cancels the first, and the ball goes through both.
    const index = state.bricks.findIndex((brick) => contactAxis(ball, brick));
    if (index >= 0) return hitBrick(index, contactAxis(ball, state.bricks[index]!)!);
    if (ball.y - ball.r > WORLD.height) loseBall();
  }

  function update(dt: number) {
    if (state.flash > 0) state.flash = Math.max(0, state.flash - dt);
    if (isFinished) return;
    if (steer) paddle.x = clampPaddle(paddle.x + steer * PADDLE_SPEED * dt, paddle.width);
    if (!isServed) {
      // Carried on the paddle, so aiming the serve is aiming the paddle.
      ball.x = paddle.x + paddle.width / 2;
      ball.y = paddle.y - ball.r - 1;
      return;
    }
    const slices = sliceCount(Math.hypot(ball.vx, ball.vy), dt, ball.r);
    for (let i = 0; i < slices && isServed && !isFinished; i += 1) advance(dt / slices);
    if (!reduceMotion && isServed) state.trail = [{ x: ball.x, y: ball.y }, ...state.trail].slice(0, 9);
  }

  const releasePointer = bindPointerTrack(canvas, host.isBlocked, (across) => {
    // A pointer is a position, so it wins over a held key rather than fighting it.
    steer = 0;
    paddle.x = clampPaddle(across * WORLD.width - paddle.width / 2, paddle.width);
  });
  const releaseSwipe = bindSwipe(canvas, host.isBlocked, { onTap: serve, onSwipe: serve });
  rest();

  return {
    update,
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state);
    },
    press(control: string) {
      if (control === "serve") serve();
      else if (control === "left") steer = -1;
      else if (control === "right") steer = 1;
    },
    release(control: string) {
      if ((control === "left" && steer < 0) || (control === "right" && steer > 0)) steer = 0;
    },
    snapshot: (): State => ({ ...structuredClone(state), trail: [], flash: 0 }),
    destroy() {
      releasePointer();
      releaseSwipe();
    },
  };
}

export const breaker: Game = {
  meta,
  controls: [
    { id: "left", label: "Move left", place: "left", mode: "hold" },
    { id: "right", label: "Move right", place: "right", mode: "hold" },
    { id: "serve", label: "Serve", place: "action", mode: "press" },
  ],
  keys: {
    ArrowLeft: "left",
    ArrowRight: "right",
    a: "left",
    d: "right",
    " ": "serve",
    ArrowUp: "serve",
    Enter: "serve",
  },
  once: [" "],
  waits: true,
  hint: "Tap, click or press Space to serve",
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene()),
};
