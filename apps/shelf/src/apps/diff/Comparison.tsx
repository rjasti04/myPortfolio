import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { commentsOver } from "@/code/CodeLine.tsx";
import type { DiffResult } from "@/engines/diff/lines.ts";
import {
  cardsOf,
  firstRows,
  sectionsOf,
  sectionsOfPatch,
  type Fold,
  type Kind,
  type Section,
} from "@/engines/diff/view.ts";
import { Icon } from "@/shell/Icon.tsx";
import { announce } from "@/shell/notes.tsx";
import { ListBand, type Drawing } from "./Lines.tsx";
import { scrollTogether, ThreadsSection } from "./Threads.tsx";
import styles from "./threads.module.css";
import { useIsWide } from "./useIsWide.ts";
import { KIND_NAMES } from "./words.ts";

/** Drawn at first, and with each click on “more”. Two long texts with nothing in common are all changes. */
const FIRST_ROWS = 2000;
const MORE_ROWS = 5000;
const FIRST_CARDS = 200;
/** Drawn of a change that is gone to, however long it is. */
const ROWS_AT_A_CHANGE = 300;

export interface ComparisonHandle {
  /** Goes to the next change, or with -1 to the one before. False when there is none. */
  step: (by: 1 | -1) => boolean;
}

interface ComparisonProps {
  ref?: Ref<ComparisonHandle>;
  /** Of two texts, or of one file in a patch. */
  result: DiffResult;
  names: { left: string; right: string };
  isProse?: boolean;
  wraps: boolean;
  isList: boolean;
}

interface Looking {
  result: DiffResult;
  opened: ReadonlySet<number>;
  rows: number;
  current: number | null;
}

const startOn = (result: DiffResult): Looking => ({ result, opened: new Set(), rows: FIRST_ROWS, current: null });
const KINDS: readonly Kind[] = ["reworked", "new", "gone", "same"];

