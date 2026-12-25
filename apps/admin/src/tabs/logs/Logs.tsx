import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Filter,
  Info,
  RotateCw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { memo, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AdminError, request } from "@/api/client";
import { tabKey } from "@/api/queries";
import { LEVEL_TONES, LOG_LEVELS, LOG_SERVICES } from "@/domain/labels/logs";
import {
  appendOlder,
  backoffDelay,
  canLoadOlder,
  DEFAULT_FILTERS,
  emptyText,
  failureText,
  filtersActive,
  filtersFrom,
  filtersQuery,
  hasDetails,
  isStoreDown,
  LIVE_MS,
  lineText,
  type LogEntry,
  type LogFilters,
  type LogsPage,
  type LogsView,
  LOGS_WORDS,
  logsQuery,
  logTime,
  mergeNewer,
  QUERY_MAX,
  READING_OFFSET_PX,
  releasePending,
  SEARCH_DEBOUNCE_MS,
  type ServiceSummary,
  scopeText,
  serviceLabel,
  storeText,
  summaryFilters,
  summaryLabel,
  summaryTitle,
  viewFrom,
} from "@/domain/logs";
import { Button } from "@/ui/Button";
import { PageHead, Panel } from "@/ui/Layout";
import { Empty, Loading, Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const segment =
  "min-h-8 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-fg-soft transition-colors duration-150 hover:text-fg pointer-coarse:min-h-10 aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-fg aria-pressed:shadow-raise aria-pressed:ring-1 aria-pressed:ring-line";

type Notice = { text: string; tone: "warn" | "bad" };

/** A short line for a screen reader. Emptied first, so the same words twice ("Copied") are read twice. */
function useAnnouncer(): [string, (text: string) => void] {
  const [said, setSaid] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = useCallback((text: string) => {
    setSaid("");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid(text), 50);
  }, []);
  return [said, say];
}

/**
 * The admin page's Logs, ported from `frontend/js/admin-logs.js`. Admin only; the server asks
 * the same. Every string from a log line is React text.
 *
 * The toolbar is built once and never rebuilt, so the focus stays in the search box while the
 * rows repaint. The filters live in the address's query (replaced, never pushed). The newest
 * page is the tab's query, so Refresh and "Updated" work as on every tab; the live tail and
 * "Load older" write into it. An answer for filters or a page that has since changed is
 * dropped unpainted, and every timer goes with the tab when it closes or the session ends.
 */
