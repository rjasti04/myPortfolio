import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

/** The first part of the key of everything that is typed and not yet sent. */
export const DRAFTS = "draft";

/**
 * Text that is being typed. It is still there when its page is opened again, and goes with
 * the session: it is kept in memory, among the session's answers. `first` is the text until
 * something is typed.
 */
export function useDraft(name: string, first = ""): [text: string, change: (text: string) => void] {
  return useKept<string>(name, first);
}

/**
 * Something the page was given that it shows until the session ends, such as what the model
 * wrote. Kept the same way as a draft: in memory, never in the browser's storage.
 */
export function useKept<T>(name: string, first: T): [value: T, change: (value: T) => void] {
  const client = useQueryClient();
  const [value, setValue] = useState(() => client.getQueryData<T>([DRAFTS, name]) ?? first);
  const change = (next: T) => {
    setValue(next);
    client.setQueryData([DRAFTS, name], next);
  };
  return [value, change];
}
