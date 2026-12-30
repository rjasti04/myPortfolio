import type { Matches, Picks, Source, Tie } from "@/engines/bracket/bracket.ts";
import { LETTERS, WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { numberOf, ordinal } from "@/bracket/words.ts";

export const ROUNDS: Readonly<Record<string, string>> = {
  r32: "Last 32",
  r16: "Last 16",
  qf: "Quarter-finals",
  sf: "Semi-finals",
  final: "Final",
  "third-place": "Third place",
};

const ONE: Readonly<Record<string, string>> = { ...ROUNDS, qf: "Quarter-final", sf: "Semi-final" };

export const roundName = (round: string): string => ONE[round]!;

export function tieTitle({ id, round }: Pick<Tie, "id" | "round">): string {
  if (round === "final" || round === "third-place") return ONE[round]!;
  const isWide = round === "r32" || round === "r16";
  return isWide ? `${ONE[round]}, match ${numberOf(id)}` : `${ONE[round]} ${numberOf(id)}`;
}

const DAYS: Readonly<Record<string, string>> = {
  r32: "28 June–3 July",
  r16: "4–7 July",
  qf: "9–11 July",
  sf: "14–15 July",
  "third-place": "18 July, Miami",
  final: "19 July, New York New Jersey",
};

export const dayOf = (round: string): string => DAYS[round]!;

const inside = (title: string) => title[0]!.toLowerCase() + title.slice(1);

/** Where a side comes from, while nobody knows who it is. */
export function sourceName(source: Source): string {
  if ("place" in source) return `${ordinal((source.place % 4) + 1)} in group ${letterOf(source.place)}`;
  if ("third" in source) return `Third place ${source.third + 1}`;
  const id = "winner" in source ? source.winner : source.loser;
  const title = inside(tieTitle({ id, round: id.split("-")[0]! }));
  return `${"winner" in source ? "Winner" : "Loser"} of ${title}`;
}

export const nameOf = (team: number): string => WORLD_CUP.teams[team]!.name;
export const shortOf = (team: number): string => WORLD_CUP.teams[team]!.short ?? nameOf(team);
export const codeOf = (team: number): string => WORLD_CUP.teams[team]!.code;
/** The group of a place, or of a team, which never leaves its group. */
export const letterOf = (placeOrTeam: number): string => LETTERS[Math.floor(placeOrTeam / 4)]!;

/** “Norway are”, as a football crowd says it. */
export const areChampions = (matches: Matches): string => {
  const { winner } = matches.final!;
  return winner === null ? "Who wins the World Cup?" : `${nameOf(winner)} are world champions`;
};

/** How a team came through its group. */
export function groupRecord(picks: Picks, team: number): string {
  const place = picks.order.indexOf(team) % 4;
  return ["Won it", "Second", "Third, went through"][place] ?? "Fourth";
}

/** What the winner of a tie goes on to. */
export function whatFollows(matches: Matches, tie: Tie): { text: string; opponent: number | null; end: string } {
  if (tie.round === "final") return { text: "The winner takes the cup.", opponent: null, end: "" };
  if (tie.round === "third-place") return { text: "The winner finishes third.", opponent: null, end: "" };
  const parent = WORLD_CUP.ties.find(({ from }) =>
    from.some((source) => "winner" in source && source.winner === tie.id),
  )!;
  const side = parent.from.findIndex((source) => "winner" in source && source.winner === tie.id);
  const opponent = matches[parent.id]!.teams[1 - side] ?? null;
  const next = parent.round === "final" ? "final" : inside(roundName(parent.round));
  if (opponent === null) return { text: `The winner goes on to the ${next}.`, opponent, end: "" };
  return { text: "The winner meets", opponent, end: `in the ${next}.` };
}
