import type { Matches, Source, Tie } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { numberOf, ordinal } from "@/bracket/words.ts";

export const ROUNDS: Readonly<Record<string, string>> = {
  po: "Play-offs",
  r16: "Last 16",
  qf: "Quarter-finals",
  sf: "Semi-finals",
  final: "Final",
};

const ONE: Readonly<Record<string, string>> = { po: "Play-off", r16: "Last 16", qf: "Quarter-final", sf: "Semi-final" };

/** What one round is called on the champion's way. */
export const roundName = (round: string): string => (round === "final" ? "Final, 5 June 2027" : ONE[round]!);

export function tieTitle(id: string): string {
  const round = id.split("-")[0]!;
  if (round === "final") return "Final";
  return round === "r16" ? `Last 16, tie ${numberOf(id)}` : `${ONE[round]} ${numberOf(id)}`;
}

/** Where a side comes from: the place in the table, or the tie that decides it. */
export function sourceName(source: Source): string {
  if ("place" in source) return ordinal(source.place + 1);
  const id = "winner" in source ? source.winner : "";
  const title = tieTitle(id);
  return `Winner of ${title.startsWith("Last") ? title.replace("Last", "last") : title.toLowerCase()}`;
}

/** `9th v 24th`, or for a later round the day it is played. */
export function tieNote({ round, from }: Tie): string {
  const DAYS: Record<string, string> = { qf: "6–14 April", sf: "27 April–5 May", final: "5 June, Madrid" };
  if (DAYS[round]) return DAYS[round];
  const [first, second] = from;
  if ("winner" in second) return `${sourceName(first)} v play-off ${numberOf(second.winner)}`;
  return `${sourceName(first)} v ${sourceName(second)}`;
}

export const nameOf = (team: number): string => UCL.teams[team]!.name;
export const shortOf = (team: number): string => UCL.teams[team]!.short ?? nameOf(team);

export function headline(matches: Matches): string {
  const { teams, winner } = matches.final!;
  if (winner === null) return "Who wins in Madrid?";
  const other = teams.find((team) => team !== winner);
  return `${shortOf(winner)} beat ${shortOf(other!)} in Madrid`;
}
