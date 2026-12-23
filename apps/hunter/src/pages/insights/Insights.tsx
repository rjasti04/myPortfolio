import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { CalendarRange } from "lucide-react";
import { type ButtonHTMLAttributes, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { metricsQuery, type Span } from "@/api/queries";
import type { Metrics } from "@/api/types";
import { useNotify } from "@/app/notices";
import {
  FUNNEL,
  LONGEST,
  rangeProblem,
  rangeText,
  rateText,
  splitsOf,
  todayIso,
  WINDOWS,
  windowLabel,
} from "@/domain/insights";
import { Bars } from "@/ui/Bars";
import { Button, ButtonLink } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, TextInput } from "@/ui/Field";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Empty, Failure, Loading } from "@/ui/States";
import { Retargeting } from "./Retargeting";

/** How applications fare: the response rate, the funnel, and the rate split four ways. */
export default function Insights() {
  const [span, setSpan] = useState<Span>({ days: 30 });
  const [isPicking, setIsPicking] = useState(false);
  const query = useQuery({ ...metricsQuery(span), placeholderData: keepPreviousData });
  const { data, error } = query;
  // The figures of the window before stay, marked as such, until the new ones are here.
  const isWaiting = query.isPlaceholderData && query.isFetching;
  const notify = useNotify();
  // Said once the window that was asked for is on screen.
  const told = useRef<string | null>(null);

  useEffect(() => {
    if (!told.current || isWaiting || !data) return;
    if (!error) notify({ text: told.current });
    told.current = null;
  }, [data, error, isWaiting, notify]);

  const pick = (next: Span, text: string) => {
    if (sameSpan(next, span)) return;
    told.current = text;
    setSpan(next);
  };

  return (
    <>
      <PageHead name="Insights" title="Insights">
        <div role="group" aria-label="Reporting window" className="flex flex-wrap gap-1 rounded-lg bg-panel p-1">
          {WINDOWS.map((days) => (
            <WindowButton
              key={days}
              isOn={"days" in span && span.days === days}
              isBusy={isWaiting && "days" in span && span.days === days}
              onClick={() => pick({ days }, `Showing the last ${windowLabel(days)}.`)}
            >
              {windowLabel(days)}
            </WindowButton>
          ))}
          <WindowButton
            isOn={"start" in span}
            isBusy={isWaiting && "start" in span}
            aria-haspopup="dialog"
            onClick={() => setIsPicking(true)}
          >
            <CalendarRange aria-hidden size={16} />
            {"start" in span ? rangeText(span.start, span.end) : "Custom"}
          </WindowButton>
        </div>
      </PageHead>
      {isPicking && (
        <RangeDialog
          span={span}
          onClose={() => setIsPicking(false)}
          onPick={(start, end) => {
            setIsPicking(false);
            pick({ start, end }, `Showing custom range from ${start} to ${end}.`);
          }}
        />
      )}
      <div className="mt-5 grid gap-5" aria-busy={isWaiting || undefined}>
        {data && error && (
          <Failure what="These figures could not be refreshed." error={error} onRetry={() => void query.refetch()} />
        )}
        {data ? (
          <Figures metrics={data} />
        ) : (
          <Panel title="Insights">
            {error ? (
              <Failure what="Insights could not be loaded." error={error} onRetry={() => void query.refetch()} />
            ) : (
              <Loading label="Loading your figures…" rows={4} />
            )}
          </Panel>
        )}
        <Retargeting />
      </div>
    </>
  );
}

const sameSpan = (one: Span, other: Span): boolean =>
  "days" in one
    ? "days" in other && one.days === other.days
    : "start" in other && one.start === other.start && one.end === other.end;

