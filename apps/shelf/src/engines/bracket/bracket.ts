/**
 * A tournament and one person's picks for it: who finishes where, which ties that makes,
 * and who wins each. The Champions League and the World Cup differ only in their data.
 */

export interface Team {
  name: string;
  /** Three letters, for where a name has no room. */
  code: string;
  /** The country's code, which is also the name of its flag's file. */
  country: string;
  /** What to call it where the whole name has no room. */
  short?: string;
}

/** Where one side of a tie comes from. */
export type Source =
  /** A place in the starting order: 0 is first in the first group, or top of the table. */
  | { place: number }
  /** The n-th of the third-placed teams that go through, in the order of their groups. */
  | { third: number }
  | { winner: string }
  | { loser: string };

export interface Tie {
  id: string;
  round: string;
  from: readonly [Source, Source];
}

export interface Tournament {
  /** In their starting order, group after group. */
  teams: readonly Team[];
  /** How many teams stand in one group. The Champions League has one group of 36. */
  groupSize: number;
  /** How many third-placed teams go through, if any do. */
  thirds: number;
  /** In the order they are played, so that a tie comes after the two that feed it. */
  ties: readonly Tie[];
  /** How much likelier a team is to win a filled-in tie for each place it stands above the other. */
  edge: number;
}

/** Teams are named by their number in the tournament's list. */
export interface Picks {
  order: readonly number[];
  /** The groups whose third-placed team goes through, in order. */
  thirds: readonly number[];
  /** The winner of each decided tie. */
  winners: Readonly<Record<string, number>>;
}

export interface Match {
  id: string;
  round: string;
  teams: readonly [number | null, number | null];
  winner: number | null;
}

export type Matches = Readonly<Record<string, Match>>;

export const groupCount = ({ teams, groupSize }: Tournament): number => teams.length / groupSize;

export const start = (tournament: Tournament): Picks => ({
  order: tournament.teams.map((_, index) => index),
  thirds: Array.from({ length: tournament.thirds }, (_, group) => group),
  winners: {},
});

/** Who meets whom. A pick counts only while its team still stands in that tie. */
export function play({ ties, groupSize }: Tournament, { order, thirds, winners }: Picks): Matches {
  const matches: Record<string, Match> = {};
  const teamFrom = (source: Source): number | null => {
    if ("place" in source) return order[source.place] ?? null;
    if ("third" in source) {
      const group = thirds[source.third];
      return group === undefined ? null : (order[group * groupSize + 2] ?? null);
    }
    if ("winner" in source) return matches[source.winner]?.winner ?? null;
    const { teams, winner } = matches[source.loser]!;
    return winner === null ? null : teams[winner === teams[0] ? 1 : 0];
  };
  for (const { id, round, from } of ties) {
    const teams = [teamFrom(from[0]), teamFrom(from[1])] as const;
    const picked = winners[id];
    matches[id] = { id, round, teams, winner: picked !== undefined && teams.includes(picked) ? picked : null };
  }
  return matches;
}

/** The same picks without the ones that no longer hold. */
function settle(tournament: Tournament, picks: Picks): Picks {
  const winners: Record<string, number> = {};
  for (const { id, winner } of Object.values(play(tournament, picks))) if (winner !== null) winners[id] = winner;
  return { ...picks, winners };
}

/** Moves the team at one place to another in the same group. */
export function move(tournament: Tournament, picks: Picks, from: number, to: number): Picks {
  const { groupSize } = tournament;
  const isInGroup = to >= 0 && to < picks.order.length && Math.floor(from / groupSize) === Math.floor(to / groupSize);
  if (from === to || !isInGroup) return picks;
  const order = [...picks.order];
  order.splice(to, 0, ...order.splice(from, 1));
  return settle(tournament, { ...picks, order });
}

/** Sends a group's third-placed team through, or takes it out. Null when there is no room for another. */
export function toggleThird(tournament: Tournament, picks: Picks, group: number): Picks | null {
  const isThrough = picks.thirds.includes(group);
  if (!isThrough && picks.thirds.length >= tournament.thirds) return null;
  const thirds = isThrough
    ? picks.thirds.filter((other) => other !== group)
    : [...picks.thirds, group].sort((a, b) => a - b);
  return settle(tournament, { ...picks, thirds });
}

export function pick(tournament: Tournament, picks: Picks, tie: string, team: number): Picks {
  if (picks.winners[tie] === team) return picks;
  return settle(tournament, { ...picks, winners: { ...picks.winners, [tie]: team } });
}

export const decided = (picks: Picks): number => Object.keys(picks.winners).length;

const isStartOrder = (order: readonly number[], from: number, size: number) =>
  order.slice(from, from + size).every((team, index) => team === from + index);

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const result = [...list];
  for (let last = result.length - 1; last > 0; last -= 1) {
    const other = Math.floor(random() * (last + 1));
    [result[last], result[other]] = [result[other]!, result[last]!];
  }
  return result;
}

/**
 * Decides at random whatever is still open, and changes nothing that was picked. Where
 * groups are played, the ones still in their starting order are drawn as well, but only
 * before the first tie is picked: after it, they would take the pick's teams away.
 */
