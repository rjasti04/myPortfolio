import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { announce } from "@/app/announcer";

/** The part of the browser's speech recognition that this uses. TypeScript has no types for it. */
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type Speech = { [name in "SpeechRecognition" | "webkitSpeechRecognition"]?: new () => Recognition };

const recognitionClass = () => {
  const { SpeechRecognition, webkitSpeechRecognition } = window as Speech;
  return SpeechRecognition ?? webkitSpeechRecognition;
};

export const canDictate = (): boolean => recognitionClass() !== undefined;

/** What to do with the words: put them in the field, send them as well, or forget them. */
export type Intent = "insert" | "send" | "cancel";

export interface Dictation {
  isListening: boolean;
  start: () => void;
  finish: (intent: Intent) => void;
}

/** Takes down what the visitor says. `onDone` gets null when there is nothing to use. */
export function useDictation(onDone: (words: string | null, isSent: boolean) => void): Dictation {
  const [isListening, setIsListening] = useState(false);
  const latest = useRef(onDone);
  useEffect(() => {
    latest.current = onDone;
  });
  const finish = useRef<Dictation["finish"]>(null);

  const start = () => {
    const Recognition = recognitionClass();
    if (!Recognition || finish.current) return;
    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    let intent: Intent = "insert";
    let words = "";

    recognition.onresult = ({ results }) => {
      words = Array.from(results, (result) => result[0]?.transcript ?? "")
        .join(" ")
        .trim();
    };
    recognition.onerror = () => {
      intent = "cancel";
    };
    // The one end of every run: silence, a refused microphone and the browser's own limit end here too.
    recognition.onend = () => {
      finish.current = null;
      // The composer has to be back before it can take the focus.
      flushSync(() => setIsListening(false));
      const isUsed = intent !== "cancel" && words !== "";
      latest.current(isUsed ? words : null, intent === "send");
      if (!isUsed) announce(intent === "cancel" ? "Voice input cancelled." : "No speech detected.");
    };
    try {
      recognition.start();
    } catch (error) {
      console.warn("Voice input could not start:", error);
      return;
    }
    finish.current = (next) => {
      intent = next;
      // Stopping still delivers what was heard so far. Aborting does not.
      if (next === "cancel") recognition.abort();
      else recognition.stop();
    };
    setIsListening(true);
    announce("Listening. Speak your message.");
  };

  return { isListening, start, finish: (intent) => finish.current?.(intent) };
}
