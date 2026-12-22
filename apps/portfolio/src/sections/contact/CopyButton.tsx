import { copyText } from "@shared/utils/clipboard.ts";
import { useEffect, useRef, useState } from "react";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { trackEvent } from "@/lib/track";

const RESET_MS = 2000;

interface Copyable {
  text: string;
  /** What an error asks the visitor to select. */
  noun: string;
  done: string;
  event: "copy_email" | "copy_phone";
}

/** Copying one value, the two seconds its button says so, and the sentence for a screen reader. */
export function useCopy({ text, noun, done, event }: Copyable) {
  const [isCopied, setIsCopied] = useState(false);
  const [spoken, setSpoken] = useState("");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await copyText(text);
    } catch {
      const problem = `Couldn't copy. Select the ${noun} and copy it yourself.`;
      setSpoken(problem);
      showToast(problem, "error");
      trackEvent(event, { success: false, reason: "exception" });
      return;
    }
    setIsCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIsCopied(false), RESET_MS);
    setSpoken(`${text} copied to clipboard.`);
    showToast(done, "success");
    trackEvent(event, { success: true });
  }

  return { copy, isCopied, spoken };
}

interface CopyButtonProps {
  id: string;
  label: string;
  copying: ReturnType<typeof useCopy>;
}

export function CopyButton({ id, label, copying: { copy, isCopied } }: CopyButtonProps) {
  return (
    <button
      type="button"
      className="contact-copy-btn"
      id={id}
      aria-label={label}
      data-copied={isCopied || undefined}
      onClick={() => void copy()}
    >
      <Icon name="copy" />
      <span className="contact-method-value">{isCopied ? "Copied" : "Copy"}</span>
    </button>
  );
}
