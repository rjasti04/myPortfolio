/** The old page's rule tests (frontend/tests/arcade.test.js), on the ported games. */
import { describe, expect, it } from "vitest";
import { collapse, emptyGrid, hasMoves, move, spawn } from "@/games/game-2048.ts";
import {
  BALL_RADIUS,
  buildWall,
  clampPaddle,
  COLUMNS as BREAKER_COLUMNS,
  contactAxis,
  MAX_BOUNCE_ANGLE,
  MAX_SPEED,
  paddleBounce,
  ROWS as BREAKER_ROWS,
  sliceCount,
  speedFor as ballSpeedFor,
  WORLD as BREAKER_WORLD,
} from "@/games/game-breaker.ts";
import { COLUMN_WIDTH, columnRects, GAP_HEIGHT, makeColumn, overlaps, WORLD } from "@/games/game-flapper.ts";
import {
  COLUMNS as SNAKE_COLUMNS,
  DIRECTIONS,
  freeCells,
  isReversal,
  ROWS as SNAKE_ROWS,
  spawnFood,
  startBody,
  step,
  tickFor,
} from "@/games/game-snake.ts";
import { PERFECT_TOLERANCE, place, speedFor } from "@/games/game-stack.ts";
import {
  clearLines,
  collides,
  COLUMNS,
  createBag,
  emptyBoard,
  gravityFor,
  kickedRotation,
  rotateMatrix,
  ROWS,
  SHAPES,
} from "@/games/game-tetris.ts";
import { GAMES } from "@/games/index.ts";

describe("2048", () => {
  it("makes two pairs of four equal tiles, not one tile", () => {
    expect(collapse([2, 2, 2, 2])).toMatchObject({ line: [4, 4, 0, 0], score: 8 });
  });
  it("does not merge a tile made by a merge again in the same move", () => {
    expect(collapse([4, 2, 2, 0])).toMatchObject({ line: [4, 4, 0, 0], score: 4 });
  });
  it("closes gaps, and distant equals meet", () => {
    expect(collapse([2, 0, 0, 2]).line).toEqual([4, 0, 0, 0]);
    expect(collapse([0, 0, 0, 8]).line).toEqual([8, 0, 0, 0]);
  });
  it("compacts unequal neighbours without merging", () => {
    expect(collapse([2, 4, 0, 8])).toMatchObject({ line: [2, 4, 8, 0], score: 0 });
  });
  it("does not count a move that changes nothing", () => {
    const grid = [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2];
    expect(move(grid, "left").moved).toBe(false);
    expect(move(grid, "up").moved).toBe(false);
  });
  it("piles tiles against the edge the move goes to", () => {
    const grid = emptyGrid();
    grid[1] = 2;
    expect(move(grid, "left").grid[0]).toBe(2);
    expect(move(grid, "right").grid[3]).toBe(2);
    expect(move(grid, "down").grid[13]).toBe(2);
    expect(move(grid, "up").grid[1]).toBe(2);
  });
  it("ends the run on a full board with no equal neighbours", () => {
    const stuck = [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2];
    expect(hasMoves(stuck)).toBe(false);
    expect(hasMoves([2, 2, ...stuck.slice(2)])).toBe(true);
  });
  it("fills an empty cell with a 2 or a 4, and says when there is none", () => {
    const full = emptyGrid().map(() => 2);
    const low = [...full];
    low[7] = 0;
    expect(spawn(low, () => 0)).toBe(7);
    expect(low[7]).toBe(2);
    const high = [...full];
    high[7] = 0;
    spawn(high, () => 0.95);
    expect(high[7]).toBe(4);
    expect(spawn([...full], () => 0)).toBe(-1);
  });
});

