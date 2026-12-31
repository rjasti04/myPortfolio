import { Icon } from "@/shell/Icon.tsx";
import styles from "./bracket.module.css";
import type { Bracket } from "./useBracket.ts";

/** Undo, redo, fill and clear, in the page's header. */
export function BracketTools({ bracket }: { bracket: Bracket }) {
  const { step, canUndo, canRedo, fillRest, startOver } = bracket;
  return (
    <div className={styles.tools}>
      {/* Not `disabled`, which would throw the keyboard off a button at its last step. */}
      <button type="button" aria-label="Undo" title="Undo" aria-disabled={!canUndo} onClick={() => step(true)}>
        <Icon name="undo" />
      </button>
      <button type="button" aria-label="Do again" title="Do again" aria-disabled={!canRedo} onClick={() => step(false)}>
        <Icon name="redo" />
      </button>
      <button type="button" title="Decide every open tie at random" onClick={fillRest}>
        <Icon name="dice" />
        Fill the rest
      </button>
      <button type="button" onClick={startOver}>
        <Icon name="refresh" />
        Start over
      </button>
    </div>
  );
}

/** Offered while a friend's bracket stands in the place of the visitor's own. */
export function SharedNotice({ bracket }: { bracket: Bracket }) {
  if (!bracket.hasOwn) return null;
  return (
    <section className={styles.shared} aria-label="A shared bracket">
      <p>You’re viewing a shared bracket. Your own is saved.</p>
      <button type="button" onClick={() => bracket.endShared(true)}>
        Restore my bracket
      </button>
      <button type="button" onClick={() => bracket.endShared(false)}>
        Keep this one
      </button>
    </section>
  );
}

export function TakeAway({ bracket, onPicture }: { bracket: Bracket; onPicture: () => void }) {
  return (
    <div className={styles.takeAway}>
      <button type="button" className={styles.primary} data-share onClick={bracket.share}>
        <Icon name="link" />
        Share my bracket
      </button>
      <button type="button" className={styles.secondary} onClick={onPicture}>
        <Icon name="download" />
        Save a picture
      </button>
    </div>
  );
}

export interface Stage {
  id: string;
  name: string;
  isDone: boolean;
}

interface StagesProps {
  stages: readonly Stage[];
  current: string;
  onStage: (id: string) => void;
}

/** Goes from one round to another, where there is room for only one. */
export function Stages({ stages, current, onStage }: StagesProps) {
  return (
    <nav className={styles.stages} aria-label="Rounds">
      {stages.map(({ id, name, isDone }) => (
        <button key={id} type="button" aria-current={id === current ? "step" : undefined} onClick={() => onStage(id)}>
          {name}
          {isDone && (
            <>
              <Icon name="check" size={15} />
              <span className="visually-hidden">, decided</span>
            </>
          )}
        </button>
      ))}
    </nav>
  );
}
