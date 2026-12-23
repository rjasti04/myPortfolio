/** The visitor's own named themes. They stay in this browser: saving one needs no account. */
import { readStorage, writeStorage } from "@/lib/storage";
import { type Colors, readColors } from "./palette";

const KEY = "rj_theme_library";
/** As many chips as still fit the panel. */
export const LIBRARY_LIMIT = 12;
export const NAME_MAX = 24;

export interface SavedTheme {
  id: string;
  name: string;
  raw: Colors;
}

/** Oldest first. An entry that was edited into something else is left out. */
export function readLibrary(): SavedTheme[] {
  try {
    const entries: unknown = JSON.parse(readStorage(KEY) ?? "[]");
    if (!Array.isArray(entries)) return [];
    return (entries as (SavedTheme | null)[])
      .filter((entry): entry is SavedTheme => typeof entry?.name === "string" && readColors(entry.raw) !== null)
      .slice(0, LIBRARY_LIMIT);
  } catch {
    return [];
  }
}

const write = (themes: SavedTheme[]) => writeStorage(KEY, JSON.stringify(themes));

export const cleanName = (name: string): string => name.trim().slice(0, NAME_MAX);

export function findByName(themes: SavedTheme[], name: string): SavedTheme | undefined {
  const wanted = cleanName(name).toLowerCase();
  return themes.find((theme) => theme.name.toLowerCase() === wanted);
}

export type SaveResult = { theme: SavedTheme; isUpdate: boolean } | { refused: "empty" | "full" | "storage" };

let sequence = 0;

/** Saves under a name, or updates the theme that has it. */
export function saveTheme(name: string, raw: Colors): SaveResult {
  const clean = cleanName(name);
  if (!clean) return { refused: "empty" };
  const themes = readLibrary();
  const existing = findByName(themes, clean);
  if (!existing && themes.length >= LIBRARY_LIMIT) return { refused: "full" };

  const id = existing?.id ?? `t${Date.now().toString(36)}${(++sequence).toString(36)}`;
  const theme = { id, name: clean, raw };
  const next = existing ? themes.map((entry) => (entry === existing ? theme : entry)) : [...themes, theme];
  return write(next) ? { theme, isUpdate: existing !== undefined } : { refused: "storage" };
}

export function deleteTheme(id: string): void {
  write(readLibrary().filter((theme) => theme.id !== id));
}
