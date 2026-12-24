import { clsx } from "clsx";
import type { ReactNode } from "react";

export interface Column<Row> {
  key: string;
  label: string;
  /** Figures line up on the right. */
  align?: "start" | "end";
  /** Identifiers (addresses, paths, request ids) in the code face. */
  isMono?: boolean;
  className?: string;
  cell: (row: Row) => ReactNode;
}

interface TableProps<Row> {
  /** Names the table and its scroll region for a screen reader. */
  caption: string;
  columns: Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** A row that is open, or picked. */
  isRowCurrent?: (row: Row) => boolean;
  className?: string;
}

/**
 * A table in its own scroll region: a wide one scrolls sideways inside its panel, never the
 * page (R22). The region takes the focus, so that the keyboard can scroll it too.
 */
export function Table<Row>({ caption, columns, rows, rowKey, isRowCurrent, className }: TableProps<Row>) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className={clsx("overflow-x-auto overscroll-x-contain", className)}
    >
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line bg-sunken">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={clsx(
                  "px-3 py-1.5 text-xs font-semibold text-fg-soft",
                  column.align === "end" ? "text-right" : "text-left",
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isCurrent = isRowCurrent?.(row) ?? false;
            return (
              <tr
                key={rowKey(row)}
                aria-current={isCurrent || undefined}
                className={clsx(
                  "border-b border-line last:border-b-0",
                  isCurrent ? "bg-accent-tint" : "hover:bg-hover",
                )}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={clsx(
                      "px-3 py-2 align-top",
                      column.align === "end" && "text-right whitespace-nowrap",
                      column.isMono && "font-mono text-xs",
                      column.className,
                    )}
                  >
                    {column.cell(row) ?? "—"}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
