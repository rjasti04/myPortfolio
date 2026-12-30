import { useMemo } from "react";
import { Link } from "react-router-dom";
import type { AlertOut, DeploymentNavSeries, DeploymentSummary } from "@/api/types";
import {
  HindsightBadge,
  MiniLine,
  Semaphore,
  SIGNAL_WORDS,
  TRACK_AHEAD,
  TRACK_LAID,
  VERDICT_WORDS,
  VerdictBadge,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtDay, fmtMoney, fmtSignedPct, humanize } from "@/lib/format";
import { lineColumn, lineFromSummary, STEP_IDS, strategyHref, type LineState } from "@/lib/pipeline";

const PAPER_COLUMN = STEP_IDS.length - 1;
const COLUMN_NAMES = ["Set up", "Write it down", "Test", "Money limits", "Paper"] as const;

export interface BoardRow {
  summary: DeploymentSummary;
  line: LineState;
  instruction: string;
  action: string;
  href: string;
  needsYou: boolean;
}

/** One row per strategy still in play: those waiting for the reader first, then the furthest along. */
export function buildBoardRows(
  strategies: readonly DeploymentSummary[],
  { alerts = [], isResearchOnly = false }: { alerts?: readonly AlertOut[]; isResearchOnly?: boolean } = {},
): BoardRow[] {
  return strategies
    .filter((summary) => summary.stage !== "stopped")
    .map((summary) => {
      const line = lineFromSummary(summary, { isResearchOnly });
      const alert =
        line.needsYou || isResearchOnly
          ? undefined
          : alerts.find((a) => a.deployment_id === summary.id && !a.acknowledged_at && a.severity !== "P3");
      // A draft's row cannot say whether its hypothesis is locked, so its page picks the step.
      const step = summary.stage === "draft" && line.at === "prereg" ? undefined : line.at;
      return {
        summary,
        line,
        instruction: alert ? `${alert.severity} alert: ${alert.title}` : line.instruction,
        action: alert ? "Check the alert" : line.action,
        href: alert ? "/alerts" : strategyHref(summary.id, step),
        needsYou: line.needsYou || Boolean(alert),
      };
    })
    .sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || lineColumn(b.line) - lineColumn(a.line));
}

/** Growth from the first session, compounded from daily returns so added money never counts as a gain. */
function growth(series: DeploymentNavSeries | undefined): Array<{ day: string; value: number }> {
  let value = 1;
  return (series?.points ?? []).map((point, index) => {
    if (index > 0) value *= 1 + (point.daily_return ?? 0);
    return { day: point.session_date, value: value - 1 };
  });
}

/** Shown in the result column until there are two sessions to compare. */
const NO_RESULT = { ready: "No sessions yet", loading: "Loading…", failed: "Not loaded" } as const;
export type ResultsState = keyof typeof NO_RESULT;

