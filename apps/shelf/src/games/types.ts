/**
 * What a game is to the cabinet that runs it. A game draws on its canvas and
 * reports its score and its end. Pausing, storing scores, the keyboard and the
 * buttons beside the screen are the cabinet's (`cabinet.ts`).
 */
import type { Audio } from "./audio.ts";

export type GameId = "2048" | "tetris" | "flapper" | "stack" | "snake" | "breaker";

export interface Meta {
  id: GameId;
  name: string;
  tagline: string;
  /** How it is played, in one line. */
  controls: string;
  /** What scores, and what ends a run. */
  rules: string;
}

/** Where a button sits: an arm of the pad, or the round button beside it. */
export type Place = "up" | "down" | "left" | "right" | "action";

export interface Control {
  id: string;
  /** Its name for a screen reader, and its text when it is the round button. */
  label: string;
  place: Place;
  /** As its key does when held: once, again and again, or for as long as it is held. */
  mode: "press" | "repeat" | "hold";
}

/** A figure a game shows beside its score, such as Tetris's level. */
export interface Stat {
  label: string;
  value: number;
}

export interface Host {
  canvas: HTMLCanvasElement;
  audio: Audio;
  reduceMotion: boolean;
  random: () => number;
  setScore(score: number): void;
  gameOver(score: number): void;
  /** What to do to begin, shown over the screen until the game no longer needs it. */
  setHint(text: string | null): void;
  setStats(stats: readonly Stat[]): void;
  /** True when the canvas must not act on this pointer: the run is not on, or this touch began it. */
  isBlocked(event: PointerEvent): boolean;
}

export interface Instance {
  update(dt: number): void;
  render(): void;
  press(control: string): void;
  release(control: string): void;
  /** What is on the screen now, for the cartridge's picture. */
  snapshot(): unknown;
  /** Takes away every listener it added. */
  destroy(): void;
}

export interface Game {
  meta: Meta;
  /** The buttons it uses. The others are not drawn. */
  controls: readonly Control[];
  /** Each key it answers, and the button it stands for. */
  keys: Readonly<Record<string, string>>;
  /** Keys that act once however long they are held. */
  once: readonly string[];
  /** The game waits for its first move by itself, so the input that starts a run is passed on to it. */
  waits: boolean;
  /** The hint a new run starts with. */
  hint: string | null;
  create(host: Host): Instance;
  /** Draws a still of the game: the one it was left in, or its own sample. */
  picture(context: CanvasRenderingContext2D, width: number, height: number, snapshot: unknown): void;
}
