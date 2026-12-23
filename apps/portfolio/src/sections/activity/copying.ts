import { copyText } from "@shared/utils/clipboard.ts";
import { useEffect, useRef, useState } from "react";

const RESET_MS = 1600;

const LABELS = { copied: "Copied", failed: "Couldn't copy" };

/** Copies something, and lets the button that did it say how that went. */
export function useCopying(label: string) {
  const [state, setState] = useState<keyof typeof LABELS>();
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(text: string) {
    try {
      await copyText(text);
      setState("copied");
    } catch (error) {
      console.error("Could not copy:", error);
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(undefined), RESET_MS);
  }

  return { copy, state, label: state ? LABELS[state] : label };
}
