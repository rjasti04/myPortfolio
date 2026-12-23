import { flushSync } from "react-dom";
import { createStore } from "@/lib/store";

export interface Question {
  /** A short question, such as "Delete this chat?" */
  title: string;
  /** What the visitor agrees to. */
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** False for a question about something that can be taken back. */
  isDestructive?: boolean;
}

/** The last question stays while its dialog fades out. */
const asked = createStore<{ question: Question; isOpen: boolean } | null>(null);
let settle: ((agreed: boolean) => void) | null = null;

export const useQuestion = asked.useValue;

/** Asks before something that cannot be undone. Escape and the backdrop mean no. */
export function confirmAction(question: Question): Promise<boolean> {
  answer(false);
  return new Promise((resolve) => {
    settle = resolve;
    asked.set({ question, isOpen: true });
  });
}

export function answer(agreed: boolean): void {
  const now = asked.get();
  if (!now?.isOpen) return;
  // The focus has to be back where it was before the answer has any effect.
  flushSync(() => asked.set({ ...now, isOpen: false }));
  settle?.(agreed);
  settle = null;
}
