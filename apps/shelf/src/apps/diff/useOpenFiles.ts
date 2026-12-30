import { readTextFile } from "@/code/files.ts";
import { notify } from "@/shell/notes.tsx";
import type { Side } from "./Lines.tsx";
import { isExample, NOTHING, type DiffPage, type Text } from "./state.ts";

const NAMES: Record<Side, string> = { left: "the original", right: "the changed text" };

/** Puts files in the place of the texts: two at once, or one on the side it was given to. */
export function useOpenFiles({ state, replaceTexts }: DiffPage) {
  const { texts, isEditing } = state;
  return async (files: readonly File[], side: Side | null = null): Promise<void> => {
    if (files.length === 0) return;
    if (files.length > 2) return notify("Two texts are compared at a time. Choose two files.");
    // Of two files, the one that was written first is the original.
    const read = await Promise.all(files.toSorted((a, b) => a.lastModified - b.lastModified).map(readTextFile));
    const failed = read.find((file) => !file.ok);
    if (failed && !failed.ok) return notify(failed.error);
    const [first, second] = read.flatMap((file): Text[] => (file.ok ? [{ text: file.text, name: file.name }] : []));
    if (second) {
      replaceTexts(
        { left: first!, right: second },
        false,
        `${first!.name} is the original, ${second.name} the changed`,
      );
      return;
    }
    // One file takes the empty side. The example makes room for it.
    const rest = isExample(texts) ? NOTHING : texts;
    const to = side ?? (rest.left.text && !rest.right.text ? "right" : "left");
    const next = { ...rest, [to]: first! };
    const isWhole = next.left.text !== "" && next.right.text !== "";
    replaceTexts(next, isEditing || !isWhole, `${first!.name} is now ${NAMES[to]}`);
  };
}
