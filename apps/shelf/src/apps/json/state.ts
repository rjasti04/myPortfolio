import { useCallback, useEffect, useState } from "react";
import { addStep, INDENTS, NEW_STEPS, type IndentName, type Recipe, type Step } from "@/engines/json/recipe.ts";
import { readRecipe, writeRecipe } from "@/engines/json/share.ts";
import { currentHash, dropSearch, showHash, useAddress } from "@/shell/address.ts";
import { notify } from "@/shell/notes.tsx";
import { readStored, writeStored, writeText } from "@/shell/storage.ts";
import { OTHER_SAMPLE, SAMPLE } from "./samples.ts";

export type Dialect = "jsonpath" | "dot";

export interface SavedRecipe {
  name: string;
  recipe: Recipe;
}

const recipeOf = (...steps: Step[]): Recipe => ({ reads: "auto", delimiter: "auto", infersTypes: true, steps });
const { repair, query, sort, format, minify, yaml, typescript, compare } = NEW_STEPS;
const EXAMPLE: Step = { ...query, expression: "members.filter(price > 50)" };

/** What the page offers before the visitor saves one. */
export const READY_MADE: readonly SavedRecipe[] = [
  { name: "API reply to types", recipe: recipeOf(repair, EXAMPLE, typescript) },
  { name: "CSV to tidy JSON", recipe: recipeOf(sort, format) },
  { name: "Minify for an env var", recipe: recipeOf(repair, minify) },
];

/** What is kept in this browser. The document is not in here: it has a switch of its own. */
export interface Kept {
  recipe: Recipe;
  saved: SavedRecipe[];
  dialect: Dialect;
  remembers: boolean;
}

export const FIRST_VISIT: Kept = {
  recipe: READY_MADE[0]!.recipe,
  saved: [],
  dialect: "jsonpath",
  remembers: false,
};

const KEY = "rj-json:preferences";
/** How many recipes one browser keeps, and how long a name may be. */
const MOST_SAVED = 50;
export const LONGEST_NAME = 60;

/** An empty recipe is written as an empty text, which a link never holds. */
const readKept = (text: string): Recipe | null => (text === "" ? recipeOf() : readRecipe(text));

/** The steps that do what a tab of the page before this one did, with the settings it had stored. */
export function recipeForTab(tab: unknown, stored: Record<string, unknown>): Recipe | null {
  const indent = INDENTS.find((name) => name === stored.indent) ?? ("2" satisfies IndentName);
  const tidy: Step = { ...format, indent };
  switch (tab) {
    case "format":
      return stored.sortKeys === true ? recipeOf(repair, sort, tidy) : recipeOf(repair, tidy);
    case "query":
    case "tree":
      // The example asks about the sample, and would find nothing in a document that was kept.
      return recipeOf(repair, stored.remember === true && stored.document ? query : EXAMPLE, tidy);
    case "convert":
      if (stored.convertFormat === "csv") return recipeOf(repair, NEW_STEPS.csv);
      if (stored.convertFormat === "typescript") return recipeOf(repair, typescript);
      return recipeOf(repair, yaml);
    case "compare":
      return recipeOf(repair, compare);
    default:
      return null;
  }
}

/** Reads what this page keeps, and what the one before it kept under the same name. */
export function readSaved(): Kept {
  const stored = readStored(KEY);
  const recipe = typeof stored.recipe === "string" ? readKept(stored.recipe) : recipeForTab(stored.tab, stored);
  const saved = (Array.isArray(stored.recipes) ? (stored.recipes as unknown[]) : []).flatMap((item) => {
    const { name, recipe } = (item ?? {}) as Record<string, unknown>;
    const read = typeof name === "string" && name && typeof recipe === "string" ? readKept(recipe) : null;
    return read ? [{ name: (name as string).slice(0, LONGEST_NAME), recipe: read }] : [];
  });
  return {
    recipe: recipe ?? FIRST_VISIT.recipe,
    saved: saved.slice(0, MOST_SAVED),
    dialect: stored.dialect === "dot" ? "dot" : "jsonpath",
    remembers: stored.remember === true,
  };
}

/** The document, where the visitor asked for it to be kept. */
export function readDocument(): string {
  const { remember, document } = readStored(KEY);
  return remember === true && typeof document === "string" ? document : "";
}

const save = ({ recipe, saved, dialect }: Kept) =>
  writeStored(KEY, {
    ...readStored(KEY),
    recipe: writeRecipe(recipe),
    recipes: saved.map(({ name, recipe }) => ({ name, recipe: writeRecipe(recipe) })),
    dialect,
  });

