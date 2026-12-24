import { useQuery } from "@tanstack/react-query";
import { Pause, Pencil, Play, Plus, RotateCw, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { discoveryQuery, searchesQuery, sponsorStatusQuery } from "@/api/queries";
import { useDeleteSearch, usePollNow, useUpdateSearch } from "@/api/searches";
import type { DiscoveryStatus, Search, SearchDiscovery } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import type { Tone } from "@/domain/labels";
import {
  ACTION_LABELS,
  ADD_SEARCH,
  AUTO_QUEUE,
  addBoardLabel,
  BOARDS,
  canPollNow,
  deleteQuestion,
  describeCriteria,
  DONE,
  LABELS,
  lastMatched,
  NO_SEARCHES,
  NOTE,
  pollingOf,
  pollNowText,
  SEARCHES_TITLE,
  sponsorDataMissing,
  stateOf,
  statusesOf,
} from "@/domain/searches";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Note } from "@/ui/Note";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Empty, Failure, Loading, Message, OutOfDate } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { SearchForm } from "./SearchForm";
import { Watched } from "./Watched";

const LIST_TITLE = "searches-title";
const titleOf = (id: string) => `search-${id}`;
const editOf = (id: string) => `search-${id}-edit`;

/** The labels' tones, as the tags draw them. Each tag says its state in words as well. */
const tagTone = (tone: Tone) =>
  tone === "ok" ? "good" : tone === "warn" ? "you" : tone === "danger" ? "bad" : "plain";

const isDenied = (error: unknown) => error instanceof HunterError && error.isDenied;

type FocusLater = ReturnType<typeof useFocusLater>;

/**
 * Searches, ported from `frontend/js/hunter/hunter-searches.js`: the saved searches in words with their
 * polling status, "New search", and the companies Hunter watches. The polling status and the
 * sponsor data are waited for, but either may fail without taking the searches with it.
 */
export default function Searches() {
  const searches = useQuery(searchesQuery);
  const discovery = useQuery(discoveryQuery);
  const sponsors = useQuery(sponsorStatusQuery);
  const isReady = searches.data !== undefined && !discovery.isPending && !sponsors.isPending;
  const status = discovery.data ?? null;

  return (
    <>
      <PageHead name="Searches" title="Searches" />
      <Note name="searches">{NOTE}</Note>
      <OutOfDate queries={[searches, discovery]} />
      <div className="mt-5 grid gap-5">
        {isReady ? (
          <>
            <SavedSearches
              items={searches.data}
              discovery={status}
              // A failed sponsor status only drops the note.
              isSponsorMissing={sponsorDataMissing(sponsors.data)}
            />
            <Watched boards={status ? (status.known_boards ?? []) : null} />
          </>
        ) : (
          <Panel title={SEARCHES_TITLE} id="searches">
            {searches.error ? (
              <Failure
                what="Your saved searches could not be loaded."
                error={searches.error}
                onRetry={() => void searches.refetch()}
              />
            ) : (
              <Loading label="Loading your searches…" rows={3} />
            )}
          </Panel>
        )}
      </div>
    </>
  );
}

interface Shared {
  searchApi: DiscoveryStatus["search_api"] | null;
  isSponsorMissing: boolean;
  focusLater: FocusLater;
}

function SavedSearches({
  items,
  discovery,
  isSponsorMissing,
}: {
  items: Search[];
  discovery: DiscoveryStatus | null;
  isSponsorMissing: boolean;
}) {
  const focusLater = useFocusLater();
  const statuses = statusesOf(discovery);
  const shared: Shared = { searchApi: discovery?.search_api ?? null, isSponsorMissing, focusLater };
  const [isNewOpen, setIsNewOpen] = useState(false);
  // A new key empties the form once its search is saved.
  const [formKey, setFormKey] = useState(0);
  const [toName, setToName] = useState(0);
  const details = useRef<HTMLDetailsElement>(null);

  // A search just saved takes the focus once its row is drawn; until then, the list's title.
  const [toNew, setToNew] = useState<string | null>(null);
  useEffect(() => {
    if (!toNew) return;
    const row = document.getElementById(titleOf(toNew));
    (row ?? document.getElementById(LIST_TITLE))?.focus();
    if (row) setToNew(null);
  }, [toNew, items]);

  // "Add a search" opens New search at its name.
  useEffect(() => {
    if (toName) details.current?.querySelector<HTMLElement>('[name="name"]')?.focus();
  }, [toName]);

  const addSearch = () => {
    setIsNewOpen(true);
    setToName((count) => count + 1);
  };

  return (
    <Panel title={SEARCHES_TITLE} id="searches" count={items.length}>
      {items.length ? (
        <ul>
          {items.map((search) => (
            <SearchItem key={search.id} search={search} status={statuses?.get(String(search.id)) ?? null} {...shared} />
          ))}
        </ul>
      ) : (
        <Empty
          title={NO_SEARCHES}
          action={
            <Button icon={Plus} onClick={addSearch}>
              {ADD_SEARCH}
            </Button>
          }
        />
      )}
      {/* New search follows the list, closed until asked for. */}
      <details
        ref={details}
        open={isNewOpen}
        onToggle={(event) => setIsNewOpen(event.currentTarget.open)}
        className="border-t border-line px-4 py-3 sm:px-5"
      >
        <summary className="flex min-h-9 w-fit items-center gap-2 rounded font-semibold text-brand-text pointer-coarse:min-h-11">
          <Plus aria-hidden size={16} />
          {LABELS.newSearch}
        </summary>
        <div className="mt-3">
          <SearchForm
            key={formKey}
            search={null}
            searchApi={shared.searchApi}
            isSponsorMissing={isSponsorMissing}
            onDone={(saved) => {
              setIsNewOpen(false);
              setFormKey((count) => count + 1);
              if (saved) setToNew(saved.id);
            }}
          />
        </div>
      </details>
    </Panel>
  );
}