/** A comparison drawn: two sides joined by threads, or one list, with a card for each change. */
export function Comparison({ ref, result, names, isProse = false, wraps, isList }: ComparisonProps) {
  const [looking, setLooking] = useState(() => startOn(result));
  if (looking.result !== result) setLooking(startOn(result));
  const { opened, rows, current } = looking;

  const isPatch = result.algorithm === "patch";
  const sections = useMemo(
    () => (isPatch ? sectionsOfPatch(result.hunks) : sectionsOf(result.changes, opened)),
    [isPatch, result, opened],
  );
  const cards = useMemo(() => cardsOf(sections), [sections]);
  const shown = useMemo(() => firstRows(sections, rows), [sections, rows]);
  const drawing = useMemo<Drawing>(() => {
    const isCode = !isProse;
    const comments = {
      left: isCode ? commentsOver(result.left.lines) : [],
      right: isCode ? commentsOver(result.right.lines) : [],
    };
    return { comments, isProse, wraps };
  }, [result, isProse, wraps]);

  // A change is gone to once it is drawn, which it may not have been until now.
  const root = useRef<HTMLDivElement>(null);
  const [visits, setVisits] = useState(0);
  const goTo = (index: number) => {
    const { id, rowsAbove } = cards[index]!;
    setLooking((looking) => ({ ...looking, current: id, rows: Math.max(looking.rows, rowsAbove + ROWS_AT_A_CHANGE) }));
    setVisits(visits + 1);
  };
  useEffect(() => {
    if (visits > 0) showCurrent(root.current);
  }, [visits]);

  const at = cards.findIndex(({ id }) => id === current);
  const step = (by: 1 | -1) => {
    if (!cards.length) return false;
    const next = at < 0 ? (by > 0 ? 0 : cards.length - 1) : (at + by + cards.length) % cards.length;
    goTo(next);
    announce(`${cards[next]!.title}: ${cards[next]!.says}`);
    return true;
  };
  useImperativeHandle(ref, () => ({ step }));

  const toggleFold = ({ id }: Fold) => {
    const next = new Set(opened);
    if (!next.delete(id)) next.add(id);
    setLooking({ ...looking, opened: next });
  };

  const isWide = useIsWide();
  const kinds = new Set(sections.flatMap(({ bands }) => bands).map(({ kind }) => kind));
  const legend = (
    <ul className={styles.legend} aria-label="Colours">
      {KINDS.filter((kind) => kinds.has(kind)).map((kind) => (
        <li key={kind}>
          <span className={styles.swatch} data-kind={kind} />
          {KIND_NAMES[kind]}
        </li>
      ))}
    </ul>
  );
  const parts = (draw: (section: Section) => React.ReactNode) =>
    shown.sections.map((section) => (
      <div key={section.id} className={styles.part}>
        {section.place && <h3 className={styles.place}>{section.place}</h3>}
        {section.fold && (
          <button
            type="button"
            className={styles.fold}
            aria-expanded={section.fold.isOpen}
            onClick={() => toggleFold(section.fold!)}
          >
            <Icon name={section.fold.isOpen ? "minus" : "plus"} size={16} />
            {`${section.fold.isOpen ? "Hide" : "Show"} ${section.fold.lines.toLocaleString("en")} lines that are the same`}
          </button>
        )}
        {section.bands.length > 0 && draw(section)}
      </div>
    ));
  return (
    <div
      ref={root}
      className={styles.comparison}
      data-wraps={wraps}
      data-digits={String(Math.max(result.left.lines.length, result.right.lines.length, 999)).length}
      data-result
    >
      {!isList && isWide !== false && (
        <div className={styles.threads} onScrollCapture={scrollTogether}>
          <div className={styles.heads}>
            <div className={styles.head}>
              <h3>Original{names.left && <span className={styles.name}>{names.left}</span>}</h3>
            </div>
            <div className={styles.head}>
              <h3>Changed{names.right && <span className={styles.name}>{names.right}</span>}</h3>
              {legend}
            </div>
          </div>
          {parts((section) => (
            <ThreadsSection section={section} current={current} drawing={drawing} />
          ))}
        </div>
      )}
      {(isList || !isWide) && (
        <div
          className={styles.list}
          data-always={isList || undefined}
          role="group"
          aria-label="Both texts in one list"
          tabIndex={wraps ? undefined : 0}
        >
          {parts(({ bands }) => (
            <div className={styles.sheet}>
              {bands.map((band, index) => (
                <ListBand
                  key={index}
                  band={band}
                  isCurrent={band.change !== null && band.change === current}
                  drawing={drawing}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      {shown.rest > 0 && (
        <button
          type="button"
          className={styles.more}
          onClick={() => setLooking({ ...looking, rows: rows + MORE_ROWS })}
        >
          {`Show ${Math.min(shown.rest, MORE_ROWS).toLocaleString("en")} more of ${shown.rest.toLocaleString("en")} lines`}
        </button>
      )}
      {cards.length > 0 && (
        <div className={styles.cards} role="group" aria-label="Changes">
          <div className={styles.steps}>
            <button type="button" aria-label="Previous change" title="Previous change (k)" onClick={() => step(-1)}>
              <Icon name="up" />
            </button>
            <button type="button" aria-label="Next change" title="Next change (j)" onClick={() => step(1)}>
              <Icon name="down" />
            </button>
          </div>
          <ol>
            {cards.slice(0, Math.max(FIRST_CARDS, at + 20)).map((card, index) => (
              <li key={card.id}>
                <button type="button" aria-current={index === at || undefined} onClick={() => goTo(index)}>
                  <span className={styles.cardTitle}>
                    {card.kinds.map((kind) => (
                      <span key={kind} className={styles.swatch} data-kind={kind} />
                    ))}
                    {card.title}
                  </span>
                  <span className={styles.cardSays}>{card.says}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/** Brings the current change into the middle of the window, and its card into its row. */
function showCurrent(root: HTMLElement | null): void {
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  const runs = [...(root?.querySelectorAll<HTMLElement>("[data-current][data-change]") ?? [])];
  const highest = runs.sort((a, b) => b.offsetHeight - a.offsetHeight)[0];
  const isHigh = (highest?.offsetHeight ?? 0) > window.innerHeight / 2;
  highest?.scrollIntoView({ block: isHigh ? "start" : "center", behavior });
  const card = root?.querySelector<HTMLElement>("button[aria-current]");
  const row = card?.closest("ol");
  if (card && row) row.scrollLeft = card.offsetLeft - (row.clientWidth - card.offsetWidth) / 2;
}
