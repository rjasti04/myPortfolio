/**
 * How the tabs ask for data. Every query key starts with its tab's name, so that the header
 * can say when the open tab was updated, and Refresh asks again for that tab alone.
 *
 * A windowed tab puts the window in its key (`windowKey`): an answer for another window is
 * another query's, so pressing 1 year and then 7 days never paints the year's figures under
 * the 7 days button. Do not use `placeholderData: keepPreviousData` across windows.
 */
import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type { Tab } from "@/domain/permissions";
import { type ReportWindow, toWindowQuery } from "@/domain/window";

/** `[tab, …parts]`: the key of one of a tab's queries. */
export const tabKey = (tab: Tab, ...parts: unknown[]): QueryKey => [tab, ...parts];

/** The window, as a key part and as the query string the route takes: `days=30`. */
export const windowKey = (window: ReportWindow): string => toWindowQuery(window);

/** When the open tab's shown data last arrived, or 0 before any has. */
export function useUpdatedAt(tab: Tab | null): number {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const subscribe = useCallback((onChange: () => void) => cache.subscribe(onChange), [cache]);
  const read = useCallback(() => {
    if (!tab) return 0;
    let at = 0;
    for (const query of cache.findAll({ queryKey: [tab], type: "active" })) {
      at = Math.max(at, query.state.dataUpdatedAt);
    }
    return at;
  }, [cache, tab]);
  return useSyncExternalStore(subscribe, read, read);
}

/** Asks again for what the open tab shows. Throws the first failure. */
export function useRefreshTab(tab: Tab | null): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    if (!tab) return;
    await client.refetchQueries({ queryKey: [tab], type: "active" }, { throwOnError: true });
  }, [client, tab]);
}
