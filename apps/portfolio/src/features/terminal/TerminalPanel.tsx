import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Icon } from "@/components/Icon";
import { useIsHydrated } from "@/lib/hydrated";
import { matches, useMedia } from "@/lib/media";
import { LISTED_COMMANDS } from "./commands";
import { leaveHistory, newerLine, olderLine } from "./history";
import { clearLog, print, useLog, useMatrix } from "./log";
import { completeLine, runLine } from "./shell";

/** Of the page. A field has its own. */
const hasSelection = () => window.getSelection()?.isCollapsed === false;

function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
  const field = event.currentTarget;
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    if (key === "l") clearLog();
    else if (key === "c" && !hasSelection() && field.selectionStart === field.selectionEnd) {
      print(`${field.value}^C`);
      field.value = "";
      leaveHistory();
    } else return;
  } else if (event.key === "Enter") {
    const line = field.value;
    field.value = "";
    void runLine(line);
  } else if (event.key === "ArrowUp") {
    field.value = olderLine() ?? field.value;
  } else if (event.key === "ArrowDown") {
    field.value = newerLine();
  } else if (event.key === "Escape") {
    field.blur();
  } else if (event.key === "Tab" && !event.shiftKey && field.value.trim()) {
    // Shift+Tab, and Tab in an empty prompt, still lead out of it (WCAG 2.1.2).
    const typed = field.value;
    const completed = completeLine(typed);
    field.value = completed.line;
    if (completed.matches.length > 1) {
      print(typed.trim(), <p className="terminal-output-text">{completed.matches.join("  ")}</p>);
    }
  } else return;
  event.preventDefault();
}

/** The parts of the terminal come in one after another, each time the section opens. */
const entrance = (place: number): CSSProperties => ({
  opacity: 0,
  animation: `slide-up var(--motion-medium) var(--ease-enter) calc(${place} * var(--motion-base)) forwards`,
});

export function TerminalPanel() {
  const isHydrated = useIsHydrated();
  const log = useLog();
  const isMatrix = useMatrix();
  const isTablet = useMedia("tablet");
  const [isFolded, setIsFolded] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLInputElement>(null);
  const stopSamples = useSamples(prompt);
  // Decided once. Were it to follow the window, the parts would come in again.
  const hasEntrance = useMemo(() => isHydrated && !matches("phone") && !matches("reducedMotion"), [isHydrated]);
  const styleOf = (place: number) => (hasEntrance ? entrance(place) : undefined);

  useEffect(() => setIsFolded(isTablet), [isTablet]);
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [log]);

  function toggle() {
    flushSync(() => setIsFolded(!isFolded));
    if (isFolded) prompt.current?.focus();
  }

  function onBodyClick({ target }: MouseEvent) {
    // A visitor who selected some output means to copy it.
    if ((target as Element).closest("button, a, input") || hasSelection()) return;
    prompt.current?.focus();
  }

  return (
    <aside
      className={`terminal-panel glass-dark no-swipe${isMatrix ? " matrix-mode" : ""}${isFolded ? " is-collapsed" : ""}`}
      aria-label="Command prompt panel"
    >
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
          aria-expanded={!isFolded}
          aria-controls="terminal-body"
          onClick={toggle}
        >
          <span className="sr-only">Show or hide the command prompt</span>
          <Icon name="chevron-down" />
        </button>
      </div>
      <div className="terminal-body" id="terminal-body" ref={body} onClick={onBodyClick}>
        <div
          id="terminal-output"
          role="log"
          aria-live="polite"
          aria-atomic="false"
          aria-label="Command output"
          style={styleOf(1)}
        >
          {isHydrated && log.map(({ id, content }) => <Fragment key={id}>{content}</Fragment>)}
        </div>
        <div
          className="terminal-chips"
          id="terminal-chips"
          role="group"
          aria-label="Starter commands"
          style={styleOf(2)}
        >
          {isHydrated &&
            LISTED_COMMANDS.filter(({ isChip }) => isChip).map(({ name }) => (
              <button
                key={name}
                type="button"
                className="terminal-chip"
                onClick={() => {
                  stopSamples();
                  if (prompt.current) prompt.current.value = "";
                  void runLine(name);
                }}
              >
                {name}
              </button>
            ))}
        </div>
        <div className="terminal-input-line">
          <span className="prompt" aria-hidden="true">
            $
          </span>
          <input
            ref={prompt}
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
            onKeyDown={onKeyDown}
            onFocus={stopSamples}
            onInput={stopSamples}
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

/** Each text the prompt shows while it types an example, and for how many milliseconds. */
const SAMPLES = ["help", "whoami", "skills", "fortune"].flatMap((word): [string, number][] => {
  const partial = (length: number) => `${word.slice(0, length)}▎`;
  const letters = Array.from(word, (_, index) => index + 1);
  return [
    ...letters.map((length): [string, number] => [partial(length), length < word.length ? 110 : 1200]),
    [word, 500],
    ...letters.map((length): [string, number] => [partial(word.length - length), length < word.length ? 55 : 650]),
  ];
});

/** Types examples into the empty prompt until the visitor first uses it. Returns what ends that. */
function useSamples(prompt: RefObject<HTMLInputElement | null>): () => void {
  const timer = useRef(0);
  const isDone = useRef(false);

  useEffect(() => {
    if (isDone.current || matches("reducedMotion")) return;
    const show = (index: number) => {
      const [text, duration] = SAMPLES[index % SAMPLES.length] ?? ["", 0];
      if (prompt.current) prompt.current.placeholder = text;
      timer.current = window.setTimeout(show, duration, index + 1);
    };
    timer.current = window.setTimeout(show, 600, 0);
    return () => window.clearTimeout(timer.current);
  }, [prompt]);

  return () => {
    if (isDone.current) return;
    isDone.current = true;
    window.clearTimeout(timer.current);
    if (prompt.current) prompt.current.placeholder = "Type 'help' to see commands...";
  };
}
