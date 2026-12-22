import { Icon } from "@/components/Icon";

export function TerminalPanel() {
  return (
    <aside className="terminal-panel glass-dark no-swipe" aria-label="Command prompt panel">
      <div className="terminal-topbar">
        <span className="terminal-dot dot-red" aria-hidden="true" />
        <span className="terminal-dot dot-amber" aria-hidden="true" />
        <span className="terminal-dot dot-green" aria-hidden="true" />
        <span className="terminal-title">Command prompt</span>
        <span className="terminal-hint" aria-hidden="true">
          Tap to type a command
        </span>
        <button
          type="button"
          className="terminal-toggle"
          id="terminal-toggle"
          aria-expanded="true"
          aria-controls="terminal-body"
        >
          <span className="sr-only">Show or hide the command prompt</span>
          <Icon name="chevron-down" />
        </button>
      </div>
      <div className="terminal-body" id="terminal-body">
        <div id="terminal-output" role="log" aria-live="polite" aria-atomic="false" aria-label="Command output" />
        <div className="terminal-chips" id="terminal-chips" role="group" aria-label="Starter commands" />
        <div className="terminal-input-line">
          <span className="prompt" aria-hidden="true">
            $
          </span>
          <input
            type="text"
            id="terminal-input"
            className="terminal-input"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            inputMode="text"
            enterKeyHint="go"
            placeholder="Type help to list commands"
            aria-label="Terminal command input"
            aria-describedby="terminal-keyhints"
          />
        </div>
        <p className="sr-only" id="terminal-keyhints">
          Press Enter to run, Tab to complete, Up and Down arrows for history, Control L to clear. Press Escape or Shift
          Tab to leave the prompt. Press Control K anywhere for the command palette.
        </p>
      </div>
    </aside>
  );
}
