/** What the two composers have in common, the one on the AI page and the one in the corner. */
import { type RefObject, useEffect, useRef } from "react";
import { Icon } from "@/components/Icon";
import { useIsHydrated } from "@/lib/hydrated";
import { isStub } from "./conversation";
import { canDictate, type Dictation } from "./dictation";
import { activeChat, useHistory } from "./history";
import { stop, useReply } from "./turn";

interface MicButtonProps {
  id: string;
  className: string;
  button: RefObject<HTMLButtonElement | null>;
  dictation: Dictation;
}

export function MicButton({ id, className, button, dictation }: MicButtonProps) {
  const isHydrated = useIsHydrated();
  if (isHydrated && !canDictate()) return null;
  return (
    <button
      type="button"
      className={className}
      id={id}
      aria-label="Voice input"
      title="Voice input"
      ref={button}
      onClick={dictation.start}
    >
      <svg
        className="voice-wave-icon"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M3 10.5v3M6.5 8v8M10 4v16M13.5 7v10M17 5v14M20.5 9.5v5" />
      </svg>
    </button>
  );
}

interface SendButtonProps {
  id?: string;
  className: string;
  /** What is wrong with the message, if it cannot be sent. */
  refusal?: string;
}

/** Sends the message, or stops the reply to the last one. */
export function SendButton({ id, className, ...message }: SendButtonProps) {
  const isAnswering = useReply() !== null;
  const history = useHistory();
  const refusal = history && isStub(activeChat(history)) ? "This chat has not loaded yet" : message.refusal;
  const isHydrated = useIsHydrated();
  const label = isAnswering ? "Stop generating" : "Send message";
  return (
    <button
      type="submit"
      className={className}
      id={id}
      aria-label={label}
      title={isHydrated ? (refusal ?? label) : undefined}
      disabled={refusal !== undefined && !isAnswering}
      onClick={(event) => {
        if (!isAnswering) return;
        event.preventDefault();
        stop();
      }}
    >
      <Icon name={isAnswering ? "square" : "arrow-up"} />
    </button>
  );
}

/** Runs once each time a turn is over, however it ended. */
export function useAfterTurn(onEnd: () => void): void {
  const isAnswering = useReply() !== null;
  const wasAnswering = useRef(false);
  useEffect(() => {
    if (wasAnswering.current && !isAnswering) onEnd();
    wasAnswering.current = isAnswering;
  });
}
