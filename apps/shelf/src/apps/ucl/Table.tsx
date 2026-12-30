import { useRef, useState, type RefObject } from "react";
import { move, type Picks } from "@/engines/bracket/bracket.ts";
import { COUNTRIES, UCL } from "@/engines/bracket/ucl.ts";
import { arrowsOf, type useReorder } from "@/bracket/useReorder.ts";
import { ordinal } from "@/bracket/words.ts";
import { Icon } from "@/shell/Icon.tsx";
import { announce } from "@/shell/notes.tsx";
import styles from "./ucl.module.css";
import { nameOf } from "./words.ts";

const LAST = UCL.teams.length - 1;

/** The first place of each part of the table, with what it means to finish there. */
export const ZONES = [
  { id: "through", from: 0, short: "Top 8", says: "1 to 8: straight to the last 16" },
  { id: "play-off", from: 8, short: "9 to 24", says: "9 to 24: the play-offs" },
  { id: "out", from: 24, short: "Out", says: "25 to 36: out" },
] as const;

export type ZoneId = (typeof ZONES)[number]["id"];

const zoneAt = (place: number) => ZONES.findLast(({ from }) => place >= from)!;

interface TableProps {
  /** As shown, which during a drag is not yet what is kept. */
  picks: Picks;
  list: RefObject<HTMLOListElement | null>;
  reorder: ReturnType<typeof useReorder>;
  onChange: (picks: Picks) => void;
}

/** All 36 clubs in the order they finish, moved by dragging, by arrows, or by typing a place. */
export function Table({ picks, list, reorder, onChange }: TableProps) {
  const { drag, grip } = reorder;
  const to = (from: number, place: number) => {
    const target = Math.max(0, Math.min(LAST, place));
    if (target === from) return;
    onChange(move(UCL, picks, from, target));
    announce(`${nameOf(picks.order[from]!)}, now ${ordinal(target + 1)}`);
  };
  return (
    <ol ref={list} className={styles.table} data-places data-dragging={drag !== null || undefined}>
      {picks.order.map((team, place) => {
        const { name, country } = UCL.teams[team]!;
        const zone = zoneAt(place);
        return (
          <li
            key={team}
            data-place={place}
            data-team={team}
            data-zone={zone.id}
            data-says={place === zone.from ? zone.says : undefined}
            data-dragged={drag?.to === place || undefined}
          >
            <div className={styles.row} onKeyDown={arrowsOf((by) => to(place, place + by))}>
              {/* For a pointer alone: the arrows and the place do the same for everybody. */}
              <span className={styles.grip} title="Drag to move" onPointerDown={grip(place, [0, LAST])}>
                <Icon name="grip" size={18} />
              </span>
              <Place name={name} place={place} onPlace={(next) => to(place, next)} />
              <span className={styles.club}>
                {name} <small>{COUNTRIES[country]}</small>
              </span>
              <button
                type="button"
                className={styles.arrow}
                aria-label={`Move ${name} up`}
                aria-disabled={place === 0}
                onClick={() => to(place, place - 1)}
              >
                <Icon name="up" size={17} />
              </button>
              <button
                type="button"
                className={styles.arrow}
                aria-label={`Move ${name} down`}
                aria-disabled={place === LAST}
                onClick={() => to(place, place + 1)}
              >
                <Icon name="down" size={17} />
              </button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

interface PlaceProps {
  name: string;
  place: number;
  onPlace: (place: number) => void;
}

/** The place in the table, which opens into a field to type another one. */
function Place({ name, place, onPlace }: PlaceProps) {
  const [isEditing, setIsEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  /** Escape and Enter close the field themselves, and the blur that follows must not. */
  const isClosed = useRef(false);

  const close = (value: string | null, keepsFocus: boolean) => {
    if (isClosed.current) return;
    isClosed.current = true;
    setIsEditing(false);
    if (keepsFocus) window.setTimeout(() => button.current?.focus({ preventScroll: true }));
    const typed = Number.parseInt(value ?? "", 10);
    if (!Number.isNaN(typed)) onPlace(typed - 1);
  };
  if (isEditing) {
    return (
      <input
        type="number"
        inputMode="numeric"
        className={styles.place}
        min={1}
        max={UCL.teams.length}
        defaultValue={place + 1}
        aria-label={`New place for ${name}, 1 to ${UCL.teams.length}`}
        ref={(field) => {
          if (!field || document.activeElement === field) return;
          field.focus();
          field.select();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") close(event.currentTarget.value, true);
          else if (event.key === "Escape") close(null, true);
        }}
        onBlur={(event) => close(event.currentTarget.value, false)}
      />
    );
  }
  return (
    <button
      ref={button}
      type="button"
      className={styles.place}
      aria-label={`${name} finish ${ordinal(place + 1)}. Type another place`}
      title="Type another place"
      onClick={() => {
        isClosed.current = false;
        setIsEditing(true);
      }}
    >
      {place + 1}
    </button>
  );
}
