import { useCallback, useMemo, useRef } from "react";
import { move, nextOpen, play } from "@/engines/bracket/bracket.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { confetti } from "@/bracket/confetti.ts";
import { BracketTools, SharedNotice } from "@/bracket/Controls.tsx";
import { LitArea } from "@/bracket/Lit.tsx";
import { undoKeys, useBracket } from "@/bracket/useBracket.ts";
import { useReorder } from "@/bracket/useReorder.ts";
import { ordinal } from "@/bracket/words.ts";
import { announce } from "@/shell/notes.tsx";
import { Shell, type Shortcut } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import { GroupCards } from "./Groups.tsx";
import { Hero } from "./Hero.tsx";
import { savePictureOf } from "./picture.ts";
import { Pyramid } from "./Pyramid.tsx";
import { Steps } from "./Steps.tsx";
import { useIsPhone } from "./useIsPhone.ts";
import { nameOf } from "./words.ts";
import styles from "./worldcup.module.css";

const COLOURS = ["#eb234b", "#0077ff", "#ffffff", "#f5b83d", "#10b981"];

export function WorldCupPage() {
  const onChampion = useCallback(() => confetti(COLOURS), []);
  const bracket = useBracket({
    tournament: WORLD_CUP,
    storedAs: "predictor-state",
    noun: ["match", "matches"],
    onChampion,
  });
  const { picks, change, choose, step } = bracket;
  const isPhone = useIsPhone();
  const groups = useRef<HTMLElement>(null);

  const reorder = useReorder(({ from, to }) => {
    change(move(WORLD_CUP, picks, from, to));
    announce(`${nameOf(picks.order[from]!)}, now ${ordinal((to % 4) + 1)}`);
  });
  // While a team is dragged, the pyramid already shows what letting it go would do.
  const { drag } = reorder;
  const shown = useMemo(() => (drag ? move(WORLD_CUP, picks, drag.from, drag.to) : picks), [picks, drag]);
  const matches = useMemo(() => play(WORLD_CUP, shown), [shown]);
  const next = nextOpen(WORLD_CUP, matches);
  const onPicture = () => void savePictureOf(matches);

  const shortcuts = useMemo<Shortcut[]>(() => undoKeys(step), [step]);
  const goToGroups = () => {
    groups.current?.scrollIntoView();
    groups.current?.focus({ preventScroll: true });
  };

  return (
    <Shell
      app="worldcup"
      title="World Cup Predictor"
      tools={<BracketTools bracket={bracket} />}
      shortcuts={shortcuts}
      isAboutOpen={bracket.isAboutOpen}
      onAbout={bracket.setAbout}
      about={<About />}
      footerNote="Picks are saved in this browser. No account. Not affiliated with FIFA."
    >
      <LitArea className={styles.page}>
        <SharedNotice bracket={bracket} />
        {isPhone !== false && (
          <Steps
            bracket={bracket}
            picks={shown}
            matches={matches}
            next={next}
            reorder={reorder}
            onPick={choose}
            onPicture={onPicture}
          />
        )}
        {isPhone !== true && (
          <div className={styles.wide}>
            <Hero
              bracket={bracket}
              picks={shown}
              matches={matches}
              next={next}
              onPick={choose}
              onPicture={onPicture}
              onGroups={goToGroups}
            />
            <Pyramid matches={matches} onPick={choose} />
            <section ref={groups} tabIndex={-1} className={styles.groupsPart} aria-labelledby="the-groups">
              <h2 id="the-groups">The groups</h2>
              <p className={styles.hint}>
                Drag a flag along its group, or press it to move it up. {shown.thirds.length} of 8 third places go
                through.
              </p>
              <GroupCards picks={shown} reorder={reorder} onChange={change} />
            </section>
          </div>
        )}
      </LitArea>
    </Shell>
  );
}
