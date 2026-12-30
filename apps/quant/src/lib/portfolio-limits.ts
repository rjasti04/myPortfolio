/**
 * Pure C2 Portfolio Risk Limits matrix grouping and client-side directional
 * validation matching `server/services/quant/limits.py` (A5, A10, R90).
 */

import type { PortfolioLimitOut } from "@/api/types";
import { humanize } from "./format";

export type PortfolioLimitCategoryId =
  | "exposure"
  | "concentration"
  | "liquidity"
  | "volatility"
  | "drawdown"
  | "correlation";

export interface PortfolioLimitCategoryMeta {
  id: PortfolioLimitCategoryId;
  label: string;
}

export const PORTFOLIO_LIMIT_CATEGORIES: ReadonlyArray<PortfolioLimitCategoryMeta> = [
  { id: "exposure", label: "Amount invested" },
  { id: "concentration", label: "Concentration" },
  { id: "liquidity", label: "Liquidity" },
  { id: "volatility", label: "Volatility and crashes" },
  { id: "drawdown", label: "Losses" },
  { id: "correlation", label: "Correlation" },
];

const KEY_TO_CATEGORY: Record<string, PortfolioLimitCategoryId> = {
  gross_exposure: "exposure",
  short_gross: "exposure",
  net_beta: "exposure",
  equity_asset_class: "exposure",
  commodities: "exposure",
  single_country: "exposure",
  ticker_broad_etf: "concentration",
  ticker_sector_etf: "concentration",
  ticker_stock: "concentration",
  sector: "concentration",
  top10: "concentration",
  order_adv: "liquidity",
  position_adv: "liquidity",
  ex_ante_vol: "volatility",
  realised_vol_degross: "volatility",
  stress_loss: "volatility",
  gap_loss: "volatility",
  account_intraday_reduce_only: "drawdown",
  account_intraday_kill: "drawdown",
  account_rolling_21d: "drawdown",
  account_drawdown_75: "drawdown",
  account_drawdown_50: "drawdown",
  account_drawdown_kill: "drawdown",
  deployment_daily_loss: "drawdown",
  pairwise_correlation: "correlation",
};

/** Each limit in plain words. Shares are of the account's value unless the text says otherwise. */
const LIMIT_WORDS: Record<string, { name: string; why: string }> = {
  gross_exposure: { name: "Everything held", why: "All holdings added up." },
  short_gross: { name: "Everything sold short", why: "All short holdings added up." },
  net_beta: { name: "Pull from the US market", why: "How far the account moves when SPY moves 1 for 1." },
  equity_asset_class: { name: "Stocks and stock funds", why: "All of them added up." },
  commodities: { name: "Commodity funds", why: "All of them added up." },
  single_country: { name: "One country outside the US", why: "Everything held in the largest one." },
  ticker_broad_etf: { name: "One broad fund", why: "Such as SPY or QQQ." },
  ticker_sector_etf: { name: "One sector or country fund", why: "Such as XLK or EWJ." },
  ticker_stock: { name: "One stock", why: "The largest single stock." },
  sector: { name: "One sector", why: "Stocks and sector funds added up." },
  top10: { name: "The ten largest holdings", why: "Added up." },
  order_adv: { name: "One order", why: "As a share of what the ticker trades in a normal day." },
  position_adv: { name: "One holding", why: "As a share of what the ticker trades in a normal day." },
  ex_ante_vol: { name: "Expected yearly volatility", why: "Forecast from the holdings of today." },
  realised_vol_degross: {
    name: "Volatility over the last 20 days",
    why: "Above it, the whole account is scaled down.",
  },
  stress_loss: { name: "Loss in a past crisis", why: "The worst of October 2008, March 2020 and 2022 replayed." },
  gap_loss: { name: "Loss in a one-day crash", why: "Stocks fall 20% and everything moves together." },
  account_intraday_reduce_only: { name: "Down in one day: sell only", why: "No buying for the rest of that day." },
  account_intraday_kill: { name: "Down in one day: stop", why: "The kill switch turns on." },
  account_rolling_21d: { name: "Down over 21 days: half size", why: "Risk budgets are halved until it recovers." },
  account_drawdown_75: { name: "Below its high: three-quarter size", why: "Risk budgets drop to 75%." },
  account_drawdown_50: { name: "Below its high: half size", why: "Risk budgets drop to 50%." },
  account_drawdown_kill: { name: "Below its high: stop", why: "The kill switch turns on." },
  deployment_daily_loss: { name: "One strategy down in one day", why: "That strategy is paused." },
  pairwise_correlation: {
    name: "Strategies moving together",
    why: "Average correlation over 20 days. Above it, they share one risk budget.",
  },
};

