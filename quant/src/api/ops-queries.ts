/**
 * Lazy-loaded TanStack Query keys and fetchers for PR 4 execution and
 * operations routes (`/paper`, `/risk`, `/data`, `/alerts`).
 *
 * Kept separate from `queries.ts` so these fetchers ride in lazy route chunks
 * and never grow the initial JS entry bundle (R6).
 */

import { quantFetchOrThrow } from "./client";
import type {
  AlertsOut,
  BudgetsOut,
  DataHealthOut,
  ExposureOut,
  FillsOut,
  NavOut,
  OrdersOut,
  PortfolioLimitsOut,
  RiskEventsOut,
} from "./types";

export const opsKeys = {
  nav: () => ["quant", "nav"] as const,
  exposure: () => ["quant", "exposure"] as const,
  orders: () => ["quant", "orders"] as const,
  fills: () => ["quant", "fills"] as const,
  portfolioLimits: () => ["quant", "portfolio-limits"] as const,
  budgets: () => ["quant", "budgets"] as const,
  riskEvents: (limit = 200) => ["quant", "risk-events", limit] as const,
  dataHealth: () => ["quant", "data-health"] as const,
  alerts: (state: "open" | "all") => ["quant", "alerts", state] as const,
};

export const opsQueries = {
  nav: () => quantFetchOrThrow<NavOut>("/nav"),
  exposure: () => quantFetchOrThrow<ExposureOut>("/exposure"),
  orders: () => quantFetchOrThrow<OrdersOut>("/orders"),
  fills: () => quantFetchOrThrow<FillsOut>("/fills"),
  portfolioLimits: () => quantFetchOrThrow<PortfolioLimitsOut>("/portfolio-limits"),
  budgets: () => quantFetchOrThrow<BudgetsOut>("/budgets"),
  riskEvents: (limit = 200) => quantFetchOrThrow<RiskEventsOut>(`/risk-events?limit=${limit}`),
  dataHealth: () => quantFetchOrThrow<DataHealthOut>("/data/health"),
  alerts: (state: "open" | "all") => quantFetchOrThrow<AlertsOut>(`/alerts?state=${state}`),
};
