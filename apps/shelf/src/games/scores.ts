/**
 * Best scores and the sound setting, in this browser, under the keys the old
 * page used: `rj-arcade:best:<game>` holds a whole number as text, and
 * `rj-arcade:muted` holds "1" or "0". Storage can be blocked, and then there
 * is simply no saved score.
 */

const PREFIX = "rj-arcade:";
const BEST = `${PREFIX}best:`;

const parse = (text: string | null) => {
  const value = Number.parseInt(text ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

/** The highest score kept for a game, or 0. */
export function readBest(game: string): number {
  try {
    return parse(window.localStorage.getItem(`${BEST}${game}`));
  } catch {
    return 0;
  }
}

/** Keeps a score that beats the one kept. */
export function writeBest(game: string, score: number): void {
  if (!Number.isFinite(score) || score <= readBest(game)) return;
  try {
    window.localStorage.setItem(`${BEST}${game}`, String(Math.floor(score)));
  } catch {
    // Full or blocked, so it is not kept.
  }
}

/** Sound is on unless it was turned off. */
export function readMuted(): boolean {
  try {
    return window.localStorage.getItem(`${PREFIX}muted`) === "1";
  } catch {
    return false;
  }
}

export function writeMuted(isMuted: boolean): void {
  try {
    window.localStorage.setItem(`${PREFIX}muted`, isMuted ? "1" : "0");
  } catch {
    // The setting lasts as long as the page.
  }
}

function bestKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key?.startsWith(BEST)) keys.push(key);
  }
  return keys;
}

/**
 * Every kept best, by game. It reads the keys rather than a list of games, so
 * that the score of a game that is gone is found, and can be cleared.
 */
export function readAllBests(): Record<string, number> {
  const bests: Record<string, number> = {};
  try {
    for (const key of bestKeys()) {
      const value = parse(window.localStorage.getItem(key));
      if (value) bests[key.slice(BEST.length)] = value;
    }
  } catch {
    // Blocked: no saved scores.
  }
  return bests;
}

/** Forgets every best, and leaves the sound setting be. Returns what was there, for Undo. */
export function clearAllBests(): Record<string, number> {
  const cleared: Record<string, number> = {};
  try {
    for (const key of bestKeys()) {
      const value = parse(window.localStorage.getItem(key));
      window.localStorage.removeItem(key);
      if (value) cleared[key.slice(BEST.length)] = value;
    }
  } catch {
    // Nothing was readable, so nothing was stored.
  }
  return cleared;
}

/** Puts cleared scores back, keeping any better one set since. */
export function restoreBests(bests: Record<string, number>): void {
  for (const [game, score] of Object.entries(bests)) writeBest(game, score);
}
