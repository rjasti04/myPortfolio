import { type CSSProperties, Fragment, useLayoutEffect, useRef } from "react";
import { useIsHydrated } from "@/lib/hydrated";
import { matches, useMedia } from "@/lib/media";
import { tiltLetters } from "./tilt-letters";

const NAME = "Rajeev Jasti";
const STAGGER_MS = 42;
const ENTRANCE_MS = 780;
/** The name is invisible until its letters come in, so a slow font does not get to hold it up. */
const FONT_WAIT_MS = 300;
const START_DELAY_MS = 100;

/** Each word with the position of its first letter in the whole name. */
const WORDS = NAME.split(" ").map((word, index, words) => ({
  word,
  start: words.slice(0, index).join("").length,
}));

/**
 * The name, which rolls in letter by letter. The stylesheet keeps the plain
 * heading invisible until `is-split`, so that it is not seen twice, and shows it
 * after 1.5 seconds if this never runs.
 */
export default function HeroName() {
  const heading = useRef<HTMLHeadingElement>(null);
  const wasSeen = useRef(false);
  const isHydrated = useIsHydrated();
  const isStill = useMedia("reducedMotion");
  const isSplit = isHydrated && !isStill;

  useLayoutEffect(() => {
    if (heading.current) wasSeen.current = getComputedStyle(heading.current).opacity !== "0";
  }, []);

  useLayoutEffect(() => {
    const letters = [...(heading.current?.querySelectorAll<HTMLElement>(".hero-char") ?? [])];
    if (!letters.length) return;
    const stopTilting = matches("hover") ? tiltLetters(letters) : undefined;
    const stopEntrance = wasSeen.current ? settle(letters) : enter(letters);
    return () => {
      stopTilting?.();
      stopEntrance();
    };
  }, [isSplit]);

  return (
    <h1
      ref={heading}
      className={isHydrated ? "home-name is-split" : "home-name"}
      aria-label={isHydrated ? NAME : undefined}
    >
      {isSplit ? <Letters /> : NAME}
    </h1>
  );
}

const Letters = () =>
  WORDS.map(({ word, start }) => (
    <Fragment key={start}>
      {start > 0 && (
        <span className="hero-word-space" aria-hidden="true">
          {"\u00A0"}
        </span>
      )}
      <span className="hero-word">
        {[...word].map((letter, index) => (
          <span
            key={index}
            className="hero-char"
            aria-hidden="true"
            style={
              {
                "--stagger-delay": `${(start + index) * STAGGER_MS}ms`,
              } as CSSProperties
            }
          >
            {letter}
          </span>
        ))}
      </span>
    </Fragment>
  ));

function settle(letters: HTMLElement[]): () => void {
  for (const letter of letters) letter.classList.add("kinetic-settled");
  return () => {};
}

/** The classes go on the elements, not through React: they change one letter at a time. */
function enter(letters: HTMLElement[]): () => void {
  const timers: number[] = [];
  const start = () => {
    letters.forEach((letter, index) => {
      letter.classList.add("kinetic-entering");
      const settleOne = () => letter.classList.replace("kinetic-entering", "kinetic-settled");
      timers.push(window.setTimeout(settleOne, index * STAGGER_MS + ENTRANCE_MS));
    });
  };

  let isWaiting = true;
  const startSoon = () => {
    if (!isWaiting) return;
    isWaiting = false;
    timers.push(window.setTimeout(start, START_DELAY_MS));
  };
  void document.fonts.ready.then(startSoon);
  timers.push(window.setTimeout(startSoon, FONT_WAIT_MS));

  return () => {
    isWaiting = false;
    timers.forEach((timer) => window.clearTimeout(timer));
  };
}
