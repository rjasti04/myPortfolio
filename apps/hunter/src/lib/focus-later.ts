import { useEffect, useState } from "react";

/**
 * Gives the focus to an element that the next answer draws, or keeps. `focusLater(...ids)`
 * names it by its `id`, with places to fall back on where it is gone, such as a list's
 * heading after its last row. A dialog that is open keeps it.
 */
export function useFocusLater(): (...ids: string[]) => void {
  const [ids, setIds] = useState<string[] | null>(null);

  // Once it is drawn with the answer, which is in the cache by the time it is named.
  useEffect(() => {
    if (!ids) return;
    const target = ids.map((id) => document.getElementById(id)).find(Boolean);
    setIds(null);
    if (document.querySelector("dialog[open]")) return;
    target?.focus();
  }, [ids]);

  return (...next: string[]) => setIds(next);
}