export default function Logs() {
  const [params, setParams] = useSearchParams();
  const filtersText = filtersQuery(filtersFrom(params));
  const filters = useMemo(() => filtersFrom(filtersText), [filtersText]);
  const key = useMemo(() => tabKey("logs", filtersText), [filtersText]);
  const client = useQueryClient();

  const [notice, setNotice] = useState<Notice | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [isOlderBusy, setIsOlderBusy] = useState(false);
  const [said, say] = useAnnouncer();

  const input = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const firstService = useRef<HTMLButtonElement>(null);
  const ridClear = useRef<HTMLButtonElement>(null);
  const pendingButton = useRef<HTMLButtonElement>(null);
  const olderButton = useRef<HTMLButtonElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const focusRid = useRef(false);
  const isMounted = useRef(true);
  // Every newest-page request takes the next number, and so does a change of filters. An
  // answer of the live tail or "Load older" that comes back under an older one is dropped.
  const generation = useRef(0);

  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const mine = ++generation.current;
      try {
        return viewFrom(await request<LogsPage>(`/admin/logs?${logsQuery(filters)}`, { signal }));
      } finally {
        if (mine === generation.current && isMounted.current) setNotice(null);
      }
    },
    // The rows stay, busy, while another set of filters loads, as on the old page.
    placeholderData: keepPreviousData,
    // Filters left behind are asked again when they come back, never shown from memory.
    gcTime: 0,
  });
  const view = query.isError ? undefined : query.data;
  const isFailed = query.isError && !query.isFetching;

  // What the timers and the handlers read: always this render's.
  const now = useRef({ view, key, filters, filtersText, isFetching: query.isFetching, expanded, setParams });
  useLayoutEffect(() => {
    now.current = { view, key, filters, filtersText, isFetching: query.isFetching, expanded, setParams };
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      clearTimeout(searchTimer.current);
    };
  }, []);

  /** Open drawers of rows still shown, and a list scrolled away from its top, mean "reading". */
  const isReading = useCallback((open: ReadonlySet<string> = now.current.expanded) => {
    const shown = now.current.view?.entries ?? [];
    return (region.current?.scrollTop ?? 0) > READING_OFFSET_PX || shown.some((entry) => open.has(entry.id));
  }, []);

  const apply = useCallback(
    (patch: Partial<LogFilters>) => {
      clearTimeout(searchTimer.current);
      const current = now.current;
      // Text typed but not yet searched goes with the click that interrupted it.
      const typed = (input.current?.value ?? current.filters.query).trim().slice(0, QUERY_MAX);
      const next = { ...current.filters, query: typed, ...patch };
      generation.current += 1;
      setExpanded(new Set());
      const text = filtersQuery(next);
      if (text === current.filtersText) void client.refetchQueries({ queryKey: current.key, exact: true });
      else current.setParams(new URLSearchParams(text), { replace: true });
    },
    [client],
  );

  const commitSearch = useCallback(() => {
    clearTimeout(searchTimer.current);
    const value = (input.current?.value ?? "").trim();
    if (value === now.current.filters.query) return;
    apply({ query: value });
  }, [apply]);

  // The browser's own clear button means "now", not in 300 ms. React has no `onSearch`.
  useEffect(() => {
    const field = input.current;
    field?.addEventListener("search", commitSearch);
    return () => field?.removeEventListener("search", commitSearch);
  }, [commitSearch]);

  // Never under the owner's fingers: a change from elsewhere must not wipe a word being typed.
  useEffect(() => {
    const field = input.current;
    if (field && document.activeElement !== field && field.value.trim() !== filters.query) {
      field.value = filters.query;
    }
  }, [filters.query]);

  // A request drill-down lands on the pill's clear button once the pill is there.
  useEffect(() => {
    if (!focusRid.current || !filters.requestId) return;
    focusRid.current = false;
    ridClear.current?.focus();
  });

  const release = useCallback(
    ({ scroll = true } = {}) => {
      const { view: shown, key: shownKey } = now.current;
      const count = shown?.pending.length ?? 0;
      if (!count) return;
      const hadFocus = document.activeElement === pendingButton.current;
      client.setQueryData<LogsView>(shownKey, (before) => before && releasePending(before));
      if (scroll && region.current) region.current.scrollTop = 0;
      // The button is about to go; keep the keyboard in the list it revealed.
      if (hadFocus) region.current?.focus();
      say(LOGS_WORDS.showingNew(count));
    },
    [client, say],
  );

  // --- The live tail -------------------------------------------------------------------------

  useEffect(() => {
    if (!isLive) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isOver = false;
    let failures = 0;
    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
    };
    async function tick() {
      const { view: shown, key: shownKey, filters: asked, isFetching } = now.current;
      // The browser tab is in the background, or the page is loading: ask for nothing, look
      // again on the next beat.
      if (document.hidden || isFetching || !shown) return schedule(LIVE_MS);
      const mine = generation.current;
      const newest = shown.pending[0]?.id ?? shown.entries[0]?.id ?? null;
      let delay = LIVE_MS;
      try {
        const page = await client.fetchQuery({
          queryKey: tabKey("logs", "tail", shownKey, newest),
          queryFn: ({ signal }) =>
            request<LogsPage>(`/admin/logs?${logsQuery(asked, newest ? { after: newest } : {})}`, { signal }),
          staleTime: 0,
          gcTime: 0,
        });
        if (isOver || mine !== generation.current) return;
        if (isStoreDown(page)) throw new Error(page.detail || LOGS_WORDS.storeDown);
        if (failures) setNotice(null);
        failures = 0;
        if (page.gap) {
          // More arrived than the server would scan to bridge: start over.
          await client.refetchQueries({ queryKey: shownKey, exact: true });
        } else if (!newest) {
          // Nothing on screen to anchor on, so this was a newest-page read.
          client.setQueryData<LogsView>(shownKey, (before) =>
            page.logs?.length ? viewFrom(page) : before && { ...before },
          );
        } else {
          const reading = isReading();
          client.setQueryData<LogsView>(shownKey, (before) => before && mergeNewer(before, page.logs ?? [], reading));
        }
      } catch (error) {
        if (isOver || mine !== generation.current) return;
        // The gate has it, and the tab is about to go.
        if (error instanceof AdminError && error.isDenied) {
          isOver = true;
          setIsLive(false);
          return;
        }
        delay = backoffDelay(failures);
        failures += 1;
        // The rows the owner was reading stay; this says what happened above them.
        setNotice({ text: LOGS_WORDS.tailFailed(failureText(error), delay), tone: "warn" });
      } finally {
        if (!isOver) schedule(delay);
      }
    }
    schedule(LIVE_MS);
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [isLive, client, isReading]);

  const toggleLive = () => {
    const isOn = !isLive;
    setIsLive(isOn);
    if (!isOn) setNotice(null);
    say(isOn ? LOGS_WORDS.liveOn : LOGS_WORDS.livePaused);
  };

  // --- Older pages ---------------------------------------------------------------------------

  const olderBusy = useRef(false);
  async function loadOlder() {
    const { view: shown, key: shownKey, filters: asked } = now.current;
    const cursor = shown?.nextCursor;
    if (!cursor || olderBusy.current) return;
    const mine = generation.current;
    olderBusy.current = true;
    setIsOlderBusy(true);
    try {
      const page = await client.fetchQuery({
        queryKey: tabKey("logs", "older", shownKey, cursor),
        queryFn: ({ signal }) => request<LogsPage>(`/admin/logs?${logsQuery(asked, { before: cursor })}`, { signal }),
        staleTime: 0,
        gcTime: 0,
      });
      const before = client.getQueryData<LogsView>(shownKey);
      if (!isMounted.current || mine !== generation.current || !before) return;
      const { view: after, added } = appendOlder(before, page);
      client.setQueryData<LogsView>(shownKey, after);
      if (document.activeElement === olderButton.current && !canLoadOlder(after)) region.current?.focus();
      say(added ? LOGS_WORDS.loadedOlder(added) : LOGS_WORDS.noOlder);
    } catch (error) {
      if (!isMounted.current || mine !== generation.current) return;
      if (error instanceof AdminError && error.isDenied) return;
      setNotice({ text: LOGS_WORDS.olderFailed(failureText(error)), tone: "bad" });
    } finally {
      olderBusy.current = false;
      if (isMounted.current) setIsOlderBusy(false);
    }
  }

  // --- Rows ----------------------------------------------------------------------------------

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        say(LOGS_WORDS.copied);
      } catch {
        say(LOGS_WORDS.copyFailed);
      }
    },
    [say],
  );

  const toggle = useCallback(
    (id: string) => {
      const open = new Set(now.current.expanded);
      const isClosing = open.has(id);
      if (isClosing) open.delete(id);
      else open.add(id);
      setExpanded(open);
      // Closing the last drawer ends "reading": what was held comes in.
      if (isClosing && now.current.view?.pending.length && !isReading(open)) release({ scroll: false });
    },
    [isReading, release],
  );

  const drill = useCallback(
    (requestId: string) => {
      focusRid.current = true;
      apply({ requestId });
    },
    [apply],
  );

  const retry = () => {
    region.current?.focus();
    void query.refetch();
  };

  const page = view?.page;
  const isActive = filtersActive(filters);
  const empty = view ? emptyText(view, filters) : null;

  return (
    <>
      <PageHead
        title="Logs"
        description={LOGS_WORDS.subtitle}
        actions={
          <Button
            aria-pressed={isLive}
            title={isLive ? LOGS_WORDS.pauseLive : LOGS_WORDS.startLive}
            className="aria-pressed:border-good aria-pressed:bg-good-tint aria-pressed:text-good-fg"
            onClick={toggleLive}
          >
            <span
              aria-hidden
              className={clsx("size-2 rounded-full", isLive ? "bg-good motion-safe:animate-pulse" : "bg-fg-faint")}
            />
            {LOGS_WORDS.liveTail}
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-xl border border-line bg-surface p-3 shadow-card">
        <FilterGroup
          label={LOGS_WORDS.serviceGroup}
          options={LOG_SERVICES}
          value={filters.service}
          name="service"
          firstRef={firstService}
          onPick={(service) => apply({ service })}
        />
        <FilterGroup
          label={LOGS_WORDS.levelGroup}
          options={LOG_LEVELS}
          value={filters.level}
          name="level"
          onPick={(level) => apply({ level })}
        />
        <SearchBox
          input={input}
          defaultValue={filters.query}
          onType={() => {
            clearTimeout(searchTimer.current);
            searchTimer.current = setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
          }}
          onCommit={commitSearch}
        />
        {filters.requestId && (
          <span
            className="inline-flex min-w-0 items-center gap-1 rounded-lg border border-edge bg-sunken py-0.5 pr-0.5 pl-2.5 font-mono text-xs font-medium"
            title={filters.requestId}
          >
            <Filter aria-hidden size={13} className="shrink-0 text-accent-fg" />
            <span className="truncate">{LOGS_WORDS.requestPill(filters.requestId)}</span>
            <Button
              ref={ridClear}
              isIcon
              look="quiet"
              icon={X}
              aria-label={LOGS_WORDS.clearRequest}
              onClick={() => {
                apply({ requestId: "" });
                input.current?.focus();
              }}
            />
          </span>
        )}
        {isActive && (
          <Button
            look="quiet"
            onClick={() => {
              if (input.current) input.current.value = "";
              apply({ ...DEFAULT_FILTERS });
              // Reset goes with it; land on the first filter rather than the page.
              firstService.current?.focus();
            }}
          >
            {LOGS_WORDS.reset}
          </Button>
        )}
      </div>

      <Panel title={LOGS_WORDS.title} isFlush>
        {page && <Summary page={page} onPick={(item) => apply(summaryFilters(item))} />}
        <div
          ref={region}
          role="region"
          aria-label={LOGS_WORDS.region}
          aria-busy={query.isFetching || undefined}
          // A scrolling region has to be reachable by keyboard to be scrolled.
          tabIndex={0}
          className="max-h-[70vh] overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          onScroll={() => {
            if (now.current.view?.pending.length && !isReading()) release({ scroll: false });
          }}
        >
          {view && view.pending.length > 0 && (
            <div className="sticky top-0 z-10 flex justify-center p-2">
              <Button ref={pendingButton} look="primary" icon={ArrowUp} onClick={() => release()}>
                {LOGS_WORDS.newEntries(view.pending.length)}
              </Button>
            </div>
          )}
          {notice && !isFailed && (
            <div className="px-4 pt-3">
              <Message tone={notice.tone}>{notice.text}</Message>
            </div>
          )}
          {isFailed ? (
            <Trouble title={LOGS_WORDS.logsUnavailable} detail={failureText(query.error)} onRetry={retry} />
          ) : !view ? (
            <div className="px-4 py-3">
              <Loading rows={3} label="Loading logs…" />
            </div>
          ) : page && isStoreDown(page) ? (
            <Trouble
              title={LOGS_WORDS.storeUnavailable}
              detail={page.detail || LOGS_WORDS.storeDetail}
              onRetry={retry}
            />
          ) : view.entries.length ? (
            <ol aria-label="Log entries, newest first">
              {view.entries.map((entry) => (
                <Row
                  key={entry.id}
                  entry={entry}
                  isOpen={expanded.has(entry.id)}
                  onToggle={toggle}
                  onDrill={drill}
                  onCopy={copy}
                />
              ))}
            </ol>
          ) : empty ? (
            <div className="px-4">
              <Empty>{empty}</Empty>
            </div>
          ) : null}
        </div>
        {view && page?.status === "connected" && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-line bg-sunken/50 px-4 py-2.5">
            <span className="font-mono text-xs text-fg-soft">{scopeText(view)}</span>
            {canLoadOlder(view) && !query.isPlaceholderData && (
              <Button ref={olderButton} icon={ChevronDown} isBusy={isOlderBusy} onClick={() => void loadOlder()}>
                {LOGS_WORDS.loadOlder}
              </Button>
            )}
          </div>
        )}
      </Panel>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}

