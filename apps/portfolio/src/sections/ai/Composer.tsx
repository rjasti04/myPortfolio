import { type FormEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { currentSection } from "@/app/route";
import { takeQuestions } from "@/features/chat/ask";
import { MicButton, SendButton, useAfterTurn } from "@/features/chat/Controls";
import { useDictation } from "@/features/chat/dictation";
import { draft, sendDraft } from "@/features/chat/draft";
import { activeChat, useHistory } from "@/features/chat/history";
import { useIsSignedIn } from "@/features/chat/session";
import { estimateTokens, TOKEN_LIMIT, TOKENS_LAST, TOKENS_NEAR } from "@/features/chat/tokens";
import { countQuestions, FREE_MESSAGES, useReply } from "@/features/chat/turn";
import { VoiceBar } from "@/features/chat/VoiceBar";
import { useIsHydrated } from "@/lib/hydrated";

export function Composer() {
  const text = draft.useValue();
  const isAnswering = useReply() !== null;
  const field = useRef<HTMLTextAreaElement>(null);
  const mic = useRef<HTMLButtonElement>(null);
  const tokens = estimateTokens(text.trim());
  const isTooLong = tokens > TOKEN_LIMIT;

  const dictation = useDictation((words, isSent) => {
    if (words === null) {
      mic.current?.focus();
      return;
    }
    draft.set(words);
    field.current?.focus();
    if (isSent) sendDraft();
  });
  useEffect(() => {
    takeQuestions((question) => {
      draft.set(question);
      sendDraft();
    });
    return () => takeQuestions(null);
  }, []);
  useAfterTurn(() => {
    // The visitor may have gone elsewhere while the reply came in.
    if (currentSection() === "ai") field.current?.focus();
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    sendDraft();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    // Enter also picks a word in an input method for Chinese or Japanese. Safari says so with 229 alone.
    if (!event.nativeEvent.isComposing && event.keyCode !== 229) sendDraft();
  };
  return (
    <form
      className={dictation.isListening ? "ai-input-form is-recording" : "ai-input-form"}
      id="ai-page-form"
      onSubmit={onSubmit}
    >
      <textarea
        id="ai-page-input"
        className="ai-textarea"
        placeholder="Ask anything…"
        autoComplete="off"
        rows={1}
        aria-label="Message Rajeev's AI"
        aria-invalid={isTooLong || undefined}
        aria-describedby={isTooLong ? "token-error" : undefined}
        required
        readOnly={isAnswering}
        ref={field}
        value={text}
        onChange={(event) => draft.set(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="ai-input-actions">
        <TokenCounter tokens={tokens} />
        <MicButton id="ai-page-mic-btn" className="ai-mic-btn" button={mic} dictation={dictation} />
        <SendButton
          id="ai-page-send-btn"
          className="ai-send-btn"
          refusal={isTooLong ? `Message too long (${tokens}/${TOKEN_LIMIT} tokens)` : undefined}
        />
      </div>
      <VoiceBar id="ai-page-voice-bar" dictation={dictation} />
      {isTooLong && (
        <div className="form-error-message" id="token-error" role="alert" data-active="true">
          This message is over the {TOKEN_LIMIT}-token limit. Shorten it to send.
        </div>
      )}
    </form>
  );
}

function TokenCounter({ tokens }: { tokens: number }) {
  const warning = tokens > TOKENS_LAST ? " is-over" : tokens > TOKENS_NEAR ? " is-warn" : "";
  return (
    <span className={`ai-tokens${warning}`} id="ai-token-counter" hidden={tokens === 0}>
      {tokens ? `${tokens} / ${TOKEN_LIMIT} tokens` : "0 tokens"}
    </span>
  );
}

/** From how many free messages on the page says how many are left. */
const FEW_LEFT = 3;

export function Quota() {
  const history = useHistory();
  const isSignedIn = useIsSignedIn();
  const isHydrated = useIsHydrated();
  const left = FREE_MESSAGES - (history ? countQuestions(activeChat(history)) : 0);
  const isShown = isHydrated && !isSignedIn && left <= FEW_LEFT;
  return (
    <p className="ai-quota" id="ai-quota" hidden={!isShown}>
      {isShown &&
        (left > 0
          ? `${left} free message${left === 1 ? "" : "s"} left in this chat. Sign in for more.`
          : "Free messages used up in this chat. Sign in to keep going.")}
    </p>
  );
}
