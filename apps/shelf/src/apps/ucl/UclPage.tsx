import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { move, nextOpen, play, roundsOf } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { confetti } from "@/bracket/confetti.ts";
import { BracketTools, SharedNotice, Stages, TakeAway } from "@/bracket/Controls.tsx";
import { LitArea } from "@/bracket/Lit.tsx";
import { undoKeys, useBracket } from "@/bracket/useBracket.ts";
import { useReorder } from "@/bracket/useReorder.ts";
import { ordinal } from "@/bracket/words.ts";
import { Icon } from "@/shell/Icon.tsx";
import { announce } from "@/shell/notes.tsx";
import { Shell, type Shortcut } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import { Circle } from "./Circle.tsx";
import circleStyles from "./circle.module.css";
import { savePictureOf } from "./picture.ts";
import { StartCard, Story, UclTie } from "./Side.tsx";
import { Table, type ZoneId } from "./Table.tsx";
import styles from "./ucl.module.css";
import { nameOf, ROUNDS } from "./words.ts";

const COLOURS = ["#ff7a2f", "#8fc7ff", "#ffffff", "#1d3cad", "#ffd0b0"];
const ALL_ROUNDS = roundsOf(UCL);

export function UclPage() {
  const onChampion = useCallback(() => confetti(COLOURS), []);
  const bracket = useBracket({
    tournament: UCL,
    storedAs: "ucl-predictor-state",
    noun: ["tie", "ties"],
    onChampion,
  });
  const { picks, change, choose, step } = bracket;
  const [isTableOpen, setIsTableOpen] = useState(false);
  const [round, setRound] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const panel = useRef<HTMLElement>(null);

  const reorder = useReorder(({ from, to }) => {
    change(move(UCL, picks, from, to));
    announce(`${nameOf(picks.order[from]!)}, now ${ordinal(to + 1)}`);
  });
  // While a club is dragged, the circle already shows what letting it go would do.
  const { drag } = reorder;
  const shown = useMemo(() => (drag ? move(UCL, picks, drag.from, drag.to) : picks), [picks, drag]);
  const matches = useMemo(() => play(UCL, shown), [shown]);
  const next = nextOpen(UCL, matches);
  const current = round ?? next?.round ?? "final";
  const onPick = useCallback(
    (tie: string, team: number) => {
      // The list goes along to the round of the next open tie.
      setRound(null);
      choose(tie, team);
    },
    [choose],
  );

  const zone = useRef<ZoneId | undefined>(undefined);
  const openTable = useCallback((at?: ZoneId) => {
    zone.current = at;
    setIsTableOpen(true);
  }, []);
  const closeTable = useCallback(() => setIsTableOpen(false), []);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current === isTableOpen) return;
    wasOpen.current = isTableOpen;
    panel.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    const table = list.current;
    if (!table) return;
    const row = zone.current && table.querySelector<HTMLElement>(`[data-zone="${zone.current}"]`);
    // Beside the circle the table scrolls by itself, and the page must stay where it is.
    if (table.scrollHeight > table.clientHeight + 1) table.scrollTop = row ? row.offsetTop - table.offsetTop : 0;
    else if (row && zone.current !== "through") row.scrollIntoView({ block: "start" });
    else panel.current?.scrollIntoView({ block: "start" });
  }, [isTableOpen]);

  const shortcuts = useMemo<Shortcut[]>(
    () => [
      ...undoKeys(step),
      { keys: ["l"], label: "Open or close the league table", run: () => setIsTableOpen((isOpen) => !isOpen) },
    ],
    [step],
  );

  return (
    <Shell
      app="ucl"
      title="Champions League Predictor"
      tools={<BracketTools bracket={bracket} />}
      shortcuts={shortcuts}
      isAboutOpen={bracket.isAboutOpen}
      onAbout={bracket.setAbout}
      about={<About />}
      footerNote="Picks are saved in this browser. No account. Not affiliated with UEFA."
    >
      <LitArea className={styles.page}>
        <SharedNotice bracket={bracket} />
        <div className={styles.top}>
          <div className={`${styles.frame} ${circleStyles.frame}`}>
            <Circle matches={matches} onPick={onPick} />
          </div>
          <section ref={panel} className={styles.side} aria-label={isTableOpen ? "League table" : "Your bracket"}>
            {isTableOpen ? (
              <div className={`${styles.card} ${styles.tableCard}`} data-paper>
                <div className={styles.tableHead}>
                  <h2 tabIndex={-1}>League table</h2>
                  <button type="button" className={styles.close} onClick={closeTable}>
                    <Icon name="check" />
                    Done
                  </button>
                  <p>Drag a club, use its arrows, or press its place to type another.</p>
                </div>
                <Table picks={shown} list={list} reorder={reorder} onChange={change} />
              </div>
            ) : (
              <>
                <Story picks={shown} matches={matches} onPick={onPick} />
                <TakeAway bracket={bracket} onPicture={() => void savePictureOf(matches)} />
                <StartCard onOpen={openTable} />
              </>
            )}
          </section>
        </div>

        <section className={styles.all} aria-labelledby="every-tie">
          <h2 id="every-tie">Every tie</h2>
          <div className={styles.rounds}>
            <Stages
              stages={ALL_ROUNDS.map((id) => ({
                id,
                name: ROUNDS[id]!,
                isDone: Object.values(matches).every((match) => match.round !== id || match.winner !== null),
              }))}
              current={current}
              onStage={setRound}
            />
          </div>
          <div className={styles.columns}>
            {ALL_ROUNDS.map((id) => (
              <section key={id} data-current={id === current || undefined} aria-label={ROUNDS[id]}>
                <h3>{ROUNDS[id]}</h3>
                {UCL.ties
                  .filter((tie) => tie.round === id)
                  .map((tie) => (
                    <UclTie
                      key={tie.id}
                      id={tie.id}
                      matches={matches}
                      onPick={(tie, team) => {
                        setRound(id);
                        choose(tie, team);
                      }}
                      isNext={tie.id === next?.id}
                    />
                  ))}
              </section>
            ))}
          </div>
        </section>
      </LitArea>
    </Shell>
  );
}
