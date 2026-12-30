import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/Card";
import { Facts } from "@/components/ui/Facts";
import { Field } from "@/components/ui/Field";
import { EmptyState } from "@/components/ui/States";
import { GlossaryHint } from "@/components/ui/Tooltip";
import { B2_SECTIONS, formatMetricValue, getDiagValue } from "@/lib/analytics";
import { cn } from "@/lib/cn";
import { fmtNum, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { lookupGlossary } from "@/lib/glossary";

interface SubperiodRow {
  n?: number | null;
  cagr?: number | null;
  vol?: number | null;
  sharpe?: number | null;
  max_dd?: number | null;
}

const PERIOD_WORDS: Record<string, string> = {
  full: "The whole test",
  ex_2008: "Without 2008",
  pre_2021: "Before 2021",
  post_2021: "From 2021 on",
};

/** A few rows of named figures. */
function FigureTable({
  title,
  description,
  columns,
  rows,
}: {
  title: string;
  description: string;
  columns: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
}) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <CardContent className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="border-b-2 border-[var(--q-track)]">
              {columns.map((column, index) => (
                <th
                  key={column}
                  scope="col"
                  className={cn(
                    "whitespace-nowrap px-3 py-2 text-xs font-semibold text-[var(--q-text-secondary)] first:pl-0 last:pr-0",
                    index > 0 && "text-right",
                  )}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--q-rule)]">
            {rows.map(([name, ...figures]) => (
              <tr key={name}>
                <th scope="row" className="py-2 pr-3 font-medium">
                  {name}
                </th>
                {figures.map((figure, index) => (
                  <td key={columns[index + 1]} className="q-num whitespace-nowrap px-3 py-2 text-right last:pr-0">
                    {figure}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export function B2DiagnosticsView({ diagnostics }: { diagnostics: Record<string, unknown> | null | undefined }) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!q) return B2_SECTIONS;
    return B2_SECTIONS.map((sec) => ({
      ...sec,
      fields: sec.fields.filter(
        (f) =>
          f.label.toLowerCase().includes(q) || f.path.toLowerCase().includes(q) || sec.title.toLowerCase().includes(q),
      ),
    })).filter((sec) => sec.fields.length > 0);
  }, [q]);

  if (!diagnostics || typeof diagnostics !== "object") {
    return <EmptyState title="No figures stored" description="They are worked out when a test finishes." />;
  }

  const record = <T,>(path: string) => getDiagValue(diagnostics, path) as Record<string, T> | undefined;
  const subperiods = Object.entries(record<SubperiodRow>("stability.subperiods") ?? {});
  const betas = Object.entries(record<number | null>("benchmark.factor.betas") ?? {});
  const betaT = record<number | null>("benchmark.factor.beta_t");
  const icDecay = Object.entries(record<number | null>("signal.ic_decay") ?? {});
  const byAssetClass = Object.entries(record<number | null>("signal.by_asset_class") ?? {});
  const fifths = getDiagValue(diagnostics, "signal.quintile_returns") as Array<number | null> | undefined;
  const wanted = (words: string) => !q || words.includes(q);

  const tables = [
    subperiods.length > 0 && wanted("periods subperiods regime 2008 2021") && (
      <FigureTable
        key="periods"
        title="Period by period"
        description="A strategy that only works in one stretch of history is a warning."
        columns={["Period", "Days", "CAGR", "Volatility", "Sharpe", "Max drawdown"]}
        rows={subperiods.map(([period, row]) => [
          PERIOD_WORDS[period] ?? humanize(period),
          fmtNum(row?.n, 0),
          fmtSignedPct(row?.cagr, 2),
          fmtPct(row?.vol, 2),
          fmtNum(row?.sharpe, 2),
          fmtPct(row?.max_dd, 2),
        ])}
      />
    ),
    betas.length > 0 && wanted("factor betas mkt smb hml mom") && (
      <FigureTable
        key="factors"
        title="Known effects behind the return"
        description="How far each well-known market effect explains it. A t-stat past 2 or -2 is unlikely to be luck."
        columns={["Effect", "Beta", "t-stat (Newey-West)"]}
        rows={betas.map(([name, value]) => [name.toUpperCase(), fmtNum(value, 3), fmtNum(betaT?.[name], 2)])}
      />
    ),
    byAssetClass.length > 0 && wanted("asset class attribution contribution") && (
      <FigureTable
        key="classes"
        title="Where the return came from"
        description="Added up over the whole test, before costs."
        columns={["Asset class", "Share of the return"]}
        rows={byAssetClass.map(([name, value]) => [humanize(name), fmtSignedPct(value, 2)])}
      />
    ),
    icDecay.length > 0 && wanted("ic decay horizon signal") && (
      <FigureTable
        key="decay"
        title="How long the signal lasts"
        description="Its correlation with returns this many months later. Further from zero is stronger."
        columns={["Months later", "Rank IC"]}
        rows={icDecay.map(([months, value]) => [months, fmtNum(value, 3)])}
      />
    ),
    Array.isArray(fifths) && fifths.length > 0 && wanted("quintile q1 q5 spread fifth") && (
      <FigureTable
        key="fifths"
        title="Weakest to strongest signal"
        description="Average return over the next month, with tickers split into five groups by signal."
        columns={["Group", "Next month"]}
        rows={fifths.map((value, index) => [
          index === 0 ? "Q1 (weakest)" : index === fifths.length - 1 ? `Q${index + 1} (strongest)` : `Q${index + 1}`,
          fmtSignedPct(value, 2),
        ])}
      />
    ),
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <Field
        type="search"
        label="Find a figure"
        placeholder="Sharpe, turnover, beta"
        value={filter}
        onValueChange={setFilter}
        className="max-w-sm"
      />

      {filteredSections.length === 0 && tables.length === 0 && (
        <EmptyState title={`No figure matches "${filter.trim()}"`} />
      )}

      <div className="grid items-start gap-5 lg:grid-cols-2">
        {filteredSections.map((section) => (
          <Card key={section.id}>
            <CardHeader title={section.title} description={section.description} />
            <CardContent>
              <Facts
                className="sm:grid-cols-3"
                items={section.fields.map((field) => {
                  const definition = lookupGlossary(field.path);
                  return {
                    key: field.path,
                    label: field.label,
                    value: formatMetricValue(getDiagValue(diagnostics, field.path), field.format),
                    aside: definition && <GlossaryHint term={field.label} definition={definition} />,
                  };
                })}
              />
            </CardContent>
          </Card>
        ))}
        {tables}
      </div>
    </div>
  );
}
