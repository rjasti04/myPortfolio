import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { copyText } from "./clipboard.ts";
import { Icon } from "./Icon.tsx";
import styles from "./shell.module.css";

interface Note {
  id: number;
  text: string;
  undo?: () => void;
}

interface Notices {
  note: Note | null;
  /** Read out and not drawn: the control that was used already shows it. It leaves a note, and its Undo, in place. */
  said: Note | null;
}

const NONE: Notices = { note: null, said: null };
let notices = NONE;
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: Partial<Notices>): void {
  notices = { ...notices, ...next };
  for (const listener of listeners) listener();
}

/** Says something at the foot of the page, with a way back when there is one. */
export const notify = (text: string, undo?: () => void) => set({ note: { id: (lastId += 1), text, undo } });
/** Takes away what was last said, once its Undo would undo more than it says. */
export const hush = () => set({ note: null });
/** Says something to a screen reader alone, where everybody else sees it happen. */
export const announce = (text: string) => set({ said: { id: (lastId += 1), text } });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function Notes() {
  const { note, said } = useSyncExternalStore(
    subscribe,
    () => notices,
    () => NONE,
  );
  const [isHeld, setIsHeld] = useState(false);
  /** Where the keyboard was before it came here. */
  const from = useRef<EventTarget | null>(null);

  useEffect(() => {
    if (!note || isHeld) return;
    let timer = 0;
    const goSoon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => set({ note: null }), note.undo ? 12_000 : 5_000);
    };
    // However long it takes to reach Undo, it is there, until the visitor types on.
    if (note.undo) document.addEventListener("input", goSoon, { once: true });
    else goSoon();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("input", goSoon);
    };
  }, [note, isHeld]);

  const close = () => {
    setIsHeld(false);
    set({ note: null });
    // The buttons go with the message, and the keyboard would start again at the top of the page.
    const back = from.current;
    window.setTimeout(() => {
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    });
  };
  return (
    <>
      <p aria-live="polite" className="visually-hidden">
        {said && <span key={said.id}>{said.text}</span>}
      </p>
      <div
        className={note ? styles.note : "visually-hidden"}
        onPointerEnter={() => setIsHeld(true)}
        onPointerLeave={() => setIsHeld(false)}
        onFocus={(event) => {
          setIsHeld(true);
          if (!event.currentTarget.contains(event.relatedTarget)) from.current = event.relatedTarget;
        }}
        onBlur={() => setIsHeld(false)}
      >
        <p role="status">{note && <span key={note.id}>{note.text}</span>}</p>
        {note?.undo && (
          <div className={styles.noteActions}>
            <button
              type="button"
              onClick={() => {
                note.undo?.();
                close();
              }}
            >
              Undo
            </button>
            <button type="button" aria-label="Close this message" onClick={close}>
              <Icon name="close" size={18} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/** Copies, and says whether it worked. */
export async function copyAndSay(text: string, what: string): Promise<boolean> {
  const isCopied = await copyText(text);
  if (isCopied) announce(`${what} copied`);
  else notify("Copy failed. Select the text and copy it yourself.");
  return isCopied;
}

interface CopyButtonProps {
  /** The text, or a way to make it when it is too long to have ready. */
  text: string | (() => string);
  /** What is copied, as in “Copy SHA-256”. */
  what: string;
  /** Text on the button. Without it the button is an icon. */
  children?: string;
  className?: string;
}

export function CopyButton({ text, what, children, className }: CopyButtonProps) {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = window.setTimeout(() => setIsCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [isCopied]);

  return (
    <button
      type="button"
      className={className}
      disabled={!text}
      aria-label={children ? undefined : `Copy ${what}`}
      title={children ? undefined : `Copy ${what}`}
      onClick={async () => setIsCopied(await copyAndSay(typeof text === "string" ? text : text(), what))}
    >
      <Icon name={isCopied ? "check" : "copy"} size={16} />
      {children && <span>{isCopied ? "Copied" : children}</span>}
    </button>
  );
}
