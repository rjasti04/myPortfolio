import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { replaceBoard, withBoard } from "@/domain/searches";
import { request } from "./client";
import { discoveryQuery, searchesQuery } from "./queries";
import type { KnownBoard, NewSearch, PollNow, Search, SearchChange } from "./types";

/**
 * Searches and the companies Hunter watches, ported from `frontend/js/hunter/hunter-searches.js`. None
 * of these asks for a step-up. Each search's polling status is on `/discovery/status`, so a
 * change to a search asks for it again.
 */

const refreshDiscovery = (client: QueryClient): Promise<unknown> =>
  client.invalidateQueries({ queryKey: discoveryQuery.queryKey });

function putSearches(client: QueryClient, change: (items: Search[]) => Search[]): void {
  client.setQueryData(searchesQuery.queryKey, (data) => (data ? { items: change(data.items) } : data));
}

/** `POST /searches`. The body is `newSearchBody()`'s. */
export function useCreateSearch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (search: NewSearch) => request<Search>("/searches", { method: "POST", json: search }),
    onSuccess: () =>
      Promise.all([client.invalidateQueries({ queryKey: searchesQuery.queryKey }), refreshDiscovery(client)]),
  });
}

/** `PATCH /searches/{id}`: what `searchChange()` found changed, or `{ paused }` for Pause and Resume. */
export function useUpdateSearch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, change }: { id: string; change: SearchChange }) =>
      request<Search>(`/searches/${encodeURIComponent(id)}`, { method: "PATCH", json: change }),
    onSuccess: (saved) => {
      putSearches(client, (items) => items.map((item) => (item.id === saved.id ? saved : item)));
      return Promise.all([client.invalidateQueries({ queryKey: searchesQuery.queryKey }), refreshDiscovery(client)]);
    },
  });
}

/** `DELETE /searches/{id}`. Jobs it found stay. */
export function useDeleteSearch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request(`/searches/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: (_, id) => {
      putSearches(client, (items) => items.filter((item) => item.id !== id));
      return refreshDiscovery(client);
    },
  });
}

/**
 * `POST /searches/{id}/poll-now`: the search's boards are checked at the worker's next turn.
 * 429 `poll_too_soon` within 10 minutes of the last. As on the old page, the polling status
 * on screen is not asked for again.
 */
export function usePollNow() {
  return useMutation({
    mutationFn: (id: string) => request<PollNow>(`/searches/${encodeURIComponent(id)}/poll-now`, { method: "POST" }),
  });
}

function putBoards(client: QueryClient, change: (boards: KnownBoard[]) => KnownBoard[]): void {
  client.setQueryData(discoveryQuery.queryKey, (data) =>
    data ? { ...data, known_boards: change(data.known_boards ?? []) } : data,
  );
}

/**
 * `POST /boards`: follow the board a careers or job link names. Nothing is opened. The new
 * one goes on top of "Companies Hunter watches", in place of an older row for the same board.
 * 422 `unknown_board` or `boards_limit`, 429 `too_many_boards`.
 */
export function useAddBoard() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (url: string) => request<KnownBoard>("/boards", { method: "POST", json: { url } }),
    onSuccess: (board) => putBoards(client, (boards) => withBoard(boards, board)),
  });
}

/** `PATCH /boards/{id}`: mute a watched company, or watch it again. */
export function useMuteBoard() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, muted }: { id: string; muted: boolean }) =>
      request<KnownBoard>(`/boards/${encodeURIComponent(id)}`, { method: "PATCH", json: { muted } }),
    onSuccess: (board) => putBoards(client, (boards) => replaceBoard(boards, board)),
  });
}
