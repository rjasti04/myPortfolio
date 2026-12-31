import { savePicture, themeColours } from "@/bracket/picture.ts";
import type { Matches } from "@/engines/bracket/bracket.ts";
import { circle, MIDDLE, RADII, type Look } from "@/engines/bracket/circle.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { DISCS, middleFont, namePlace } from "./Circle.tsx";
import { headline, shortOf } from "./words.ts";

const WIDTH = 1200;
const HEIGHT = 1240;
/** The circle and the names beside it are 980 across. */
const SCALE = 1.17;

/** The circle as it is on the page, in the page's colours, with who wins above it. */
export function savePictureOf(matches: Matches): Promise<void> {
  const colour = themeColours();
  const lines: Record<Look, readonly [colour: string, width: number]> = {
    empty: [colour("line-open"), 3],
    open: [colour("line-open"), 3],
    out: [colour("line-open"), 3],
    through: [colour("line-won"), 4],
    champion: [colour("accent"), 8],
  };
  const discs: Record<Look, readonly [fill: string, line: string, ink: string]> = {
    empty: [colour("ring-1"), colour("disc-line"), colour("disc-ink")],
    open: [colour("disc"), colour("disc-open"), colour("ink")],
    out: [colour("disc"), colour("disc-line"), colour("disc-ink")],
    through: [colour("disc-won"), colour("bg"), colour("disc-won-ink")],
    champion: [colour("accent"), colour("bg"), colour("on-accent")],
  };

  return savePicture("champions-league-bracket.png", WIDTH, HEIGHT, (context) => {
    const family = window.getComputedStyle(document.body).fontFamily;
    const text = (says: string, x: number, y: number, size: number, weight: number, ink: string, widest?: number) => {
      context.font = `${weight} ${size}px ${family}`;
      context.fillStyle = ink;
      context.fillText(says, x, y, widest);
    };
    const disc = (x: number, y: number, radius: number, [fill, line]: readonly string[]) => {
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fillStyle = fill!;
      context.fill();
      context.lineWidth = 3;
      context.strokeStyle = line!;
      context.stroke();
    };

    context.fillStyle = colour("bg");
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.textAlign = "center";
    text(headline(matches), WIDTH / 2, 92, 58, 800, colour("ink"), WIDTH - 80);
    text("My 2026/27 Champions League bracket", WIDTH / 2, 136, 26, 500, colour("muted"));
    text("rjasti.com/ucl", WIDTH / 2, HEIGHT - 32, 26, 700, colour("muted"));

    context.translate(WIDTH / 2, 670);
    context.scale(SCALE, SCALE);
    RADII.forEach((radius, ring) => {
      const fill = colour(`ring-${ring + 1}`);
      disc(0, 0, radius, [fill, fill]);
    });
    const { discs: all, lines: ways } = circle(matches);
    for (const { path, look } of ways) {
      [context.strokeStyle, context.lineWidth] = lines[look];
      context.stroke(new Path2D(path));
    }
    all.forEach(({ ring, team, look, x, y }, index) => {
      const { radius, font } = DISCS[ring]!;
      disc(x, y, radius, discs[look]);
      context.textAlign = "center";
      text(team === null ? "?" : UCL.teams[team]!.code, x, y + font * 0.36, font, 700, discs[look][2]);
      if (ring > 0) return;
      const place = namePlace(index);
      context.textAlign = place.anchor === "middle" ? "center" : place.anchor;
      const isThrough = look === "through" || look === "champion";
      const name = team === null ? "Play-off winner" : shortOf(team);
      text(name, place.x, place.y, 17, isThrough ? 700 : 400, colour(team === null ? "muted" : "ink"));
    });

    const champion = matches.final!.winner;
    const name = champion === null ? "Madrid" : shortOf(champion);
    const [fill, line, ink] = discs[champion === null ? "open" : "champion"];
    disc(0, 0, MIDDLE, [fill, line]);
    context.textAlign = "center";
    text(name, 0, -6, middleFont(name), 800, ink);
    text(champion === null ? "5 June 2027" : "win the final", 0, 22, 17, 600, ink);
  });
}