describe("Tetris", () => {
  it("turns I from the spawn row into a single column", () => {
    for (const row of rotateMatrix(SHAPES.I)) expect(row).toEqual([0, 0, 1, 0]);
  });
  it("comes back to the start after four quarter turns, either way", () => {
    for (const shape of Object.values(SHAPES)) {
      let clockwise = shape;
      let anticlockwise = shape;
      for (let i = 0; i < 4; i += 1) {
        clockwise = rotateMatrix(clockwise, 1);
        anticlockwise = rotateMatrix(anticlockwise, -1);
      }
      expect(clockwise).toEqual(shape);
      expect(anticlockwise).toEqual(shape);
    }
  });
  it("collides with both walls, the floor and filled cells", () => {
    const board = emptyBoard();
    expect(collides(board, SHAPES.O, -1, 0)).toBe(true);
    expect(collides(board, SHAPES.O, COLUMNS - 1, 0)).toBe(true);
    expect(collides(board, SHAPES.O, 0, ROWS - 1)).toBe(true);
    expect(collides(board, SHAPES.O, 0, 0)).toBe(false);
    board[4]![3] = "T";
    expect(collides(board, SHAPES.O, 3, 3)).toBe(true);
    expect(collides(board, SHAPES.O, 5, 3)).toBe(false);
  });
  it("leaves the top open, so a piece can spawn partly above the well", () => {
    expect(collides(emptyBoard(), SHAPES.O, 4, -2)).toBe(false);
  });
  it("kicks a turn against the left wall inwards instead of refusing it", () => {
    const shape = rotateMatrix(SHAPES.T, 1);
    const piece = { type: "T" as const, shape, rotation: 1, x: -1, y: 5 };
    expect(collides(emptyBoard(), shape, piece.x, piece.y)).toBe(false);
    const kicked = kickedRotation(emptyBoard(), piece, 1)!;
    expect(collides(emptyBoard(), kicked.shape, kicked.x, kicked.y)).toBe(false);
    expect(kicked.x).toBeGreaterThan(piece.x);
  });
  it("never kicks O, which never changes shape", () => {
    const kicked = kickedRotation(emptyBoard(), { type: "O", shape: SHAPES.O, rotation: 0, x: 4, y: 5 }, 1)!;
    expect(kicked).toMatchObject({ x: 4, y: 5, shape: SHAPES.O });
  });
  it("refuses a turn when every kick collides", () => {
    const board = emptyBoard().map((row) => row.map((_, x) => (x === 4 ? null : ("Z" as const))));
    expect(kickedRotation(board, { type: "I", shape: rotateMatrix(SHAPES.I), rotation: 1, x: 2, y: 5 }, 1)).toBeNull();
  });
  it("replaces cleared rows at the top and keeps the rest in order", () => {
    const board = emptyBoard();
    board[ROWS - 1] = Array.from({ length: COLUMNS }, () => "I" as const);
    board[ROWS - 3]![0] = "T";
    const { board: next, cleared } = clearLines(board);
    expect(cleared).toBe(1);
    expect(next).toHaveLength(ROWS);
    expect(next[0]!.every((cell) => cell === null)).toBe(true);
    expect(next[ROWS - 2]![0]).toBe("T");
  });
  it("speeds gravity up with the level but never to zero", () => {
    expect(gravityFor(2)).toBeLessThan(gravityFor(1));
    expect(gravityFor(99)).toBeGreaterThanOrEqual(0.05);
  });
  it("deals all seven pieces before any comes again", () => {
    const next = createBag(() => 0.3);
    for (let round = 0; round < 3; round += 1) {
      expect(new Set(Array.from({ length: 7 }, next)).size).toBe(7);
    }
  });
});

describe("Flapper", () => {
  it("is strict about overlap, so grazing an edge is not a hit", () => {
    const orb = { x: 50, y: 50, r: 10 };
    expect(overlaps(orb, { x: 60, y: 0, width: 20, height: 100 })).toBe(false);
    expect(overlaps(orb, { x: 59, y: 0, width: 20, height: 100 })).toBe(true);
    expect(overlaps(orb, { x: 0, y: 61, width: 100, height: 20 })).toBe(false);
  });
  it("makes a column of two rectangles with the gap between them", () => {
    const [top, bottom] = columnRects({ x: 100, gapY: 200 });
    expect(top.height).toBe(200);
    expect(bottom.y - (top.y + top.height)).toBe(GAP_HEIGHT);
    expect(bottom.y + bottom.height).toBe(WORLD.height);
    expect(top.width).toBe(COLUMN_WIDTH);
  });
  it("never opens a gap flush against the ceiling or the floor", () => {
    for (const value of [0, 0.5, 0.999]) {
      const [top, bottom] = columnRects(makeColumn(0, () => value));
      expect(top.height).toBeGreaterThan(0);
      expect(bottom.height).toBeGreaterThan(0);
    }
  });
});

