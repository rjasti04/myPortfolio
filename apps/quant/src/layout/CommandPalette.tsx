import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import { Badge, Dialog, StageBadge, VerdictBadge } from "@/components/ui";
import { cn } from "@/lib/cn";
import { humanize } from "@/lib/format";
import { COMMAND_NAV_ITEMS } from "./nav";

const TICKER_QUERY_PATTERN = /^[A-Za-z0-9.-]{1,16}$/;
const OPTION =
  "flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 px-2.5 py-1.5 text-left text-sm font-normal";
const ACTIVE = "bg-[var(--q-accent-soft)] outline-2 -outline-offset-2 outline-[var(--q-accent)]";

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebounced("");
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    const timer = window.setTimeout(() => setDebounced(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const overviewQuery = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
    enabled: open,
  });

  const backtestsQuery = useQuery({
    queryKey: quantKeys.backtests(25),
    queryFn: () => quantQueries.backtests(25),
    enabled: open,
    staleTime: 30_000,
  });

  const canSearchTicker = open && debounced.length >= 2 && TICKER_QUERY_PATTERN.test(debounced);
  const tickerQuery = useQuery({
    queryKey: quantKeys.tickerSearch(debounced.toUpperCase()),
    queryFn: () => quantQueries.tickerSearch(debounced.toUpperCase()),
    enabled: canSearchTicker,
    staleTime: 60_000,
  });

  const q = query.trim().toLowerCase();

  const matchingRoutes = useMemo(() => {
    if (!q) return COMMAND_NAV_ITEMS;
    return COMMAND_NAV_ITEMS.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.some((kw) => kw.includes(q)),
    );
  }, [q]);

  const matchingDeployments = useMemo(() => {
    const list = overviewQuery.data?.deployments ?? [];
    if (!q) return list.slice(0, 5);
    return list
      .filter(
        (dep) =>
          dep.name.toLowerCase().includes(q) ||
          dep.template.toLowerCase().includes(q) ||
          dep.template_label.toLowerCase().includes(q),
      )
      .slice(0, 6);
  }, [overviewQuery.data?.deployments, q]);

  const matchingRuns = useMemo(() => {
    const list = backtestsQuery.data?.runs ?? [];
    if (!q) return list.slice(0, 4);
    return list
      .filter(
        (run) =>
          run.id.toLowerCase().includes(q) ||
          run.deployment_name.toLowerCase().includes(q) ||
          (run.verdict ?? "").toLowerCase().includes(q) ||
          (run.mode ?? "").toLowerCase().includes(q) ||
          run.status.toLowerCase().includes(q) ||
          `v${run.version}`.includes(q),
      )
      .slice(0, 6);
  }, [backtestsQuery.data?.runs, q]);

  const tickerResults = useMemo(
    () => (canSearchTicker ? (tickerQuery.data?.results?.slice(0, 5) ?? []) : []),
    [canSearchTicker, tickerQuery.data?.results],
  );

  const flatTargets = useMemo(() => {
    const targets: string[] = [];
    for (const item of matchingRoutes) targets.push(item.to);
    for (const dep of matchingDeployments) {
      targets.push(`/deployments/${encodeURIComponent(dep.id)}`);
    }
    for (const run of matchingRuns) {
      targets.push(`/validation/${encodeURIComponent(run.id)}`);
    }
    for (const ticker of tickerResults) {
      targets.push(`/data?q=${encodeURIComponent(ticker.ticker)}`);
    }
    return targets;
  }, [matchingDeployments, matchingRoutes, matchingRuns, tickerResults]);

  const clampedIndex = flatTargets.length > 0 ? Math.min(activeIndex, flatTargets.length - 1) : -1;

  useEffect(() => {
    setActiveIndex(0);
  }, [q]);

  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (flatTargets.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (clampedIndex + 1) % flatTargets.length;
      setActiveIndex(next);
      itemRefs.current.get(next)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (clampedIndex - 1 + flatTargets.length) % flatTargets.length;
      setActiveIndex(next);
      itemRefs.current.get(next)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      itemRefs.current.get(0)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const last = flatTargets.length - 1;
      setActiveIndex(last);
      itemRefs.current.get(last)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && clampedIndex >= 0) {
      const target = flatTargets[clampedIndex];
      if (target) {
        event.preventDefault();
        go(target);
      }
    }
  };

  const routeOffset = 0;
  const depOffset = matchingRoutes.length;
  const runOffset = depOffset + matchingDeployments.length;
  const tickerOffset = runOffset + matchingRuns.length;

  const setItemRef = (idx: number, el: HTMLButtonElement | null) => {
    if (el) {
      itemRefs.current.set(idx, el);
    } else {
      itemRefs.current.delete(idx);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Quick jump"
      description="Go to a page, strategy, test run or ticker. Use the arrow keys and Enter."
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--q-text-secondary)]"
            aria-hidden="true"
          />
          <input
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={flatTargets.length > 0}
            aria-controls="quant-cmd-listbox"
            aria-activedescendant={clampedIndex >= 0 ? `quant-cmd-opt-${clampedIndex}` : undefined}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Page, strategy, run or ticker"
            aria-label="Search pages, strategies, runs and tickers"
            className="q-field h-11 w-full pl-9 pr-3 text-sm"
          />
        </div>

        <div className="max-h-80 space-y-4 overflow-y-auto pr-1">
          <div id="quant-cmd-listbox" role="listbox" aria-label="Quick jump results" className="space-y-4">
            {matchingRoutes.length > 0 && (
              <div role="group" aria-labelledby="quant-cmd-grp-routes">
                <div id="quant-cmd-grp-routes" role="presentation" className="q-display mb-1 text-sm font-semibold">
                  Pages
                </div>
                <div role="presentation">
                  {matchingRoutes.map((item, idx) => {
                    const flatIdx = routeOffset + idx;
                    const active = flatIdx === clampedIndex;
                    return (
                      <button
                        key={item.to}
                        id={`quant-cmd-opt-${flatIdx}`}
                        role="option"
                        aria-selected={active}
                        ref={(el) => setItemRef(flatIdx, el)}
                        type="button"
                        data-active={active ? "true" : undefined}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => go(item.to)}
                        className={cn(OPTION, active && ACTIVE)}
                      >
                        <span className="flex items-center gap-2.5">
                          <span>{item.label}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {matchingDeployments.length > 0 && (
              <div role="group" aria-labelledby="quant-cmd-grp-deps">
                <div id="quant-cmd-grp-deps" role="presentation" className="q-display mb-1 text-sm font-semibold">
                  Strategies
                </div>
                <div role="presentation">
                  {matchingDeployments.map((dep, idx) => {
                    const flatIdx = depOffset + idx;
                    const active = flatIdx === clampedIndex;
                    return (
                      <button
                        key={dep.id}
                        id={`quant-cmd-opt-${flatIdx}`}
                        role="option"
                        aria-selected={active}
                        ref={(el) => setItemRef(flatIdx, el)}
                        type="button"
                        data-active={active ? "true" : undefined}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => go(`/deployments/${encodeURIComponent(dep.id)}`)}
                        className={cn(OPTION, active && ACTIVE)}
                      >
                        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                          <span className="font-medium">{dep.name}</span>
                          <span className="q-num text-xs text-[var(--q-text-secondary)]">
                            {humanize(dep.template)}, version {dep.current_version}
                          </span>
                        </span>
                        <StageBadge stage={dep.stage} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {matchingRuns.length > 0 && (
              <div role="group" aria-labelledby="quant-cmd-grp-runs">
                <div id="quant-cmd-grp-runs" role="presentation" className="q-display mb-1 text-sm font-semibold">
                  Test runs
                </div>
                <div role="presentation">
                  {matchingRuns.map((run, idx) => {
                    const flatIdx = runOffset + idx;
                    const active = flatIdx === clampedIndex;
                    return (
                      <button
                        key={run.id}
                        id={`quant-cmd-opt-${flatIdx}`}
                        role="option"
                        aria-selected={active}
                        ref={(el) => setItemRef(flatIdx, el)}
                        type="button"
                        data-active={active ? "true" : undefined}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => go(`/validation/${encodeURIComponent(run.id)}`)}
                        className={cn(OPTION, active && ACTIVE)}
                      >
                        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                          <span className="font-medium">{run.deployment_name}</span>
                          <span className="q-num text-xs text-[var(--q-text-secondary)]">
                            version {run.version}, {run.id.slice(0, 8)}
                            {run.mode ? `, ${humanize(run.mode).toLowerCase()}` : ""}
                          </span>
                        </span>
                        {run.verdict ? (
                          <VerdictBadge
                            verdict={run.verdict}
                            verdictState={run.verdict_state}
                            verdictNote={run.verdict_note}
                          />
                        ) : (
                          <Badge tone="neutral">{humanize(run.status)}</Badge>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {canSearchTicker && tickerResults.length > 0 && (
              <div role="group" aria-labelledby="quant-cmd-grp-tickers">
                <div id="quant-cmd-grp-tickers" role="presentation" className="q-display mb-1 text-sm font-semibold">
                  Tickers
                </div>
                <div role="presentation">
                  {tickerResults.map((ticker, idx) => {
                    const flatIdx = tickerOffset + idx;
                    const active = flatIdx === clampedIndex;
                    return (
                      <button
                        key={`${ticker.permaticker}-${ticker.ticker}`}
                        id={`quant-cmd-opt-${flatIdx}`}
                        role="option"
                        aria-selected={active}
                        ref={(el) => setItemRef(flatIdx, el)}
                        type="button"
                        data-active={active ? "true" : undefined}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => go(`/data?q=${encodeURIComponent(ticker.ticker)}`)}
                        className={cn(OPTION, active && ACTIVE)}
                      >
                        <span className="flex items-center gap-2">
                          <span className="q-num font-semibold">{ticker.ticker}</span>
                          <span className="text-xs text-[var(--q-text-secondary)]">
                            {ticker.kind}, {ticker.asset_class}
                          </span>
                        </span>
                        <Badge tone={ticker.alpaca_tradable === false ? "warning" : "neutral"}>
                          {ticker.table_name}
                        </Badge>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {canSearchTicker && tickerQuery.isFetching && (
            <p className="px-2.5 py-1.5 text-xs text-[var(--q-text-secondary)]">Searching instruments…</p>
          )}

          {canSearchTicker && !tickerQuery.isFetching && tickerResults.length === 0 && (
            <p className="px-2.5 py-1.5 text-xs text-[var(--q-text-secondary)]">
              No matching instruments in reference.
            </p>
          )}

          {matchingRoutes.length === 0 &&
            matchingDeployments.length === 0 &&
            matchingRuns.length === 0 &&
            (!canSearchTicker || (!tickerQuery.isFetching && tickerResults.length === 0)) && (
              <p className="py-4 text-[var(--q-text-secondary)]">No matches for &ldquo;{query}&rdquo;.</p>
            )}
        </div>
      </div>
    </Dialog>
  );
}
