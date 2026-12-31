import { describe, expect, it } from "vitest";
import {
  contenders,
  decided,
  fill,
  lost,
  move,
  nextOpen,
  pathOf,
  pick,
  play,
  read,
  roundsOf,
  start,
  toggleThird,
  write,
  type Picks,
  type Tournament,
} from "@/engines/bracket/bracket.ts";
import { begin, change, redo, undo } from "@/engines/bracket/history.ts";
import { COUNTRIES, UCL } from "@/engines/bracket/ucl.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";

/** The same numbers every time, spread like random ones. */
function numbers(seed: number): () => number {
  let last = seed;
  return () => (last = (last * 48271) % 2147483647) / 2147483647;
}

const both = [
  ["the Champions League", UCL],
  ["the World Cup", WORLD_CUP],
] as const;

const namesIn = (tournament: Tournament, picks: Picks, tie: string) =>
  play(tournament, picks)[tie]!.teams.map((team) => (team === null ? null : tournament.teams[team]!.name));

describe.each(both)("%s", (_, tournament) => {
  const complete = fill(tournament, start(tournament), numbers(3));

  it("has every team once, each with a name, letters and a country of its own", () => {
    for (const key of ["name", "code"] as const) {
      expect(new Set(tournament.teams.map((team) => team[key])).size).toBe(tournament.teams.length);
    }
    for (const { code, country } of tournament.teams) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      expect(country).toMatch(/^[a-z]{2}(-[a-z]{3})?$/);
    }
  });

  it("decides every tie when it fills the rest, and leaves the picks that were made", () => {
    expect(decided(complete)).toBe(tournament.ties.length);
    const [first] = tournament.ties;
    const second = play(tournament, start(tournament))[first!.id]!.teams[1]!;
    for (let seed = 1; seed < 20; seed += 1) {
      const picked = pick(tournament, start(tournament), first!.id, second);
      const filled = fill(tournament, picked, numbers(seed));
      expect(filled.winners[first!.id]).toBe(second);
      expect(filled.order).toEqual(picked.order);
      expect(decided(filled)).toBe(tournament.ties.length);
    }
  });

  it("fills the rest differently each time", () => {
    const codes = Array.from({ length: 12 }, () => write(tournament, fill(tournament, start(tournament))));
    expect(new Set(codes).size).toBeGreaterThan(6);
  });

  it("changes nothing where every tie is decided", () => {
    expect(fill(tournament, complete)).toEqual(complete);
  });

  it("clears a pick, and every later one that hung on it", () => {
    const champion = complete.winners.final!;
    const [first] = pathOf(tournament, play(tournament, complete), champion);
    const changed = pick(tournament, complete, first!.tie.id, first!.opponent!);
    expect(Object.values(changed.winners)).not.toContain(champion);
    expect(changed.winners.final).toBeUndefined();
    expect(lost(complete, changed)).toBeGreaterThan(1);
    for (const { teams, winner } of Object.values(play(tournament, changed))) {
      if (winner !== null) expect(teams).toContain(winner);
    }
  });

  it("follows the champion from its first tie to the final", () => {
    const path = pathOf(tournament, play(tournament, complete), complete.winners.final!);
    expect(path.at(-1)!.tie.id).toBe("final");
    expect(path.every(({ opponent }) => opponent !== null)).toBe(true);
    expect(new Set(path.map(({ tie }) => tie.round)).size).toBe(path.length);
  });

  it("knows who can still reach a place: fewer with every pick, and one once it is decided", () => {
    const [semi] = tournament.ties.find(({ id }) => id === "final")!.from;
    const at = (picks: Picks) => contenders(tournament, play(tournament, picks), semi);
    let picks = start(tournament);
    let before = at(picks);
    expect(new Set(before).size).toBe(before.length);
    expect(before.length).toBeGreaterThanOrEqual(12);
    for (let tie = nextOpen(tournament, play(tournament, picks)); tie; ) {
      picks = pick(tournament, picks, tie.id, tie.teams[0]!);
      const now = at(picks);
      expect(before).toEqual(expect.arrayContaining(now));
      before = now;
      tie = nextOpen(tournament, play(tournament, picks));
    }
    expect(before).toEqual([play(tournament, picks).final!.teams[0]]);
  });

  it("goes from one open tie to the next, and to none at the end", () => {
    let picks = start(tournament);
    const seen: string[] = [];
    for (let match = nextOpen(tournament, play(tournament, picks)); match; ) {
      seen.push(match.id);
      picks = pick(tournament, picks, match.id, match.teams[0]!);
      match = nextOpen(tournament, play(tournament, picks));
    }
    expect(seen).toEqual(tournament.ties.map(({ id }) => id));
  });

  it("moves nothing out of its group, off the end, or onto itself", () => {
    const picks = start(tournament);
    const last = tournament.teams.length - 1;
    for (const [from, to] of [[0, -1], [last, last + 1], [2, 2], ...(tournament.groupSize < last ? [[3, 4]] : [])] as [
      number,
      number,
    ][]) {
      expect(move(tournament, picks, from, to)).toBe(picks);
    }
  });

  it("refuses a text that is not a bracket", () => {
    const [order, middle, rest] = write(tournament, complete).split("-") as [string, string, string];
    const twice = order[0] + order.slice(1).replace(order[1]!, order[0]!);
    for (const text of [
      "",
      "garbage",
      order,
      [order, middle].join("-"),
      [order, middle, rest, "0"].join("-"),
      [order.slice(1), middle, rest].join("-"),
      [order, `${middle}0`, rest].join("-"),
      [order, middle, rest.slice(1)].join("-"),
      ["!" + order.slice(1), middle, rest].join("-"),
      [twice, middle, rest].join("-"),
    ]) {
      expect(read(tournament, text), text).toBeNull();
    }
  });

  it("skips a pick that its text cannot have meant", () => {
    const text = write(tournament, start(tournament));
    const onlyFinal = tournament.thirds ? text.replace(/x$/, "1").replace(/xx$/, "x1") : text.replace(/x$/, "1");
    expect(read(tournament, onlyFinal)!.winners).toEqual({});
    const [order, ...picks] = text.split("-");
    expect(read(tournament, [order, ...picks.map((part) => part.replaceAll("x", "?"))].join("-"))!.winners).toEqual({});
  });
});

