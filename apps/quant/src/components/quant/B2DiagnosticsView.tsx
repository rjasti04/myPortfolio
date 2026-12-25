import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/States";
import { GlossaryHint } from "@/components/ui/Tooltip";
import { B2_SECTIONS, formatMetricValue, getDiagValue, isFiniteNumber } from "@/lib/analytics";
import { fmtNum, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { lookupGlossary } from "@/lib/glossary";

interface SubperiodRow {
  n?: number | null;
  cagr?: number | null;
  vol?: number | null;
  sharpe?: number | null;
  max_dd?: number | null;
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
    return (
      <EmptyState
        title="No analytical diagnostics stored"
        description="Complete a backtest run to populate the 60+ structured analytical diagnostics."
      />
    );
  }

  const subperiods = getDiagValue(diagnostics, "stability.subperiods") as Record<string, SubperiodRow> | undefined;
  const factorBetas = getDiagValue(diagnostics, "benchmark.factor.betas") as Record<string, number | null> | undefined;
  const factorBetaT = getDiagValue(diagnostics, "benchmark.factor.beta_t") as Record<string, number | null> | undefined;
  const icDecay = getDiagValue(diagnostics, "signal.ic_decay") as Record<string, number | null> | undefined;
  const quintileReturns = getDiagValue(diagnostics, "signal.quintile_returns") as Array<number | null> | undefined;
  const byAssetClass = getDiagValue(diagnostics, "signal.by_asset_class") as Record<string, number | null> | undefined;

  return (
    <div className="space-y-4">
      <div className="relative max-w-sm">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--q-text-muted)]"
          aria-hidden="true"
        />
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter diagnostics (e.g. ulcer, cvar, dsr, lo)…"
          aria-label="Filter analytical diagnostics"
          className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] pl-8 pr-3 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
        />
      </div>

      {/* Scalar Diagnostic Sections */}
      <div className="grid gap-4 lg:grid-cols-2">
        {filteredSections.map((section) => (
          <Card key={section.id}>
            <CardHeader title={section.title} description={section.description} meta={section.fields.length} />
            <CardContent>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                {section.fields.map((field) => {
                  const raw = getDiagValue(diagnostics, field.path);
                  const hint = lookupGlossary(field.path);
                  return (
                    <div
                      key={field.path}
                      className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2.5 py-2"
                    >
                      <dt className="flex items-center justify-between gap-1 text-[11px] text-[var(--q-text-muted)]">
                        <span>{field.label}</span>
                        {hint && <GlossaryHint term={field.label} definition={hint} />}
                      </dt>
                      <dd className="q-num mt-0.5 text-sm font-medium text-[var(--q-text-primary)]">
                        {formatMetricValue(raw, field.format)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Regime Subperiods Table */}
      {subperiods && Object.keys(subperiods).length > 0 && (!q || "subperiods regime 2008 2021".includes(q)) && (
        <Card>
          <CardHeader
            title="Regime Subperiods"
            description="Performance stability across full sample, excluding 2008 GFC, pre-2021, and post-2021 regimes."
          />
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <caption className="sr-only">Regime subperiod performance</caption>
                <thead>
                  <tr className="border-b border-[var(--q-border-default)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                    <th scope="col" className="px-3 py-2">
                      Regime
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Sessions
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      CAGR
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Volatility
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Sharpe
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Max DD
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--q-border-subtle)]">
                  {Object.entries(subperiods).map(([periodKey, row]) => (
                    <tr key={periodKey}>
                      <th scope="row" className="px-3 py-2 font-medium text-[var(--q-text-primary)]">
                        {humanize(periodKey)}
                      </th>
                      <td className="q-num px-3 py-2 text-right text-[var(--q-text-secondary)]">{fmtNum(row?.n, 0)}</td>
                      <td className="q-num px-3 py-2 text-right text-[var(--q-text-primary)]">
                        {fmtSignedPct(row?.cagr, 2)}
                      </td>
                      <td className="q-num px-3 py-2 text-right text-[var(--q-text-secondary)]">
                        {fmtPct(row?.vol, 2)}
                      </td>
                      <td className="q-num px-3 py-2 text-right font-medium text-[var(--q-text-primary)]">
                        {fmtNum(row?.sharpe, 2)}
                      </td>
                      <td className="q-num px-3 py-2 text-right text-[var(--q-text-secondary)]">
                        {fmtPct(row?.max_dd, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Structured Attribution Sub-tables: Factor Betas, Asset Classes, IC Decay, Quintiles */}
      <div className="grid gap-4 lg:grid-cols-2">
        {factorBetas && Object.keys(factorBetas).length > 0 && (!q || "factor betas mkt smb hml mom".includes(q)) && (
          <Card>
            <CardHeader title="Factor Regression Betas" description="Newey-West HAC exposures to in-house factors." />
            <CardContent>
              <table className="w-full border-collapse text-left text-xs">
                <caption className="sr-only">Factor betas</caption>
                <thead>
                  <tr className="border-b border-[var(--q-border-default)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                    <th scope="col" className="px-3 py-1.5">
                      Factor
                    </th>
                    <th scope="col" className="px-3 py-1.5 text-right">
                      Beta
                    </th>
                    <th scope="col" className="px-3 py-1.5 text-right">
                      NW t-stat
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--q-border-subtle)]">
                  {Object.entries(factorBetas).map(([name, val]) => (
                    <tr key={name}>
                      <th scope="row" className="px-3 py-1.5 font-medium text-[var(--q-text-primary)]">
                        {name.toUpperCase()}
                      </th>
                      <td className="q-num px-3 py-1.5 text-right text-[var(--q-text-primary)]">{fmtNum(val, 3)}</td>
                      <td className="q-num px-3 py-1.5 text-right text-[var(--q-text-secondary)]">
                        {fmtNum(factorBetaT?.[name], 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}

        {byAssetClass &&
          Object.keys(byAssetClass).length > 0 &&
          (!q || "asset class attribution contribution".includes(q)) && (
            <Card>
              <CardHeader
                title="Return Attribution by Asset Class"
                description="Cumulative gross contribution split by asset class."
              />
              <CardContent>
                <table className="w-full border-collapse text-left text-xs">
                  <caption className="sr-only">Return by asset class</caption>
                  <thead>
                    <tr className="border-b border-[var(--q-border-default)] text-[11px] uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                      <th scope="col" className="px-3 py-1.5">
                        Asset class
                      </th>
                      <th scope="col" className="px-3 py-1.5 text-right">
                        Contribution
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--q-border-subtle)]">
                    {Object.entries(byAssetClass).map(([cls, val]) => (
                      <tr key={cls}>
                        <th scope="row" className="px-3 py-1.5 font-medium text-[var(--q-text-primary)]">
                          {humanize(cls)}
                        </th>
                        <td className="q-num px-3 py-1.5 text-right text-[var(--q-text-primary)]">
                          {fmtSignedPct(val, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}

        {icDecay && Object.keys(icDecay).length > 0 && (!q || "ic decay horizon signal".includes(q)) && (
          <Card>
            <CardHeader
              title="Signal IC Decay (1–12 Months)"
              description="Mean Spearman rank IC across forward holding horizons."
            />
            <CardContent>
              <dl className="grid grid-cols-3 gap-2 text-xs sm:grid-cols-4">
                {Object.entries(icDecay).map(([h, val]) => (
                  <div
                    key={h}
                    className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2.5 py-1.5"
                  >
                    <dt className="text-[11px] text-[var(--q-text-muted)]">{h}m horizon</dt>
                    <dd className="q-num font-medium text-[var(--q-text-primary)]">
                      {isFiniteNumber(val) ? fmtNum(val, 3) : "—"}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        )}

        {Array.isArray(quintileReturns) &&
          quintileReturns.length > 0 &&
          (!q || "quintile q1 q5 spread".includes(q)) && (
            <Card>
              <CardHeader
                title="Signal Quintile Returns (Q1 → Q5)"
                description="Mean forward 1-month return across signal quintiles."
              />
              <CardContent>
                <dl className="grid grid-cols-5 gap-2 text-xs">
                  {quintileReturns.map((val, idx) => (
                    <div
                      key={idx}
                      className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2 py-2 text-center"
                    >
                      <dt className="text-[11px] text-[var(--q-text-muted)]">Q{idx + 1}</dt>
                      <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">{fmtSignedPct(val, 2)}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
          )}
      </div>
    </div>
  );
}
