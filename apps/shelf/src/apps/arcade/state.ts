import { useCallback, useState } from "react";
import { gameIdOf } from "@/games/index.ts";
import type { GameId } from "@/games/types.ts";
import { currentHash, showHash, useAddress } from "@/shell/address.ts";

/** The game on the console when the address names none. The old page never kept the last one played. */
export const FIRST_GAME: GameId = "breaker";

/**
 * Which game the address names, as in `/arcade#snake`, and the “How it works”
 * sheet for `#about`. The address always names the game on the console.
 */
export function useArcadeAddress(onOpen: (game: GameId) => void, onGame: (game: GameId) => void) {
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [game, setGame] = useState(FIRST_GAME);

  useAddress(
    () => {
      const hash = currentHash();
      const opened = gameIdOf(hash) ?? FIRST_GAME;
      setGame(opened);
      onOpen(opened);
      if (hash === "about") setIsAboutOpen(true);
      else showHash(opened);
    },
    (hash) => {
      const named = gameIdOf(hash);
      if (hash === "about") setIsAboutOpen(true);
      else if (named) {
        setGame(named);
        onGame(named);
      }
    },
  );

  const choose = useCallback(
    (next: GameId) => {
      setGame(next);
      onGame(next);
      showHash(next);
    },
    [onGame],
  );

  const setAbout = useCallback(
    (isOpen: boolean) => {
      setIsAboutOpen(isOpen);
      showHash(isOpen ? "about" : game);
    },
    [game],
  );

  return { choose, isAboutOpen, setAbout };
}
