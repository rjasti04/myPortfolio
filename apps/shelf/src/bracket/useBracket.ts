import { useCallback, useEffect, useRef, useState } from "react";
import { fill, lost, pick, read, start, write, type Picks, type Tournament } from "@/engines/bracket/bracket.ts";
import { begin, change as changed, redo, undo, type History } from "@/engines/bracket/history.ts";
import { currentHash, dropSearch, showHash, useAddress } from "@/shell/address.ts";
import { copyText } from "@/shell/clipboard.ts";
import { announce, hush, notify } from "@/shell/notes.tsx";
import type { Shortcut } from "@/shell/Shell.tsx";
import { readText, writeText } from "@/shell/storage.ts";

/** The one view, named in the address as every page of the shelf names its own. */
const VIEW = "bracket";

export const linkTo = (address: string, code: string) => `${address}?s=${code}`;

export interface Opened {
  picks: Picks | null;
  /** The visitor's own bracket was put aside for the one in the link. */
  hasOwn: boolean;
}

/**
 * What the page opens with: the bracket of the link it was opened by, or the one kept here.
 * A link takes the place of the visitor's own, which is put aside first, and once: a second
 * link would otherwise put the first friend's bracket in its place.
 */
export function openBracket(tournament: Tournament, key: string): Opened {
  const own = `${key}:own`;
  const saved = readText(key);
  const search = new URLSearchParams(window.location.search).get("s");
  const linked = search === null ? null : read(tournament, search);
  if (linked) {
    const isOwn =
      saved && saved !== search && read(tournament, saved) && saved !== write(tournament, start(tournament));
    if (isOwn && !readText(own)) writeText(own, saved);
    // Kept, the link has done its job, and would undo every later change on a reload.
    // Where nothing can be kept it is the only copy, and stays.
    if (writeText(key, write(tournament, linked))) dropSearch();
  } else if (search !== null) {
    dropSearch();
    notify("That link does not hold a bracket, so this is your own.");
  }
  return { picks: linked ?? read(tournament, saved), hasOwn: readText(own) !== "" };
}

export interface BracketOptions {
  tournament: Tournament;
  /** What it is kept under in this browser. */
  storedAs: string;
  /** What one decided thing is called, as in “Filled 3 ties”. */
  noun: readonly [one: string, many: string];
  /** A champion was picked. */
  onChampion: (team: number) => void;
}

export function useBracket({ tournament, storedAs, noun, onChampion }: BracketOptions) {
  const [history, setHistory] = useState<History<Picks>>(() => begin(start(tournament)));
  const [hasOwn, setHasOwn] = useState(false);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const own = `${storedAs}:own`;
  const picks = history.now;

  useAddress(
    () => {
      const opened = openBracket(tournament, storedAs);
      if (opened.picks) setHistory(begin(opened.picks));
      setHasOwn(opened.hasOwn);
      if (opened.hasOwn) announce("You’re viewing a shared bracket. Your own is saved.");
      if (currentHash() === "about") setIsAboutOpen(true);
      else showHash(VIEW);
    },
    (hash) => {
      if (hash === "about") setIsAboutOpen(true);
    },
  );

  const keep = useCallback(
    (next: (history: History<Picks>) => History<Picks>) => {
      setHistory((history) => {
        const after = next(history);
        // The link that opened the page no longer says what is on it.
        if (writeText(storedAs, write(tournament, after.now))) dropSearch();
        return after;
      });
    },
    [tournament, storedAs],
  );

  /** Puts other picks in the place of these, and says what that cleared. */
  const change = useCallback(
    (next: Picks, says = "") => {
      if (next === picks) return;
      hush();
      keep((history) => changed(history, next));
      const gone = lost(picks, next);
      const cleared = `That cleared ${gone === 1 ? "a pick that no longer holds" : `${gone} picks that no longer hold`}.`;
      if (says || gone) notify(says || cleared, () => keep((history) => changed(history, picks)));
    },
    [picks, keep],
  );

  // Some picks take their own button away. The keyboard then goes on from what the page says about the bracket.
  const hasPicked = useRef(false);
  useEffect(() => {
    if (!hasPicked.current) return;
    hasPicked.current = false;
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>("[data-follows]")?.focus({ preventScroll: true });
  }, [picks]);

  const choose = useCallback(
    (tie: string, team: number) => {
      hasPicked.current = true;
      change(pick(tournament, picks, tie, team));
      const { name } = tournament.teams[team]!;
      announce(`${name} ${tie === "final" ? "win the final" : "go through"}`);
      if (tie === "final") onChampion(team);
    },
    [tournament, picks, change, onChampion],
  );

  const fillRest = () => {
    const next = fill(tournament, picks);
    const added = Object.keys(next.winners).length - Object.keys(picks.winners).length;
    if (!added) return notify(`Every ${noun[0]} is decided. Start over to draw again.`);
    change(next, `Filled ${added} ${noun[added === 1 ? 0 : 1]} at random.`);
    if (picks.winners.final === undefined && next.winners.final !== undefined) onChampion(next.winners.final);
  };

  const startOver = () => {
    const [before, put] = [picks, readText(own)];
    keep((history) => changed(history, start(tournament)));
    writeText(own, "");
    setHasOwn(false);
    notify("Every pick has been cleared.", () => {
      keep((history) => changed(history, before));
      writeText(own, put);
      setHasOwn(put !== "");
    });
  };

  /** Ends the visit to a shared bracket, with the visitor's own or without it. */
  const endShared = (isRestored: boolean) => {
    const mine = read(tournament, readText(own));
    if (isRestored && mine) {
      keep((history) => changed(history, mine));
      notify("Your saved bracket is back.");
    }
    writeText(own, "");
    setHasOwn(false);
    // The buttons are gone. The one that shares is the nearest place to go on from.
    document.querySelector<HTMLElement>("[data-share]")?.focus({ preventScroll: true });
  };

  const link = () => linkTo(window.location.origin + window.location.pathname, write(tournament, picks));
  const share = async () => {
    if (await copyText(link())) return notify("Link to your bracket copied.");
    window.history.replaceState(null, "", link());
    notify("Couldn’t copy. The link is in the address bar now.");
  };

  const canUndo = history.past.length > 0;
  const canRedo = history.next.length > 0;
  const step = useCallback(
    (isBack: boolean) => {
      if (isBack ? !canUndo : !canRedo) return false;
      hush();
      keep(isBack ? undo : redo);
      announce(isBack ? "Undone" : "Done again");
      return true;
    },
    [canUndo, canRedo, keep],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const isField = event.target instanceof Element && event.target.closest("input, textarea");
      if (!(event.ctrlKey || event.metaKey) || event.altKey || isField) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      if (step(key === "z" && !event.shiftKey)) event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step]);

  const setAbout = (isOpen: boolean) => {
    setIsAboutOpen(isOpen);
    showHash(isOpen ? "about" : VIEW);
  };

  return {
    picks,
    change,
    choose,
    fillRest,
    startOver,
    share,
    hasOwn,
    endShared,
    canUndo,
    canRedo,
    step,
    isAboutOpen,
    setAbout,
  };
}

export type Bracket = ReturnType<typeof useBracket>;

/** The keys both predictors have. */
export const undoKeys = (step: Bracket["step"]): Shortcut[] => [
  { keys: ["u"], label: "Undo", run: () => step(true) },
  { keys: ["r"], label: "Do again", run: () => step(false) },
];