describe("the Champions League's rules", () => {
  it("knows each club's country", () => {
    for (const { country } of UCL.teams) expect(COUNTRIES[country]).toBeTruthy();
  });

  it("sends the top eight past the play-offs, and the last twelve out", () => {
    const picks = start(UCL);
    const matches = play(UCL, picks);
    const inPlayOffs = Object.values(matches).flatMap(({ round, teams }) => (round === "po" ? teams : []));
    expect([...inPlayOffs].sort((a, b) => a! - b!)).toEqual(Array.from({ length: 16 }, (_, i) => i + 8));
    expect(namesIn(UCL, picks, "po-1")).toEqual(["Atlético de Madrid", "Villarreal"]);
    expect(namesIn(UCL, picks, "po-8")).toEqual(["Club Brugge", "Real Betis"]);
    const seeds = Object.values(matches).flatMap(({ round, teams }) => (round === "r16" ? [teams[0]] : []));
    expect(seeds).toEqual([0, 7, 2, 4, 1, 6, 3, 5]);
    expect(roundsOf(UCL)).toEqual(["po", "r16", "qf", "sf", "final"]);
  });

  it("keeps the picks of two clubs that change places inside one band", () => {
    const picks = pick(UCL, start(UCL), "po-1", 8);
    expect(move(UCL, picks, 30, 35).winners).toEqual({ "po-1": 8 });
    expect(move(UCL, picks, 9, 8).winners).toEqual({});
  });

  it("favours the higher club when it fills the rest, by no more than 85 in 100", () => {
    const wins = (order: number[]) => {
      const random = numbers(11);
      let first = 0;
      for (let i = 0; i < 2000; i += 1) {
        const filled = fill(UCL, { ...start(UCL), order }, random);
        if (filled.winners["po-1"] === order[8]) first += 1;
      }
      return first / 2000;
    };
    // 9th against 24th: 0.5 + 15 places at 0.015.
    expect(wins([...start(UCL).order])).toBeCloseTo(0.725, 1);
    const highest = Array.from({ length: 400 }, (_, i) => fill(UCL, start(UCL), numbers(i + 1)).winners["r16-1"]);
    expect(highest.filter((team) => team === 0).length).toBeLessThan(400 * 0.85);
  });
});

