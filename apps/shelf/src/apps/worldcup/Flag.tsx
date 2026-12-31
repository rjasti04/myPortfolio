import type { ReactNode } from "react";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import styles from "./worldcup.module.css";

const files = import.meta.glob<string>("../../assets/flags/*.svg", { eager: true, query: "?url", import: "default" });

export const flagOf = (team: number): string => files[`../../assets/flags/${WORLD_CUP.teams[team]!.country}.svg`]!;

/** A flag, always beside the country's name or inside a button that has it. */
export function Flag({ team, className = "" }: { team: number | null; className?: string }): ReactNode {
  if (team === null) return <span className={`${styles.flag} ${styles.noFlag} ${className}`} aria-hidden="true" />;
  return (
    <img
      src={flagOf(team)}
      alt=""
      width={640}
      height={480}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={`${styles.flag} ${className}`}
    />
  );
}

/** An open place: small and faint, the flags of the teams that can still reach it. */
export function OpenPlace({ teams }: { teams: readonly number[] }): ReactNode {
  return (
    <span className={`${styles.flag} ${styles.noFlag}`} data-count={teams.length} aria-hidden="true">
      {teams.map((team) => (
        <img key={team} src={flagOf(team)} alt="" loading="lazy" decoding="async" draggable={false} />
      ))}
    </span>
  );
}
