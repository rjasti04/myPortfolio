/**
 * The 2026/27 Champions League from the league table on. The 36 clubs drawn in Monaco on
 * 27 August 2026 stand in the order of their seeding pots, which is also the table a new
 * bracket starts from.
 */

import type { Source, Team, Tie, Tournament } from "./bracket.ts";

const CLUBS: readonly (readonly [name: string, code: string, country: string, short?: string])[] = [
  ["Paris Saint-Germain", "PSG", "fr", "Paris SG"],
  ["Bayern München", "BAY", "de", "Bayern"],
  ["Real Madrid", "RMA", "es"],
  ["Liverpool", "LIV", "gb-eng"],
  ["Inter", "INT", "it"],
  ["Manchester City", "MCI", "gb-eng", "Man City"],
  ["Arsenal", "ARS", "gb-eng"],
  ["Barcelona", "BAR", "es"],
  ["Atlético de Madrid", "ATM", "es", "Atlético"],

  ["Borussia Dortmund", "BVB", "de", "Dortmund"],
  ["Roma", "ROM", "it"],
  ["Sporting CP", "SCP", "pt"],
  ["Aston Villa", "AVL", "gb-eng"],
  ["Porto", "POR", "pt"],
  ["Manchester United", "MUN", "gb-eng", "Man United"],
  ["Club Brugge", "BRU", "be"],
  ["Real Betis", "BET", "es"],
  ["PSV Eindhoven", "PSV", "nl", "PSV"],

  ["Feyenoord", "FEY", "nl"],
  ["Lille", "LIL", "fr"],
  ["Bodø/Glimt", "BOD", "no"],
  ["Napoli", "NAP", "it"],
  ["RB Leipzig", "RBL", "de", "Leipzig"],
  ["Villarreal", "VIL", "es"],
  ["Fenerbahçe", "FEN", "tr"],
  ["Shakhtar Donetsk", "SHK", "ua", "Shakhtar"],
  ["Galatasaray", "GAL", "tr"],

  ["Slavia Praha", "SLP", "cz"],
  ["Slovan Bratislava", "SLO", "sk", "Slovan"],
  ["VfB Stuttgart", "STU", "de", "Stuttgart"],
  ["AEK Athens", "AEK", "gr"],
  ["LASK", "LAS", "at"],
  ["Como", "COM", "it"],
  ["Lens", "LEN", "fr"],
  ["Viking", "VIK", "no"],
  ["Sabah", "SAB", "az"],
];

const TEAMS: readonly Team[] = CLUBS.map(([name, code, country, short]) =>
  short ? { name, code, country, short } : { name, code, country },
);

export const COUNTRIES: Readonly<Record<string, string>> = {
  at: "Austria",
  az: "Azerbaijan",
  be: "Belgium",
  cz: "Czechia",
  de: "Germany",
  es: "Spain",
  fr: "France",
  "gb-eng": "England",
  gr: "Greece",
  it: "Italy",
  nl: "Netherlands",
  no: "Norway",
  pt: "Portugal",
  sk: "Slovakia",
  tr: "Türkiye",
  ua: "Ukraine",
};

/** The top eight meet the play-off winners: each seed, with the play-off its opponent comes from. */
const LAST_16: readonly (readonly [seed: number, playOff: number])[] = [
  [1, 8],
  [8, 1],
  [3, 6],
  [5, 4],
  [2, 7],
  [7, 2],
  [4, 5],
  [6, 3],
];

const winnersOf = (round: string, tie: number): [Source, Source] => [
  { winner: `${round}-${tie * 2 + 1}` },
  { winner: `${round}-${tie * 2 + 2}` },
];

const ties: readonly Tie[] = [
  // 9th meets 24th, 10th meets 23rd, and so on. The real draw decides within each band.
  ...Array.from(
    { length: 8 },
    (_, i): Tie => ({
      id: `po-${i + 1}`,
      round: "po",
      from: [{ place: 8 + i }, { place: 23 - i }],
    }),
  ),
  ...LAST_16.map(
    ([seed, playOff], i): Tie => ({
      id: `r16-${i + 1}`,
      round: "r16",
      from: [{ place: seed - 1 }, { winner: `po-${playOff}` }],
    }),
  ),
  ...Array.from({ length: 4 }, (_, i): Tie => ({ id: `qf-${i + 1}`, round: "qf", from: winnersOf("r16", i) })),
  ...Array.from({ length: 2 }, (_, i): Tie => ({ id: `sf-${i + 1}`, round: "sf", from: winnersOf("qf", i) })),
  { id: "final", round: "final", from: winnersOf("sf", 0) },
];

export const UCL: Tournament = { teams: TEAMS, groupSize: 36, thirds: 0, ties, edge: 0.015 };
