/** How the rest of the page puts a question to the assistant. */

type Ask = (question: string) => void;
let ask: Ask | null = null;

/** The chat calls this once it can take questions, and with null when it no longer can. */
export function takeQuestions(next: Ask | null): void {
  ask = next;
}

/** False when no chat is there to answer. */
export function askAssistant(question: string): boolean {
  ask?.(question);
  return ask !== null;
}
