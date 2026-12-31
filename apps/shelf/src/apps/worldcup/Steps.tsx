import { useEffect, useRef, useState } from "react";
import { decided, type Match, type Matches, type Picks } from "@/engines/bracket/bracket.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { Stages, TakeAway } from "@/bracket/Controls.tsx";
import type { Bracket } from "@/bracket/useBracket.ts";
import type { useReorder } from "@/bracket/useReorder.ts";
import { Flag } from "./Flag.tsx";
import { GroupLists, Thirds } from "./Groups.tsx";
import { Progress, Trophy } from "./Hero.tsx";
import { BigMatch, RoundList } from "./Match.tsx";
import { Pyramid } from "./Pyramid.tsx";
import { areChampions, ROUNDS } from "./words.ts";
import styles from "./worldcup.module.css";

type StageId = "groups" | "thirds" | "r32" | "r16" | "qf" | "sf" | "final" | "pyramid";

const STAGES: readonly { id: StageId; name: string }[] = [
  { id: "groups", name: "Groups" },
  { id: "thirds", name: "Thirds" },
  { id: "r32", name: ROUNDS.r32! },
  { id: "r16", name: ROUNDS.r16! },
  { id: "qf", name: "Quarters" },
  { id: "sf", name: "Semis" },
  { id: "final", name: ROUNDS.final! },
  { id: "pyramid", name: "Pyramid" },
];

/** The third-place match is played the day before the final, and is picked with it. */
const roundOf = (match: Match): StageId => (match.round === "third-place" ? "final" : (match.round as StageId));

const tiesOf = (stage: StageId) =>
  WORLD_CUP.ties.filter(({ round }) => round === stage || (stage === "final" && round === "third-place"));

interface StepsProps {
  bracket: Bracket;
  picks: Picks;
  matches: Matches;
  next: Match | null;
  reorder: ReturnType<typeof useReorder>;
  onPick: (tie: string, team: number) => void;
  onPicture: () => void;
}

/** The tournament one step at a time, for a phone: the groups, the third places, then match by match. */
export function Steps({ bracket, picks, matches, next, reorder, onPick, onPicture }: StepsProps) {
  /** The step the visitor chose. Without one, the step where something is still open. */
  const [chosen, setChosen] = useState<StageId | null>(null);
  const reached: StageId = decided(picks) === 0 ? "groups" : next ? roundOf(next) : "pyramid";
  const stage = chosen ?? reached;
  const body = useRef<HTMLDivElement>(null);

  // On to another round, whose first match starts at the top.
  const last = useRef(stage);
  useEffect(() => {
    if (last.current === stage) return;
    last.current = stage;
    if (body.current && body.current.getBoundingClientRect().top < 0) body.current.scrollIntoView();
  }, [stage]);

  const go = (stage: StageId) => {
    setChosen(stage);
    body.current?.scrollIntoView();
    // The button is gone with its step, so the keyboard goes along.
    body.current?.focus({ preventScroll: true });
  };
  const champion = matches.final!.winner;
  const ties = tiesOf(stage);
  const open = ties.map(({ id }) => matches[id]!).find(({ teams, winner }) => winner === null && !teams.includes(null));
  const pick = (tie: string, team: number) => {
    // After the last match of a round, the next round follows by itself.
    const isLast = ties.every(({ id }) => id === tie || matches[id]!.winner !== null);
    setChosen(isLast ? null : stage);
    onPick(tie, team);
  };

  return (
    <div className={styles.steps}>
      <Stages
        stages={STAGES.map(({ id, name }) => ({
          id,
          name,
          isDone:
            id === "groups"
              ? decided(picks) > 0
              : id === "thirds"
                ? decided(picks) > 0 && picks.thirds.length === WORLD_CUP.thirds
                : id !== "pyramid" && tiesOf(id).every((tie) => matches[tie.id]!.winner !== null),
        }))}
        current={stage}
        onStage={(id) => setChosen(id as StageId)}
      />
      <div ref={body} tabIndex={-1} className={styles.stage} data-result>
        {stage !== "pyramid" && <Progress picks={picks} />}
        {stage === "groups" && (
          <>
            <h2 className={styles.question} tabIndex={-1} data-follows>
              Put the groups in order
            </h2>
            <p className={styles.follows}>The first two go through. Eight of the twelve third places do, too.</p>
            <GroupLists picks={picks} reorder={reorder} onChange={bracket.change} />
            <button type="button" className={styles.onward} onClick={() => go("thirds")}>
              On to the third places
            </button>
          </>
        )}
        {stage === "thirds" && (
          <>
            <h2 className={styles.question} tabIndex={-1} data-follows>
              Which eight go through?
            </h2>
            <p className={styles.follows}>{picks.thirds.length} of 8 third places chosen.</p>
            <Thirds picks={picks} onChange={bracket.change} />
            <button type="button" className={styles.onward} onClick={() => go("r32")}>
              On to the last 32
            </button>
          </>
        )}
        {ties.length > 0 && (
          <>
            {open ? (
              <BigMatch match={open} matches={matches} picks={picks} onPick={pick} />
            ) : (
              <>
                <h2 className={styles.question} tabIndex={-1} data-follows>
                  {ROUNDS[stage]}
                </h2>
                <p className={styles.follows}>
                  {ties.every(({ id }) => matches[id]!.winner !== null)
                    ? "Every match is decided. Tap the other team to change your mind."
                    : "Decide the round before this one first, or let eight third places through."}
                </p>
              </>
            )}
            <RoundList ties={ties} matches={matches} current={open?.id} onPick={pick} />
          </>
        )}
        {stage === "pyramid" && (
          <>
            <div className={styles.winner}>
              <Trophy size={40} />
              {champion !== null && <Flag team={champion} />}
            </div>
            <h2 className={styles.question} tabIndex={-1} data-follows>
              {areChampions(matches)}
            </h2>
            <Progress picks={picks} />
            <TakeAway bracket={bracket} onPicture={onPicture} />
            <Pyramid matches={matches} />
          </>
        )}
      </div>
    </div>
  );
}
