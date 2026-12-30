import { useDeferredValue, useEffect, useState } from "react";

/** A longer text is worked through once the typing pauses, not with every key. */
const LONG = 200_000;
const PAUSE = 250;

/** The text the page works on: it follows what is typed without holding the typing up. */
export function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  const isLong = text.length > LONG;
  useEffect(() => {
    if (!isLong) return;
    const timer = window.setTimeout(() => setSettled(text), PAUSE);
    return () => window.clearTimeout(timer);
  }, [text, isLong]);
  return useDeferredValue(isLong ? settled : text);
}
