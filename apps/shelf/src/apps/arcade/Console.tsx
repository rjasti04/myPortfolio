import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Cabinet, View } from "@/games/cabinet.ts";
import { gameById } from "@/games/index.ts";
import type { Control, Place } from "@/games/types.ts";
import styles from "./arcade.module.css";

const numbers = new Intl.NumberFormat("en-US");
export const figure = (value: number) => numbers.format(value);

/** How soon a held button acts again, and then how often: about a keyboard's own repeat. */
const REPEAT_AFTER = 260;
const REPEAT_EVERY = 70;

const TOGGLE_LABEL: Record<View["phase"], string> = {
  ready: "Start",
  playing: "Pause",
  paused: "Resume",
  over: "Play again",
};

const ARROWS: Partial<Record<Place, string>> = {
  up: "M12 6l7 10H5Z",
  down: "M12 18l7-10H5Z",
  left: "M6 12l10-7v14Z",
  right: "M18 12L8 5v14Z",
};

type Act = (control: string) => void;

interface PadButtonProps {
  control: Control;
  className: string | undefined;
  onPress: Act;
  onRelease: Act;
  children: ReactNode;
}

/**
 * A button of the console. It acts as the finger lands, not when it lifts, and
 * again while held where the game's key repeats. A keyboard or a screen reader
 * presses it with a click.
 */
function PadButton({ control, className, onPress, onRelease, children }: PadButtonProps) {
  const [isDown, setIsDown] = useState(false);
  const timer = useRef(0);
  const isHeld = useRef(false);

  const letGo = () => {
    window.clearTimeout(timer.current);
    if (!isHeld.current) return;
    isHeld.current = false;
    setIsDown(false);
    onRelease(control.id);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <button
      type="button"
      className={className}
      data-place={control.place}
      data-down={isDown || undefined}
      aria-label={control.place === "action" ? undefined : control.label}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No focus moves, no text is selected and nothing scrolls under a thumb.
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        isHeld.current = true;
        setIsDown(true);
        onPress(control.id);
        if (control.mode !== "repeat") return;
        const again = () => {
          onPress(control.id);
          timer.current = window.setTimeout(again, REPEAT_EVERY);
        };
        timer.current = window.setTimeout(again, REPEAT_AFTER);
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onLostPointerCapture={letGo}
      onClick={(event) => {
        // A pointer acted already, on the way down.
        if (event.detail !== 0) return;
        onPress(control.id);
        if (control.mode === "hold") window.setTimeout(() => onRelease(control.id), 150);
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </button>
  );
}

interface ConsoleProps {
  view: View;
  cabinet: RefObject<Cabinet | null>;
  screen: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
}

/** The screen, with what is said over it, and the pad and buttons the game uses. */
export function Console({ view, cabinet, screen, canvas }: ConsoleProps) {
  const { meta, controls } = gameById(view.game);
  const press: Act = (control) => cabinet.current?.press(control);
  const release: Act = (control) => cabinet.current?.release(control);
  const arms = controls.filter(({ place }) => place !== "action");
  const action = controls.find(({ place }) => place === "action");
  const toggle = () => cabinet.current?.toggle();

  return (
    <section className={styles.console} aria-labelledby="game-name">
      <div className={styles.frame}>
        <div className={styles.head}>
          <h2 id="game-name" className={styles.name}>
            {meta.name}
          </h2>
          {view.stats.length > 0 && (
            <div className={styles.stats}>
              {view.stats.map(({ label, value }) => (
                <p key={label}>
                  {label} <strong>{figure(value)}</strong>
                </p>
              ))}
            </div>
          )}
          <p className={styles.score}>
            Score <strong>{figure(view.score)}</strong>
          </p>
          <p>
            Best <strong>{view.best ? figure(view.best) : "Not set"}</strong>
          </p>
        </div>
        <div className={styles.screenBox} data-result="">
          <div
            ref={screen}
            className={styles.screen}
            tabIndex={0}
            role="application"
            aria-label={`${meta.name} screen`}
            aria-describedby="game-controls"
          >
            <canvas ref={canvas} className={styles.canvas} />
          </div>
          <p id="game-controls" className="visually-hidden">
            {meta.controls}
          </p>
          <Over view={view} onAgain={() => cabinet.current?.restart()} />
          {view.phase === "ready" && (
            <div className={styles.cover}>
              <div className={styles.card}>
                <p className={styles.tagline}>{meta.tagline}</p>
                <p>{meta.rules}</p>
                <p className={styles.how}>{meta.controls}</p>
                <p className={styles.cue}>Press Start, or tap the screen</p>
              </div>
            </div>
          )}
          {view.phase === "playing" && view.hint && <p className={styles.hint}>{view.hint}</p>}
          {view.phase === "paused" && (
            <div className={styles.cover} data-solid="">
              <div className={styles.card} role="group" aria-labelledby="paused-heading">
                <h3 id="paused-heading">Paused</h3>
                <p>{meta.rules}</p>
                <p className={styles.how}>{meta.controls}</p>
                <div className={styles.cardActions}>
                  <button type="button" className={styles.primary} data-focus="resume" onClick={toggle}>
                    Resume
                  </button>
                  <button type="button" className={styles.secondary} onClick={() => cabinet.current?.restart()}>
                    Restart
                  </button>
                </div>
                <p className={styles.keys}>
                  <kbd>Esc</kbd> resumes
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {arms.length > 0 && (
        <div className={styles.pad} data-arms={arms.map(({ place }) => place).join(" ")}>
          {arms.map((control) => (
            <PadButton key={control.id} control={control} className={styles.arm} onPress={press} onRelease={release}>
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d={ARROWS[control.place]} fill="currentColor" />
              </svg>
            </PadButton>
          ))}
          <span className={styles.hub} aria-hidden="true" />
        </div>
      )}

      <div className={styles.buttons} data-action={action ? "" : undefined}>
        <div className={styles.rounds}>
          {action && (
            <PadButton control={action} className={styles.action} onPress={press} onRelease={release}>
              {action.label}
            </PadButton>
          )}
          <button
            type="button"
            className={styles.toggle}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              toggle();
            }}
            onClick={(event) => event.detail === 0 && toggle()}
          >
            {TOGGLE_LABEL[view.phase]}
          </button>
        </div>
        <button type="button" className={styles.restart} onClick={() => cabinet.current?.restart()}>
          Restart
        </button>
      </div>
    </section>
  );
}

function Over({ view, onAgain }: { view: View; onAgain: () => void }) {
  if (view.phase !== "over") return null;
  return (
    <div className={styles.cover} data-solid="">
      <div className={styles.card} role="group" aria-labelledby="over-heading">
        <h3 id="over-heading">Game over</h3>
        <p className={styles.final}>{figure(view.score)}</p>
        <p>{view.isRecord ? "New personal best." : view.best ? `Best ${figure(view.best)}.` : "No best score yet."}</p>
        <div className={styles.cardActions}>
          <button type="button" className={styles.primary} data-focus="again" onClick={onAgain}>
            Play again
          </button>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => document.querySelector<HTMLElement>(`[data-cartridge="${view.game}"]`)?.focus()}
          >
            Choose another game
          </button>
        </div>
        <p className={styles.keys}>
          <kbd>Enter</kbd> plays again · <kbd>Esc</kbd> chooses another game
        </p>
      </div>
    </div>
  );
}
