import { useCallback, useEffect, useState } from "react";
import { currentHash, showHash, useAddress } from "@/shell/address.ts";
import { notify } from "@/shell/notes.tsx";
import { readStored, readText, writeStored, writeText } from "@/shell/storage.ts";
import { SAMPLE_LEFT, SAMPLE_PATCH, SAMPLE_RIGHT } from "./samples.ts";

export type DiffTab = "compare" | "patch";
const TABS: readonly string[] = ["compare", "patch"] satisfies DiffTab[];

/** What is kept in this browser. The texts are not in here: they have a switch of their own. */
export interface Kept {
  tab: DiffTab;
  ignoreWhitespace: boolean;
  trimTrailing: boolean;
  ignoreCase: boolean;
  ignoreBlankLines: boolean;
  wraps: boolean;
  /** One list, on a screen wide enough for two sides. */
  isList: boolean;
  remembers: boolean;
}

export type IgnoreOption = "ignoreWhitespace" | "trimTrailing" | "ignoreCase" | "ignoreBlankLines";

/** One of the two sides, with the name of the file it came from. */
export interface Text {
  text: string;
  name: string;
}

export interface Texts {
  left: Text;
  right: Text;
}

export const FIRST_VISIT: Kept = {
  tab: "compare",
  ignoreWhitespace: false,
  trimTrailing: false,
  ignoreCase: false,
  ignoreBlankLines: false,
  wraps: true,
  isList: false,
  remembers: false,
};

export const EXAMPLE: Texts = { left: { text: SAMPLE_LEFT, name: "" }, right: { text: SAMPLE_RIGHT, name: "" } };
export const NOTHING: Texts = { left: { text: "", name: "" }, right: { text: "", name: "" } };

const KEY = "rj-diff:preferences";
const TEXT_KEYS = { left: "rj-diff:left", right: "rj-diff:right" };
/** The names the page before this one stored them under. */
const STORED_AS: Record<IgnoreOption, string> = {
  ignoreWhitespace: "opt-ignore-whitespace",
  trimTrailing: "opt-trim-trailing",
  ignoreCase: "opt-ignore-case",
  ignoreBlankLines: "opt-ignore-blank",
};
const IGNORE = Object.keys(STORED_AS) as IgnoreOption[];

/** Reads what this page keeps, and what the one before it kept under the same names. */
export function readSaved(): Kept {
  const stored = readStored(KEY);
  const kept = { ...FIRST_VISIT };
  for (const option of IGNORE) {
    const value = stored[STORED_AS[option]] ?? stored[option];
    if (typeof value === "boolean") kept[option] = value;
  }
  if (TABS.includes(stored.tab as string)) kept.tab = stored.tab as DiffTab;
  kept.wraps = stored.wrap !== false;
  kept.isList = stored.view === "unified";
  kept.remembers = stored.remember === true;
  return kept;
}

function save({ tab, wraps, isList, remembers, ...options }: Kept): void {
  const stored = Object.fromEntries(IGNORE.map((option) => [STORED_AS[option], options[option]]));
  const view = isList ? "unified" : "split";
  writeStored(KEY, { ...readStored(KEY), ...stored, tab, wrap: wraps, view, remember: remembers });
}

/** Both sides, where the visitor asked for them to be kept. */
export function readTexts(): Texts | null {
  const isKept = readStored(KEY).remember === true;
  const [left, right] = [readText(TEXT_KEYS.left), readText(TEXT_KEYS.right)];
  if (isKept && (left || right)) return { left: { text: left, name: "" }, right: { text: right, name: "" } };
  // Settings that lost their switch must not leave what was pasted behind.
  if (!isKept) forgetTexts();
  return null;
}

function forgetTexts(): void {
  writeText(TEXT_KEYS.left, "");
  writeText(TEXT_KEYS.right, "");
}

export const isExample = ({ left, right }: Texts) => left.text === SAMPLE_LEFT && right.text === SAMPLE_RIGHT;
export const isNothing = ({ left, right }: Texts) => !left.text && !right.text;

interface DiffPageState {
  kept: Kept;
  texts: Texts;
  /** The texts are being typed or pasted, and are not drawn side by side. */
  isEditing: boolean;
  patch: string;
}

const FIRST_STATE: DiffPageState = { kept: FIRST_VISIT, texts: EXAMPLE, isEditing: false, patch: SAMPLE_PATCH };

export function useDiffPage() {
  const [state, setState] = useState(FIRST_STATE);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const { kept, texts } = state;

  useAddress(
    () => {
      const saved = readSaved();
      const hash = currentHash();
      const tab = TABS.includes(hash) ? (hash as DiffTab) : saved.tab;
      setState((state) => ({ ...state, kept: { ...saved, tab }, texts: readTexts() ?? state.texts }));
      if (hash === "about") setIsAboutOpen(true);
      else showHash(tab);
    },
    (hash) => {
      if (hash === "about") setIsAboutOpen(true);
      else if (TABS.includes(hash)) change({ tab: hash as DiffTab });
    },
  );

  // Kept as they are typed, a moment later: a long text takes a while to write.
  const { remembers } = kept;
  useEffect(() => {
    if (!remembers) return;
    const write = () => {
      const { left, right } = isExample(texts) ? NOTHING : texts;
      const isKept = writeText(TEXT_KEYS.left, left.text) && writeText(TEXT_KEYS.right, right.text);
      if (!isKept) notify("These texts are too large for this browser to remember.");
    };
    const timer = window.setTimeout(write, 300);
    const now = () => {
      window.clearTimeout(timer);
      write();
    };
    window.addEventListener("pagehide", now);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", now);
    };
  }, [remembers, texts]);

  const change = useCallback((next: Partial<Kept>) => {
    setState((state) => {
      const kept = { ...state.kept, ...next };
      save(kept);
      return { ...state, kept };
    });
    if (next.tab) showHash(next.tab);
    // Switched off, what was kept goes at once.
    if (next.remembers === false) forgetTexts();
  }, []);

  const setTexts = useCallback((texts: Texts) => setState((state) => ({ ...state, texts })), []);
  const setEditing = useCallback((isEditing: boolean) => setState((state) => ({ ...state, isEditing })), []);
  const setPatch = useCallback((patch: string) => setState((state) => ({ ...state, patch })), []);

  /** Puts other texts in the place of these, says so, and offers the way back. */
  const replaceTexts = (next: Partial<Texts>, isEditing: boolean, says: string) => {
    const { texts, isEditing: wasEditing, kept } = state;
    setState((state) => ({ ...state, texts: { ...texts, ...next }, isEditing }));
    notify(says, () => {
      setState((state) => ({ ...state, texts, isEditing: wasEditing }));
      if (kept.tab !== "compare") change({ tab: kept.tab });
    });
  };

  const setAbout = (isOpen: boolean) => {
    setIsAboutOpen(isOpen);
    showHash(isOpen ? "about" : kept.tab);
  };

  return { state, change, setTexts, setEditing, setPatch, replaceTexts, isAboutOpen, setAbout };
}

export type DiffPage = ReturnType<typeof useDiffPage>;
