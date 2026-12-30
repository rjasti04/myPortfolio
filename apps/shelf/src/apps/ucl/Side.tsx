import { decided, nextOpen, pathOf, type Matches, type Picks } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { TieCard } from "@/bracket/TieCard.tsx";
import { ZONES, type ZoneId } from "./Table.tsx";
import styles from "./ucl.module.css";
import { headline, nameOf, roundName, shortOf, sourceName, tieNote, tieTitle } from "./words.ts";

const TOTAL = UCL.ties.length;
const tieById = new Map(UCL.ties.map((tie) => [tie.id, tie]));

interface TieProps {
  id: string;
  matches: Matches;
  onPick: (tie: string, team: number) => void;
  isNext?: boolean;
}

export function UclTie({ id, matches, onPick, isNext }: TieProps) {
  const tie = tieById.get(id)!;
  const match = matches[id]!;
  const side = (index: 0 | 1) => {
    const team = match.teams[index];
    return { name: team === null ? sourceName(tie.from[index]) : nameOf(team) };
  };
  return (
    <TieCard
      match={match}
      title={tieTitle(id)}
      note={tieNote(tie)}
      sides={[side(0), side(1)]}
      onPick={onPick}
      isNext={isNext}
    />
  );
}

/** Who wins, how they got there, and until somebody does, the tie to pick next. */
export function Story({
  picks,
  matches,
  onPick,
}: {
  picks: Picks;
  matches: Matches;
  onPick: (tie: string, team: number) => void;
}) {
  const champion = matches.final!.winner;
  const next = nextOpen(UCL, matches);
  const count = decided(picks);
  return (
    <>
      <h2 className={styles.headline} tabIndex={-1} data-result data-follows>
        {headline(matches)}
      </h2>
      {champion !== null && (
        <ol className={styles.path} aria-label={`How ${nameOf(champion)} get there`}>
          {pathOf(UCL, matches, champion).map(({ tie, opponent }) => (
            <li key={tie.id} data-team={opponent ?? undefined}>
              <span>{roundName(tie.round)}</span>
              <strong>{opponent === null ? "Not known yet" : shortOf(opponent)}</strong>
            </li>
          ))}
        </ol>
      )}
      {count < TOTAL && (
        <div className={styles.progress}>
          <progress max={TOTAL} value={count} aria-label="Ties decided" />
          <span>
            {count} of {TOTAL} ties decided
          </span>
        </div>
      )}
      {next && (
        <div className={styles.next}>
          <h3>Who goes through?</h3>
          <UclTie id={next.id} matches={matches} onPick={onPick} isNext />
        </div>
      )}
    </>
  );
}

/** Opens the league table where one of its parts begins. */
export function StartCard({ onOpen }: { onOpen: (zone?: ZoneId) => void }) {
  return (
    <section className={styles.card} data-paper>
      <h2>Change where it starts</h2>
      <div className={styles.bands}>
        {ZONES.map(({ id, short, says }) => (
          <button
            key={id}
            type="button"
            data-zone={id}
            aria-label={`${says}. Open the table there`}
            onClick={() => onOpen(id)}
          >
            {short}
          </button>
        ))}
      </div>
      <p>Reorder all 36 clubs, and the circle redraws. A pick that still holds is kept.</p>
      <button type="button" className={styles.openTable} onClick={() => onOpen()}>
        Open the league table
      </button>
    </section>
  );
}
