/** The cabinet: whose keys, when a run waits, and what is kept under the old page's keys. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCabinet, type View } from "@/games/cabinet.ts";
import type { GameId } from "@/games/types.ts";

let cabinet: ReturnType<typeof createCabinet> | null = null;

function mount(game: GameId = "2048") {
  document.body.innerHTML = `<div id="area"><div id="screen" tabindex="0"><canvas></canvas></div><button id="pad">Pad</button></div>
    <button id="away">Away</button><input id="field"><dialog id="sheet"><button>Close</button></dialog>`;
  const screen = document.getElementById("screen")!;
  const views: View[] = [];
  const said: string[] = [];
  cabinet = createCabinet(
    { screen, canvas: screen.querySelector("canvas")!, area: document.getElementById("area")! },
    game,
    (view) => views.push(view),
    (text) => said.push(text),
  );
  const view = () => views.at(-1)!;
  const key = (name: string, target: Element = document.activeElement ?? document.body) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  return { cabinet, screen, view, said, key };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  // Both opening 2048 tiles land side by side: one press left merges them for 4.
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  cabinet?.destroy();
  cabinet = null;
  document.body.innerHTML = "";
});

describe("a run", () => {
  it("starts on the first press, says so, and passes the press on to a game that waits for it", () => {
    const { cabinet, view, said } = mount();
    expect(view().phase).toBe("ready");
    cabinet.press("left");
    expect(view()).toMatchObject({ phase: "playing", score: 4 });
    expect(said).toEqual(["2048 started."]);
  });

  it("swallows the starting press in a game that runs by itself", () => {
    const { cabinet, view } = mount("tetris");
    cabinet.press("drop");
    expect(view()).toMatchObject({ phase: "playing", score: 0 });
  });

  it("pauses when the window loses focus, and does not resume by itself", () => {
    const { cabinet, view, said } = mount();
    cabinet.toggle();
    window.dispatchEvent(new Event("blur"));
    expect(view()).toMatchObject({ phase: "paused", focus: { to: "resume" } });
    window.dispatchEvent(new Event("focus"));
    expect(view().phase).toBe("paused");
    cabinet.toggle();
    expect(view().phase).toBe("playing");
    expect(said.slice(1)).toEqual(["Paused.", "Resumed."]);
  });

  it("pauses when the tab is hidden", () => {
    const { cabinet, view } = mount();
    cabinet.toggle();
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(view().phase).toBe("paused");
  });

  it("pauses without taking the keyboard back when it moves out of the console", () => {
    const { cabinet, view } = mount();
    cabinet.toggle();
    document.getElementById("pad")!.focus();
    expect(view().phase).toBe("playing");
    document.getElementById("away")!.focus();
    expect(view().phase).toBe("paused");
    expect(view().focus?.to).toBe("screen");
  });

  it("keeps a run's score when it restarts or the game is changed", () => {
    const { cabinet, view } = mount();
    cabinet.press("left");
    cabinet.restart();
    expect(view()).toMatchObject({ phase: "playing", score: 0, best: 4 });
    expect(localStorage.getItem("rj-arcade:best:2048")).toBe("4");
    cabinet.choose("snake");
    expect(view()).toMatchObject({ game: "snake", phase: "ready", bests: { "2048": 4 } });
    expect(cabinet.picture("2048")).not.toBeNull();
  });

  it("keeps the score when it pauses, in case the tab is closed, and still calls the end a personal best", () => {
    const { cabinet, view, said } = mount("tetris");
    const best = () => Number(localStorage.getItem("rj-arcade:best:tetris"));
    cabinet.toggle();
    cabinet.press("drop");
    const { score } = view();
    window.dispatchEvent(new Event("blur"));
    expect(score).toBeGreaterThan(0);
    expect(best()).toBe(score);
    cabinet.toggle();
    for (let i = 0; i < 40; i += 1) cabinet.press("drop");
    expect(view()).toMatchObject({ phase: "over", isRecord: true, best: view().score });
    expect(best()).toBe(view().score);
    expect(said.at(-1)).toMatch(/New personal best/);
  });

  it("never lowers a best", () => {
    localStorage.setItem("rj-arcade:best:2048", "900");
    const { cabinet, view } = mount();
    cabinet.press("left");
    cabinet.restart();
    expect(view().best).toBe(900);
  });
});

describe("keys", () => {
  it("are the game's while its screen has the keyboard, and Escape pauses and resumes", () => {
    const { screen, view, key } = mount();
    screen.focus();
    key("ArrowLeft");
    expect(view()).toMatchObject({ phase: "playing", score: 4 });
    key("Escape");
    expect(view().phase).toBe("paused");
    key("Escape");
    expect(view().phase).toBe("playing");
  });

  it("are left to a field, an open dialog and the rest of the page", () => {
    const { view, key } = mount();
    document.getElementById("field")!.focus();
    key("ArrowLeft");
    expect(view().phase).toBe("ready");
    document.getElementById("away")!.focus();
    key("ArrowLeft");
    expect(view().phase).toBe("ready");
    document.getElementById("screen")!.focus();
    (document.getElementById("sheet") as HTMLDialogElement).open = true;
    key("ArrowLeft");
    expect(view().phase).toBe("ready");
  });

  it("leave Space and Enter to a focused button", () => {
    const { cabinet, view, key } = mount("breaker");
    cabinet.toggle();
    document.getElementById("pad")!.focus();
    expect(key(" ")).toBe(true);
    expect(key("ArrowLeft")).toBe(false);
    expect(view().phase).toBe("playing");
  });
});

describe("kept settings", () => {
  it("keeps the sound setting under the old key", () => {
    localStorage.setItem("rj-arcade:muted", "1");
    const { cabinet, view } = mount();
    expect(view().isMuted).toBe(true);
    cabinet.toggleMuted();
    expect(view().isMuted).toBe(false);
    expect(localStorage.getItem("rj-arcade:muted")).toBe("0");
  });

  it("clears every best and gives them back for Undo, leaving the sound setting", () => {
    localStorage.setItem("rj-arcade:best:2048", "512");
    localStorage.setItem("rj-arcade:best:snake", "12");
    localStorage.setItem("rj-arcade:muted", "1");
    const { cabinet, view } = mount();
    const cleared = cabinet.clearScores();
    expect(cleared).toEqual({ "2048": 512, snake: 12 });
    expect(view()).toMatchObject({ best: 0, bests: {} });
    expect(localStorage.getItem("rj-arcade:muted")).toBe("1");
    cabinet.restoreScores(cleared);
    expect(view()).toMatchObject({ best: 512, bests: { "2048": 512, snake: 12 } });
    expect(localStorage.getItem("rj-arcade:best:snake")).toBe("12");
  });
});
