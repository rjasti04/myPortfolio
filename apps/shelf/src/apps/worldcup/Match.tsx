import { pathOf, type Match, type Matches, type Picks, type Tie } from "@/engines/bracket/bracket.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { TieCard } from "@/bracket/TieCard.tsx";
import { Flag } from "./Flag.tsx";
import { groupRecord, letterOf, nameOf, roundName, shortOf, sourceName, tieTitle, whatFollows } from "./words.ts";
import styles from "./worldcup.module.css";

const tieById = new Map(WORLD_CUP.ties.map((tie) => [tie.id, tie]));

interface CardProps {
  tie: Tie;
  match: Match;
  note: string;
  onPick: (tie: string, team: number) => void;
  isNext?: boolean;
}

export function WorldCupTie({ tie, match, note, onPick, isNext }: CardProps) {
  const side = (index: 0 | 1) => {
    const team = match.teams[index];
    return {
      name: team === null ? sourceName(tie.from[index]) : nameOf(team),
      mark: <Flag team={team} className={styles.small} />,
    };
  };
  return (
    <TieCard
      match={match}
      title={tieTitle(tie)}
      note={note}
      sides={[side(0), side(1)]}
      onPick={onPick}
      isNext={isNext}
    />
  );
}

interface BigMatchProps {
  match: Match;
  matches: Matches;
  picks: Picks;
  onPick: (tie: string, team: number) => void;
}

/** One match over the whole width of a phone: two flags, and what each side did to get here. */
export function BigMatch({ match, matches, picks, onPick }: BigMatchProps) {
  const tie = tieById.get(match.id)!;
  const [first, second] = match.teams as [number, number];
  const follows = whatFollows(matches, tie);
  const says = match.id === "final" ? "Win the cup" : match.id === "third-place" ? "Finish third" : "Go through";
  return (
    <section className={styles.big} aria-labelledby="question">
      <h2 id="question" className={styles.question} tabIndex={-1} data-follows>
        {shortOf(first)} or {shortOf(second)}?
      </h2>
      <p className={styles.follows}>
        {follows.text}{" "}
        {follows.opponent !== null && (
          <>
            <Flag team={follows.opponent} className={styles.small} /> <strong>{shortOf(follows.opponent)}</strong>{" "}
          </>
        )}
        {follows.end}
      </p>
      <div className={styles.versus}>
        {[first, second].map((team) => (
          <button
            key={team}
            type="button"
            className={styles.half}
            aria-label={`${nameOf(team)}: ${says}`}
            onClick={() => onPick(match.id, team)}
          >
            <Flag team={team} />
            <span className={styles.halfName}>{nameOf(team)}</span>
            <span className={styles.halfPick}>{says}</span>
          </button>
        ))}
        <span className={styles.v} aria-hidden="true">
          v
        </span>
      </div>
      <div className={styles.records}>
        {[first, second].map((team) => (
          <ul key={team} aria-label={`How ${nameOf(team)} got here`}>
            <li>
              <span>Group {letterOf(team)}</span>
              <strong>{groupRecord(picks, team)}</strong>
            </li>
            {pathOf(WORLD_CUP, matches, team).map(({ tie, opponent }) => (
              <li key={tie.id}>
                <span>{roundName(tie.round)}</span>
                <strong>
                  <Flag team={opponent} className={styles.small} />
                  {opponent === null ? "Not known" : `Beat ${shortOf(opponent)}`}
                </strong>
              </li>
            ))}
          </ul>
        ))}
      </div>
    </section>
  );
}

interface RoundProps extends Omit<BigMatchProps, "match"> {
  ties: readonly Tie[];
  current: string | undefined;
}

/** Every match of a round, each of which can be picked here as well. */
export function RoundList({ ties, matches, current, onPick }: Omit<RoundProps, "picks">) {
  const open = ties.filter(({ id }) => matches[id]!.winner === null && !matches[id]!.teams.includes(null));
  const following = open[open.findIndex(({ id }) => id === current) + 1]?.id;
  return (
    <div className={styles.roundList}>
      {ties.map((tie) => {
        const match = matches[tie.id]!;
        const note =
          match.winner !== null
            ? "Decided"
            : tie.id === current
              ? "Picking now"
              : tie.id === following
                ? "Next"
                : "To come";
        return (
          <WorldCupTie key={tie.id} tie={tie} match={match} note={note} onPick={onPick} isNext={tie.id === current} />
        );
      })}
    </div>
  );
}
