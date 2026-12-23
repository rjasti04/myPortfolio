/** What the report is made of. */
import { type ReactNode, useRef } from "react";
import { Icon } from "@/components/Icon";
import { useFocusKept } from "./focus";
import { loadReport, usePerReport } from "./report";

export const count = (value: number): string => value.toLocaleString();
export const percent = (share: number): string => `${Math.round(share * 100)}%`;
export const plural = (value: number, noun: string): string => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;

interface CardProps {
  title: string;
  icon: string;
  /** Beside the title. */
  meta?: string;
  className?: string;
  children: ReactNode;
}

export function Card({ title, icon, meta, className, children }: CardProps) {
  return (
    <section className={className ? `admin-card ${className}` : "admin-card"}>
      <div className="admin-card-head">
        <h2 className="admin-card-title">
          <Icon name={icon} />
          <span>{title}</span>
        </h2>
        {meta && <span className="admin-card-meta">{meta}</span>}
      </div>
      <div className="admin-card-body">{children}</div>
    </section>
  );
}

/** In place of a card whose figures did not come. A zero would be a measurement. */
export function FailedCard({ title, icon }: { title: string; icon: string }) {
  async function retry() {
    await loadReport();
    // The button goes with the failure. This one does the same.
    if (document.activeElement === document.body) {
      document.getElementById("app-act-refresh")?.focus({ preventScroll: true });
    }
  }
  return (
    <Card title={title} icon={icon} className="admin-card--error">
      <p className="admin-empty admin-empty--error" role="alert">
        Could not load this panel.
      </p>
      <button type="button" className="admin-btn admin-btn--quiet" onClick={() => void retry()}>
        <Icon name="rotate-right" />
        <span>Retry</span>
      </button>
    </Card>
  );
}

export function Nothing({ children }: { children: string }) {
  return (
    <div className="admin-empty">
      <Icon name="circle-info" />
      <span>{children}</span>
    </div>
  );
}

interface TileProps {
  label: string;
  /** Null where nothing was measured. */
  value: string | null;
  hint?: string;
  icon?: string;
  tone?: "live" | "quiet";
}

export function Tile({ label, value, hint, icon, tone }: TileProps) {
  return (
    <div className={tone ? `admin-kpi admin-kpi--${tone}` : "admin-kpi"}>
      <span className="admin-kpi-head">
        {icon && (
          <span className="admin-kpi-icon" aria-hidden="true">
            <Icon name={icon} />
          </span>
        )}
        <span className="admin-kpi-label">{label}</span>
      </span>
      <span className="admin-kpi-value">{value ?? "—"}</span>
      {hint && <span className="admin-kpi-hint">{hint}</span>}
    </div>
  );
}

export interface Bar {
  label: string;
  value: number;
  detail?: string;
  /** The whole of what the label shortens. */
  title?: string;
}

interface BarListProps {
  bars: readonly Bar[];
  /** What a full bar stands for. */
  peak: number;
  /** For names out of the code, such as a path. */
  isCode?: boolean;
}

export function BarList({ bars, peak, isCode }: BarListProps) {
  return (
    <ul className="admin-bars">
      {bars.map(({ label, value, detail, title }, index) => (
        <li key={index} className="admin-bar">
          <span className="admin-bar-head">
            <span className={isCode ? "admin-bar-label admin-bar-label--mono" : "admin-bar-label"} title={title}>
              {label}
            </span>
            <span className="admin-bar-value">{count(value)}</span>
          </span>
          {detail && <span className="admin-bar-detail">{detail}</span>}
          <span className="admin-bar-track" aria-hidden="true">
            <span
              className="admin-bar-fill"
              style={{ width: `${value > 0 ? Math.max(1, (value / Math.max(1, peak)) * 100) : 0}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

export const peakOf = (bars: readonly Bar[]): number => Math.max(...bars.map(({ value }) => value));

const PAGE_SIZE = 5;

interface PagedBarsProps {
  bars: readonly Bar[];
  /** What they are, for the buttons that turn the pages. */
  noun: string;
  isCode?: boolean;
  /** Below the bars, on every page. */
  children?: ReactNode;
}

/** Five bars at a time, all of them to one scale. */
export function PagedBars({ bars, noun, isCode, children }: PagedBarsProps) {
  const [page, setPage] = usePerReport(0);
  const steps = useRef<HTMLSpanElement>(null);
  useFocusKept(steps, "button:enabled");
  const lastPage = Math.ceil(bars.length / PAGE_SIZE) - 1;
  const from = page * PAGE_SIZE;
  const shown = bars.slice(from, from + PAGE_SIZE);
  return (
    <>
      <BarList bars={shown} peak={peakOf(bars)} isCode={isCode} />
      {children}
      {lastPage > 0 && (
        <nav className="admin-pager admin-pager--compact" aria-label={`${noun} pages`}>
          <span className="admin-pager-range">
            {count(from + 1)}–{count(from + shown.length)} of {count(bars.length)}
          </span>
          <span className="admin-pager-steps" ref={steps}>
            <PageButton
              label={`Previous ${noun}`}
              icon="chevron-left"
              isDisabled={page === 0}
              onClick={() => setPage(page - 1)}
            />
            <PageButton
              label={`Next ${noun}`}
              icon="chevron-right"
              isDisabled={page === lastPage}
              onClick={() => setPage(page + 1)}
            />
          </span>
        </nav>
      )}
    </>
  );
}

interface PageButtonProps {
  label: string;
  icon: string;
  isDisabled: boolean;
  onClick: () => void;
}

const PageButton = ({ label, icon, isDisabled, onClick }: PageButtonProps) => (
  <button
    type="button"
    className="admin-btn admin-btn--quiet admin-btn--icon"
    aria-label={label}
    title={label}
    disabled={isDisabled}
    onClick={onClick}
  >
    <Icon name={icon} />
  </button>
);
