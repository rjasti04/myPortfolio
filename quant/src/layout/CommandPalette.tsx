import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, FlaskConical, Layers, Search, Tag } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import { Badge, Dialog, StageBadge, VerdictBadge } from "@/components/ui";
import { humanize } from "@/lib/format";
import { NAV_ITEMS } from "./nav";

const TICKER_QUERY_PATTERN = /^[A-Za-z0-9.-]{1,16}$/;

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebounced("");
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
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q))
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
          dep.template_label.toLowerCase().includes(q)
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
          `v${run.version}`.includes(q)
      )
      .slice(0, 6);
  }, [backtestsQuery.data?.runs, q]);

  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };

  const tickerResults = tickerQuery.data?.results?.slice(0, 5) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Quick jump"
      description="Navigate to any section, deployment, backtest run, or instrument ticker."
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--q-text-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to screen, deployment, run, or ticker (e.g. SPY)…"
            aria-label="Search commands, deployments, runs, and tickers"
            className="h-10 w-full rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] pl-9 pr-3 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
          />
        </div>

        <div className="max-h-80 space-y-4 overflow-y-auto pr-1">
          {matchingRoutes.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Navigation
              </p>
              <ul className="space-y-1">
                {matchingRoutes.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.to}>
                      <button
                        type="button"
                        onClick={() => go(item.to)}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--q-radius-sm)] px-2.5 py-2 text-left text-sm text-[var(--q-text-primary)] hover:bg-[var(--q-bg-subtle)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="h-4 w-4 text-[var(--q-text-muted)]" aria-hidden="true" />
                          <span>{item.label}</span>
                          <span className="text-xs text-[var(--q-text-muted)]">{item.group}</span>
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-[var(--q-text-muted)]" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {matchingDeployments.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Deployments
              </p>
              <ul className="space-y-1">
                {matchingDeployments.map((dep) => (
                  <li key={dep.id}>
                    <button
                      type="button"
                      onClick={() => go(`/deployments/${encodeURIComponent(dep.id)}`)}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--q-radius-sm)] px-2.5 py-2 text-left text-sm text-[var(--q-text-primary)] hover:bg-[var(--q-bg-subtle)] cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Layers className="h-4 w-4 shrink-0 text-[var(--q-text-muted)]" aria-hidden="true" />
                        <span className="truncate font-medium">{dep.name}</span>
                        <span className="q-num text-xs text-[var(--q-text-muted)]">
                          {dep.template_label} · v{dep.current_version}
                        </span>
                      </span>
                      <StageBadge stage={dep.stage} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {matchingRuns.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Backtest runs
              </p>
              <ul className="space-y-1">
                {matchingRuns.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      onClick={() => go(`/validation/${encodeURIComponent(run.id)}`)}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--q-radius-sm)] px-2.5 py-2 text-left text-sm text-[var(--q-text-primary)] hover:bg-[var(--q-bg-subtle)] cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FlaskConical
                          className="h-4 w-4 shrink-0 text-[var(--q-text-muted)]"
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium">{run.deployment_name}</span>
                        <span className="q-num text-xs text-[var(--q-text-muted)]">
                          v{run.version} · {run.id.slice(0, 8)}
                          {run.mode ? ` · ${humanize(run.mode)}` : ""}
                        </span>
                      </span>
                      {run.verdict ? (
                        <VerdictBadge verdict={run.verdict} />
                      ) : (
                        <Badge tone="neutral">{humanize(run.status)}</Badge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {canSearchTicker && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                Instruments
              </p>
              {tickerQuery.isFetching ? (
                <p className="px-2.5 py-1.5 text-xs text-[var(--q-text-muted)]">Searching…</p>
              ) : tickerResults.length === 0 ? (
                <p className="px-2.5 py-1.5 text-xs text-[var(--q-text-muted)]">
                  No matching instruments in reference.
                </p>
              ) : (
                <ul className="space-y-1">
                  {tickerResults.map((ticker) => (
                    <li key={`${ticker.permaticker}-${ticker.ticker}`}>
                      <button
                        type="button"
                        onClick={() => go(`/data?q=${encodeURIComponent(ticker.ticker)}`)}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--q-radius-sm)] px-2.5 py-2 text-left text-sm text-[var(--q-text-primary)] hover:bg-[var(--q-bg-subtle)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <Tag className="h-3.5 w-3.5 text-[var(--q-accent)]" aria-hidden="true" />
                          <span className="q-num font-semibold">{ticker.ticker}</span>
                          <span className="text-xs text-[var(--q-text-secondary)]">
                            {ticker.kind} · {ticker.asset_class}
                          </span>
                        </span>
                        <Badge tone={ticker.alpaca_tradable === false ? "warning" : "neutral"}>
                          {ticker.table_name}
                        </Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {matchingRoutes.length === 0 &&
            matchingDeployments.length === 0 &&
            matchingRuns.length === 0 &&
            (!canSearchTicker || tickerResults.length === 0) && (
              <p className="py-6 text-center text-xs text-[var(--q-text-muted)]">
                No matches for &ldquo;{query}&rdquo;.
              </p>
            )}
        </div>
      </div>
    </Dialog>
  );
}
