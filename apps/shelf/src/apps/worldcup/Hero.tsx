import { pathOf, type Match, type Matches, type Picks } from "@/engines/bracket/bracket.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { TakeAway } from "@/bracket/Controls.tsx";
import type { Bracket } from "@/bracket/useBracket.ts";
import { Flag } from "./Flag.tsx";
import { WorldCupTie } from "./Match.tsx";
import { areChampions, dayOf, nameOf, roundName, shortOf } from "./words.ts";
import styles from "./worldcup.module.css";

export const TOTAL = WORLD_CUP.thirds + WORLD_CUP.ties.length;
export const countOf = ({ thirds, winners }: Picks): number => thirds.length + Object.keys(winners).length;

/** How much of the whole tournament is decided: the eight third places and the 32 matches. */
export function Progress({ picks }: { picks: Picks }) {
  const count = countOf(picks);
  return (
    <div className={styles.progress}>
      <progress max={TOTAL} value={count} aria-label="Decisions made" />
      <p>{count === TOTAL ? `Bracket complete, ${TOTAL} of ${TOTAL}` : `${count} of ${TOTAL} decided`}</p>
    </div>
  );
}

export function Trophy({ size }: { size: number }) {
  return (
    <svg className={styles.trophy} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H4c0 4 1 5 3.5 5.5M17 5h3c0 4-1 5-3.5 5.5M12 14v4M8 20h8M9.5 18h5" />
    </svg>
  );
}

interface HeroProps {
  bracket: Bracket;
  picks: Picks;
  matches: Matches;
  next: Match | null;
  onPick: (tie: string, team: number) => void;
  onPicture: () => void;
  onGroups: () => void;
}

/** Who wins, whom they beat, and until everything is decided the match to pick next. */
export function Hero({ bracket, picks, matches, next, onPick, onPicture, onGroups }: HeroProps) {
  const champion = matches.final!.winner;
  const second = matches.final!.teams.find((team) => team !== champion) ?? null;
  const third = matches["third-place"]!.winner;
  const tie = next && WORLD_CUP.ties.find(({ id }) => id === next.id)!;
  const isUnfair = !next && picks.thirds.length < WORLD_CUP.thirds;
  return (
    <div className={styles.hero}>
      <div className={styles.claim} data-result>
        <h2 className={styles.headline} tabIndex={-1} data-follows>
          {areChampions(matches)}
        </h2>
        <p className={styles.hint}>
          <button type="button" className={styles.toGroups} onClick={onGroups}>
            Put the groups in order
          </button>
          , then tap a flag to send it up a row.
        </p>
        <Progress picks={picks} />
        <TakeAway bracket={bracket} onPicture={onPicture} />
      </div>
      <div className={styles.winner}>
        <Trophy size={44} />
        {champion !== null && <Flag team={champion} />}
        {champion !== null && (
          <ol className={styles.podium} start={2} aria-label="Second and third">
            <li>
              <span>2nd</span> <Flag team={second} className={styles.small} /> {second !== null && shortOf(second)}
            </li>
            <li>
              <span>3rd</span> <Flag team={third} className={styles.small} /> {third === null ? "Open" : shortOf(third)}
            </li>
          </ol>
        )}
      </div>
      <div className={styles.beside}>
        {champion !== null && (
          <section aria-labelledby="who-they-beat">
            <h3 id="who-they-beat">Who they beat</h3>
            <ol className={styles.beaten}>
              {pathOf(WORLD_CUP, matches, champion).map(({ tie, opponent }) => (
                <li key={tie.id} data-team={opponent ?? undefined}>
                  <Flag team={opponent} className={styles.small} />
                  <strong>{opponent === null ? "Not known yet" : nameOf(opponent)}</strong>
                  <span>{roundName(tie.round)}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
        {tie && (
          <section className={styles.next} aria-labelledby="next-match">
            <h3 id="next-match">{tie.round === "final" ? "Who wins the cup?" : "Who goes through?"}</h3>
            <WorldCupTie tie={tie} match={next} note={dayOf(tie.round)} onPick={onPick} isNext />
          </section>
        )}
        {isUnfair && <p className={styles.hint}>Let eight third places through, and every match has two teams.</p>}
      </div>
    </div>
  );
}
