/** The 2026 World Cup: twelve groups of four, the best eight third places, and 32 ties. */

import type { Source, Team, Tie, Tournament } from "./bracket.ts";

const COUNTRIES: readonly (readonly [name: string, code: string, country: string, short?: string])[] = [
  ["Mexico", "MEX", "mx"],
  ["South Africa", "RSA", "za"],
  ["South Korea", "KOR", "kr"],
  ["Czechia", "CZE", "cz"],

  ["Canada", "CAN", "ca"],
  ["Switzerland", "SUI", "ch"],
  ["Qatar", "QAT", "qa"],
  ["Bosnia & Herzegovina", "BIH", "ba", "Bosnia & Herz."],

  ["Brazil", "BRA", "br"],
  ["Morocco", "MAR", "ma"],
  ["Haiti", "HAI", "ht"],
  ["Scotland", "SCO", "gb-sct"],

  ["United States", "USA", "us"],
  ["Paraguay", "PAR", "py"],
  ["Australia", "AUS", "au"],
  ["Türkiye", "TUR", "tr"],

  ["Germany", "GER", "de"],
  ["Curaçao", "CUW", "cw"],
  ["Côte d'Ivoire", "CIV", "ci"],
  ["Ecuador", "ECU", "ec"],

  ["Netherlands", "NED", "nl"],
  ["Japan", "JPN", "jp"],
  ["Tunisia", "TUN", "tn"],
  ["Sweden", "SWE", "se"],

  ["Belgium", "BEL", "be"],
  ["Egypt", "EGY", "eg"],
  ["Iran", "IRN", "ir"],
  ["New Zealand", "NZL", "nz"],

  ["Spain", "ESP", "es"],
  ["Cabo Verde", "CPV", "cv"],
  ["Saudi Arabia", "KSA", "sa"],
  ["Uruguay", "URU", "uy"],

  ["France", "FRA", "fr"],
  ["Senegal", "SEN", "sn"],
  ["Norway", "NOR", "no"],
  ["Iraq", "IRQ", "iq"],

  ["Argentina", "ARG", "ar"],
  ["Algeria", "ALG", "dz"],
  ["Austria", "AUT", "at"],
  ["Jordan", "JOR", "jo"],

  ["Portugal", "POR", "pt"],
  ["Uzbekistan", "UZB", "uz"],
  ["Colombia", "COL", "co"],
  ["DR Congo", "COD", "cd"],

  ["England", "ENG", "gb-eng"],
  ["Croatia", "CRO", "hr"],
  ["Ghana", "GHA", "gh"],
  ["Panama", "PAN", "pa"],
];

const TEAMS: readonly Team[] = COUNTRIES.map(([name, code, country, short]) =>
  short ? { name, code, country, short } : { name, code, country },
);

export const LETTERS = "ABCDEFGHIJKL";

/** The last 32, as the tournament's plan writes it: 2A is second in group A, T3 the third third place. */
const LAST_32 = "2A-2B 1E-T1 1F-2C 1C-2F 1I-T2 2E-2I 1A-T3 1L-T4 1D-T5 1G-T6 2K-2L 1H-2J 1B-T7 1J-2H 1K-T8 2D-2G".split(
  " ",
);

function place(text: string): Source {
  if (text.startsWith("T")) return { third: Number(text[1]) - 1 };
  return { place: LETTERS.indexOf(text[1]!) * 4 + Number(text[0]) - 1 };
}

const winnersOf = (round: string, tie: number): [Source, Source] => [
  { winner: `${round}-${tie * 2 + 1}` },
  { winner: `${round}-${tie * 2 + 2}` },
];

const round = (name: string, length: number, before: string): Tie[] =>
  Array.from({ length }, (_, i) => ({ id: `${name}-${i + 1}`, round: name, from: winnersOf(before, i) }));

const ties: readonly Tie[] = [
  ...LAST_32.map((pair, i): Tie => {
    const [first, second] = pair.split("-") as [string, string];
    return { id: `r32-${i + 1}`, round: "r32", from: [place(first), place(second)] };
  }),
  ...round("r16", 8, "r32"),
  ...round("qf", 4, "r16"),
  ...round("sf", 2, "qf"),
  { id: "final", round: "final", from: winnersOf("sf", 0) },
  { id: "third-place", round: "third-place", from: [{ loser: "sf-1" }, { loser: "sf-2" }] },
];

export const WORLD_CUP: Tournament = { teams: TEAMS, groupSize: 4, thirds: 8, ties, edge: 0 };