export function writeLink(recipe: Recipe, base: string): string {
  const url = new URL(base);
  url.search = writeRecipe(recipe);
  url.hash = "recipe";
  return url.toString();
}

/** What a link or an old #tab asks for, over what was kept. */
export function readLink(search: string, hash: string, kept: Kept): Kept {
  const recipe = readRecipe(search) ?? recipeForTab(hash, readStored(KEY));
  return recipe ? { ...kept, recipe } : kept;
}

/** Steps have no name of their own, and the page has to know one again after it moved. */
let lastId = 0;
const idsFor = (steps: readonly Step[]) => steps.map(() => (lastId += 1));
const FIRST_IDS = FIRST_VISIT.recipe.steps.map((_, index) => -1 - index);

export interface JsonPageState {
  kept: Kept;
  ids: number[];
  text: string;
  /** What the visitor put in to compare with. Null until then. */
  other: string | null;
  /** The tree that picks a path was asked for, by the old #tree. */
  opensTree: boolean;
}

const FIRST_STATE: JsonPageState = { kept: FIRST_VISIT, ids: FIRST_IDS, text: SAMPLE, other: null, opensTree: false };

/** The document to compare with. The sample brings its own. */
export const otherOf = ({ text, other }: JsonPageState) => other ?? (text === SAMPLE ? OTHER_SAMPLE : "");

export function useJsonPage() {
  const [state, setState] = useState(FIRST_STATE);
  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const { kept, text } = state;

  const openAt = (hash: string, search: string) => {
    const saved = readSaved();
    const opened = readLink(search, hash, saved);
    const document = readDocument();
    setState((state) => ({
      ...state,
      kept: opened,
      ids: idsFor(opened.recipe.steps),
      text: document || state.text,
      opensTree: hash === "tree",
    }));
    if (hash === "about") setIsAboutOpen(true);
    else showHash("recipe");
  };
  useAddress(
    () => openAt(currentHash(), window.location.search),
    (hash) => {
      if (hash === "about") setIsAboutOpen(true);
      else if (recipeForTab(hash, {})) openAt(hash, "");
    },
  );

  // Kept as it is typed, a moment later: a long document takes a while to write.
  const { remembers } = kept;
  useEffect(() => {
    if (!remembers) return;
    const write = () => {
      const isKept = writeStored(KEY, { ...readStored(KEY), remember: true, document: text === SAMPLE ? "" : text });
      if (!isKept) notify("This document is too large for this browser to remember.");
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
  }, [remembers, text]);

  const setText = useCallback((text: string) => setState((state) => ({ ...state, text })), []);
  const setOther = useCallback((other: string | null) => setState((state) => ({ ...state, other })), []);

  /** Changes what is kept. Steps that were added, moved or removed come with their ids. */
  const change = useCallback((next: Partial<Kept>, ids?: number[]) => {
    setState((state) => {
      const kept = { ...state.kept, ...next };
      save(kept);
      return { ...state, kept, ids: ids ?? state.ids };
    });
    if (next.recipe) dropSearch();
  }, []);

  const setSteps = useCallback(
    (steps: Step[], ids?: number[]) => change({ recipe: { ...kept.recipe, steps } }, ids),
    [change, kept.recipe],
  );

  const setRecipe = useCallback((recipe: Recipe) => change({ recipe }, idsFor(recipe.steps)), [change]);

  const setRemembers = useCallback((remembers: boolean) => {
    setState((state) => ({ ...state, kept: { ...state.kept, remembers } }));
    // Switched off, what was kept goes at once.
    const { document: _, ...rest } = readStored(KEY);
    writeStored(KEY, { ...rest, remember: remembers });
  }, []);

  /** Takes away all this page keeps in this browser. The document on the page stays where it is. */
  const forgetAll = () => {
    const { kept, ids } = state;
    const stored = readStored(KEY);
    writeText(KEY, "");
    setState((state) => ({ ...state, kept: FIRST_VISIT, ids: idsFor(FIRST_VISIT.recipe.steps) }));
    notify("Forgotten: your recipes, settings and document", () => {
      writeStored(KEY, stored);
      setState((state) => ({ ...state, kept, ids }));
    });
  };

  const add = (step: Step) => {
    const added = addStep(kept.recipe.steps, step);
    const id = (lastId += 1);
    setSteps(added.steps, state.ids.toSpliced(added.at, added.replaced ? 1 : 0, id));
    return { ...added, id };
  };

  const setAbout = useCallback((isOpen: boolean) => {
    setIsAboutOpen(isOpen);
    showHash(isOpen ? "about" : "recipe");
  }, []);

  return { state, change, setSteps, setRecipe, setText, setOther, setRemembers, forgetAll, add, isAboutOpen, setAbout };
}