export function fill(tournament: Tournament, picks: Picks, random: () => number = Math.random): Picks {
  const { groupSize, thirds, ties, edge } = tournament;
  let { order, thirds: through } = picks;
  if (thirds && !decided(picks)) {
    order = Array.from({ length: groupCount(tournament) }, (_, group) => group * groupSize).flatMap((from) => {
      const group = order.slice(from, from + groupSize);
      return isStartOrder(order, from, groupSize) ? shuffled(group, random) : group;
    });
    if (through.join() === start(tournament).thirds.join()) {
      through = shuffled([...Array(groupCount(tournament)).keys()], random)
        .slice(0, thirds)
        .sort((a, b) => a - b);
    }
  }
  const winners = { ...picks.winners };
  for (const { id } of ties) {
    if (winners[id] !== undefined) continue;
    const [first, second] = play(tournament, { order, thirds: through, winners })[id]!.teams;
    const only = first === null || second === null ? (first ?? second) : null;
    if (only !== null) winners[id] = only;
    if (first === null || second === null) continue;
    const lead = (order.indexOf(second) - order.indexOf(first)) * edge;
    winners[id] = random() < 0.5 + Math.max(-0.35, Math.min(0.35, lead)) ? first : second;
  }
  return { order, thirds: through, winners };
}

/** How many of the picks in `before` are gone from `after`. */
export const lost = (before: Picks, after: Picks): number =>
  Object.keys(before.winners).filter((id) => after.winners[id] === undefined).length;

export interface Step {
  tie: Tie;
  opponent: number | null;
}

/** The ties a team wins, in order, with whom it beats in each. */
export const pathOf = ({ ties }: Tournament, matches: Matches, team: number): Step[] =>
  ties
    .filter(({ id }) => matches[id]!.winner === team)
    .map((tie) => ({ tie, opponent: matches[tie.id]!.teams.find((other) => other !== team) ?? null }));

/** Every team that can still come from a source: the one that does, or all who may yet win their way there. */
export function contenders(tournament: Tournament, matches: Matches, source: Source): number[] {
  if ("place" in source || "third" in source) return [];
  const isWinner = "winner" in source;
  const id = isWinner ? source.winner : source.loser;
  const { teams, winner } = matches[id]!;
  if (winner !== null) return teams.filter((team) => team !== null && (team === winner) === isWinner) as number[];
  const { from } = tournament.ties.find((tie) => tie.id === id)!;
  return from.flatMap((before, side) => teams[side] ?? contenders(tournament, matches, before));
}

export const roundsOf = ({ ties }: Tournament): string[] => [...new Set(ties.map(({ round }) => round))];

/** The first tie that both teams are known for and nobody has won. */
export const nextOpen = ({ ties }: Tournament, matches: Matches): Match | null =>
  ties.map(({ id }) => matches[id]!).find(({ teams, winner }) => winner === null && !teams.includes(null)) ?? null;

/* The text a bracket is saved and shared as. Links and saved brackets from years back hold
 * it, so its shape never changes: the order, one figure for each team within its group; the
 * thirds, or the first round where there are none; then a figure for each tie that is left:
 * 0 for the first team, 1 for the second, x while it is open. */

const sides = (matches: Matches, ties: readonly Tie[]) =>
  ties
    .map(({ id }) => {
      const { teams, winner } = matches[id]!;
      return winner === null ? "x" : teams.indexOf(winner);
    })
    .join("");

/** Where the third part of the code begins, among the ties. */
const splitOf = ({ thirds, ties }: Tournament) =>
  thirds ? 0 : ties.filter(({ round }) => round === ties[0]!.round).length;

export function write(tournament: Tournament, picks: Picks): string {
  const { groupSize, ties, thirds } = tournament;
  const matches = play(tournament, picks);
  const split = splitOf(tournament);
  const order = picks.order.map((team) => (team % groupSize).toString(36)).join("");
  const middle = thirds
    ? Array.from({ length: groupCount(tournament) }, (_, group) => (picks.thirds.includes(group) ? 1 : 0)).join("")
    : sides(matches, ties.slice(0, split));
  return [order, middle, sides(matches, ties.slice(split))].join("-");
}

/** Null when the text is not a bracket of this tournament. */
export function read(tournament: Tournament, text: string): Picks | null {
  const { teams, groupSize, thirds, ties } = tournament;
  const split = splitOf(tournament);
  const parts = text.split("-");
  const lengths = [teams.length, thirds ? groupCount(tournament) : split, ties.length - split];
  if (parts.length !== 3 || parts.some((part, index) => part.length !== lengths[index])) return null;

  const [orderPart, middle, rest] = parts as [string, string, string];
  const order = [...orderPart].map(
    (figure, place) => Math.floor(place / groupSize) * groupSize + Number.parseInt(figure, 36),
  );
  const isWhole = order.every(
    (team, place) => Math.floor(team / groupSize) === Math.floor(place / groupSize) && order.indexOf(team) === place,
  );
  const through = thirds ? [...middle].flatMap((figure, group) => (figure === "1" ? [group] : [])) : [];
  if (!isWhole || through.length > thirds) return null;

  const picks: Picks = { order, thirds: through, winners: {} };
  const winners: Record<string, number> = {};
  const figures = thirds ? rest : middle + rest;
  ties.forEach(({ id }, index) => {
    const figure = figures[index];
    if (figure !== "0" && figure !== "1") return;
    const team = play(tournament, { ...picks, winners })[id]!.teams[Number(figure)];
    if (team !== null && team !== undefined) winners[id] = team;
  });
  return { ...picks, winners };
}
