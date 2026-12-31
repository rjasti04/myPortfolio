/**
 * Ten walks through each live predictor, recorded from it before it was replaced: after
 * every step, the text it saved and who met whom in each tie (R2, R3, R12).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as bracket from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";

type Op = ["move", number, number, number] | ["third", number] | ["pick", ...[string, 0 | 1][]];

interface Recorded {
  ids: string[];
  teams: string[];
  start: string;
  filled: { code: string; pairs: string }[];
  walks: { op: Op; code: string; pairs: string }[][];
}

const recorded = JSON.parse(readFileSync("tests/carry-over/bracket.json", "utf8")) as Record<
  "ucl" | "worldcup",
  Recorded
>;

describe.each([
  ["ucl", UCL],
  ["worldcup", WORLD_CUP],
] as const)("/%s", (app, tournament) => {
  const { ids, teams, start, filled, walks } = recorded[app];

  const pairs = (picks: bracket.Picks) =>
    Object.values(bracket.play(tournament, picks))
      .map((match) =>
        match.teams.map((team) => (team === null ? "" : teams.indexOf(tournament.teams[team]!.name))).join("-"),
      )
      .join(" ");

  const step = (picks: bracket.Picks, op: Op): bracket.Picks => {
    if (op[0] === "move") {
      const [, group, from, to] = op;
      const first = group * tournament.groupSize;
      return bracket.move(tournament, picks, first + from, first + to);
    }
    if (op[0] === "third") return bracket.toggleThird(tournament, picks, op[1]) ?? picks;
    const [, ...choices] = op;
    return choices.reduce(
      (now, [id, side]) => bracket.pick(tournament, now, id, bracket.play(tournament, now)[id]!.teams[side]!),
      picks,
    );
  };

  it("begins the same way, with the same ties", () => {
    expect(tournament.ties.map(({ id }) => id)).toEqual(ids);
    expect(bracket.write(tournament, bracket.start(tournament))).toBe(start);
  });

  it("records enough to compare: over 200 states, of which some are complete", () => {
    const codes = new Set(walks.flat().map(({ code }) => code));
    expect(codes.size).toBeGreaterThan(200);
    expect([...codes].filter((code) => /-[01]+-[01]+$/.test(code)).length).toBeGreaterThan(10);
  });

  it.each(walks.map((walk, index) => [index + 1, walk] as const))("pairs and keeps the same in walk %i", (_, walk) => {
    let picks = bracket.start(tournament);
    for (const { op, code, pairs: expected } of walk) {
      picks = step(picks, op);
      expect(bracket.write(tournament, picks)).toBe(code);
      expect(pairs(picks)).toBe(expected);
    }
  });

  it("opens every text the page saved or shared, and writes it back unchanged", () => {
    for (const { code, pairs: expected } of [...walks.flat(), ...filled]) {
      const picks = bracket.read(tournament, code);
      expect(picks, code).not.toBeNull();
      expect(bracket.write(tournament, picks!)).toBe(code);
      expect(pairs(picks!)).toBe(expected);
    }
  });
});
