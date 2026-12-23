import { Icon } from "./Icon";

/** Stands in for a composer's controls while the visitor is dictating. */
export function VoiceBar({ id }: { id: string }) {
  return (
    <div className="voice-bar" id={id} hidden>
      <button
        type="button"
        className="voice-btn voice-cancel-btn"
        data-voice="cancel"
        aria-label="Cancel voice input"
        title="Cancel"
      >
        <Icon name="times" />
      </button>
      <div className="voice-wave" aria-hidden="true" />
      <button
        type="button"
        className="voice-btn voice-stop-btn"
        data-voice="stop"
        aria-label="Stop recording"
        title="Stop"
      >
        <Icon name="square" />
      </button>
      <button
        type="button"
        className="voice-btn voice-send-btn"
        data-voice="send"
        aria-label="Stop recording and send"
        title="Send"
      >
        <Icon name="arrow-up" />
      </button>
    </div>
  );
}

export function VoiceIcon() {
  return (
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
  );
}
