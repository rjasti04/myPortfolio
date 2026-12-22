import { useRef } from "react";
import { PullToRefresh } from "@/app/PullToRefresh";
import { Icon } from "@/components/Icon";
import { VoiceBar, VoiceIcon } from "@/components/VoiceBar";
import { CHAT_SUGGESTIONS } from "@/content/prompts";
import { useIsHydrated } from "@/lib/hydrated";

export default function AiSection() {
  const scroller = useRef<HTMLDivElement>(null);
  const isHydrated = useIsHydrated();
  return (
    <>
      <h1 className="sr-only">Ask my AI</h1>
      <div className="ai-container sidebar-hidden" id="ai-layout">
        <div className="ai-sidebar-scrim" id="ai-sidebar-scrim" aria-hidden="true" />
        <aside className="ai-sidebar" id="ai-sidebar" aria-label="Chat history">
          <div className="ai-sidebar-header">
            <button type="button" className="new-chat-btn" id="new-chat-btn" data-spring-hover="">
              <Icon name="plus" />
              <span>New chat</span>
            </button>
            <button
              type="button"
              className="ai-close-btn"
              id="sidebar-close-btn"
              aria-label="Close chat history"
              aria-controls="ai-sidebar"
              aria-expanded="true"
            >
              <Icon name="chevron-left" />
            </button>
          </div>
          <div className="ai-sidebar-search hidden" id="ai-sidebar-search-container">
            <div className="sidebar-search-wrapper">
              <Icon name="search" className="search-icon" />
              <input
                type="search"
                id="sidebar-search-input"
                className="sidebar-search-input"
                placeholder="Search chats"
                aria-label="Search chats"
                autoComplete="off"
              />
            </div>
          </div>
          <div className="ai-sidebar-history" id="ai-sidebar-history" />
          <div className="ai-sidebar-footer">
            <button type="button" className="btn-clear" id="clear-all-btn">
              <Icon name="trash-alt" />
              <span>Delete all chats</span>
            </button>
          </div>
        </aside>
        <div className="ai-main empty-state" id="ai-page-container">
          <div className="ai-topbar">
            <button
              type="button"
              className="ai-sidebar-toggle"
              id="sidebar-open-btn"
              aria-label="Open chat history"
              aria-controls="ai-sidebar"
              aria-expanded="false"
            >
              <Icon name="bars" />
            </button>
            <p className="ai-thread-title" id="ai-thread-title">
              New chat
            </p>
            <div className="ai-topbar-meta">
              <dl className="ai-usage" id="ai-usage" hidden title="Totals for this chat">
                <div className="ai-usage-stat">
                  <dt className="ai-usage-label">Tokens in / out</dt>
                  <dd className="ai-usage-value" id="ai-usage-tokens">
                    0 / 0
                  </dd>
                </div>
                <div className="ai-usage-stat">
                  <dt className="ai-usage-label">Average reply time</dt>
                  <dd className="ai-usage-value" id="ai-usage-latency">
                    —
                  </dd>
                </div>
              </dl>
              <span className="ai-topbar-status" id="ai-topbar-status" data-state="online">
                Online
              </span>
              <span className="ai-topbar-model" id="ai-topbar-model">
                AI assistant
              </span>
            </div>
          </div>
          <div className="ai-content-area" ref={scroller}>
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
                  <button key={label} type="button" className="ai-suggestion-card" data-prompt={prompt}>
                    <Icon name={icon} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="ai-messages" id="ai-page-messages" aria-live="polite" />
          </div>
          <div className="ai-input-container">
            <button type="button" className="ai-jump-btn" id="ai-jump-btn" hidden>
              <Icon name="arrow-down" />
              <span>Jump to latest</span>
            </button>
            <form className="ai-input-form" id="ai-page-form">
              <textarea
                id="ai-page-input"
                className="ai-textarea"
                placeholder="Ask anything…"
                autoComplete="off"
                rows={1}
                aria-label="Message Rajeev's AI"
                required
              />
              <div className="ai-input-actions">
                <span className="ai-tokens" id="ai-token-counter" hidden>
                  0 tokens
                </span>
                <button
                  type="button"
                  className="ai-mic-btn"
                  id="ai-page-mic-btn"
                  aria-label="Voice input"
                  title="Voice input"
                >
                  <VoiceIcon />
                </button>
                <button type="submit" className="ai-send-btn" id="ai-page-send-btn" aria-label="Send message">
                  <Icon name="arrow-up" />
                </button>
              </div>
              <VoiceBar id="ai-page-voice-bar" />
            </form>
            <p className="ai-quota" id="ai-quota" hidden />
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
