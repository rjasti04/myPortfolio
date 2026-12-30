import { contenders, type Matches, type Tie } from "@/engines/bracket/bracket.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { useLit } from "@/bracket/Lit.tsx";
import { Flag, OpenPlace } from "./Flag.tsx";
import { codeOf, nameOf, sourceName, tieTitle } from "./words.ts";
import styles from "./worldcup.module.css";

/** From the top down, with how many ties stand in each row. */
const ROWS = [
  { round: "final", label: "Final, 19 July", ties: 1 },
  { round: "sf", label: "Semi-finals", ties: 2 },
  { round: "qf", label: "Quarter-finals", ties: 4 },
  { round: "r16", label: "Last 16", ties: 8 },
  { round: "r32", label: "Last 32", ties: 16 },
] as const;

const tiesOf = (round: string) => WORLD_CUP.ties.filter((tie) => tie.round === round);
const thirdPlace = WORLD_CUP.ties.find(({ round }) => round === "third-place")!;

interface PyramidProps {
  matches: Matches;
  /** Without it the pyramid only shows what was picked elsewhere. */
  onPick?: (tie: string, team: number) => void;
}

/** Every round as a row of flags, the final on top. */
export function Pyramid({ matches, onPick }: PyramidProps) {
  const lit = useLit();
  const champion = matches.final!.winner;
  const isOnWay = (team: number | null) => team !== null && (team === champion || team === lit);
  return (
    <div className={styles.pyramid}>
      {ROWS.map(({ round, label, ties }, row) => {
        return (
          <section key={round} className={styles.row} data-round={round}>
            {row > 0 && (
              <Lines count={ties} winners={tiesOf(round).map(({ id }) => matches[id]!.winner)} isOnWay={isOnWay} />
            )}
            <h3>{label}</h3>
            <div className={styles.ties}>
              {tiesOf(round).map((tie) => (
                <FlagTie key={tie.id} tie={tie} matches={matches} onPick={onPick} />
              ))}
            </div>
            {round === "final" && (
              <div className={styles.bronze}>
                <h4>Third place</h4>
                <FlagTie tie={thirdPlace} matches={matches} onPick={onPick} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

interface FlagTieProps extends PyramidProps {
  tie: Tie;
}

function FlagTie({ tie, matches, onPick }: FlagTieProps) {
  const lit = useLit();
  const { id, round } = tie;
  const { teams, winner } = matches[id]!;
  const champion = matches.final!.winner;
  const isWide = round !== "r16" && round !== "r32";
  return (
    <div role="group" aria-label={tieTitle(tie)} className={styles.pair}>
      {teams.map((team, side) => {
        const look =
          team === null
            ? "empty"
            : winner === null
              ? "open"
              : winner !== team
                ? "out"
                : team === champion
                  ? "champion"
                  : "through";
        const source = tie.from[side as 0 | 1];
        const says = team === null ? sourceName(source) : nameOf(team);
        const open = team === null ? contenders(WORLD_CUP, matches, source) : [];
        const shown =
          team === null ? (open.length ? `1 of ${open.length}` : "?") : isWide ? nameOf(team) : codeOf(team);
        // What is seen is part of what is read out, for a visitor who asks for it by voice.
        const label = team === null || isWide ? says : `${says}, ${shown}`;
        const inside = (
          <>
            {team === null ? <OpenPlace teams={open} /> : <Flag team={team} />}
            <span aria-hidden="true">{shown}</span>
          </>
        );
        const isLit = (team !== null && team === lit) || undefined;
        if (!onPick) {
          return (
            <div key={side} className={styles.pick} data-look={look} title={says}>
              {inside}
              <span className="visually-hidden">
                {says}
                {look === "through" || look === "champion" ? ", through" : ""}
              </span>
            </div>
          );
        }
        return (
          <button
            key={side}
            type="button"
            className={styles.pick}
            data-look={look}
            data-lit={isLit}
            data-team={team ?? undefined}
            disabled={team === null}
            aria-pressed={team !== null && team === winner}
            aria-label={label}
            title={says}
            onClick={() => team !== null && onPick(id, team)}
          >
            {inside}
          </button>
        );
      })}
    </div>
  );
}

interface LinesProps {
  /** How many ties the row under the lines has. */
  count: number;
  winners: readonly (number | null)[];
  isOnWay: (team: number | null) => boolean;
}

/** From the middle of each tie up to the middle of the one its winner plays in. */
function Lines({ count, winners, isOnWay }: LinesProps) {
  const WIDTH = 1600;
  const all = winners.map((winner, index) => ({ index, isWay: isOnWay(winner) }));
  return (
    <svg
      className={styles.lines}
      viewBox={`0 0 ${WIDTH} 40`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* The marked way lies over the others. */}
      {all
        .sort((a, b) => Number(a.isWay) - Number(b.isWay))
        .map(({ index, isWay }) => {
          const from = ((index + 0.5) * WIDTH) / count;
          const to = ((Math.floor(index / 2) + 0.5) * WIDTH * 2) / count;
          return (
            <path
              key={index}
              d={`M${from} 38V26H${to}V2`}
              data-way={isWay || undefined}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
    </svg>
  );
}
