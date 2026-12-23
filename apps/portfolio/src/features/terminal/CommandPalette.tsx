import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { currentSection, navigate } from "@/app/route";
import { type Passage, PASSAGES } from "@/content/search-index";
import { hasOpenLayer, pushLayer, removeLayer, restoreFocus } from "@/lib/layers";
import { matches } from "@/lib/media";
import { type Command, findCommand, LISTED_COMMANDS } from "./commands";
import { runLine } from "./shell";

/** So that a common word does not fill the list. */
const MAX_PASSAGES = 6;
const CONTEXT_LENGTH = 55;

interface Result {
  label: string;
  detail: string;
  command?: Command;
  passage?: Passage;
}

/** The text around the word, or the start of a text that does not have it. */
function excerpt(text: string, word: string): string {
  const at = text.toLowerCase().indexOf(word);
  if (at < 0) return text.length > 120 ? `${text.slice(0, 117)}...` : text;
  const from = Math.max(0, at - CONTEXT_LENGTH);
  const to = Math.min(text.length, at + word.length + CONTEXT_LENGTH);
  return `${from > 0 ? "..." : ""}${text.slice(from, to).trim()}${to < text.length ? "..." : ""}`;
}

/** Sorted by how early `word` is in the name of each. What has it elsewhere comes last. */
function rank<T>(items: readonly T[], word: string, nameOf: (item: T) => string, textOf: (item: T) => string): T[] {
  const place = (item: T) => {
    const index = nameOf(item).toLowerCase().indexOf(word);
    return index < 0 ? Infinity : index;
  };
  return items
    .filter((item) => place(item) < Infinity || textOf(item).toLowerCase().includes(word))
    .sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
}

/** Commands come before what the page says. The rest of a line is the command's, so only its first word counts. */
function search(line: string): Result[] {
  const [word = ""] = line.trim().toLowerCase().split(/\s+/);
  const commands = rank(
    LISTED_COMMANDS,
    word,
    ({ name }) => name,
    ({ summary }) => summary,
  ).map((command) => ({ command, label: command.usage, detail: command.summary }));
  if (!word) return commands;
  const inTitle = PASSAGES.filter(({ title }) => title.toLowerCase().includes(word));
  const inText = PASSAGES.filter((passage) => !inTitle.includes(passage) && passage.text.toLowerCase().includes(word));
  const passages = [...inTitle, ...inText]
    .slice(0, MAX_PASSAGES)
    .map((passage) => ({ passage, label: passage.title, detail: excerpt(passage.text, word) }));
  return [...commands, ...passages];
}

/** Moves the keyboard there as well as the page. */
function goToPassage({ section, anchor }: Passage): void {
  navigate(section, () => {
    const element = anchor && document.getElementById(anchor);
    if (!element) return;
    element.tabIndex = -1;
    // A closed group opens when it is focused, which has to be done before the page scrolls.
    flushSync(() => element.focus({ preventScroll: true }));
    element.scrollIntoView({ block: "start", behavior: matches("reducedMotion") ? "auto" : "smooth" });
  });
}

/** Ctrl+K: every command of the terminal, and what the page says, from anywhere. */
export function CommandPalette() {
  const [isOpen, setIsOpen] = useState(false);
  /** It fades out, so it stays on the page after the first use. */
  const [wasUsed, setWasUsed] = useState(false);
  const [line, setLine] = useState("");
  const [index, setIndex] = useState(0);
  const palette = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const active = useRef<HTMLLIElement>(null);
  const results = wasUsed ? search(line) : [];

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (isOpen) setIsOpen(false);
      else if (!hasOpenLayer()) {
        setLine("");
        setIndex(0);
        setWasUsed(true);
        setIsOpen(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);

  useEffect(() => {
    const element = palette.current;
    if (!isOpen || !element) return;
    const opener = document.activeElement;
    document.body.classList.add("cmd-palette-open");
    pushLayer(element, () => setIsOpen(false));
    field.current?.focus();
    return () => {
      document.body.classList.remove("cmd-palette-open");
      removeLayer(element);
      restoreFocus(opener);
    };
  }, [isOpen]);

  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [index, line]);

  function onFieldKeyDown(event: KeyboardEvent) {
    const count = results.length || 1;
    if (event.key === "Enter") choose(results[index]);
    else if (event.key === "ArrowDown") setIndex((index + 1) % count);
    else if (event.key === "ArrowUp") setIndex((index - 1 + count) % count);
    else return;
    event.preventDefault();
  }

  function choose(result: Result | undefined) {
    const typed = line.trim();
    const chosen = result?.command && !/\s/.test(typed) ? result.command.name : typed;
    if (!chosen && !result) return;
    // Now, so that focus has gone back before what follows moves it on.
    flushSync(() => setIsOpen(false));
    if (result?.passage) {
      goToPassage(result.passage);
      return;
    }
    const [word = ""] = chosen.split(/\s+/);
    const command = findCommand(word);
    const run = () => void runLine(chosen);
    // What it says shows in the terminal.
    if (command && !command.leads && currentSection() !== "about") navigate("about", run);
    else run();
  }

  if (!wasUsed) return null;
  return (
    <div className="cmd-palette" ref={palette} hidden={!isOpen}>
      <div className="cmd-palette-backdrop" onClick={() => setIsOpen(false)} />
      <div className="cmd-palette-box" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="cmd-palette-field">
          <span className="cmd-palette-prompt" aria-hidden="true">
            $
          </span>
          <input
            ref={field}
            type="text"
            className="cmd-palette-input"
            id="cmd-palette-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={results.length ? `cmd-palette-item-${index}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Run a command..."
            aria-label="Run a command"
            value={line}
            onChange={({ target: { value } }) => {
              setLine(value);
              if (index >= search(value).length) setIndex(0);
            }}
            onKeyDown={onFieldKeyDown}
          />
        </div>
        <ul className="cmd-palette-list" id="cmd-palette-list" role="listbox" aria-label="Commands">
          {results.map((result, place) => (
            <li
              key={place}
              ref={place === index ? active : null}
              className={`cmd-palette-item${place === index ? " is-active" : ""}${result.passage ? " cmd-palette-item--content" : ""}`}
              id={`cmd-palette-item-${place}`}
              role="option"
              aria-selected={place === index}
              onClick={() => choose(result)}
            >
              <span className="cmd-palette-name">{result.label}</span>
              <span className="cmd-palette-summary">{result.detail}</span>
              {result.passage && <span className="cmd-palette-kind">in {result.passage.section}</span>}
            </li>
          ))}
          {!results.length && <li className="cmd-palette-empty">No matching command or content</li>}
        </ul>
        <p className="cmd-palette-hint">
          <kbd>↑</kbd>
          <kbd>↓</kbd> navigate · <kbd>Enter</kbd> run · <kbd>Esc</kbd> close
        </p>
      </div>
    </div>
  );
}