interface FilterGroupProps {
  label: string;
  options: readonly (readonly [string, string])[];
  value: string;
  name: string;
  firstRef?: RefObject<HTMLButtonElement | null>;
  onPick: (value: string) => void;
}

/** One choice of a few, as pressed buttons: the old page's filter row. */
function FilterGroup({ label, options, value, name, firstRef, onPick }: FilterGroupProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap gap-0.5 rounded-lg border border-line bg-sunken p-0.5"
    >
      {options.map(([key, text], index) => (
        <button
          key={key}
          ref={index === 0 ? firstRef : undefined}
          type="button"
          data-filter={name}
          data-value={key}
          aria-pressed={value === key}
          className={segment}
          onClick={() => {
            if (value !== key) onPick(key);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

interface SearchBoxProps {
  input: RefObject<HTMLInputElement | null>;
  defaultValue: string;
  onType: () => void;
  onCommit: () => void;
}

/** The search box: searched 300 ms after the last key, or at once on Enter. Never rebuilt. */
function SearchBox({ input, defaultValue, onType, onCommit }: SearchBoxProps) {
  const id = useId();
  return (
    <div role="search" className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
      <label htmlFor={id} className="sr-only">
        {LOGS_WORDS.search}
      </label>
      <Search
        aria-hidden
        size={15}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-faint"
      />
      <input
        ref={input}
        id={id}
        type="search"
        defaultValue={defaultValue}
        maxLength={QUERY_MAX}
        placeholder={LOGS_WORDS.search}
        autoComplete="off"
        spellCheck={false}
        onChange={onType}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          onCommit();
        }}
        className="min-h-9 w-full rounded-lg border border-edge bg-surface pr-3 pl-9 text-sm text-fg shadow-raise placeholder:text-fg-faint pointer-coarse:min-h-11 pointer-coarse:text-base"
      />
    </div>
  );
}

/** The store's line, and each service's warnings and errors as a filter. */
function Summary({ page, onPick }: { page: LogsView["page"]; onPick: (item: ServiceSummary) => void }) {
  const isUp = page.status === "connected" || page.status === "empty";
  const counts = Array.isArray(page.summary) ? page.summary : null;
  const Icon = isUp ? Info : TriangleAlert;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-sunken/50 px-4 py-2.5 text-xs text-fg-soft">
      <span className="inline-flex items-center gap-1.5">
        <Icon aria-hidden size={14} className={clsx("shrink-0", isUp ? "text-accent-fg" : "text-warn-fg")} />
        {storeText(page)}
      </span>
      {counts && page.summary_scanned > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{LOGS_WORDS.newest(page.summary_scanned)}</span>
          {!counts.length && <span>{LOGS_WORDS.noWarnings}</span>}
          {counts.map((item) => (
            <button
              key={item.service}
              type="button"
              title={summaryTitle(item)}
              data-summary={item.service}
              className={clsx(
                "inline-flex min-h-7 items-center rounded-lg border border-transparent px-2.5 font-mono text-xs font-medium shadow-raise transition-colors duration-150 hover:bg-hover pointer-coarse:min-h-10",
                item.errors ? "bg-bad-tint text-bad-fg" : "bg-warn-tint text-warn-fg",
              )}
              onClick={() => onPick(item)}
            >
              {summaryLabel(item)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A list that could not be read: what happened, and Retry. */
function Trouble({ title, detail, onRetry }: { title: string; detail: string; onRetry: () => void }) {
  return (
    <div className="p-4">
      <div role="alert" className="rounded-lg border border-line border-l-[3px] border-l-bad bg-bad-tint px-3.5 py-3">
        <p className="text-sm font-semibold text-bad-fg">{title}</p>
        <p className="mt-0.5 text-sm text-fg-soft">{detail}</p>
        <Button icon={RotateCw} className="mt-2.5" onClick={onRetry}>
          Retry
        </Button>
      </div>
    </div>
  );
}

function LogTime({ value }: { value: unknown }) {
  const time = logTime(value);
  if (!time) return <span>—</span>;
  return (
    <time dateTime={time.iso} title={time.title}>
      {time.label}
    </time>
  );
}

interface RowProps {
  entry: LogEntry;
  isOpen: boolean;
  onToggle: (id: string) => void;
  onDrill: (requestId: string) => void;
  onCopy: (text: string) => Promise<void>;
}

/** One entry: its time, service, level and message, and a drawer when there is more. */
const Row = memo(function Row({ entry, isOpen, onToggle, onDrill, onCopy }: RowProps) {
  const drawer = useId();
  const level = String(entry.level || "INFO");
  const tone = LEVEL_TONES[level] ?? "neutral";
  const isExpandable = hasDetails(entry);
  const raw = entry.raw && Object.keys(entry.raw).length ? entry.raw : null;
  const stripe =
    tone === "bad"
      ? "border-l-bad bg-surface hover:bg-hover"
      : tone === "warn"
        ? "border-l-warn bg-surface hover:bg-hover"
        : "border-l-transparent odd:bg-surface even:bg-sunken/50 hover:bg-hover";
  return (
    <li
      className={clsx(
        "border-b border-line border-l-[3px] px-4 py-2 transition-colors duration-150 last:border-b-0",
        stripe,
      )}
      data-id={entry.id}
      data-level={level}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <span className="flex shrink-0 items-center gap-2 pt-1 font-mono text-xs text-fg-soft tabular-nums">
          <LogTime value={entry.timestamp} />
          <span className="font-sans font-medium text-fg">{serviceLabel(entry.service)}</span>
          <Tag tone={tone}>{level}</Tag>
        </span>
        <span
          data-message
          className="min-w-0 flex-1 basis-full pt-1 font-mono text-xs whitespace-pre-wrap text-fg [overflow-wrap:anywhere] sm:basis-0"
        >
          {entry.message || "—"}
        </span>
        <span className="ml-auto flex shrink-0 gap-0.5">
          {entry.request_id && (
            <Button
              isIcon
              look="quiet"
              icon={Filter}
              aria-label={LOGS_WORDS.onlyRequest(entry.request_id)}
              onClick={() => onDrill(entry.request_id as string)}
            />
          )}
          <Button
            isIcon
            look="quiet"
            icon={Copy}
            aria-label={LOGS_WORDS.copyLine}
            onClick={() => void onCopy(lineText(entry))}
          />
          {isExpandable && (
            <Button
              isIcon
              look="quiet"
              icon={isOpen ? ChevronDown : ChevronRight}
              aria-label={isOpen ? LOGS_WORDS.hideDetails : LOGS_WORDS.showDetails}
              aria-expanded={isOpen}
              aria-controls={isOpen ? drawer : undefined}
              onClick={() => onToggle(entry.id)}
            />
          )}
        </span>
      </div>
      {isOpen && isExpandable && (
        <div id={drawer} className="mt-2 mb-1 rounded-lg border border-line bg-sunken p-3 text-xs">
          {(entry.host || entry.request_id) && (
            <p className="mb-2 flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-fg-soft [overflow-wrap:anywhere]">
              {entry.host && <span>{LOGS_WORDS.host(entry.host)}</span>}
              {entry.request_id && <span>{LOGS_WORDS.request(entry.request_id)}</span>}
            </p>
          )}
          {raw && (
            <pre className="mb-2 overflow-x-auto font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {JSON.stringify(raw, null, 2)}
            </pre>
          )}
          <Button look="secondary" icon={Copy} onClick={() => void onCopy(JSON.stringify(entry, null, 2))}>
            {LOGS_WORDS.copyJson}
          </Button>
        </div>
      )}
    </li>
  );
});
