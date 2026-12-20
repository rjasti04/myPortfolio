import { QueryClient } from "@tanstack/react-query";
import { quantFetchOrThrow } from "./client";
import type {
  AlertsOut,
  BacktestOut,
  BacktestsOut,
  CatalogOut,
  DeploymentOut,
  DeploymentsOut,
  GlobalLimitsOut,
  JobOut,
  OverviewOut,
  PresetsOut,
  TemplateKey,
  TickerSearchOut,
} from "./types";

export function createQuantQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        retry: false,
        refetchOnWindowFocus: false,
        refetchIntervalInBackground: false,
      },
    },
  });
}

export const quantKeys = {
  all: ["quant"] as const,
  overview: () => [...quantKeys.all, "overview"] as const,
  catalog: () => [...quantKeys.all, "catalog"] as const,
  presets: () => [...quantKeys.all, "presets"] as const,
  globalLimits: () => [...quantKeys.all, "limits"] as const,
  deployments: () => [...quantKeys.all, "deployments"] as const,
  deployment: (id: string) => [...quantKeys.all, "deployments", id] as const,
  backtests: (limit = 50) => [...quantKeys.all, "backtests", limit] as const,
  backtest: (id: string) => [...quantKeys.all, "backtest", id] as const,
  alerts: (state: "open" | "all") => [...quantKeys.all, "alerts", state] as const,
  tickerSearch: (q: string, template?: TemplateKey) =>
    [...quantKeys.all, "tickers", q, template ?? ""] as const,
  job: (id: string) => [...quantKeys.all, "job", id] as const,
};

export const quantQueries = {
  overview: () => quantFetchOrThrow<OverviewOut>("/overview"),
  catalog: () => quantFetchOrThrow<CatalogOut>("/catalog"),
  presets: () => quantFetchOrThrow<PresetsOut>("/presets"),
  globalLimits: () => quantFetchOrThrow<GlobalLimitsOut>("/limits"),
  deployments: () => quantFetchOrThrow<DeploymentsOut>("/deployments"),
  deployment: (id: string) =>
    quantFetchOrThrow<DeploymentOut>(`/deployments/${encodeURIComponent(id)}`),
  backtests: (limit = 50) => quantFetchOrThrow<BacktestsOut>(`/backtests?limit=${limit}`),
  backtest: (id: string) =>
    quantFetchOrThrow<BacktestOut>(`/backtests/${encodeURIComponent(id)}`),
  alerts: (state: "open" | "all" = "open") => quantFetchOrThrow<AlertsOut>(`/alerts?state=${state}`),
  tickerSearch: (q: string, template?: TemplateKey) => {
    const params = new URLSearchParams({ q });
    if (template) params.set("template", template);
    return quantFetchOrThrow<TickerSearchOut>(`/tickers/search?${params.toString()}`);
  },
  job: (id: string) => quantFetchOrThrow<JobOut>(`/jobs/${encodeURIComponent(id)}`),
};
