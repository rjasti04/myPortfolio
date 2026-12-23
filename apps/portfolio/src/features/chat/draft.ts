import { createStore } from "@/lib/store";
import { estimateTokens, TOKEN_LIMIT } from "./tokens";
import { canAsk, sendQuestion } from "./turn";

/** What is typed on the AI page and not sent yet. */
export const draft = createStore("");
/** The same in the corner, where a visitor may have something else half typed. */
export const widgetDraft = createStore("");

/** Nothing happens when the chat takes no question now, or with a draft that is too long. It stays to be sent later. */
export function sendDraft(): void {
  const question = draft.get().trim();
  if (!canAsk() || !question || estimateTokens(question) > TOKEN_LIMIT) return;
  draft.set("");
  void sendQuestion(question);
}