describe("the World Cup's rules", () => {
  it("lets eight third places through, and no ninth", () => {
    const picks = start(WORLD_CUP);
    expect(picks.thirds).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(toggleThird(WORLD_CUP, picks, 11)).toBeNull();
    const seven = toggleThird(WORLD_CUP, picks, 0)!;
    expect(namesIn(WORLD_CUP, seven, "r32-2")).toEqual(["Germany", "Qatar"]);
    expect(namesIn(WORLD_CUP, seven, "r32-15")).toEqual(["Portugal", null]);
    expect(toggleThird(WORLD_CUP, seven, 11)!.thirds).toEqual([1, 2, 3, 4, 5, 6, 7, 11]);
  });

  it("takes the third places in the order of their groups, however they were chosen", () => {
    for (let seed = 1; seed < 30; seed += 1) {
      const { thirds } = fill(WORLD_CUP, start(WORLD_CUP), numbers(seed));
      expect(thirds).toHaveLength(8);
      expect([...thirds].sort((a, b) => a - b)).toEqual(thirds);
    }
  });

  it("draws only the groups nobody has touched, and none once a tie is picked", () => {
    const moved = move(WORLD_CUP, start(WORLD_CUP), 0, 3);
    for (let seed = 1; seed < 20; seed += 1) {
      const filled = fill(WORLD_CUP, moved, numbers(seed));
      expect(filled.order.slice(0, 4)).toEqual([1, 2, 3, 0]);
      expect(filled.order.slice(4)).not.toEqual(moved.order.slice(4));
    }
    const kept = toggleThird(WORLD_CUP, toggleThird(WORLD_CUP, start(WORLD_CUP), 0)!, 11)!;
    expect(fill(WORLD_CUP, kept, numbers(5)).thirds).toEqual(kept.thirds);
  });

  it("plays the third place off between the losers of the semi-finals", () => {
    const picks = fill(WORLD_CUP, start(WORLD_CUP), numbers(9));
    const matches = play(WORLD_CUP, picks);
    const losers = ["sf-1", "sf-2"].map((id) => matches[id]!.teams.find((team) => team !== matches[id]!.winner));
    expect(matches["third-place"]!.teams).toEqual(losers);
  });

  it("sends a team through a tie whose other place is empty", () => {
    const seven = toggleThird(WORLD_CUP, start(WORLD_CUP), 0)!;
    expect(decided(fill(WORLD_CUP, seven, numbers(2)))).toBe(32);
  });

  it("refuses a text with a ninth third place", () => {
    const text = write(WORLD_CUP, start(WORLD_CUP));
    expect(read(WORLD_CUP, text.replace("-111111110000-", "-111111111000-"))).toBeNull();
    expect(read(WORLD_CUP, text.replace("-111111110000-", "-111111100000-"))!.thirds).toHaveLength(7);
  });
});

describe("undo and redo", () => {
  it("goes back and forth, and forgets what was undone after a new change", () => {
    let history = [1, 2, 3].reduce(change<number>, begin(0));
    history = undo(undo(history));
    expect(history.now).toBe(1);
    expect(redo(history).now).toBe(2);
    history = change(history, 9);
    expect(redo(history)).toBe(history);
    expect(undo(history).now).toBe(1);
  });

  it("stays put at either end, and when nothing changed", () => {
    const history = begin("a");
    expect(undo(history)).toBe(history);
    expect(redo(history)).toBe(history);
    expect(change(history, "a")).toBe(history);
  });

  it("holds the last hundred steps", () => {
    const history = Array.from({ length: 150 }, (_, i) => i + 1).reduce(change<number>, begin(0));
    expect(history.past).toHaveLength(100);
    expect(history.past[0]).toBe(50);
  });
});
