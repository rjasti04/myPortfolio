import { useCallback, useEffect, useRef, useState } from "react";
import { createCabinet, firstView, storedView, type Cabinet } from "@/games/cabinet.ts";
import { gameById } from "@/games/index.ts";
import type { GameId } from "@/games/types.ts";
import { announce, notify } from "@/shell/notes.tsx";
import { Shell, type Shortcut } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import styles from "./arcade.module.css";
import { Cartridges } from "./Cartridges.tsx";
import { Console } from "./Console.tsx";
import { FIRST_GAME, useArcadeAddress } from "./state.ts";

const TITLE = "Arcade | Rajeev Jasti";

/** Listed with the other keys. The cabinet answers Escape itself, so this one is never run. */
const SHORTCUTS: readonly Shortcut[] = [
  { keys: ["Esc"], label: "Pause, resume, or leave a game that is over", run: () => false },
];

export function ArcadePage() {
  const [view, setView] = useState(() => firstView(FIRST_GAME));
  const cabinet = useRef<Cabinet | null>(null);
  const opened = useRef<GameId>(FIRST_GAME);
  const area = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const onOpen = useCallback((game: GameId) => {
    opened.current = game;
    setView(storedView(game));
  }, []);
  const onGame = useCallback((game: GameId) => cabinet.current?.choose(game), []);
  const { choose, isAboutOpen, setAbout } = useArcadeAddress(onOpen, onGame);

  useEffect(() => {
    const parts = { area: area.current!, screen: screen.current!, canvas: canvas.current! };
    const created = createCabinet(parts, opened.current, setView, announce);
    cabinet.current = created;
    return () => {
      created.destroy();
      cabinet.current = null;
    };
  }, []);

  useEffect(() => {
    if (!view.focus) return;
    const { to } = view.focus;
    const target =
      to === "screen"
        ? screen.current
        : to === "cartridge"
          ? document.querySelector<HTMLElement>(`[data-cartridge="${view.game}"]`)
          : area.current?.querySelector<HTMLElement>(`[data-focus="${to}"]`);
    target?.focus();
    // Only a new request moves the keyboard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.focus]);

  const isFirst = useRef(true);
  useEffect(() => {
    // The prerendered title stands until a game is chosen or opened by name.
    if (isFirst.current && view.game === FIRST_GAME) return;
    isFirst.current = false;
    document.title = `${gameById(view.game).meta.name} · ${TITLE}`;
  }, [view.game]);

  const clearScores = () => {
    const cleared = cabinet.current?.clearScores() ?? {};
    const count = Object.keys(cleared).length;
    if (!count) return notify("There were no scores to clear.");
    notify(`Cleared ${count} saved score${count === 1 ? "" : "s"}.`, () => cabinet.current?.restoreScores(cleared));
  };

  return (
    <Shell
      app="arcade"
      title="Arcade"
      shortcuts={SHORTCUTS}
      onMainField={() => screen.current?.focus()}
      isAboutOpen={isAboutOpen}
      onAbout={setAbout}
      about={<About />}
      footerNote="Six games written from scratch. Your best scores stay in this browser."
    >
      <div className={styles.page}>
        <div ref={area} className={styles.area}>
          <div className={styles.toolbar}>
            <button type="button" className={styles.tool} onClick={() => cabinet.current?.toggleMuted()}>
              {view.isMuted ? "Sound off" : "Sound on"}
            </button>
            <button type="button" className={styles.tool} onClick={clearScores}>
              Clear my scores
            </button>
          </div>
          <Console view={view} cabinet={cabinet} screen={screen} canvas={canvas} />
        </div>
        <Cartridges view={view} onChoose={choose} picture={(id) => cabinet.current?.picture(id) ?? null} />
      </div>
    </Shell>
  );
}