describe("Stack", () => {
  it("snaps a near miss inside the tolerance flush, and loses nothing", () => {
    expect(place({ x: 100, width: 60 }, { x: 100 + PERFECT_TOLERANCE, width: 60 })).toMatchObject({
      isPerfect: true,
      x: 100,
      width: 60,
      sliced: null,
    });
  });
  it("trims an overhang from the side it hangs over", () => {
    const base = { x: 100, width: 60 };
    expect(place(base, { x: 130, width: 60 })).toMatchObject({
      isPerfect: false,
      x: 130,
      width: 30,
      sliced: { x: 160, width: 30 },
    });
    expect(place(base, { x: 70, width: 60 })).toMatchObject({ x: 100, width: 30, sliced: { x: 70, width: 30 } });
  });
  it("keeps the block plus its offcut as wide as the block dropped", () => {
    const result = place({ x: 100, width: 60 }, { x: 118, width: 60 });
    expect(result.width + result.sliced!.width).toBe(60);
  });
  it("ends the run on no overlap, and touching edges is none", () => {
    const base = { x: 100, width: 60 };
    expect(place(base, { x: 400, width: 60 }).isMissed).toBe(true);
    expect(place(base, { x: 160, width: 60 }).isMissed).toBe(true);
    expect(place(base, { x: 159, width: 60 }).isMissed).toBe(false);
  });
  it("speeds blocks up with height, within a bound", () => {
    expect(speedFor(20)).toBeGreaterThan(speedFor(1));
    expect(speedFor(10000)).toBeLessThanOrEqual(320);
  });
});

describe("Snake", () => {
  it("frees the tail's cell on the same tick, so chasing it is legal", () => {
    const body = [
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 4, y: 6 },
      { x: 5, y: 6 },
    ];
    const result = step(body, DIRECTIONS.down, null);
    expect(result.dead).toBe(false);
    expect(result.body[0]).toEqual({ x: 5, y: 6 });
    expect(result.body).toHaveLength(body.length);
  });
  it("keeps the tail when it eats, one cell longer", () => {
    const result = step(
      [
        { x: 5, y: 5 },
        { x: 4, y: 5 },
      ],
      DIRECTIONS.right,
      { x: 6, y: 5 },
    );
    expect(result).toMatchObject({ ate: true, dead: false });
    expect(result.body).toHaveLength(3);
    expect(result.body.at(-1)).toEqual({ x: 4, y: 5 });
  });
  it("keeps the tail still only for the tick the food was taken", () => {
    const grown = step(
      [
        { x: 5, y: 5 },
        { x: 4, y: 5 },
      ],
      DIRECTIONS.right,
      { x: 6, y: 5 },
    ).body;
    const after = step(grown, DIRECTIONS.right, null);
    expect(after.ate).toBe(false);
    expect(after.body).toEqual([
      { x: 7, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 5 },
    ]);
  });
  it("dies on every wall", () => {
    expect(step([{ x: 0, y: 4 }], DIRECTIONS.left, null).dead).toBe(true);
    expect(step([{ x: 4, y: 0 }], DIRECTIONS.up, null).dead).toBe(true);
    expect(step([{ x: SNAKE_COLUMNS - 1, y: 4 }], DIRECTIONS.right, null).dead).toBe(true);
    expect(step([{ x: 4, y: SNAKE_ROWS - 1 }], DIRECTIONS.down, null).dead).toBe(true);
  });
  it("dies running into its body", () => {
    const body = [
      { x: 5, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
      { x: 6, y: 5 },
      { x: 7, y: 5 },
    ];
    expect(step(body, DIRECTIONS.right, null).dead).toBe(true);
  });
  it("calls a turn back through the neck a reversal, and a turn not", () => {
    expect(isReversal(DIRECTIONS.right, DIRECTIONS.left)).toBe(true);
    expect(isReversal(DIRECTIONS.up, DIRECTIONS.down)).toBe(true);
    expect(isReversal(DIRECTIONS.right, DIRECTIONS.up)).toBe(false);
    expect(isReversal(DIRECTIONS.right, DIRECTIONS.right)).toBe(false);
  });
  it("never puts food under the snake, and has a free list of the rest", () => {
    const body = startBody();
    const taken = new Set(body.map(({ x, y }) => `${x},${y}`));
    for (const value of [0, 0.999999, 0.5]) {
      const food = spawnFood(body, () => value)!;
      expect(taken.has(`${food.x},${food.y}`)).toBe(false);
    }
    expect(freeCells(body)).toHaveLength(SNAKE_COLUMNS * SNAKE_ROWS - body.length);
  });
  it("has nowhere for food on a covered board, which is the win", () => {
    const every = Array.from({ length: SNAKE_COLUMNS * SNAKE_ROWS }, (_, i) => ({
      x: i % SNAKE_COLUMNS,
      y: Math.floor(i / SNAKE_COLUMNS),
    }));
    expect(spawnFood(every)).toBeNull();
  });
  it("shortens ticks with the score, above a floor", () => {
    expect(tickFor(10)).toBeLessThan(tickFor(0));
    expect(tickFor(10000)).toBeGreaterThanOrEqual(0.075);
  });
});

