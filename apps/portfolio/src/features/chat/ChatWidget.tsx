import { Icon } from "@/components/Icon";
import { VoiceBar, VoiceIcon } from "@/components/VoiceBar";
import { WIDGET_STARTERS } from "@/content/prompts";

export default function ChatWidget() {
  return (
    <div className="chat-widget js-only">
      <div
        className="chat-dialog hidden"
        id="chat-dialog"
        role="dialog"
        aria-label="Chat with Rajeev's AI"
        aria-hidden="true"
      >
        <div className="chat-header">
          <div className="chat-title-group">
            <div className="chat-avatar">
              <Icon name="robot" />
            </div>
            <div className="chat-title">
              <span className="chat-name">Rajeev's AI</span>
              <span className="chat-status" id="chat-status" data-state="online">
                Online
              </span>
            </div>
          </div>
          <div className="chat-header-actions">
            <button
              type="button"
              className="chat-header-btn"
              id="widget-expand-ai-btn"
              title="Open full AI workspace"
              aria-label="Open full AI workspace"
            >
              <Icon name="arrow-up-right-from-square" />
            </button>
            <button
              type="button"
              className="chat-header-btn"
              id="widget-new-chat-btn"
              title="New chat"
              aria-label="New chat"
            >
              <Icon name="plus" />
            </button>
            <button type="button" className="chat-close-btn" id="chat-close-btn" aria-label="Close chat">
              <Icon name="times" />
            </button>
          </div>
        </div>
        <div className="chat-messages" id="chat-messages" aria-live="polite" />
        <div
          className="chat-widget-starters"
          id="chat-widget-starters"
          role="group"
          aria-label="Suggested questions"
          hidden
        >
          {WIDGET_STARTERS.map(({ label, prompt }) => (
            <button key={label} type="button" className="chat-widget-starter-chip" data-prompt={prompt}>
              {label}
            </button>
          ))}
        </div>
        <form className="chat-input-area" id="chat-form">
          <input
            type="text"
            id="chat-input"
            className="chat-input"
            placeholder="Ask anything…"
            autoComplete="off"
            aria-label="Message Rajeev's AI"
            required
          />
          <button type="button" className="chat-mic-btn" id="chat-mic-btn" aria-label="Voice input" title="Voice input">
            <VoiceIcon />
          </button>
          <button type="submit" className="chat-send-btn" aria-label="Send message">
            <Icon name="arrow-up" />
          </button>
          <VoiceBar id="chat-voice-bar" />
        </form>
      </div>
      <button
        type="button"
        className="chat-toggle-btn"
        id="chat-toggle-btn"
        aria-label="Open chat"
        aria-expanded="false"
      >
        <Icon name="robot" />
      </button>
    </div>
  );
}
