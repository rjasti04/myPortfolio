import { useQuery } from "@tanstack/react-query";
import { Circle, Info } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { request } from "@/api/client";
import { tabKey, windowKey } from "@/api/queries";
import type { IpActivityItem, IpActivityReport } from "@/api/types";
import { useReportWindow } from "@/app/window";
import { formatNumber, formatPercent } from "@/domain/format";
import {
  addressCount,
  CAVEATS,
  CAVEATS_TITLE,
  COLUMNS,
  type ColumnKey,
  DEFAULT_SORT,
  deviceChip,
  ipActivityPath,
  isSort,
  locationText,
  PREFIX_MAX_LENGTH,
  PREFIX_PATTERN,
  type Sort,
  SORTS,
  visitorsCaption,
  visitorsEmpty,
  visitorsMeta,
  visitorsTitle,
} from "@/domain/visitors";
import { SearchField, Select } from "@/ui/Field";
import { Pager, Time } from "@/ui/Figures";
import { PageHead, Panel } from "@/ui/Layout";
import { type Column, Table } from "@/ui/Table";
import { Arrived, Empty, Failure, Loading } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const faint = <span className="text-fg-faint">—</span>;

const CELLS: Record<ColumnKey, (row: IpActivityItem) => ReactNode> = {
  ip: (row) => (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-xs whitespace-nowrap">{row.ip_address}</span>
      {row.live && (
        <Tag tone="good" icon={Circle}>
          Live
        </Tag>
      )}
      {row.is_new && <Tag tone="accent">New</Tag>}
      {row.is_loopback && <Tag>Proxy</Tag>}
    </span>
  ),
  location: (row) => locationText(row.location) || faint,
  first: (row) => <Time value={row.first_seen_at} />,
  last: (row) => <Time value={row.last_seen_at} />,
  sessions: (row) => formatNumber(row.sessions),
  events: (row) => (
    <>
      <span className="block">{formatNumber(row.events)}</span>
      <span className="block text-xs text-fg-faint">{formatPercent(row.share)}</span>
    </>
  ),
  signins: (row) => {
    if (!row.sign_ins && !row.last_sign_in_at) return faint;
    return (
      <>
        <span className="block">{formatNumber(row.sign_ins)}</span>
        {row.last_sign_in_at && (
          <span className="block text-xs text-fg-faint">
            last <Time value={row.last_sign_in_at} />
          </span>
        )}
      </>
    );
  },
  devices: (row) =>
    row.devices?.length ? (
      <span className="flex flex-wrap gap-1">
        {row.devices.map((device) => (
          <Tag key={device.device}>{deviceChip(device)}</Tag>
        ))}
      </span>
    ) : (
      faint
    ),
};

const TABLE_COLUMNS: Column<IpActivityItem>[] = COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  align: "align" in column ? column.align : undefined,
  cell: CELLS[column.key],
}));

/**
 * The admin page's Visitors, ported from `frontend/js/admin-visitors.js`: one row per IP
 * address that opened an anonymous session in the window, 25 a page. For the admin and a
 * superuser holding visitor IP activity (ADR-037); the server asks the same on its route.
 * Nothing here links an address to an account.
 */
export default function Visitors() {
  const { reportWindow } = useReportWindow();
  const at = windowKey(reportWindow);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  // A new window starts again from the first page; the search and the sort stay.
  const [page, setPage] = useState({ at, offset: 0 });
  const offset = page.at === at ? page.offset : 0;

  const query = useQuery({
    queryKey: tabKey("visitors", at, sort, q, offset),
    queryFn: ({ signal }) => request<IpActivityReport>(ipActivityPath(reportWindow, { sort, offset, q }), { signal }),
    // The rows stay while another page or sort of the same window loads, so the control that
    // asked keeps the focus. Never across windows: those are another window's figures.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === at ? previous : undefined),
  });

  // Arriving from Overview's Distinct IPs, the reader lands on this tab's title.
  const { state } = useLocation();
  const isArriving = (state as { focusHeading?: boolean } | null)?.focusHeading === true;
  useEffect(() => {
    if (isArriving) document.querySelector<HTMLElement>("#content h1")?.focus();
  }, [isArriving]);

  const restart = () => setPage({ at, offset: 0 });

  return (
    <>
      <PageHead title="Visitors" />
      <details className="mb-4 rounded-xl border border-line bg-surface px-4 py-2.5 text-sm shadow-card">
        <summary className="flex min-h-7 cursor-pointer items-center gap-2 font-medium text-fg-soft transition-colors duration-150 hover:text-fg pointer-coarse:min-h-11">
          <Info aria-hidden size={15} className="shrink-0 text-accent-fg" />
          {CAVEATS_TITLE}
        </summary>
        <ul className="mt-2 mb-1 list-disc space-y-1.5 pl-5 text-fg-soft">
          {CAVEATS.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      </details>
      <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-3.5 shadow-card">
        <SearchField
          className="min-w-0 flex-[1_1_16rem] sm:max-w-md"
          label="Filter by IP address prefix"
          placeholder="IP prefix, e.g. 203.0.113"
          maxLength={PREFIX_MAX_LENGTH}
          pattern={PREFIX_PATTERN}
          onSearch={(value) => {
            setQ(value);
            restart();
          }}
        />
        <Select
          className="min-w-[10rem] flex-1 sm:flex-none"
          label="Sort by"
          value={sort}
          options={SORTS}
          onChange={(value) => {
            if (!isSort(value)) return;
            setSort(value);
            restart();
          }}
        />
      </div>
      <Arrived
        isBusy={query.isFetching}
        text={query.data && !query.isError ? addressCount(query.data.total_ips) : ""}
      />
      <div aria-busy={query.isFetching || undefined}>
        {query.isPending ? (
          <Loading rows={5} />
        ) : query.isError ? (
          <Panel title="Visitor addresses">
            <Failure onRetry={() => void query.refetch()} />
          </Panel>
        ) : (
          <Results data={query.data} q={q} onPage={(next) => setPage({ at, offset: next })} />
        )}
      </div>
    </>
  );
}

function Results({ data, q, onPage }: { data: IpActivityReport; q: string; onPage: (offset: number) => void }) {
  return (
    <Panel title={visitorsTitle(q)} meta={visitorsMeta(data)} isFlush>
      {data.items?.length ? (
        <>
          <Table
            caption={visitorsCaption(data.window_days)}
            columns={TABLE_COLUMNS}
            rows={data.items}
            rowKey={(row) => row.ip_address}
          />
          {data.total_ips > data.limit && (
            <div className="border-t border-line bg-sunken/50 px-4 pb-3">
              <Pager
                offset={data.offset}
                limit={data.limit}
                total={data.total_ips}
                noun="addresses"
                onChange={onPage}
              />
            </div>
          )}
        </>
      ) : (
        <div className="px-4">
          <Empty>{visitorsEmpty(q)}</Empty>
        </div>
      )}
    </Panel>
  );
}