function WindowButton({
  isOn,
  isBusy,
  children,
  ...rest
}: { isOn: boolean; isBusy: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      aria-busy={isBusy || undefined}
      className={clsx(
        "inline-flex min-h-9 items-center gap-2 rounded-md px-3 text-sm font-semibold whitespace-nowrap pointer-coarse:min-h-11",
        isOn ? "bg-brand text-on-brand" : "text-ink hover:bg-brand-tint",
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Two days, in a dialog: the first and the last of the range, both counted. */
function RangeDialog({
  span,
  onClose,
  onPick,
}: {
  span: Span;
  onClose: () => void;
  onPick: (start: string, end: string) => void;
}) {
  const today = todayIso();
  const [start, setStart] = useState("start" in span ? span.start : "");
  const [end, setEnd] = useState("start" in span ? span.end : today);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wrong = rangeProblem(start, end, today);
    if (wrong) return setProblem(wrong);
    onPick(start, end);
  };

  return (
    <Dialog title="Custom range" onClose={onClose}>
      <form noValidate onSubmit={submit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From">
            {(control) => (
              <TextInput
                {...control}
                type="date"
                name="start_date"
                max={end || today}
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            )}
          </Field>
          <Field label="To">
            {(control) => (
              <TextInput
                {...control}
                type="date"
                name="end_date"
                min={start || undefined}
                max={today}
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            )}
          </Field>
        </div>
        {problem && (
          <p role="alert" className="text-sm font-semibold text-bad-text">
            {problem}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="primary">
            Show these days
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The figures, for the span they are of: while another is on its way, that is the one before. */
function Figures({ metrics }: { metrics: Metrics }) {
  const submitted = Number(metrics.funnel?.submitted ?? 0);
  const shown: Span =
    metrics.start_date && metrics.end_date
      ? { start: metrics.start_date, end: metrics.end_date }
      : { days: metrics.days };
  if (submitted === 0) return <Nothing span={shown} />;
  const during = "start" in shown ? `between ${shown.start} and ${shown.end}` : `in the last ${shown.days} days`;
  const splits = splitsOf(metrics);

  return (
    <>
      <section aria-label="Response rate" className="rounded-lg bg-panel px-4 py-4 sm:px-5">
        <p className="text-sm font-semibold text-soft">Response rate</p>
        <p className="font-sign text-4xl font-extrabold tabular-nums">{rateText(metrics.response_rate, submitted)}</p>
        <p className="text-sm text-soft">
          Of {submitted} sent {during}
        </p>
      </section>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="Funnel">
          <Bars
            label="Applications at each stage"
            bars={FUNNEL.map(([key, name]) => ({ key, name, value: Number(metrics.funnel?.[key] ?? 0) }))}
          />
        </Panel>
        {splits.map((split) => (
          <Panel key={split.key} title={split.title}>
            <Bars
              tone="lake"
              label={`Applications sent, ${split.title.toLowerCase()}`}
              bars={split.rows.map((row) => ({
                key: row.key,
                name: row.name,
                value: row.submitted,
                detail: `${row.responded} responded · ${row.rate}`,
              }))}
            />
          </Panel>
        ))}
      </div>
      <p className="text-sm text-soft">Bars count applications {during}. Each split shows how many heard back.</p>
    </>
  );
}

/** Nothing was sent in this span. The longest one has never had anything sent. */
function Nothing({ span }: { span: Span }) {
  if ("start" in span) {
    return (
      <Panel title="Insights">
        <Empty title={`No applications sent between ${span.start} and ${span.end}.`}>
          Try selecting a broader date range or choosing a preset window.
        </Empty>
      </Panel>
    );
  }
  if (span.days >= LONGEST) {
    return (
      <Panel title="Insights">
        <Empty
          title="Insights appear once you've sent your first application."
          action={
            <ButtonLink to="/jobs" look="primary">
              Open Jobs
            </ButtonLink>
          }
        >
          Mark a job as applied from Jobs.
        </Empty>
      </Panel>
    );
  }
  const longer = WINDOWS.filter((days) => days > span.days).map(windowLabel);
  return (
    <Panel title="Insights">
      <Empty title={`No applications sent in the last ${span.days} days.`}>
        Try a longer window: {longer.join(" or ")}.
      </Empty>
    </Panel>
  );
}
