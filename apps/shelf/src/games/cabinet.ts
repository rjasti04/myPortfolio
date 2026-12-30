/**
 * The cabinet runs one game at a time on one canvas: it starts, pauses and ends
 * runs, keeps best scores, and decides when a key belongs to the game. A game
 * knows none of this. Changing games is `destroy()` and a fresh `create()`
 * rather than a reset, because a reset that misses one field gives a second run
 * that carries on the first.
 *
 * A game takes its keys only while it is being played or its screen has the
 * keyboard, and never from a field or an open dialog, so the page still scrolls
 * and Tab always leaves. Leaving the tab or the window pauses; coming back does
 * not resume, since arriving mid-fall is the same lost run by another route.
 */
import { createAudio } from "./audio.ts";
import { prefersReducedMotion } from "./canvas.ts";
import { gameById } from "./index.ts";
import { createLoop, type Loop } from "./loop.ts";
import { clearAllBests, readAllBests, readBest, readMuted, restoreBests, writeBest } from "./scores.ts";
import type { Game, GameId, Host, Instance, Stat } from "./types.ts";

/** Before a run, during it, held, and over. */
export type Phase = "ready" | "playing" | "paused" | "over";
export type FocusTarget = "screen" | "resume" | "again" | "cartridge";

export interface View {
  game: GameId;
  phase: Phase;
  score: number;
  best: number;
  /** The run that ended set a new personal best. */
  isRecord: boolean;
  hint: string | null;
  stats: readonly Stat[];
  bests: Readonly<Record<string, number>>;
  isMuted: boolean;
  /** Counts up when a cartridge's picture has a new still to show. */
  pictures: number;
  /** Where the keyboard goes next. The count tells asking twice from asking once. */
  focus: { to: FocusTarget; count: number } | null;
}

/** The page before anything is read from this browser, as it is prerendered. */
export const firstView = (game: GameId): View => ({
  game,
  phase: "ready",
  score: 0,
  best: 0,
  isRecord: false,
  hint: gameById(game).hint,
  stats: [],
  bests: {},
  isMuted: false,
  pictures: 0,
  focus: null,
});

/** The same, with what this browser kept. */
export const storedView = (game: GameId): View => ({
  ...firstView(game),
  best: readBest(game),
  bests: readAllBests(),
  isMuted: readMuted(),
});

export interface Parts {
  /** The element that holds the canvas and takes the keyboard. */
  screen: HTMLElement;
  canvas: HTMLCanvasElement;
  /** The console with its buttons: keys reach a game being played while the keyboard is in here. */
  area: HTMLElement;
}

export interface Cabinet {
  choose(id: GameId): void;
  /** Start, pause, resume or play again: the one button that does what the moment needs. */
  toggle(): void;
  restart(): void;
  press(control: string): void;
  release(control: string): void;
  toggleMuted(): void;
  /** Forgets every best score, and returns them for Undo. */
  clearScores(): Record<string, number>;
  restoreScores(scores: Record<string, number>): void;
  /** The still a game was left in, or null for its sample. */
  picture(id: GameId): unknown;
  destroy(): void;
}

const isField = (target: EventTarget | null) =>
  target instanceof Element && target.closest("input, textarea, select, [contenteditable]") !== null;

const ACTIVATES = new Set([" ", "Enter"]);

