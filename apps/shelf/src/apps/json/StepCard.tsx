import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Fault } from "@/engines/json/recipe.ts";
import { Icon } from "@/shell/Icon.tsx";
import styles from "./recipe.module.css";

export type CardState = "done" | "failed" | "waiting";

interface StepCardProps {
  number: number;
  /** Finds the card again after it was added. */
  stepId?: number;
  title: string;
  /** A few words on the outcome. */
  note: string;
  state: CardState;
  isLast: boolean;
  /** The step's own settings, beside its name. */
  settings?: ReactNode;
  /** The handle. The first card has none. */
  handle?: ReactNode;
  children?: ReactNode;
}

/** One step: its number on the line that runs through them all, and its card. */
export function StepCard({ number, stepId, title, note, state, isLast, settings, handle, children }: StepCardProps) {
  const id = `step-${number}`;
  return (
    <li className={styles.step} data-step={stepId} data-state={state} data-last={isLast || undefined}>
      <span className={styles.node} aria-hidden="true">
        {number}
      </span>
      <section className={styles.card} aria-labelledby={id}>
        <div className={styles.cardHead}>
          <h3 id={id}>{title}</h3>
          {settings}
          <p className={styles.note}>{note}</p>
          {handle}
        </div>
        {children}
      </section>
    </li>
  );
}

/** Where a step cannot go on, and why. */
export function FaultNote({ fault }: { fault: Fault }) {
  const { message, line, column, excerpt } = fault;
  const place = [line !== null && `Line ${line}`, column !== null && `column ${column}`].filter(Boolean).join(", ");
  return (
    <div className={styles.fault}>
      <p role="status">
        <Icon name="alert" size={18} />
        <span>
          {place && <b>{place[0]!.toUpperCase() + place.slice(1)}: </b>}
          {message}
        </span>
      </p>
      {excerpt && (
        <pre aria-hidden="true">
          {excerpt.text}
          {column !== null && `\n${excerpt.caret}`}
        </pre>
      )}
    </div>
  );
}

interface HandleProps {
  title: string;
  isFirst: boolean;
  isLast: boolean;
  /** Whether what the step hands on is shown. Null where it always is. */
  isShown: boolean | null;
  onShow: () => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  /** A drag began: the list follows the pointer until it is let go. */
  onDrag: (y: number) => void;
}

/** Moves a step by dragging, and opens the same as buttons for everybody else. */
export function Handle({ title, isFirst, isLast, isShown, onShow, onMove, onRemove, onDrag }: HandleProps) {
  const [isOpen, setIsOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const press = useRef<{ y: number; isDrag: boolean } | null>(null);
  // Each move changes the list, so the next one has to ask the handler of the list as it is by then.
  const drag = useRef(onDrag);
  useEffect(() => {
    drag.current = onDrag;
  });

  useEffect(() => {
    if (!isOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [isOpen]);

  const act = (action: () => void) => () => {
    setIsOpen(false);
    trigger.current?.focus();
    action();
  };
  return (
    <div
      ref={wrap}
      className={styles.handleWrap}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !isOpen) return;
        setIsOpen(false);
        trigger.current?.focus();
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.handle}
        aria-label={`Move or remove ${title}`}
        title="Drag to move, or press for more"
        aria-expanded={isOpen}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          press.current = { y: event.clientY, isDrag: false };
          // On the window, because the card, and this button with it, moves in the page meanwhile.
          const move = (event: PointerEvent) => {
            if (!press.current) return;
            press.current.isDrag ||= Math.abs(event.clientY - press.current.y) > 6;
            if (!press.current.isDrag) return;
            const edge = 70;
            if (event.clientY < edge) window.scrollBy(0, -12);
            else if (event.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
            drag.current(event.clientY);
          };
          const end = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", end);
          window.addEventListener("pointercancel", end);
        }}
        onClick={() => {
          const wasDrag = press.current?.isDrag;
          press.current = null;
          if (!wasDrag) setIsOpen(!isOpen);
        }}
      >
        <Icon name="grip" size={20} />
      </button>
      {isOpen && (
        <div className={styles.menu}>
          <button type="button" disabled={isFirst} onClick={act(() => onMove(-1))}>
            <Icon name="up" size={16} />
            Move up
          </button>
          <button type="button" disabled={isLast} onClick={act(() => onMove(1))}>
            <Icon name="down" size={16} />
            Move down
          </button>
          {isShown !== null && (
            <button type="button" onClick={act(onShow)}>
              <Icon name="file" size={16} />
              {isShown ? "Hide what it hands on" : "Show what it hands on"}
            </button>
          )}
          <button type="button" onClick={act(onRemove)}>
            <Icon name="close" size={16} />
            Remove
          </button>
        </div>
      )}
    </div>
  );
}
