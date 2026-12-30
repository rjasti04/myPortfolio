/** The six games, in the order of the cartridges. Adding one is an import and an entry. */
import { breaker } from "./game-breaker.ts";
import { flapper } from "./game-flapper.ts";
import { game2048 } from "./game-2048.ts";
import { snake } from "./game-snake.ts";
import { stack } from "./game-stack.ts";
import { tetris } from "./game-tetris.ts";
import type { Game, GameId } from "./types.ts";

export const GAMES: readonly Game[] = [game2048, tetris, flapper, stack, snake, breaker];

export const gameById = (id: GameId): Game => GAMES.find(({ meta }) => meta.id === id)!;

/** The game a name stands for, as in `/arcade#snake`, or null. */
export const gameIdOf = (name: string): GameId | null => GAMES.find(({ meta }) => meta.id === name)?.meta.id ?? null;

/** Draws a game's still on a small canvas: the state it was left in, or its own sample. No loop runs for it. */
export function drawPicture(canvas: HTMLCanvasElement, id: GameId, snapshot: unknown): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width / 2;
  const height = canvas.height / 2;
  context.setTransform(2, 0, 0, 2, 0, 0);
  context.clearRect(0, 0, width, height);
  gameById(id).picture(context, width, height, snapshot);
}
