import { type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PullToRefresh } from "@/app/PullToRefresh";
import { useView } from "@/app/route";
import { Icon } from "@/components/Icon";
import { CHAT_SUGGESTIONS } from "@/content/prompts";
import { draft } from "@/features/chat/draft";
import { isBlank, useHistory } from "@/features/chat/history";
import { Transcript } from "@/features/chat/Transcript";
import { canAsk, sendQuestion, useReply } from "@/features/chat/turn";
import { useIsHydrated } from "@/lib/hydrated";
import { hasOpenLayer } from "@/lib/layers";
import { matches } from "@/lib/media";
import { readStorage, writeStorage } from "@/lib/storage";
import { Composer, Quota } from "./Composer";
import { HistoryRail } from "./HistoryRail";
import { TopBar } from "./TopBar";

const RAIL_KEY = "rj_sidebar_hidden";

export default function AiSection() {
  const scroller = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const isHydrated = useIsHydrated();
  const isOnShow = useView().section === "ai";
  const isAnswering = useReply() !== null;
  const history = useHistory();
  const [choice, setChoice] = useState<boolean | null>(null);
  const isRailHidden = choice ?? !(isHydrated && readStorage(RAIL_KEY) === "false");

  /** The button that did it goes with it, so the focus moves to the one that undoes it. */
  const hideRail = (isHidden: boolean, isKept: boolean) => {
    flushSync(() => setChoice(isHidden));
    (isHidden ? openButton : closeButton).current?.focus();
    if (isKept) writeStorage(RAIL_KEY, String(isHidden));
  };

  // On a small screen the rail lies over the chat, like a dialog.
  useEffect(() => {
    if (isRailHidden) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasOpenLayer() || !matches("tablet")) return;
      hideRail(true, false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isRailHidden]);

  return (
    <>
      <h1 className="sr-only">Ask my AI</h1>
      <div className={isRailHidden ? "ai-container sidebar-hidden" : "ai-container"} id="ai-layout">
        <div
          className="ai-sidebar-scrim"
          id="ai-sidebar-scrim"
          aria-hidden="true"
          onClick={() => hideRail(true, false)}
        />
        <HistoryRail
          isHidden={isRailHidden}
          closeButton={closeButton}
          onClose={() => hideRail(true, true)}
          onChosen={() => {
            if (matches("tablet")) setChoice(true);
          }}
        />
        <div className={!history || isBlank(history) ? "ai-main empty-state" : "ai-main"} id="ai-page-container">
          <TopBar isRailHidden={isRailHidden} openButton={openButton} onOpenRail={() => hideRail(false, true)} />
          <div className="ai-content-area" ref={scroller}>
            <Welcome />
            <div className="ai-messages" id="ai-page-messages" aria-live="polite" aria-busy={isAnswering || undefined}>
              <Transcript place="page" scroller={scroller} isOnShow={isOnShow} />
            </div>
          </div>
          <div className="ai-input-container">
            <JumpButton scroller={scroller} />
            <Composer />
            <Quota />
            <p className="ai-disclaimer">AI can make mistakes. Check important info.</p>
          </div>
          {isHydrated && <PullToRefresh scroller={scroller} />}
        </div>
      </div>
      <noscript>
        <div className="noscript-message noscript-message--card">
          <Icon name="robot" className="noscript-message__icon--large" />
          <h3 className="noscript-message__title">AI chat needs JavaScript</h3>
          <p className="noscript-message__copy">Turn on JavaScript to use the AI chat.</p>
        </div>
      </noscript>
    </>
  );
}

function Welcome() {
  const send = (prompt: string) => {
    if (!canAsk()) return;
    draft.set("");
    void sendQuestion(prompt);
  };
  return (
    <div className="ai-empty-view">
      <span className="ai-hero-icon" aria-hidden="true">
        <Icon name="robot" />
      </span>
      <h2 className="ai-heading" id="ai-page-heading">
        Ask me anything
      </h2>
      <p className="ai-subtitle" id="ai-page-subtitle">
        Ask about Rajeev's work, or anything else.
      </p>
      <div className="ai-suggestions" id="ai-suggested-prompts" role="group" aria-labelledby="ai-page-heading">
        {CHAT_SUGGESTIONS.map(({ icon, label, prompt }) => (
          <button
            key={label}
            type="button"
            className="ai-suggestion-card"
            data-prompt={prompt}
            onClick={() => send(prompt)}
          >
            <Icon name={icon} />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Far enough from the end that going back is work. A reply that grows below a reader at the end stays under it. */
const FAR_PX = 260;

function JumpButton({ scroller }: { scroller: RefObject<HTMLElement | null> }) {
  const [isFar, setIsFar] = useState(false);
  // Each of these can change the height without a scroll.
  useHistory();
  useReply();
  useView();

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setIsFar(element.scrollHeight - element.scrollTop - element.clientHeight >= FAR_PX);
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    return () => element.removeEventListener("scroll", measure);
  });

  const jump = () => {
    const element = scroller.current;
    element?.scrollTo({ top: element.scrollHeight, behavior: matches("reducedMotion") ? "auto" : "smooth" });
    document.getElementById("ai-page-input")?.focus();
    setIsFar(false);
  };
  return (
    <button type="button" className="ai-jump-btn" id="ai-jump-btn" hidden={!isFar} onClick={jump}>
      <Icon name="arrow-down" />
      <span>Jump to latest</span>
    </button>
  );
}
