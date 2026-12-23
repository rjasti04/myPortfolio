/** How the site is used, in totals over everybody. It is open to every visitor. */
import { apiReady, apiUrl } from "@shared/api-client/base.ts";
import { useState } from "react";
import { createStore } from "@/lib/store";
import { isRange, isSamePeriod, type Period } from "./period";

export interface Overview {
  sessions: number;
  distinct_ips: number;
  active_sessions: number;
  event_types: { type: string; count: number }[];
  daily_events: { day: string; count: number }[];
  devices: { device: string; count: number }[];
}

export interface Pages {
  steps: { path: string | null; hits: number; share: number }[];
  transitions: { from: string | null; to: string }[];
  total_hits: number;
}

export interface Place {
  city: string | null;
  region: string | null;
  country: string;
  visitors: number;
  sessions: number;
}

export interface Places {
  window_days: number;
  total_visitors: number;
  located_visitors: number;
  locations: Place[];
}

export interface AiUsage {
  turns: number;
  mean_latency_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  by_model: { model_id: string | null; turns: number; input_tokens: number; output_tokens: number }[];
}

/** The server refuses a period that it does not report on. */
export type Answer<T> = T | "failed" | "refused";

export interface Report {
  period: Period;
  overview: Answer<Overview>;
  pages: Answer<Pages>;
  places: Answer<Places>;
  ai: Answer<AiUsage>;
}

interface ReportState {
  /** What the visitor chose. The report on show can still be the one before. */
  period: Period;
  report: Report | null;
  isLoading: boolean;
  /** Null as well when no part of the report could be loaded. */
  updatedAt: number | null;
}

const state = createStore<ReportState>({ period: 30, report: null, isLoading: false, updatedAt: null });
export const useReport = state.useValue;

/** State that starts over with every report, a refreshed one too. The card stays, and the focus in it. */
export function usePerReport<T>(initial: T): [T, (value: T) => void] {
  const { report } = useReport();
  const [kept, setKept] = useState({ report, value: initial });
  return [kept.report === report ? kept.value : initial, (value) => setKept({ report, value })];
}

async function ask<T>(part: string, period: Period): Promise<Answer<T>> {
  const query = isRange(period) ? `start_date=${period.start}&end_date=${period.end}` : `days=${period}`;
  try {
    const response = await fetch(apiUrl(`/analytics/app/${part}?${query}`));
    if (response.status === 422) return "refused";
    return response.ok ? ((await response.json()) as T) : "failed";
  } catch {
    return "failed";
  }
}

/**
 * The server counts cities over whole weeks only, so that no two of its answers tell
 * what happened on one day. Two dates go as they are, and are refused.
 */
const wholeWeeks = (period: Period): Period =>
  isRange(period) ? period : 7 * Math.min(52, Math.max(1, Math.round(period / 7)));

let latest: Promise<unknown> | undefined;

/** Loads the report again for the chosen period. */
export async function loadReport(): Promise<void> {
  const { period } = state.get();
  state.set({ ...state.get(), isLoading: true });
  const answers = apiReady().then(() =>
    Promise.all([
      ask<Overview>("overview", period),
      ask<Pages>("funnel", period),
      ask<Places>("locations", wholeWeeks(period)),
      ask<AiUsage>("llm", period),
    ]),
  );
  latest = answers;
  const [overview, pages, places, ai] = await answers;
  // A short period is counted faster than a long one, and can be there before it.
  if (latest !== answers) return;
  const hasAny = [overview, pages, places, ai].some((answer) => typeof answer !== "string");
  state.set({
    period,
    report: { period, overview, pages, places, ai },
    isLoading: false,
    updatedAt: hasAny ? Date.now() : null,
  });
}

let asked: Period | null = null;

/** Shows the report for a period. One that is here already, or on its way, is not loaded again. */
export function showReport(period = state.get().period): void {
  state.set({ ...state.get(), period });
  if (isSamePeriod(asked, period)) return;
  asked = period;
  void loadReport();
}
