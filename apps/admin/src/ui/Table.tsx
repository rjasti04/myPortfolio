import { clsx } from "clsx";
import type { ReactNode } from "react";

export interface Column<Row> {
  key: string;
  label: string;
  /** What a short label stands for, on hover: "Owner analytics" for "Analytics". */
  title?: string;
  /** Figures line up on the right, marks in the middle. */
  align?: "start" | "end" | "center";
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
}

const ALIGN = { start: "text-left", end: "text-right", center: "text-center" };

/** Below 1024 px the first column stays while the rest scrolls, so a row keeps its name. */
const HELD = "max-lg:sticky max-lg:left-0 max-lg:z-1 max-lg:border-r max-lg:border-line";

/**
 * A scannable table in its own scroll region: a wide one scrolls sideways inside its panel,
 * never the page. The region takes the focus, so that the keyboard can scroll it too.
 */
export function Table<Row>({ caption, columns, rows, rowKey, isRowCurrent }: TableProps<Row>) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="overflow-x-auto overscroll-x-contain focus-visible:-outline-offset-2 max-lg:more-to-the-right"
    >
      <table className="w-full border-separate border-spacing-0">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="bg-sunken">
            {columns.map((column, index) => (
              <th
                key={column.key}
                scope="col"
                title={column.title}
                className={clsx(
                  "px-2.5 py-2 text-sm font-medium whitespace-nowrap text-fg-soft first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5",
                  ALIGN[column.align ?? "start"],
                  index === 0 && [HELD, "max-lg:bg-sunken"],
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
                className={clsx("group", isCurrent ? "bg-accent-tint" : "hover:bg-hover")}
              >
                {columns.map((column, index) => (
                  <td
                    key={column.key}
                    className={clsx(
                      "h-11 border-t border-line px-2.5 py-1.5 whitespace-nowrap first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5",
                      ALIGN[column.align ?? "start"],
                      index === 0 && HELD,
                      index === 0 &&
                        (isCurrent
                          ? "current-mark max-lg:bg-accent-tint"
                          : "max-lg:bg-surface max-lg:group-hover:bg-hover"),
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
