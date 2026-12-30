import { useCallback, useState } from "react";
import { resolveLocalTimeZone } from "@/engines/cron/cron.ts";
import { START } from "@/engines/regex/presets.ts";
import { normalizeFlags } from "@/engines/regex/regex.ts";
import { currentHash, dropSearch, showHash, useAddress } from "@/shell/address.ts";
import { readStored, textOr, writeStored } from "@/shell/storage.ts";

export type CronTab = "cron" | "regex";

export interface CronState {
  tab: CronTab;
  expr: string;
  /** Empty for the visitor's own time zone. */
  zone: string;
  pattern: string;
  flags: string;
  text: string;
}

/** The page as a first visit sees it. */
export const FIRST_VISIT: CronState = {
  tab: "cron",
  expr: "*/15 9-17 * * 1-5",
  zone: "",
  pattern: START.pattern,
  flags: START.flags,
  text: START.text,
};

const KEY = "rj-inspector:state";
/** A longer text would make a link that chats and mail programs cut off. */
const LONGEST_SHARED_TEXT = 2000;

const isTab = (value: unknown): value is CronTab => value === "cron" || value === "regex";

export function isZone(zone: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat("en-US", { timeZone: zone }));
  } catch {
    return false;
  }
}

/** What this browser saved. The names are the ones the page has always saved under. */
export function readSaved(): CronState {
  const saved = readStored(KEY);
  const zone = textOr(saved.cronZone, "");
  return {
    tab: isTab(saved.activeTab) ? saved.activeTab : FIRST_VISIT.tab,
    expr: textOr(saved.cronExpr, FIRST_VISIT.expr),
    zone: zone && isZone(zone) ? zone : "",
    pattern: textOr(saved.regexPattern, FIRST_VISIT.pattern),
    flags: normalizeFlags(textOr(saved.regexFlags, FIRST_VISIT.flags)),
    text: textOr(saved.regexText, FIRST_VISIT.text),
  };
}

function save({ tab, expr, zone, pattern, flags, text }: CronState): void {
  writeStored(KEY, {
    activeTab: tab,
    cronExpr: expr,
    regexPattern: pattern,
    regexFlags: flags,
    regexText: text,
    ...(zone && { cronZone: zone }),
  });
}

/** What a link says, over what was saved. */
export function readLink(search: string, hash: string, saved: CronState): CronState {
  const params = new URLSearchParams(search);
  // An empty one is a link cut short, so what was saved stands.
  const expr = params.get("expr") || null;
  const pattern = params.get("pattern") || null;
  const zone = params.get("tz") ?? "";
  const linkedTab = expr ? "cron" : pattern ? "regex" : null;
  return {
    tab: isTab(hash) ? hash : (linkedTab ?? saved.tab),
    expr: expr ?? saved.expr,
    zone: zone && isZone(zone) ? zone : saved.zone,
    pattern: pattern ?? saved.pattern,
    flags: params.has("flags") ? normalizeFlags(params.get("flags") ?? "") : saved.flags,
    text: params.get("text") ?? saved.text,
  };
}

export const isTooLongToShare = ({ tab, text }: CronState) => tab === "regex" && text.length >= LONGEST_SHARED_TEXT;

/** The link to what is on the page: the open view, and what is typed in it. */
export function writeLink(state: CronState, base: string): string {
  const { tab, expr, zone, pattern, flags, text } = state;
  const url = new URL(base);
  url.search = "";
  if (tab === "cron") {
    url.searchParams.set("expr", expr.trim());
    if (zone) url.searchParams.set("tz", zone);
  } else {
    url.searchParams.set("pattern", pattern);
    url.searchParams.set("flags", flags);
    if (!isTooLongToShare(state)) url.searchParams.set("text", text);
  }
  url.hash = tab;
  return url.toString();
}

export function useCronState() {
  const [state, setState] = useState(FIRST_VISIT);
  const [isAboutOpen, setIsAboutOpen] = useState(false);

  useAddress(
    () => {
      const opened = readLink(window.location.search, currentHash(), readSaved());
      setState(opened);
      if (currentHash() === "about") setIsAboutOpen(true);
      else showHash(opened.tab);
    },
    (hash) => {
      if (hash === "about") setIsAboutOpen(true);
      else if (isTab(hash)) setState((state) => ({ ...state, tab: hash }));
    },
  );

  /** A change the visitor makes: it is saved, and a shared link's settings leave the address. */
  const change = useCallback((next: Partial<CronState>) => {
    setState((state) => {
      const changed = { ...state, ...next };
      save(changed);
      return changed;
    });
    if (next.tab) showHash(next.tab);
    else dropSearch();
  }, []);

  const setAbout = useCallback(
    (isOpen: boolean) => {
      setIsAboutOpen(isOpen);
      showHash(isOpen ? "about" : state.tab);
    },
    [state.tab],
  );

  return { state, change, isAboutOpen, setAbout };
}

/** The visitor's zone by name, or the one they chose. */
export const zoneName = (zone: string): string => zone || resolveLocalTimeZone();