/** One saved search, in words, or its editor in its place. */
function SearchItem({
  search,
  status,
  searchApi,
  isSponsorMissing,
  focusLater,
}: Shared & { search: Search; status: SearchDiscovery | null }) {
  const [editAt, setEditAt] = useState<"name" | "boards" | null>(null);
  const back = () => {
    setEditAt(null);
    focusLater(editOf(search.id), titleOf(search.id));
  };

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      {editAt ? (
        <SearchForm
          search={search}
          searchApi={searchApi}
          isSponsorMissing={isSponsorMissing}
          focusAt={editAt}
          onDone={back}
          onCancel={back}
        />
      ) : (
        <SearchView search={search} status={status} focusLater={focusLater} onEdit={setEditAt} />
      )}
    </li>
  );
}

function SearchView({
  search,
  status,
  focusLater,
  onEdit,
}: {
  search: Search;
  status: SearchDiscovery | null;
  focusLater: FocusLater;
  onEdit: (at: "name" | "boards") => void;
}) {
  const { name } = search;
  const isPaused = Boolean(search.paused_at);
  const state = stateOf(search);
  const polling = pollingOf(search, status);
  const polls = usePollNow();
  const updating = useUpdateSearch();
  const removing = useDeleteSearch();
  const ask = useAsk();
  const notify = useNotify();
  const [said, setSaid] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const fail = (error: unknown) => {
    if (!isDenied(error)) setSaid({ tone: "error", text: messageOf(error) });
  };

  const pollNow = async () => {
    if (polls.isPending) return;
    setSaid(null);
    try {
      const answer = await polls.mutateAsync(search.id);
      const text = pollNowText(name, answer?.next_poll_at);
      setSaid({ tone: "ok", text });
      notify({ text });
    } catch (error) {
      fail(error);
    }
  };

  const pause = async () => {
    if (updating.isPending) return;
    setSaid(null);
    try {
      await updating.mutateAsync({ id: search.id, change: { paused: !isPaused } });
      notify({ text: isPaused ? DONE.resumed(name) : DONE.paused(name) });
    } catch (error) {
      fail(error);
    }
  };

  const remove = async () => {
    if (removing.isPending) return;
    setSaid(null);
    if (!(await ask(deleteQuestion(name)))) return;
    try {
      await removing.mutateAsync(search.id);
      notify({ text: DONE.deleted(name) });
      focusLater(LIST_TITLE);
    } catch (error) {
      fail(error);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 id={titleOf(search.id)} tabIndex={-1} className="font-bold">
            {name}
          </h3>
          <p className="text-sm">{describeCriteria(search.criteria)}</p>
          <p className="text-sm text-soft">{lastMatched(search)}</p>
        </div>
        <p className="flex flex-wrap gap-1.5">
          <Tag tone={tagTone(state.tone)}>{state.text}</Tag>
          {search.auto_queue && <Tag>{AUTO_QUEUE}</Tag>}
        </p>
      </div>
      <div className="mt-2">
        {polling.hasNoBoards ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-sm text-soft">{polling.text}</p>
            <Button look="quiet" icon={Plus} aria-label={addBoardLabel(name)} onClick={() => onEdit("boards")}>
              {BOARDS.add}
            </Button>
          </div>
        ) : (
          <>
            <ul aria-label={`Polling status of ${name}`} className="flex flex-wrap gap-1.5">
              {polling.chips.map((chip) => (
                <li key={chip.text}>
                  <Tag tone={tagTone(chip.tone)}>
                    {chip.isError && <TriangleAlert aria-hidden size={12} className="mr-1 inline align-[-1px]" />}
                    {chip.text}
                  </Tag>
                </li>
              ))}
            </ul>
            {polling.help && <p className="mt-1 text-sm text-soft">{polling.help}</p>}
          </>
        )}
      </div>
      <div className="mt-2 -ml-3 flex flex-wrap items-center gap-x-1 gap-y-1">
        {canPollNow(search, status) && (
          <Button
            look="quiet"
            icon={RotateCw}
            aria-label={ACTION_LABELS.poll(name)}
            isBusy={polls.isPending}
            onClick={() => void pollNow()}
          >
            Poll now
          </Button>
        )}
        <Button
          look="quiet"
          icon={isPaused ? Play : Pause}
          aria-label={ACTION_LABELS.pause(name, isPaused)}
          isBusy={updating.isPending}
          onClick={() => void pause()}
        >
          {isPaused ? "Resume" : "Pause"}
        </Button>
        <Button
          id={editOf(search.id)}
          look="quiet"
          icon={Pencil}
          aria-label={ACTION_LABELS.edit(name)}
          onClick={() => onEdit("name")}
        >
          Edit
        </Button>
        <Button
          look="quiet"
          icon={Trash2}
          className="text-bad-text hover:bg-bad-tint"
          aria-label={ACTION_LABELS.delete(name)}
          isBusy={removing.isPending}
          onClick={() => void remove()}
        >
          Delete
        </Button>
      </div>
      {said && (
        <div className="mt-2">
          <Message tone={said.tone}>{said.text}</Message>
        </div>
      )}
    </>
  );
}