export function createCabinet(
  parts: Parts,
  game: GameId,
  onView: (view: View) => void,
  say: (text: string) => void,
): Cabinet {
  const { screen, canvas, area } = parts;
  const audio = createAudio();
  const reduceMotion = prefersReducedMotion();
  const pictures = new Map<GameId, unknown>();
  let view = storedView(game);
  let def: Game;
  let instance: Instance;
  let loop: Loop;
  let mounted = 0;
  let focusCount = 0;
  /** The best score before this run, which the run has to beat. */
  let bar = 0;
  let stopTimer = 0;
  /** A touch that started the run, and must not also act in a game that does not wait for it. */
  let swallowed: number | null = null;

  const set = (next: Partial<View>) => {
    view = { ...view, ...next };
    onView(view);
  };
  const focus = (to: FocusTarget) => ({ to, count: (focusCount += 1) });

  function teardown() {
    window.clearTimeout(stopTimer);
    loop?.stop();
    instance?.destroy();
  }

  function mount(id: GameId) {
    teardown();
    def = gameById(id);
    bar = readBest(id);
    const token = (mounted += 1);
    // A game that was thrown away is not heard from again.
    const isCurrent = () => token === mounted;
    set({ game: id, phase: "ready", score: 0, best: bar, isRecord: false, hint: def.hint, stats: [] });
    const host: Host = {
      canvas,
      audio,
      reduceMotion,
      random: Math.random,
      setScore: (score) => isCurrent() && set({ score }),
      gameOver: (score) => isCurrent() && over(score),
      setHint: (hint) => isCurrent() && set({ hint }),
      setStats: (stats) => isCurrent() && set({ stats }),
      isBlocked: (event) => view.phase !== "playing" || event.pointerId === swallowed,
    };
    instance = def.create(host);
    loop = createLoop(
      (dt) => instance.update(dt),
      () => instance.render(),
    );
    instance.render();
  }

  /** What a run scored is kept before the run is thrown away or left, so neither loses a best. */
  const bank = () => writeBest(view.game, view.score);

  /** After the scores were cleared or put back: what is kept now is what a run has to beat. */
  function showBests() {
    bar = readBest(view.game);
    set({ bests: readAllBests(), best: bar });
  }

  function keepPicture() {
    if (view.phase === "ready") return;
    pictures.set(view.game, instance.snapshot());
    set({ pictures: view.pictures + 1 });
  }

  function play() {
    loop.start();
    set({ phase: "playing", focus: focus("screen") });
    say(`${def.meta.name} started.`);
  }

  function pause(moveFocus = true) {
    if (view.phase !== "playing") return;
    loop.stop();
    bank();
    // A button or key held down when the run stopped is let go of.
    for (const { id } of def.controls) instance.release(id);
    set({ phase: "paused", focus: moveFocus ? focus("resume") : view.focus });
    keepPicture();
    say("Paused.");
  }

  function resume() {
    if (view.phase !== "paused") return;
    loop.start();
    // The screen, not the button: Space is a game's key, and on the button it would pause again.
    set({ phase: "playing", focus: focus("screen") });
    say("Resumed.");
  }

  function over(score: number) {
    const isRecord = score > bar;
    writeBest(view.game, score);
    set({ phase: "over", score, best: Math.max(bar, score), isRecord, bests: readAllBests(), focus: focus("again") });
    keepPicture();
    say(isRecord ? `Game over. ${score}. New personal best.` : `Game over. ${score}.`);
    // A moment more, for what is still falling or fading.
    stopTimer = window.setTimeout(() => loop.stop(), 1500);
  }

  function restart() {
    bank();
    mount(view.game);
    set({ bests: readAllBests() });
    play();
  }

  function press(control: string) {
    if (view.phase === "paused" || view.phase === "over") return;
    if (view.phase === "ready") {
      play();
      if (!def.waits) return;
    }
    instance.press(control);
  }

  /** Whether a key is the game's, by where the keyboard is. */
  function owns(key: string): boolean {
    const active = document.activeElement;
    if (active === screen) return true;
    if (view.phase !== "playing") return false;
    const isIdle = !active || active === document.body || active.id === "main";
    if (!isIdle && !area.contains(active)) return false;
    // A button that has the keyboard keeps the keys that press it.
    return !(active instanceof HTMLElement && active.matches("button, a[href]") && ACTIVATES.has(key));
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isField(event.target) || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      // A live run pauses, a paused one resumes, and one that is over leaves for the cartridges.
      const isHere = owns("Escape") || area.contains(document.activeElement);
      if (!isHere || view.phase === "ready") return;
      event.preventDefault();
      if (view.phase === "playing") pause();
      else if (view.phase === "paused") resume();
      else set({ focus: focus("cartridge") });
      return;
    }
    const control = Object.hasOwn(def.keys, event.key) ? def.keys[event.key] : undefined;
    if (!control || !owns(event.key)) return;
    // Or arrows and Space scroll the page under the game.
    event.preventDefault();
    if (event.repeat && def.once.includes(event.key)) return;
    press(control);
  }

  function onKeyUp(event: KeyboardEvent) {
    const control = Object.hasOwn(def.keys, event.key) ? def.keys[event.key] : undefined;
    if (control) instance.release(control);
  }

  function onScreenPointer(event: PointerEvent) {
    if (view.phase !== "ready") return;
    play();
    if (!def.waits) swallowed = event.pointerId;
  }
  const onPointerEnd = () => {
    swallowed = null;
  };

  const leave = () => pause();
  const onVisibility = () => document.hidden && pause();
  /** The keyboard went elsewhere, so nobody is steering: the run waits. */
  function onFocusIn(event: FocusEvent) {
    const target = event.target;
    if (target instanceof Node && target !== document.body && !area.contains(target)) pause(false);
  }

  const resized =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => !loop.isRunning && instance.render());

  mount(game);
  set({ isMuted: audio.isMuted });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", leave);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onFocusIn);
  screen.addEventListener("pointerdown", onScreenPointer, { capture: true });
  resized?.observe(screen);
  // The figures on a still frame are drawn again once the page's font is in.
  document.fonts?.ready.then(() => !loop.isRunning && instance.render());

  return {
    choose(id) {
      if (id !== view.game) {
        bank();
        keepPicture();
        mount(id);
        set({ bests: readAllBests() });
      }
      set({ focus: focus("screen") });
    },
    toggle() {
      if (view.phase === "ready") play();
      else if (view.phase === "playing") pause();
      else if (view.phase === "paused") resume();
      else restart();
    },
    restart,
    press,
    release: (control) => instance.release(control),
    toggleMuted: () => set({ isMuted: audio.toggleMuted() }),
    clearScores() {
      const cleared = clearAllBests();
      showBests();
      return cleared;
    },
    restoreScores(scores) {
      restoreBests(scores);
      showBests();
    },
    picture: (id) => pictures.get(id) ?? null,
    destroy() {
      bank();
      teardown();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", leave);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("focusin", onFocusIn);
      screen.removeEventListener("pointerdown", onScreenPointer, { capture: true });
      resized?.disconnect();
    },
  };
}
