import { type ReactNode, useState } from "react";
import { CARD_PAGE_SIZE } from "@/domain/overview";
import { Bars } from "@/ui/Chart";
import { Pager } from "@/ui/Figures";
import { Empty } from "@/ui/States";

interface PagedProps<Row> {
  rows: readonly Row[];
  /** What is paged, plural: "places", "errors". */
  noun: string;
  emptyText: string;
  /** One page's rows, drawn. */
  children: (page: readonly Row[]) => ReactNode;
  /** Under the page, above the pager: a note about the whole list. */
  extra?: ReactNode;
}

/**
 * A card's list, `CARD_PAGE_SIZE` rows a page, with the in-panel pager once it is longer
 * (`admin-overview.js`: `renderPaginatedBars`, `errorsCard`). A new answer starts again
 * from the first page: the tab keys it by when its data arrived.
 */
export function Paged<Row>({ rows, noun, emptyText, children, extra }: PagedProps<Row>) {
  const [offset, setOffset] = useState(0);
  if (!rows.length) return <Empty>{emptyText}</Empty>;
  return (
    <>
      {children(rows.slice(offset, offset + CARD_PAGE_SIZE))}
      {extra}
      {rows.length > CARD_PAGE_SIZE && (
        <div className="mt-auto pt-3">
          <Pager
            isCompact
            offset={offset}
            limit={CARD_PAGE_SIZE}
            total={rows.length}
            noun={noun}
            onChange={setOffset}
          />
        </div>
      )}
    </>
  );
}

interface PagedBarsProps<Row> {
  rows: readonly Row[] | null | undefined;
  noun: string;
  emptyText: string;
  label: (row: Row) => string;
  value: (row: Row) => number;
  detail?: (row: Row) => string | null;
  title?: (row: Row) => string | undefined;
  extra?: ReactNode;
}

/** Ranked bars, paged, every page on the whole list's scale. */
export function PagedBars<Row>({ rows, noun, emptyText, extra, ...bars }: PagedBarsProps<Row>) {
  const list = rows ?? [];
  const peak = Math.max(...list.map((row) => Number(bars.value(row)) || 0), 1);
  return (
    <Paged rows={list} noun={noun} emptyText={emptyText} extra={extra}>
      {(page) => <Bars rows={page} peak={peak} emptyText={emptyText} {...bars} />}
    </Paged>
  );
}
