import { useEffect, useRef, useState } from "react";
import type { Answer, Message, Question } from "./search.ts";

/** A search that takes longer is stopped. Some patterns would take years. */
export const LONGEST_SEARCH_MS = 1000;

/** Why there is no answer although nothing is wrong with the pattern. */
type Trouble = "Too slow to finish" | "The search did not start";

export interface Found extends Answer {
  /** What this answers. The fields may have moved on since. */
  question: Question;
  trouble: Trouble | null;
}

const nothing = (question: Question, trouble: Trouble, error: string): Found => ({
  question,
  result: { valid: false, error },
  replaced: null,
  trouble,
});

/**
 * Runs the pattern in a worker, because a running pattern cannot be interrupted
 * and one from a shared link must not be able to freeze the page. Until there is
 * an answer the last one stands; null before the first.
 */
export function useSearch(question: Question): Found | null {
  const [found, setFound] = useState<Found | null>(null);
  const idle = useRef<Worker | null>(null);

  useEffect(() => {
    const worker = idle.current ?? new Worker(new URL("./cron-search.worker.ts", import.meta.url), { type: "module" });
    idle.current = null;
    let timer = 0;
    let isAnswered = false;

    const onMessage = ({ data }: MessageEvent<Message>) => {
      if (data !== "begun") {
        window.clearTimeout(timer);
        isAnswered = true;
        setFound({ ...data, question, trouble: null });
        return;
      }
      timer = window.setTimeout(() => {
        worker.terminate();
        setFound(nothing(question, "Too slow to finish", "It was stopped after a second."));
      }, LONGEST_SEARCH_MS);
    };
    const onError = () => setFound(nothing(question, "The search did not start", "Reload the page to try again."));

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage(question);
    return () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      window.clearTimeout(timer);
      // One that is still searching is of no more use. One that is done takes the next question.
      if (isAnswered) idle.current = worker;
      else worker.terminate();
    };
  }, [question]);

  useEffect(() => () => idle.current?.terminate(), []);

  return found;
}