export function limitName(limitKey: string): string {
  return LIMIT_WORDS[limitKey]?.name ?? humanize(limitKey);
}

export function limitWhy(limitKey: string): string | null {
  return LIMIT_WORDS[limitKey]?.why ?? null;
}

export function categoryForLimitKey(limitKey: string): PortfolioLimitCategoryId {
  return KEY_TO_CATEGORY[limitKey] ?? "exposure";
}

export function sameNullableNum(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) < 1e-9;
}

export interface PortfolioLimitValidationResult {
  soft: number | null;
  hard: number | null;
  error: string | null;
  field?: "soft" | "hard";
}

function parseSingleBound(
  raw: string,
  direction: "max" | "loss",
  defaultVal: number | null,
  label: string,
): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    if (defaultVal !== null && defaultVal !== undefined) {
      return { value: null, error: `${label}: this one cannot be switched off. Enter a number.` };
    }
    return { value: null, error: null };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { value: null, error: `${label}: enter a number.` };
  }
  const parts = trimmed.split(".");
  if (parts[1] && parts[1].length > 6) {
    return { value: null, error: `${label}: at most 6 decimal places.` };
  }
  if (direction === "max") {
    if (num <= 0) {
      return { value: null, error: `${label}: must be above 0.` };
    }
    const ceiling = defaultVal ?? 5;
    if (num > ceiling + 1e-12) {
      return {
        value: null,
        error: `${label}: cannot be looser than ${ceiling}.`,
      };
    }
  } else {
    if (num >= 0) {
      return { value: null, error: `${label}: must be below 0, because it is a loss.` };
    }
    const floor = defaultVal ?? -1;
    if (num < floor - 1e-12) {
      return {
        value: null,
        error: `${label}: cannot be looser than ${floor}.`,
      };
    }
  }
  return { value: num, error: null };
}

/**
 * Validates one C2 portfolio risk limit row against contract A5 and A10:
 * - `max` limits are strictly positive and <= C2 default.
 * - `loss` triggers are strictly negative and >= C2 default (nearer zero).
 * - Soft limit must be tighter than or equal to Hard limit when both are set.
 */
export function validatePortfolioLimitRow(
  row: PortfolioLimitOut,
  softRaw: string,
  hardRaw: string,
): PortfolioLimitValidationResult {
  const name = limitName(row.limit_key);
  const softRes = parseSingleBound(softRaw, row.direction, row.default_soft, `${name} (soft)`);
  if (softRes.error) {
    return { soft: null, hard: null, error: softRes.error, field: "soft" };
  }
  const hardRes = parseSingleBound(hardRaw, row.direction, row.default_hard, `${name} (hard)`);
  if (hardRes.error) {
    return { soft: softRes.value, hard: null, error: hardRes.error, field: "hard" };
  }
  if (softRes.value !== null && hardRes.value !== null) {
    const softLooser =
      row.direction === "loss" ? softRes.value < hardRes.value - 1e-12 : softRes.value > hardRes.value + 1e-12;
    if (softLooser) {
      return {
        soft: softRes.value,
        hard: hardRes.value,
        error: `${name}: the soft limit must be stricter than the hard one.`,
        field: "soft",
      };
    }
  }
  return { soft: softRes.value, hard: hardRes.value, error: null };
}
