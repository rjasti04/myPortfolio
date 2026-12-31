/**
 * The last 16 as a circle: its teams on the outer ring, the quarter-finals and the
 * semi-finals on rings inside it, and the champion in the middle. Everything is measured
 * from that middle, with y going down.
 */

import type { Matches } from "./bracket.ts";

/** How a team stands in a tie. */
export type Look =
  /** It wins this tie, and in the end the final. */
  | "champion"
  | "through"
  | "out"
  /** Nobody has won the tie yet. */
  | "open"
  /** Nobody knows yet who stands here. */
  | "empty";

export interface Disc {
  tie: string;
  side: 0 | 1;
  ring: number;
  team: number | null;
  look: Look;
  x: number;
  y: number;
}

export interface Line {
  /** From the disc of this tie and side towards the next ring. */
  tie: string;
  side: 0 | 1;
  team: number | null;
  look: Look;
  path: string;
}

/** Which ties stand on each ring, from the outside in. */
const RINGS = ["r16", "qf", "sf"];
export const RADII = [330, 236, 146];
export const MIDDLE = 80;
/** Where the names go, outside the outer ring. */
export const NAMES = 372;

export function pointAt(radius: number, degrees: number): { x: number; y: number } {
  const angle = (degrees * Math.PI) / 180;
  const round = (value: number) => Number(value.toFixed(1));
  return { x: round(radius * Math.sin(angle)), y: round(-radius * Math.cos(angle)) };
}

/** The first tie stands just right of the top, and the others follow clockwise. */
export const angleOf = (index: number, count: number): number => ((index + 0.5) * 360) / count;

export function circle(matches: Matches): { discs: Disc[]; lines: Line[] } {
  const champion = matches.final!.winner;
  const discs: Disc[] = [];
  const lines: Line[] = [];
  RINGS.forEach((round, ring) => {
    const count = 16 / 2 ** ring;
    for (let index = 0; index < count; index += 1) {
      const side = (index % 2) as 0 | 1;
      const tie = `${round}-${(index - side) / 2 + 1}`;
      const { teams, winner } = matches[tie]!;
      const team = teams[side];
      const look: Look =
        team === null
          ? "empty"
          : winner === null
            ? "open"
            : winner !== team
              ? "out"
              : team === champion
                ? "champion"
                : "through";
      const from = angleOf(index, count);
      const to = angleOf((index - side) / 2, count / 2);
      const radius = RADII[ring]!;
      const inner = RADII[ring + 1] ?? MIDDLE - 6;
      const bend = (radius + inner) / 2 + 4;
      const [a, b, c, d] = [pointAt(radius, from), pointAt(bend, from), pointAt(bend, to), pointAt(inner, to)] as const;
      const arc = `A${bend} ${bend} 0 0 ${to > from ? 1 : 0} ${c.x} ${c.y}`;
      discs.push({ tie, side, ring, team, look, ...a });
      lines.push({ tie, side, team, look, path: `M${a.x} ${a.y}L${b.x} ${b.y}${arc}L${d.x} ${d.y}` });
    }
  });
  // The winners' lines lie over the others, and the champion's over all.
  const rank = { empty: 0, open: 0, out: 0, through: 1, champion: 2 };
  return { discs, lines: lines.sort((a, b) => rank[a.look] - rank[b.look]) };
}
