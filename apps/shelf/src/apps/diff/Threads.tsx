import { useLayoutEffect, useRef, useState, type UIEvent } from "react";
import { extentsOf, ribbonOf, type Extent, type Section } from "@/engines/diff/view.ts";
import { SideBand, type Drawing, type Side } from "./Lines.tsx";
import styles from "./threads.module.css";

/** As high as a line in threads.module.css, for the first paint. Then they are measured. */
const LINE = 26;
const WIDTH = 100;

interface SectionProps {
  section: Section;
  current: number | null;
  drawing: Drawing;
}

/** Two sides, and between them the threads that join the lines the engine paired. */
export function ThreadsSection({ section, current, drawing }: SectionProps) {
  const { bands } = section;
  const grid = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Extent[]>([]);

  // A wrapped line is higher than the others, so where each run lies is asked of the page.
  useLayoutEffect(() => {
    const sides = [...(grid.current?.querySelectorAll<HTMLElement>("[data-side]") ?? [])];
    const measure = () => {
      const [left, right] = sides.map((side) =>
        [...side.querySelectorAll<HTMLElement>("[data-kind]")].map(
          (run) => [run.offsetTop, run.offsetTop + run.offsetHeight] as const,
        ),
      );
      setMeasured(bands.map((_, index) => ({ left: left![index]!, right: right![index]! })));
    };
    measure();
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(measure);
    for (const side of sides) observer.observe(side);
    return () => observer.disconnect();
  }, [bands]);

  const isMeasured = measured.length === bands.length && measured.some(({ left, right }) => left[1] + right[1] > 0);
  const extents = isMeasured ? measured : extentsOf(bands, LINE);
  const height = extents.reduce((height, { left, right }) => Math.max(height, left[1], right[1]), 1);

  const side = (name: Side) => (
    <div
      className={styles.side}
      data-side={name}
      role="group"
      aria-label={name === "left" ? "Original" : "Changed"}
      // Long lines that are not wrapped are reached by scrolling, also from the keyboard.
      tabIndex={drawing.wraps ? undefined : 0}
    >
      <div className={styles.sheet}>
        {bands.map((band, index) => (
          <SideBand
            key={index}
            band={band}
            side={name}
            isCurrent={band.change !== null && band.change === current}
            drawing={drawing}
          />
        ))}
      </div>
    </div>
  );
  return (
    <div ref={grid} className={styles.sides}>
      {side("left")}
      <svg className={styles.ribbons} viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {bands.map((band, index) => (
          <path key={index} d={ribbonOf(extents[index]!, WIDTH)} data-kind={band.kind} />
        ))}
      </svg>
      {side("right")}
    </div>
  );
}

/** Lines that are not wrapped are moved sideways on both sides, and in every part, together. */
export function scrollTogether(event: UIEvent<HTMLElement>): void {
  const moved = event.target;
  if (!(moved instanceof HTMLElement) || !moved.dataset.side) return;
  for (const side of event.currentTarget.querySelectorAll<HTMLElement>("[data-side]")) {
    if (side !== moved && side.scrollLeft !== moved.scrollLeft) side.scrollLeft = moved.scrollLeft;
  }
}
