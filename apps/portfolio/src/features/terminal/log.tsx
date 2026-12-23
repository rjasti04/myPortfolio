/** What the terminal shows. It is kept outside the panel, because the command palette runs commands from any section. */
import type { ReactNode } from "react";
import { readStorage, writeStorage } from "@/lib/storage";
import { createStore } from "@/lib/store";

/** The oldest go. The panel is blurred glass, which makes a long log expensive to paint. */
const MAX_ENTRIES = 200;
const MATRIX_KEY = "rj_terminal_matrix";

interface Entry {
  id: number;
  content: ReactNode;
}

const GREETING = (
  <p className="terminal-boot">
    <strong>rjasti@portfolio</strong> - an interactive shell. Pick a command below, or type your own.
  </p>
);

const log = createStore<readonly Entry[]>([{ id: 0, content: GREETING }]);
const matrix = createStore(false);
matrix.set(readStorage(MATRIX_KEY, "session") === "1");
let lastId = 0;

export const useLog = log.useValue;
export const useMatrix = matrix.useValue;

/** A line that was typed, and what came of it. */
export function print(line: string, output?: ReactNode): void {
  const content = (
    <div className="terminal-block">
      <p className="terminal-line">
        <span className="prompt">$</span> {line}
      </p>
      {output}
    </div>
  );
  log.set([...log.get(), { id: ++lastId, content }].slice(-MAX_ENTRIES));
}

export const clearLog = (): void => log.set([]);

export function toggleMatrix(): boolean {
  matrix.set(!matrix.get());
  writeStorage(MATRIX_KEY, matrix.get() ? "1" : "0", "session");
  return matrix.get();
}
