import type { RefObject } from "react";
import { Icon } from "@/components/Icon";
import type { Conversation } from "@/features/chat/conversation";
import { activeChat, useHistory } from "@/features/chat/history";
import { useModelName, useStatus } from "@/features/chat/status";

interface TopBarProps {
  isRailHidden: boolean;
  openButton: RefObject<HTMLButtonElement | null>;
  onOpenRail: () => void;
}

export function TopBar({ isRailHidden, openButton, onOpenRail }: TopBarProps) {
  const history = useHistory();
  const chat = history && activeChat(history);
  const status = useStatus();
  return (
    <div className="ai-topbar">
      <button
        type="button"
        className="ai-sidebar-toggle"
        id="sidebar-open-btn"
        aria-label="Open chat history"
        aria-controls="ai-sidebar"
        aria-expanded={!isRailHidden}
        ref={openButton}
        onClick={onOpenRail}
      >
        <Icon name="bars" />
      </button>
      <p className="ai-thread-title" id="ai-thread-title">
        {chat?.title ?? "New chat"}
      </p>
      <div className="ai-topbar-meta">
        <Usage usage={chat?.usage} />
        <span className="ai-topbar-status" id="ai-topbar-status" data-state={status.toLowerCase()}>
          {status}
        </span>
        <span className="ai-topbar-model" id="ai-topbar-model">
          {useModelName()}
        </span>
      </div>
    </div>
  );
}

/** What this chat has cost so far. It shows from the first reply that was measured. */
function Usage({ usage }: { usage: Conversation["usage"] }) {
  const { inputTokens = 0, outputTokens = 0, latencyMsTotal = 0, timedTurns = 0 } = usage ?? {};
  return (
    <dl
      className="ai-usage"
      id="ai-usage"
      hidden={!inputTokens && !outputTokens && !timedTurns}
      title="Totals for this chat"
    >
      <div className="ai-usage-stat">
        <dt className="ai-usage-label">Tokens in / out</dt>
        <dd className="ai-usage-value" id="ai-usage-tokens">
          {`${inputTokens.toLocaleString()} / ${outputTokens.toLocaleString()}`}
        </dd>
      </div>
      <div className="ai-usage-stat">
        <dt className="ai-usage-label">Average reply time</dt>
        <dd className="ai-usage-value" id="ai-usage-latency">
          {timedTurns ? `${Math.round(latencyMsTotal / timedTurns)} ms` : "—"}
        </dd>
      </div>
    </dl>
  );
}
