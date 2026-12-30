/** Each game driven as the cabinet drives it, a fixed step at a time, without a screen. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio } from "@/games/audio.ts";
import { gameById } from "@/games/index.ts";
import type { GameId, Host, Instance } from "@/games/types.ts";

const STEP = 1 / 60;

function start(id: GameId, random = () => 0.5) {
  const scores: number[] = [];
  const ends: number[] = [];
  const silent = { isMuted: true, toggleMuted: () => true, blip() {}, perfect() {}, fanfare() {}, gameOver() {} };
  const host: Host = {
    canvas: document.createElement("canvas"),
    audio: silent as unknown as Audio,
    reduceMotion: true,
    random,
    setScore: (score) => scores.push(score),
    gameOver: (score) => ends.push(score),
    setHint() {},
    setStats() {},
    isBlocked: () => false,
  };
  const game: Instance = gameById(id).create(host);
  /** Runs until the run ends or the time is up, doing something each step. */
  const run = (seconds: number, each: (step: number) => void = () => {}) => {
    for (let step = 0; step < seconds / STEP && ends.length === 0; step += 1) {
      each(step);
      game.update(STEP);
    }
  };
  return { game, scores, ends, run };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

describe("a run", () => {
  it("2048 scores a merge, and a move that changes nothing scores nothing", () => {
    // Both opening tiles land in the first free cells: 2 and 2 side by side.
    const { game, scores } = start("2048", () => 0);
    game.press("up");
    expect(scores).toEqual([]);
    game.press("right");
    expect(scores).toEqual([4]);
  });

  it("Tetris scores a hard drop and ends when the well is full", () => {
    const { game, scores, ends, run } = start("tetris");
    game.press("drop");
    expect(scores.at(-1)).toBeGreaterThan(0);
    run(60, (step) => step % 10 === 0 && game.press("drop"));
    expect(ends).toHaveLength(1);
    expect(ends[0]).toBe(scores.at(-1));
  });

  it("Flapper hovers until the first flap, then falls to the floor", () => {
    const { game, ends, run } = start("flapper");
    run(5);
    expect(ends).toEqual([]);
    game.press("flap");
    run(10);
    expect(ends).toEqual([0]);
  });

  it("Stack scores each block that lands and ends on a miss", () => {
    const { game, scores, ends, run } = start("stack");
    run(0.3);
    game.press("drop");
    expect(scores).toEqual([1]);
    run(120, (step) => step % 7 === 0 && game.press("drop"));
    expect(ends).toHaveLength(1);
  });

  it("Snake waits for a turn, then runs into the wall", () => {
    const { game, ends, run } = start("snake");
    run(5);
    expect(ends).toEqual([]);
    game.press("up");
    run(10);
    expect(ends).toEqual([0]);
  });

  it("Breaker waits for the serve, and three lost balls end the run", () => {
    const { game, ends, run } = start("breaker", () => 0.99);
    run(5);
    expect(ends).toEqual([]);
    // Served leaning right, and the paddle held to the left: every ball is lost.
    game.press("left");
    run(300, () => game.press("serve"));
    expect(ends).toHaveLength(1);
  });

  it("lets go of a held arm when the key is released", () => {
    const { game, run } = start("breaker");
    game.press("right");
    game.release("right");
    const before = JSON.stringify(game.snapshot());
    run(1);
    expect(JSON.stringify(game.snapshot())).toBe(before);
  });
});

describe("keys and buttons", () => {
  it.each([
    ["2048", { ArrowUp: "up", w: "up", ArrowLeft: "left", d: "right", s: "down" }],
    ["tetris", { ArrowUp: "rotate", x: "rotate", ArrowDown: "down", " ": "drop" }],
    ["flapper", { " ": "flap", ArrowUp: "flap", w: "flap" }],
    ["stack", { " ": "drop", ArrowDown: "drop", Enter: "drop" }],
    ["snake", { ArrowUp: "up", a: "left", ArrowRight: "right" }],
    ["breaker", { ArrowLeft: "left", d: "right", " ": "serve", Enter: "serve" }],
  ] as const)("%s keeps the old page's keys", (id, keys) => {
    expect(gameById(id).keys).toMatchObject(keys);
  });

  it.each([
    ["2048", ["up", "left", "right", "down"]],
    ["tetris", ["up", "left", "right", "down", "action"]],
    ["flapper", ["action"]],
    ["stack", ["action"]],
    ["snake", ["up", "left", "right", "down"]],
    ["breaker", ["left", "right", "action"]],
  ] as const)("%s draws only the buttons it uses", (id, places) => {
    expect(gameById(id).controls.map(({ place }) => place)).toEqual(places);
  });

  it("repeats an arm where the key repeats and holds where the key is held", () => {
    expect(gameById("2048").controls.every(({ mode }) => mode === "repeat")).toBe(true);
    expect(gameById("breaker").controls.map(({ mode }) => mode)).toEqual(["hold", "hold", "press"]);
    expect(gameById("tetris").controls.find(({ id }) => id === "drop")?.mode).toBe("press");
  });
});
