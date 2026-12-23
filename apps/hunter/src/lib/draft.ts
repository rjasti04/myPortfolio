import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

/** The first part of the key of everything that is typed and not yet sent. */
export const DRAFTS = "draft";

/**
 * Text that is being typed. It is still there when its page is opened again, and goes with
 * the session: it is kept in memory, among the session's answers.
 */
export function useDraft(name: string): [text: string, change: (text: string) => void] {
  const client = useQueryClient();
  const [text, setText] = useState(() => client.getQueryData<string>([DRAFTS, name]) ?? "");
  const change = (next: string) => {
    setText(next);
    client.setQueryData([DRAFTS, name], next);
  };
  return [text, change];
}
