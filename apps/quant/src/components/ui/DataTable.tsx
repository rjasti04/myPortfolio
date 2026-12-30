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
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, Download, Rows3, Search, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { buildCsv } from "@/lib/format";
import { usePreferences } from "@/lib/theme";
import { Button } from "./Button";
import { EmptyState } from "./States";

type ColumnMeta = { align?: "start" | "end" | "left" | "right"; wrap?: boolean } | undefined;

function isEndAligned(meta: unknown): boolean {
  const align = (meta as ColumnMeta)?.align;
  return align === "end" || align === "right";
}

/** Below desktop width the first column stays put while the rest scrolls sideways. */
const PINNED =
  "max-lg:sticky max-lg:left-0 max-lg:z-[1] max-lg:bg-[var(--q-bg-surface)] max-lg:min-w-28 max-lg:max-w-[46vw] max-lg:whitespace-normal max-lg:break-words";

function isInteractiveTarget(target: EventTarget | null, rowEl: HTMLElement): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const interactive = target.closest(
    'button, a, input, select, textarea, label, summary, [role="button"], [role="checkbox"]',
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
  /** Column ids left out until the reader turns them on under Columns. */
  hiddenColumns?: readonly string[];
  getRowId?: (row: TData, index: number) => string;
  onRowClick?: (row: TData) => void;
}

export function DataTable<TData>({
  caption,
  data,
  columns,
  searchPlaceholder = "Search this table",
  emptyTitle = "Nothing here yet",
  emptyDescription,
  csvFilename,
  pageSize = 25,
  hiddenColumns = [],
  getRowId,
  onRowClick,
}: DataTableProps<TData>) {
  const { density, toggleDensity } = usePreferences();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() =>
    Object.fromEntries(hiddenColumns.map((id) => [id, false])),
  );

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
  const cellPad = density === "compact" ? "px-3 py-1.5 text-xs" : "px-3 py-3 text-sm";

  const exportCsv = () => {
    if (!csvFilename) return;
    const headers = visibleColumns.map((col) =>
      typeof col.columnDef.header === "string" ? col.columnDef.header : col.id,
    );
    const bodyRows = table.getFilteredRowModel().rows.map((row) => visibleColumns.map((col) => row.getValue(col.id)));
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

  const hideableColumns = useMemo(() => table.getAllLeafColumns().filter((col) => col.getCanHide()), [table]);

  const handleRowClick = (event: MouseEvent<HTMLTableRowElement>, original: TData) => {
    if (!onRowClick) return;
    if (isInteractiveTarget(event.target, event.currentTarget)) return;
    onRowClick(original);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[200px] flex-1 max-w-xs">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--q-text-secondary)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="q-field h-10 w-full pl-9 pr-3 text-sm"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={toggleDensity}
            leftIcon={<Rows3 className="h-3.5 w-3.5" />}
            aria-label={density === "compact" ? "Tight rows, change to roomy" : "Roomy rows, change to tight"}
          >
            <span className="max-sm:sr-only">{density === "compact" ? "Tight rows" : "Roomy rows"}</span>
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
                  className="z-[var(--q-z-popover)] w-56 border-2 border-[var(--q-control)] bg-[var(--q-bg-plate)] p-2 shadow-[var(--q-shadow-float)]"
                >
                  <p className="q-display px-2 py-1 text-sm font-semibold">Show columns</p>
                  <div className="mt-1 space-y-1">
                    {hideableColumns.map((col) => {
                      const label = typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                      return (
                        <label
                          key={col.id}
                          className="flex items-center gap-2 px-2 py-1.5 text-sm hover:bg-[var(--q-bg-hover)] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={col.getIsVisible()}
                            onChange={col.getToggleVisibilityHandler()}
                          />
                          <span className="min-w-0">{label}</span>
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
              <span>
                <span className="max-sm:sr-only">Download</span> CSV
              </span>
            </Button>
          )}
        </div>
      </div>

      {isFilteredEmpty ? (
        <EmptyState
          title={`Nothing matches "${trimmedFilter}"`}
          description={`${data.length} ${data.length === 1 ? "row is" : "rows are"} hidden by this search.`}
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
        <div className="relative overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">{caption}</caption>
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id} className="border-b-2 border-[var(--q-track)]">
                  {group.headers.map((header, index) => {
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
                          "whitespace-nowrap px-3 py-2 text-xs font-semibold text-[var(--q-text-secondary)]",
                          alignEnd && "text-right",
                          index === 0 && PINNED,
                        )}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className={cn(
                              "inline-flex items-center gap-1 hover:text-[var(--q-text-primary)] cursor-pointer",
                              alignEnd && "flex-row-reverse",
                            )}
                          >
                            <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                            {sorted === "asc" ? (
                              <ArrowUp className="h-3 w-3" aria-hidden="true" />
                            ) : sorted === "desc" ? (
                              <ArrowDown className="h-3 w-3" aria-hidden="true" />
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
            <tbody className="divide-y divide-[var(--q-rule)]">
              {rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? (e) => handleRowClick(e, row.original) : undefined}
                  className={cn("transition-colors hover:bg-[var(--q-bg-hover)]", onRowClick && "cursor-pointer")}
                >
                  {row.getVisibleCells().map((cell, index) => {
                    const alignEnd = isEndAligned(cell.column.columnDef.meta);
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          cellPad,
                          !(cell.column.columnDef.meta as ColumnMeta)?.wrap && "whitespace-nowrap",
                          alignEnd && "q-num text-right",
                          index === 0 && PINNED,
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
        <div className="flex items-center justify-between gap-3 text-xs text-[var(--q-text-secondary)]">
          <span className="q-num">
            Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()} ({totalFiltered} rows)
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
            >
              Previous
            </Button>
            <Button variant="outline" size="sm" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
