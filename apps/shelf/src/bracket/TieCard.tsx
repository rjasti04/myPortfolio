import type { ReactNode } from "react";
import type { Match } from "@/engines/bracket/bracket.ts";
import { Icon } from "@/shell/Icon.tsx";
import styles from "./bracket.module.css";

export interface TieSide {
  /** The team, or who it will be. */
  name: string;
  /** Its flag, or where it stood. */
  mark?: ReactNode;
}

interface TieCardProps {
  match: Match;
  title: string;
  /** Beside the title: which places meet, or how far the round is. */
  note: string;
  sides: readonly [TieSide, TieSide];
  onPick: (tie: string, team: number) => void;
  isNext?: boolean;
}

/** One tie as two buttons, of which the winner is pressed. */
export function TieCard({ match, title, note, sides, onPick, isNext }: TieCardProps) {
  const { id, teams, winner } = match;
  return (
    <div role="group" aria-label={`${title}, ${note}`} className={styles.tie} data-next={isNext || undefined}>
      <p className={styles.tieHead}>
        <span>{title}</span>
        <span>{note}</span>
      </p>
      {sides.map(({ name, mark }, side) => {
        const team = teams[side] ?? null;
        const isWinner = team !== null && team === winner;
        return (
          <button
            key={side}
            type="button"
            disabled={team === null}
            aria-pressed={isWinner}
            data-team={team ?? undefined}
            data-out={(winner !== null && !isWinner) || undefined}
            onClick={() => team !== null && onPick(id, team)}
          >
            {mark}
            <span className={styles.tieName}>{name}</span>
            {isWinner && <Icon name="check" size={16} />}
          </button>
        );
      })}
    </div>
  );
}
