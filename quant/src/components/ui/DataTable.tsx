import { useMemo, useState, type MouseEvent } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  Download,
  Rows3,
  Search,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { buildCsv } from "@/lib/format";
import { usePreferences } from "@/lib/theme";
import { Button } from "./Button";
import { EmptyState } from "./States";

type ColumnAlignMeta = { align?: "start" | "end" | "left" | "right" } | undefined;

function isEndAligned(meta: unknown): boolean {
  const align = (meta as ColumnAlignMeta)?.align;
  return align === "end" || align === "right";
}

function isInteractiveTarget(target: EventTarget | null, rowEl: HTMLElement): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const interactive = target.closest(
    'button, a, input, select, textarea, label, summary, [role="button"], [role="checkbox"]'
  );
  return Boolean(interactive && interactive !== rowEl);
}

export interface DataTableProps<TData> {
  caption: string;
  data: TData[];
  columns: ColumnDef<TData, unknown>[];
  searchPlaceholder?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  csvFilename?: string;
  pageSize?: number;
  getRowId?: (row: TData, index: number) => string;
  onRowClick?: (row: TData) => void;
}

export function DataTable<TData>({
  caption,
  data,
  columns,
  searchPlaceholder = "Filter rows…",
  emptyTitle = "No rows to display",
  emptyDescription,
  csvFilename,
  pageSize = 25,
  getRowId,
  onRowClick,
}: DataTableProps<TData>) {
  const { density, toggleDensity } = usePreferences();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter, columnVisibility },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize } },
    getRowId,
  });

  const visibleColumns = table.getVisibleLeafColumns();
  const rows = table.getRowModel().rows;
  const totalFiltered = table.getFilteredRowModel().rows.length;
  const trimmedFilter = globalFilter.trim();
  const isFilteredEmpty = rows.length === 0 && data.length > 0 && trimmedFilter.length > 0;

  const canExport = Boolean(csvFilename && totalFiltered > 0);
  const cellPad = density === "compact" ? "px-3 py-1.5 text-xs" : "px-3.5 py-2.5 text-sm";

  const exportCsv = () => {
    if (!csvFilename) return;
    const headers = visibleColumns.map((col) =>
      typeof col.columnDef.header === "string" ? col.columnDef.header : col.id
    );
    const bodyRows = table
      .getFilteredRowModel()
      .rows.map((row) => visibleColumns.map((col) => row.getValue(col.id)));
    const csv = buildCsv(headers, bodyRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFilename.endsWith(".csv") ? csvFilename : `${csvFilename}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const hideableColumns = useMemo(
    () => table.getAllLeafColumns().filter((col) => col.getCanHide()),
    [table]
  );

  const handleRowClick = (event: MouseEvent<HTMLTableRowElement>, original: TData) => {
    if (!onRowClick) return;
    if (isInteractiveTarget(event.target, event.currentTarget)) return;
    onRowClick(original);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[200px] flex-1 max-w-xs">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--q-text-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] pl-8 pr-3 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={toggleDensity}
            leftIcon={<Rows3 className="h-3.5 w-3.5" />}
            aria-label={`Table density: ${density}. Toggle density`}
          >
            {density === "compact" ? "Compact" : "Comfortable"}
          </Button>

          {hideableColumns.length > 0 && (
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button variant="outline" size="sm" leftIcon={<Columns3 className="h-3.5 w-3.5" />}>
                  Columns
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={4}
                  className="z-[var(--q-z-popover)] w-52 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] p-2 shadow-[var(--q-shadow-md)]"
                >
                  <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                    Toggle columns
                  </p>
                  <div className="mt-1 space-y-1">
                    {hideableColumns.map((col) => {
                      const label =
                        typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                      return (
                        <label
                          key={col.id}
                          className="flex items-center gap-2 rounded px-2 py-1 text-xs text-[var(--q-text-primary)] hover:bg-[var(--q-bg-subtle)] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={col.getIsVisible()}
                            onChange={col.getToggleVisibilityHandler()}
                            className="accent-[var(--q-accent-fill)]"
                          />
                          <span className="truncate">{label}</span>
                        </label>
                      );
                    })}
                  </div>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}

          {csvFilename && (
            <Button
              variant="outline"
              size="sm"
              disabled={!canExport}
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={exportCsv}
            >
              CSV
            </Button>
          )}
        </div>
      </div>

      {isFilteredEmpty ? (
        <EmptyState
          title={`No rows match "${trimmedFilter}"`}
          description={`Filtered 0 of ${data.length} available rows.`}
          action={
            <Button
              variant="outline"
              size="sm"
              leftIcon={<X className="h-3.5 w-3.5" />}
              onClick={() => setGlobalFilter("")}
            >
              Clear search
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : (
        <div className="overflow-x-auto rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)]">
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">{caption}</caption>
            <thead className="sticky top-0 z-[var(--q-z-sticky)] bg-[var(--q-bg-elevated)]">
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id} className="border-b border-[var(--q-border-default)]">
                  {group.headers.map((header) => {
                    const sorted = header.column.getIsSorted();
                    const canSort = header.column.getCanSort();
                    const alignEnd = isEndAligned(header.column.columnDef.meta);
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        aria-sort={
                          sorted === "asc"
                            ? "ascending"
                            : sorted === "desc"
                              ? "descending"
                              : canSort
                                ? "none"
                                : undefined
                        }
                        className={cn(
                          "whitespace-nowrap px-3.5 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--q-text-muted)]",
                          alignEnd && "text-right"
                        )}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className={cn(
                              "inline-flex items-center gap-1 hover:text-[var(--q-text-primary)] cursor-pointer",
                              alignEnd && "flex-row-reverse"
                            )}
                          >
                            <span>
                              {flexRender(header.column.columnDef.header, header.getContext())}
                            </span>
                            {sorted === "asc" ? (
                              <ArrowUp className="h-3 w-3 text-[var(--q-accent)]" aria-hidden="true" />
                            ) : sorted === "desc" ? (
                              <ArrowDown className="h-3 w-3 text-[var(--q-accent)]" aria-hidden="true" />
                            ) : (
                              <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          flexRender(header.column.columnDef.header, header.getContext())
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-[var(--q-border-subtle)]">
              {rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? (e) => handleRowClick(e, row.original) : undefined}
                  className={cn(
                    "transition-colors hover:bg-[var(--q-bg-subtle)]",
                    onRowClick && "cursor-pointer"
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const alignEnd = isEndAligned(cell.column.columnDef.meta);
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          cellPad,
                          "whitespace-nowrap text-[var(--q-text-primary)]",
                          alignEnd && "q-num text-right"
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {table.getPageCount() > 1 && (
        <div className="flex items-center justify-between text-xs text-[var(--q-text-secondary)]">
          <span className="q-num">
            Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()} ({totalFiltered}{" "}
            rows)
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