describe("Breaker", () => {
  const brick = { x: 100, y: 200, width: 50, height: 22 };
  const ball = (x: number, y: number, vx = 0, vy = 0) => ({ x, y, r: BALL_RADIUS, vx, vy });
  const paddle = { x: 100, y: 500, width: 80, height: 13 };

  it("reflects on the axis the ball came in through", () => {
    expect(contactAxis(ball(125, 227), brick)).toBe("y");
    expect(contactAxis(ball(95, 211), brick)).toBe("x");
  });
  it("is strict about contact, so grazing a brick is not a hit", () => {
    expect(contactAxis(ball(125, 200 - BALL_RADIUS), brick)).toBeNull();
    expect(contactAxis(ball(125, 200 - BALL_RADIUS + 0.5), brick)).toBe("y");
    expect(contactAxis(ball(100 - BALL_RADIUS, 211), brick)).toBeNull();
  });
  it("resolves a dead corner vertically, not along the row", () => {
    expect(contactAxis(ball(-5, -5), { x: 0, y: 0, width: 20, height: 20 })).toBe("y");
  });
  it("aims by where the paddle was struck", () => {
    expect(Math.round(paddleBounce(ball(140, 495, 40, 300), paddle).vx)).toBe(0);
    const left = paddleBounce(ball(100, 495, 40, 300), paddle);
    const right = paddleBounce(ball(180, 495, 40, 300), paddle);
    expect(left.vx).toBeLessThan(0);
    expect(right.vx).toBeGreaterThan(0);
    expect(Math.round(left.vx)).toBe(-Math.round(right.vx));
  });
  it("never returns a ball downwards or flat, and keeps its speed", () => {
    const speed = Math.hypot(60, 280);
    for (let x = 80; x <= 200; x += 2) {
      const out = paddleBounce(ball(x, 495, 60, 280), paddle);
      expect(out.vy).toBeLessThan(0);
      expect(Math.abs(Math.hypot(out.vx, out.vy) - speed)).toBeLessThan(1e-9);
      expect(Math.abs(Math.atan2(out.vx, -out.vy))).toBeLessThanOrEqual(MAX_BOUNCE_ANGLE + 1e-9);
    }
  });
  it("builds a full wall inside the world", () => {
    const wall = buildWall();
    expect(wall).toHaveLength(BREAKER_COLUMNS * BREAKER_ROWS);
    expect(new Set(wall.map(({ x, y }) => `${x},${y}`)).size).toBe(wall.length);
    for (const cell of wall) {
      expect(cell.x >= 0 && cell.x + cell.width <= BREAKER_WORLD.width).toBe(true);
      expect(cell.row >= 0 && cell.row < BREAKER_ROWS).toBe(true);
    }
  });
  it("stops the paddle at both walls", () => {
    expect(clampPaddle(-40, 80)).toBe(0);
    expect(clampPaddle(BREAKER_WORLD.width, 80)).toBe(BREAKER_WORLD.width - 80);
    expect(clampPaddle(120, 80)).toBe(120);
  });
  it("speeds the ball up with the bricks, under the cap", () => {
    expect(ballSpeedFor(20)).toBeGreaterThan(ballSpeedFor(0));
    expect(ballSpeedFor(100000)).toBe(MAX_SPEED);
  });
  it("tests no slice of a frame longer than the ball is wide", () => {
    expect(MAX_SPEED / 60).toBeGreaterThan(BALL_RADIUS);
    for (const speed of [0, 120, ballSpeedFor(0), MAX_SPEED, MAX_SPEED * 4]) {
      const slices = sliceCount(speed, 1 / 60);
      expect(slices).toBeGreaterThanOrEqual(1);
      expect(speed / 60 / slices).toBeLessThanOrEqual(BALL_RADIUS);
    }
  });
});

describe("every game", () => {
  it.each(GAMES.map((game) => [game.meta.name, game] as const))(
    "%s says what scores and what ends the run",
    (_, { meta }) => {
      expect(meta.rules.length).toBeGreaterThan(20);
      expect(meta.rules).toMatch(/(ends the run|the run ends)/i);
      expect(meta.rules).not.toBe(meta.controls);
    },
  );

  it.each(GAMES.map((game) => [game.meta.name, game] as const))(
    "%s draws the buttons its keys stand for, and no other",
    (_, game) => {
      const pressed = new Set(Object.values(game.keys));
      for (const { id, label } of game.controls) {
        expect(pressed.has(id), id).toBe(true);
        expect(label).toMatch(/^[A-Z]/);
      }
      expect(new Set(game.controls.map(({ place }) => place)).size).toBe(game.controls.length);
    },
  );
});
