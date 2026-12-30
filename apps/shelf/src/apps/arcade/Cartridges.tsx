import { useEffect, useRef } from "react";
import type { View } from "@/games/cabinet.ts";
import { drawPicture, GAMES } from "@/games/index.ts";
import type { GameId } from "@/games/types.ts";
import styles from "./arcade.module.css";
import { figure } from "./Console.tsx";

interface CartridgesProps {
  view: View;
  onChoose: (game: GameId) => void;
  /** The still a game was left in, or null for its own sample. */
  picture: (game: GameId) => unknown;
}

/** How much of the arcade has been played, and the best run of it. Nothing before the first score. */
function summary(bests: View["bests"]): string | null {
  const played = GAMES.filter(({ meta }) => (bests[meta.id] ?? 0) > 0);
  if (!played.length) return null;
  const top = played.reduce((best, game) => (bests[game.meta.id]! > bests[best.meta.id]! ? game : best));
  return `${played.length} of ${GAMES.length} played · best run: ${figure(bests[top.meta.id]!)} in ${top.meta.name}`;
}

/** The six games, each a button with its best score and a still drawn by the game itself. */
export function Cartridges({ view, onChoose, picture }: CartridgesProps) {
  const canvases = useRef(new Map<GameId, HTMLCanvasElement>());
  const pictureRef = useRef(picture);
  pictureRef.current = picture;

  useEffect(() => {
    const drawAll = () => {
      for (const [id, canvas] of canvases.current) drawPicture(canvas, id, pictureRef.current(id));
    };
    drawAll();
    // Again once the page's font is in, for the figures on 2048's tiles.
    document.fonts?.ready.then(drawAll);
  }, [view.pictures]);

  const said = summary(view.bests);
  return (
    <section className={styles.shelf} aria-labelledby="cartridges-heading">
      <div className={styles.shelfHead}>
        <h2 id="cartridges-heading">Pull a cartridge to change the game</h2>
        {said && <p>{said}</p>}
      </div>
      <ul className={styles.cartridges}>
        {GAMES.map(({ meta }) => {
          const best = view.bests[meta.id] ?? 0;
          return (
            <li key={meta.id}>
              <button
                type="button"
                className={styles.cartridge}
                data-cartridge={meta.id}
                aria-label={`${meta.name}, ${best ? `best score ${figure(best)}` : "not played yet"}`}
                aria-pressed={meta.id === view.game}
                onClick={() => onChoose(meta.id)}
              >
                <span className={styles.shell}>
                  <span className={styles.ridges} aria-hidden="true" />
                  <span className={styles.label} data-game={meta.id}>
                    <canvas
                      ref={(canvas) => {
                        if (canvas) canvases.current.set(meta.id, canvas);
                        else canvases.current.delete(meta.id);
                      }}
                      className={styles.picture}
                      width="480"
                      height="360"
                      aria-hidden="true"
                    />
                    <span className={styles.line}>
                      <span className={styles.title}>{meta.name}</span>
                      <span className={styles.best}>{best ? figure(best) : "Not set"}</span>
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
