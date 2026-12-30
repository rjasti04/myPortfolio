import { angleOf, circle, MIDDLE, NAMES, pointAt, RADII, type Disc } from "@/engines/bracket/circle.ts";
import type { Matches } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { useLit } from "@/bracket/Lit.tsx";
import styles from "./circle.module.css";
import { nameOf, shortOf } from "./words.ts";

/** The size of a disc and of its letters, from the outer ring in. */
export const DISCS = [
  { radius: 26, font: 15 },
  { radius: 30, font: 17 },
  { radius: 34, font: 19 },
] as const;

/** The champion's name has to fit the middle. */
export const middleFont = (name: string): number => Math.min(26, 250 / name.length);

interface CircleProps {
  matches: Matches;
  onPick: (tie: string, team: number) => void;
}

/** Where a name stands beside its disc: outside the ring, and above or under it near the top and the foot. */
export function namePlace(index: number): { x: number; y: number; anchor: "start" | "middle" | "end" } {
  const { x, y } = pointAt(NAMES, angleOf(index, 16));
  const isSide = Math.abs(x) >= 90;
  return { x, y: y + (isSide ? 6 : y < 0 ? -6 : 18), anchor: isSide ? (x > 0 ? "start" : "end") : "middle" };
}

const places = Array.from({ length: 16 }, (_, index) => namePlace(index));

/** A picture of the bracket that can be clicked. Every tie in it is also in the list under it. */
export function Circle({ matches, onPick }: CircleProps) {
  const lit = useLit();
  const { discs, lines } = circle(matches);
  const champion = matches.final!.winner;
  const pick = ({ tie, team }: Disc) => team !== null && onPick(tie, team);
  const says =
    champion === null
      ? "No club has won the final yet."
      : `${nameOf(champion)} win the final, and their way there is marked.`;

  return (
    <svg
      viewBox="-490 -412 980 824"
      role="img"
      className={styles.circle}
      aria-label={`The bracket as a circle: the last 16 on the outer ring, winners moving in. ${says} Every tie is in the list below.`}
    >
      {RADII.map((radius) => (
        <circle key={radius} r={radius} className={styles.ring} />
      ))}
      {lines.map(({ tie, side, team, look, path }) => (
        <path
          key={`${tie}:${side}`}
          d={path}
          className={styles.line}
          data-look={look}
          data-lit={(team !== null && team === lit && (look === "through" || look === "champion")) || undefined}
        />
      ))}
      {discs.map((disc) => {
        const { tie, side, ring, team, look, x, y } = disc;
        const { radius, font } = DISCS[ring]!;
        return (
          <g
            key={`${tie}:${side}`}
            transform={`translate(${x} ${y})`}
            className={styles.disc}
            data-ring={ring}
            data-look={look}
            data-team={team ?? undefined}
            data-lit={(team !== null && team === lit) || undefined}
            onClick={() => pick(disc)}
          >
            <g className={styles.size}>
              <circle r={radius} />
              <text y={font * 0.36} fontSize={font}>
                {team === null ? "?" : UCL.teams[team]!.code}
              </text>
            </g>
            {team !== null && <title>{nameOf(team)}</title>}
          </g>
        );
      })}
      {discs
        .filter(({ ring }) => ring === 0)
        .map((disc, index) => {
          const { x, y, anchor } = places[index]!;
          const { team, look, tie, side } = disc;
          return (
            <text
              key={`${tie}:${side}`}
              x={x}
              y={y}
              textAnchor={anchor}
              className={styles.name}
              data-look={look}
              data-team={team ?? undefined}
              onClick={() => pick(disc)}
            >
              {team === null ? "Play-off winner" : shortOf(team)}
            </text>
          );
        })}
      <g className={styles.middle} data-look={champion === null ? "open" : "champion"}>
        <circle r={MIDDLE} />
        <text y={-6} fontSize={middleFont(champion === null ? "Madrid" : shortOf(champion))} className={styles.winner}>
          {champion === null ? "Madrid" : shortOf(champion)}
        </text>
        <text y={22} fontSize={17}>
          {champion === null ? "5 June 2027" : "win the final"}
        </text>
      </g>
    </svg>
  );
}
