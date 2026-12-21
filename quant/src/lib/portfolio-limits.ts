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
  { id: "exposure", label: "Exposure & Asset Class" },
  { id: "concentration", label: "Concentration" },
  { id: "liquidity", label: "Liquidity" },
  { id: "volatility", label: "Volatility & Stress" },
  { id: "drawdown", label: "Drawdown & Loss Triggers" },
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
  label: string
): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    if (defaultVal !== null && defaultVal !== undefined) {
      return { value: null, error: `${label}: required (cannot switch off a baseline default).` };
    }
    return { value: null, error: null };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { value: null, error: `${label}: enter a valid number.` };
  }
  const parts = trimmed.split(".");
  if (parts[1] && parts[1].length > 6) {
    return { value: null, error: `${label}: at most 6 decimal places.` };
  }
  if (direction === "max") {
    if (num <= 0) {
      return { value: null, error: `${label}: a maximum limit must be strictly positive.` };
    }
    const ceiling = defaultVal ?? 5;
    if (num > ceiling + 1e-12) {
      return {
        value: null,
        error: `${label}: cannot exceed the baseline default (${ceiling}).`,
      };
    }
  } else {
    if (num >= 0) {
      return { value: null, error: `${label}: a loss trigger must be strictly negative.` };
    }
    const floor = defaultVal ?? -1;
    if (num < floor - 1e-12) {
      return {
        value: null,
        error: `${label}: cannot be looser than the baseline default (${floor}).`,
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
  hardRaw: string
): PortfolioLimitValidationResult {
  const name = humanize(row.limit_key);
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
      row.direction === "loss"
        ? softRes.value < hardRes.value - 1e-12
        : softRes.value > hardRes.value + 1e-12;
    if (softLooser) {
      return {
        soft: softRes.value,
        hard: hardRes.value,
        error: `${name}: the soft limit must be tighter than the hard one.`,
        field: "soft",
      };
    }
  }
  return { soft: softRes.value, hard: hardRes.value, error: null };
}
