import { memo } from "react";
import { CodeLine } from "@/code/CodeLine.tsx";
import type { Band, Kind } from "@/engines/diff/view.ts";
import styles from "./threads.module.css";
import { KIND_NAMES } from "./words.ts";

export type Side = "left" | "right";

/** What every line of a comparison is drawn with. */
export interface Drawing {
  /** For each line of a side, whether a block comment that began above it is still open. */
  comments: Record<Side, readonly boolean[]>;
  isProse: boolean;
  wraps: boolean;
}

/** Beside the colour, for whoever does not see it. */
const SIGNS: Record<Kind, Record<Side, string>> = {
  same: { left: "", right: "" },
  reworked: { left: "~", right: "~" },
  new: { left: "", right: "+" },
  gone: { left: "−", right: "" },
};

interface LineProps {
  text: string;
  /** One number, or in the list the ones of both sides. */
  numbers: readonly (number | null)[];
  sign: string;
  isInComment?: boolean;
  isProse: boolean;
  marks?: NonNullable<Band["marks"][number]>["left"];
}

const Line = memo(function Line({ text, numbers, sign, isInComment, isProse, marks }: LineProps) {
  return (
    <div className={styles.line}>
      {numbers.map((number, index) => (
        <span key={index} className={styles.number}>
          {number}
        </span>
      ))}
      <span className={styles.sign}>{sign}</span>
      <code>
        <CodeLine text={text} isInComment={isInComment} isPlain={isProse} marks={marks} />
      </code>
    </div>
  );
});

/** Says what a run of changed lines is, to whoever has it read out. */
const nameOf = (band: Band, side?: Side) => {
  const isBefore = side === "left" && band.kind === "reworked";
  return band.kind === "same" ? undefined : isBefore ? "Reworked, before" : KIND_NAMES[band.kind];
};

interface BandProps {
  band: Band;
  isCurrent: boolean;
  drawing: Drawing;
}

/** A run of lines on one side. Where this side has none, a mark shows the place. */
export const SideBand = memo(function SideBand({ band, side, isCurrent, drawing }: BandProps & { side: Side }) {
  const [start, lines] = side === "left" ? [band.leftStart, band.leftLines] : [band.rightStart, band.rightLines];
  const shared = {
    "data-kind": band.kind,
    "data-change": band.change ?? undefined,
    "data-current": isCurrent || undefined,
  };
  if (lines.length === 0) return <div className={styles.seam} {...shared} />;
  const name = nameOf(band, side);
  return (
    <div className={styles.band} role={name && "group"} aria-label={name} {...shared}>
      {lines.map((text, index) => (
        <Line
          key={index}
          text={text}
          numbers={[start + index + 1]}
          sign={SIGNS[band.kind][side]}
          isInComment={drawing.comments[side][start + index]}
          isProse={drawing.isProse}
          marks={band.marks[index]?.[side]}
        />
      ))}
    </div>
  );
});

/** A run of lines in the list: what was there, and under it what is there now. */
export const ListBand = memo(function ListBand({ band, isCurrent, drawing }: BandProps) {
  const { kind, leftStart, leftLines, rightStart, rightLines, marks } = band;
  const isEven = leftLines.length === rightLines.length;
  const name = nameOf(band);
  const line = (side: Side, text: string, index: number) => {
    const start = side === "left" ? leftStart : rightStart;
    const number = start + index + 1;
    const both = kind === "same" ? [isEven ? leftStart + index + 1 : null, number] : [];
    return (
      <Line
        key={`${side}${index}`}
        text={text}
        numbers={both.length ? both : side === "left" ? [number, null] : [null, number]}
        sign={kind === "same" ? "" : side === "left" ? "−" : "+"}
        isInComment={drawing.comments[side][start + index]}
        isProse={drawing.isProse}
        marks={marks[index]?.[side]}
      />
    );
  };
  return (
    <div
      className={styles.band}
      role={name && "group"}
      aria-label={name}
      data-kind={kind}
      data-change={band.change ?? undefined}
      data-current={isCurrent || undefined}
    >
      {kind !== "same" && leftLines.length > 0 && (
        <div className={styles.was}>{leftLines.map((text, index) => line("left", text, index))}</div>
      )}
      {rightLines.map((text, index) => line("right", text, index))}
    </div>
  );
});
