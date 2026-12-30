import { useCallback, useState } from "react";
import type { FormatId } from "@/engines/crypto/formats.ts";
import { readShare, SHARE_DEFAULTS, shareSearch, type ShareSettings } from "@/engines/crypto/share.ts";
import { currentHash, dropSearch, showHash, useAddress } from "@/shell/address.ts";
import { readStored, writeStored } from "@/shell/storage.ts";

/** The names the live page's links use. `hasher` was a view of its own, and is now in the first one. */
export type CryptoTab = "encoders" | "generators" | "jwt" | "time";

const VIEW_OF: Record<string, CryptoTab> = {
  encoders: "encoders",
  hasher: "encoders",
  generators: "generators",
  jwt: "jwt",
  time: "time",
};

const viewOf = (name: unknown): CryptoTab | null =>
  typeof name === "string" && Object.hasOwn(VIEW_OF, name) ? VIEW_OF[name]! : null;

export interface CryptoSettings extends ShareSettings {
  tab: CryptoTab;
  isUppercase: boolean;
  isSpaced: boolean;
  /** The row a link pointed out. */
  marked: FormatId | null;
}

export const FIRST_VISIT: CryptoSettings = {
  ...SHARE_DEFAULTS,
  tab: "encoders",
  isUppercase: false,
  isSpaced: false,
  marked: null,
};

const KEY = "rj-crypto:preferences";

/** What this browser saved: which view was open and how hex is written. Nothing that was typed is ever among it. */
export function readSaved(): CryptoSettings {
  const saved = readStored(KEY);
  return {
    ...FIRST_VISIT,
    tab: viewOf(saved.lastTab) ?? FIRST_VISIT.tab,
    isUppercase: saved.isUppercase === true,
    isSpaced: saved.isSpaced === true,
  };
}

const save = ({ tab, isUppercase, isSpaced }: CryptoSettings) =>
  writeStored(KEY, { lastTab: tab, isUppercase, isSpaced });

export function readLink(search: string, hash: string, saved: CryptoSettings): CryptoSettings {
  const shared = readShare(search);
  return { ...saved, ...shared, tab: viewOf(hash) ?? saved.tab, marked: shared.format ?? null };
}

export function writeLink(settings: CryptoSettings, base: string): string {
  const { format, kind, count, length, tab } = settings;
  const url = new URL(base);
  url.search = shareSearch({ format, kind, count, length });
  url.hash = tab;
  return url.toString();
}

export function useCryptoSettings() {
  const [settings, setSettings] = useState(FIRST_VISIT);
  const [isAboutOpen, setIsAboutOpen] = useState(false);

  useAddress(
    () => {
      const opened = readLink(window.location.search, currentHash(), readSaved());
      setSettings(opened);
      if (currentHash() === "about") setIsAboutOpen(true);
      else showHash(opened.tab);
    },
    (hash) => {
      const tab = viewOf(hash);
      if (hash === "about") setIsAboutOpen(true);
      else if (tab) setSettings((settings) => ({ ...settings, tab }));
    },
  );

  const change = useCallback((next: Partial<CryptoSettings>) => {
    setSettings((settings) => {
      const changed = { ...settings, ...next };
      save(changed);
      return changed;
    });
    dropSearch();
    if (next.tab) showHash(next.tab);
  }, []);

  const setAbout = useCallback(
    (isOpen: boolean) => {
      setIsAboutOpen(isOpen);
      showHash(isOpen ? "about" : settings.tab);
    },
    [settings.tab],
  );

  return { settings, change, isAboutOpen, setAbout };
}
