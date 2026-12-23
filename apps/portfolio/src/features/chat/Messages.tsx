import { copyText } from "@shared/utils/clipboard.ts";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { announce } from "@/app/announcer";
import { Icon } from "@/components/Icon";
import type { Note } from "./history";
import { renderReply } from "./reply";
import { regenerate, retry } from "./turn";

/** What the assistant says. `children` stand below it, in the same bubble. */
export function BotMessage(props: { text: string; isStreaming?: boolean; children?: ReactNode }) {
  const { text, isStreaming = false, children } = props;
  const bubble = useRef<HTMLDivElement>(null);
  // The stylesheet wants the paragraphs right inside the bubble, so they go in before what React puts there.
  useLayoutEffect(() => {
    const nodes = [...renderReply(text).childNodes];
    bubble.current?.prepend(...nodes);
    return () => nodes.forEach((node) => node.remove());
  }, [text]);
  return (
    <div className={isStreaming ? "chat-message bot streaming" : "chat-message bot"} ref={bubble}>
      {children}
    </div>
  );
}

const COPIED_MS = 1500;
const TOOLTIP_MS = 1400;

/** True for a while after each call of the function beside it. */
function useFlash(duration: number): [boolean, () => void] {
  const [isOn, setIsOn] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback(() => {
    setIsOn(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(setIsOn, duration, false);
  }, [duration]);
  return [isOn, flash];
}

export function MessageActions({ text }: { text: string }) {
  const [opinion, setOpinion] = useState<"up" | "down" | null>(null);
  const [isCopied, flashCopied] = useFlash(COPIED_MS);
  const [hasTooltip, flashTooltip] = useFlash(TOOLTIP_MS);

  const rate = (choice: "up" | "down") => {
    const next = choice === opinion ? null : choice;
    setOpinion(next);
    announce(next ? "Feedback noted for this session." : "Feedback cleared.");
  };
  const copy = async () => {
    try {
      await copyText(text);
      flashCopied();
      flashTooltip();
    } catch (error) {
      console.error("Copy failed", error);
    }
  };
  return (
    <div className="msg-actions">
      {(["up", "down"] as const).map((choice) => {
        const isChosen = choice === opinion;
        const label = choice === "up" ? "Good response" : "Bad response";
        return (
          <button
            key={choice}
            type="button"
            className={`msg-action-btn msg-thumb-${choice}${isChosen ? " active" : ""}`}
            title={label}
            aria-label={label}
            aria-pressed={isChosen}
            onClick={() => rate(choice)}
          >
            <Icon set={isChosen ? "fas" : "far"} name={`thumbs-${choice}`} />
          </button>
        );
      })}
      {/* The stylesheet shows it on the last reply alone, the only one it can replace. */}
      <button
        type="button"
        className="msg-action-btn msg-retry-btn"
        title="Regenerate response"
        aria-label="Regenerate response"
        onClick={() => void regenerate()}
      >
        <Icon name="rotate-right" />
      </button>
      <button
        type="button"
        className={isCopied ? "msg-action-btn msg-copy-btn copied" : "msg-action-btn msg-copy-btn"}
        title="Copy text"
        aria-label="Copy text"
        onClick={() => void copy()}
      >
        <Icon name={isCopied ? "check" : "copy"} />
        <span className={hasTooltip ? "copy-tooltip show" : "copy-tooltip"}>Copied</span>
      </button>
      {opinion && <span className="msg-feedback-note">Feedback noted for this session.</span>}
    </div>
  );
}

export function NoteMessage({ note: { kind, text, question = "" } }: { note: Note }) {
  if (kind === "answer") return <BotMessage text={text} />;
  if (kind === "notice") return <Notice text={text} />;
  return (
    <div className="chat-message bot">
      <div className="chat-error-boundary">
        <Icon name="exclamation-triangle" />
        <span>{text}</span>
        <button type="button" className="btn btn-outline retry-btn" onClick={() => void retry(question)}>
          <Icon name="sync-alt" /> Try again
        </button>
      </div>
    </div>
  );
}

/** Something about the chat as a whole. */
export function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="chat-transcript-notice chat-transcript-error" role="alert">
      <p className="chat-transcript-notice-text">{text}</p>
      {onRetry && (
        <button type="button" className="chat-transcript-retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function LoadingNotice() {
  return (
    <div className="chat-transcript-notice chat-transcript-loading" role="status">
      <i className="fas fa-spinner fa-spin" aria-hidden="true" />
      <p className="chat-transcript-notice-text">Loading this chat…</p>
    </div>
  );
}