function Result({
  series,
  inShadow,
  state,
}: {
  series: DeploymentNavSeries | undefined;
  inShadow: boolean;
  state: ResultsState;
}) {
  const points = useMemo(() => growth(series), [series]);
  const last = points.at(-1);
  if (!last || points.length < 2) {
    return (
      <span className="flex min-h-10 items-center text-xs text-[var(--q-text-secondary)] max-lg:hidden">
        {NO_RESULT[state]}
      </span>
    );
  }
  const low = Math.min(0, ...points.map((p) => p.value));
  const high = Math.max(0, ...points.map((p) => p.value));
  const y = (value: number) => 36 - ((value - low) / (high - low || 1)) * 32;
  const x = (index: number) => 2 + (index / (points.length - 1)) * 66;
  return (
    <span className="flex items-center gap-3">
      <svg viewBox="0 0 72 40" className="h-10 w-[4.5rem] shrink-0" fill="none" aria-hidden="true">
        <path d={`M0 ${y(0)}H72`} className="stroke-[var(--q-track-ahead)]" strokeDasharray="3 3" />
        <path
          d={`M${points.map((p, i) => `${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join("L")}`}
          className="stroke-[var(--q-track)]"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx={x(points.length - 1)} cy={y(last.value)} r="2.6" className="fill-[var(--q-track)]" />
      </svg>
      <span>
        <span className="q-display q-num block text-lg font-semibold">{fmtSignedPct(last.value)}</span>
        <span className="block text-xs text-[var(--q-text-secondary)]">
          {inShadow ? "simulated, " : ""}since {fmtDay(points[0]?.day)}
        </span>
      </span>
    </span>
  );
}

function factsFor({ summary, line }: BoardRow): string[] {
  const reached = (index: number) => index <= STEP_IDS.indexOf(line.at);
  const [, written, tested] = line.steps;
  const test = summary.latest_verdict
    ? VERDICT_WORDS[summary.latest_verdict]
    : summary.verdict_state === "pending"
      ? "Being tested"
      : summary.verdict_state === "not_judged"
        ? "No verdict"
        : "";
  const behind = summary.active_version !== null && summary.active_version < summary.current_version;
  const paper =
    summary.stage === "paused"
      ? "Paused"
      : summary.stage === "shadow"
        ? "In shadow"
        : behind
          ? `Version ${summary.active_version} running`
          : summary.stage === "paper"
            ? "Running"
            : "";
  return [
    `${humanize(summary.template)}, version ${summary.current_version}`,
    written?.signal === "clear" ? "Locked" : "To do",
    tested?.signal === "idle" && !test ? "" : test,
    summary.allocated_capital ? fmtMoney(summary.allocated_capital, 0) : reached(3) ? "Not set" : "",
    paper,
  ];
}

function BoardItem({
  row,
  series,
  resultsState,
}: {
  row: BoardRow;
  series: DeploymentNavSeries | undefined;
  resultsState: ResultsState;
}) {
  const { summary, line } = row;
  const column = lineColumn(line);
  const inShadow = summary.stage === "shadow" && summary.active_version === summary.current_version;
  const onPaper = column === PAPER_COLUMN;
  const facts = factsFor(row);
  const action = (
    <Link
      to={row.href}
      className={cn(
        "q-display inline-flex min-h-10 items-center justify-center whitespace-nowrap border-2 bg-[var(--q-bg-plate)] px-3 text-sm font-semibold hover:bg-[var(--q-bg-hover)]",
        row.needsYou ? "border-[var(--q-control)]" : "border-[var(--q-rule)]",
      )}
      aria-label={`${row.action}: ${summary.name}`}
    >
      {row.action}
    </Link>
  );

  return (
    <li className="q-board relative border-t border-[var(--q-rule)] py-4 max-lg:px-4 lg:pt-3">
      {/* What is known at each step, with the signal that guards the way into the next one */}
      {facts.map((fact, index) => {
        const next = line.steps[index + 1];
        return (
          <div
            key={COLUMN_NAMES[index]}
            className={cn("row-start-1 flex items-end justify-between gap-2 pl-4 max-lg:hidden", index === 0 && "pl-6")}
          >
            <p className="pb-1 text-xs text-[var(--q-text-secondary)]">
              {fact && <span className="sr-only">{COLUMN_NAMES[index]}: </span>}
              {fact}
            </p>
            {next && (
              <Semaphore
                state={next.signal}
                label={`${next.label}: ${SIGNAL_WORDS[next.signal]}`}
                className="-mb-3 h-12 w-8"
              />
            )}
          </div>
        );
      })}

      {/* The track and the train. On a phone the name is a plain heading. */}
      <span
        aria-hidden="true"
        style={{ gridColumn: `1 / ${inShadow ? 4 : column + 2}` }}
        className={cn("row-start-2 self-center max-lg:hidden", TRACK_LAID, "lg:ml-6")}
      />
      {!onPaper && (
        <span
          aria-hidden="true"
          style={{ gridColumn: `${inShadow ? 4 : column + 2} / 6` }}
          className={cn("row-start-2 self-center max-lg:hidden", TRACK_AHEAD, "lg:mr-4")}
        />
      )}
      {inShadow && (
        <svg
          viewBox="0 0 100 54"
          preserveAspectRatio="none"
          fill="none"
          aria-hidden="true"
          style={{ gridColumn: 4, gridRow: "2 / 4" }}
          className="h-[54px] w-full max-lg:hidden"
        >
          <path
            d="M0 20C8 20 6 41 14 41H100"
            strokeWidth="7"
            vectorEffect="non-scaling-stroke"
            className="stroke-[var(--q-track)]"
          />
        </svg>
      )}
      <h2
        style={{ gridColumn: `1 / ${column + 2}` }}
        className={cn(
          "relative text-lg lg:mr-4 lg:flex lg:min-h-10 lg:items-center lg:justify-end lg:text-base",
          inShadow ? "lg:row-start-3" : "lg:row-start-2",
        )}
      >
        <Link
          to={strategyHref(summary.id)}
          className={cn(
            "underline-offset-4 hover:underline lg:q-train lg:py-1.5 lg:pl-3 lg:pr-6",
            inShadow
              ? "lg:bg-[var(--q-train-shadow)] lg:text-[var(--q-bg-plate)]"
              : onPaper
                ? "lg:bg-[var(--q-accent)] lg:text-[var(--q-on-accent)]"
                : "lg:bg-[var(--q-track)] lg:text-[var(--q-bg-plate)]",
          )}
        >
          {summary.name}
        </Link>
      </h2>
      <p className="q-num text-xs text-[var(--q-text-secondary)] lg:hidden">
        {[facts[0], facts[2], summary.allocated_capital ? facts[3] : ""].filter(Boolean).join(", ")}
      </p>
      <MiniLine line={line} className="my-1 lg:hidden" />

      {/* What to do, in full, and the way there */}
      {!onPaper && !inShadow && (
        <div
          style={{ gridColumn: `${column + 2} / 6` }}
          className="relative row-start-2 flex items-center pl-6 max-lg:hidden"
        >
          {action}
        </div>
      )}
      <div
        style={onPaper || inShadow || column === 3 ? { gridColumn: "1 / 6" } : { gridColumn: `${column + 2} / 6` }}
        className={cn(
          "flex flex-wrap items-center gap-x-4 gap-y-2 lg:pt-1.5",
          inShadow ? "lg:row-start-4" : "lg:row-start-3",
          onPaper || inShadow || column === 3 ? "lg:justify-end lg:pr-4 lg:text-right" : "lg:pl-4",
        )}
      >
        {/* Its own ground, so the column rules pass behind the words. */}
        <p className="bg-[var(--q-bg-surface)] lg:px-2">{row.instruction}</p>
        {row.needsYou && (
          <span className={cn("max-lg:w-full max-lg:[&>a]:w-full", !onPaper && !inShadow && "lg:hidden")}>
            {action}
          </span>
        )}
        {summary.activation_label && summary.activation_label !== summary.latest_verdict && (
          <VerdictBadge verdict={summary.activation_label} prefix="When it started" />
        )}
        {summary.hindsight_selected && <HindsightBadge />}
      </div>

      <div style={{ gridColumn: 6, gridRow: "1 / 4" }} className="flex items-center max-lg:mt-3 lg:pl-4">
        <Result series={series} inShadow={summary.stage === "shadow"} state={resultsState} />
      </div>
    </li>
  );
}

/** Every strategy on its line from first setup to paper. */
export function StrategyBoard({
  rows,
  results,
  resultsState,
}: {
  rows: readonly BoardRow[];
  results: readonly DeploymentNavSeries[];
  resultsState: ResultsState;
}) {
  const byId = useMemo(() => new Map(results.map((series) => [series.deployment_id, series])), [results]);
  return (
    <section aria-label="Every strategy on its way to paper" className="relative bg-[var(--q-bg-surface)]">
      <div aria-hidden="true" className="q-board absolute inset-0 max-lg:hidden">
        {[...COLUMN_NAMES, "Result so far"].map((name, index) => (
          <div
            key={name}
            className={cn(
              "q-display pt-3 pl-4 text-base font-semibold",
              index === 0 ? "pl-6" : "border-l border-[var(--q-rule)]",
            )}
          >
            {name}
          </div>
        ))}
      </div>
      <ul className="relative lg:pt-12">
        {rows.map((row) => (
          <BoardItem key={row.summary.id} row={row} series={byId.get(row.summary.id)} resultsState={resultsState} />
        ))}
      </ul>
    </section>
  );
}
