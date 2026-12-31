import { savePicture, themeColours } from "@/bracket/picture.ts";
import type { Matches } from "@/engines/bracket/bracket.ts";
import { flagOf } from "./Flag.tsx";
import { areChampions, codeOf, shortOf } from "./words.ts";

const WIDTH = 1600;
const HEIGHT = 1100;
const EDGE = 40;
const INNER = WIDTH - EDGE * 2;

/** From the top down: where the flags of a row begin, how wide they are and how far apart. */
const ROWS = [
  { round: "final", ties: 1, top: 170, flag: 170, gap: 18, font: 24 },
  { round: "sf", ties: 2, top: 400, flag: 134, gap: 14, font: 22 },
  { round: "qf", ties: 4, top: 600, flag: 112, gap: 12, font: 20 },
  { round: "r16", ties: 8, top: 780, flag: 78, gap: 8, font: 19 },
  { round: "r32", ties: 16, top: 936, flag: 42, gap: 4, font: 15 },
] as const;

/** Every flag of the last 32, which has all there are. */
async function loadFlags(matches: Matches): Promise<Map<number, HTMLImageElement>> {
  const teams = Object.values(matches).flatMap(({ teams }) => teams.filter((team) => team !== null));
  const flags = [...new Set(teams)].map(async (team) => {
    const image = new Image();
    image.src = flagOf(team);
    await image.decode();
    return [team, image] as const;
  });
  return new Map(await Promise.all(flags));
}

/** The pyramid as it is on the page, in the page's colours, with who wins above it. */
export function savePictureOf(matches: Matches): Promise<void> {
  const colour = themeColours();
  const family = window.getComputedStyle(document.body).fontFamily;
  const champion = matches.final!.winner;

  return savePicture("world-cup-bracket.png", WIDTH, HEIGHT, async (context) => {
    const flags = await loadFlags(matches);
    const text = (says: string, x: number, y: number, size: number, weight: number, ink: string, widest?: number) => {
      context.font = `${weight} ${size}px ${family}`;
      context.fillStyle = ink;
      context.fillText(says, x, y, widest);
    };
    const flagAt = (team: number | null, winner: number | null, x: number, y: number, width: number) => {
      const height = width * 0.75;
      const isOut = winner !== null && team !== winner;
      const isChampion = team !== null && team === champion && !isOut;
      const box = new Path2D();
      box.roundRect(x, y, width, height, width / 12);
      if (isChampion) {
        context.lineWidth = 10;
        context.strokeStyle = colour("red");
        context.stroke(box);
      }
      context.save();
      context.clip(box);
      context.fillStyle = colour("soft");
      context.fillRect(x, y, width, height);
      context.globalAlpha = isOut ? 0.4 : 1;
      const image = team === null ? undefined : flags.get(team);
      if (image) context.drawImage(image, x, y, width, height);
      context.restore();
      if (isChampion) return;
      context.lineWidth = 1.5;
      context.strokeStyle = colour("line");
      context.stroke(box);
    };

    context.fillStyle = colour("bg");
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.textAlign = "center";
    text(areChampions(matches).toUpperCase(), WIDTH / 2, 86, 56, 800, colour("ink"), INNER);
    text("My 2026 World Cup bracket", WIDTH / 2, 128, 26, 500, colour("muted"));
    text("rjasti.com/worldcup", WIDTH / 2, HEIGHT - 34, 26, 700, colour("muted"));

    // The lines first, and the champion's way over the others.
    for (const isWay of [false, true]) {
      context.lineWidth = isWay ? 5 : 2.5;
      context.strokeStyle = colour(isWay ? "red" : "way");
      ROWS.forEach(({ round, ties, top }, row) => {
        const above = ROWS[row - 1];
        if (!above) return;
        const start = above.top + above.flag * 0.75 + above.font + 16;
        for (let tie = 0; tie < ties; tie++) {
          const { winner } = matches[`${round}-${tie + 1}`]!;
          if ((winner !== null && winner === champion) !== isWay) continue;
          const from = EDGE + ((tie + 0.5) * INNER) / ties;
          const to = EDGE + ((Math.floor(tie / 2) + 0.5) * INNER * 2) / ties;
          context.beginPath();
          context.moveTo(from, top - 10);
          context.lineTo(from, top - 24);
          context.lineTo(to, top - 24);
          context.lineTo(to, start);
          context.stroke();
        }
      });
    }

    const pair = (id: string, middle: number, top: number, flag: number, gap: number, font: number) => {
      const { teams, winner } = matches[id]!;
      teams.forEach((team, side) => {
        const x = side ? middle + gap / 2 : middle - gap / 2 - flag;
        flagAt(team, winner, x, top, flag);
        const isOut = winner !== null && team !== winner;
        const says = team === null ? "?" : flag > 100 ? shortOf(team) : codeOf(team);
        const ink = colour(isOut || team === null ? "muted" : "ink");
        context.textAlign = "center";
        text(says, x + flag / 2, top + flag * 0.75 + font + 6, font, isOut ? 500 : 700, ink, flag + gap - 4);
      });
    };
    for (const { round, ties, top, flag, gap, font } of ROWS) {
      for (let tie = 0; tie < ties; tie++) {
        const id = round === "final" ? round : `${round}-${tie + 1}`;
        pair(id, EDGE + ((tie + 0.5) * INNER) / ties, top, flag, gap, font);
      }
    }
    context.textAlign = "center";
    text("Third place", WIDTH - EDGE - 120, 196, 22, 700, colour("muted"));
    pair("third-place", WIDTH - EDGE - 120, 212, 104, 12, 19);
  });
}
