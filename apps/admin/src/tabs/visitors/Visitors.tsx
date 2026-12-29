import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { request } from "@/api/client";
import { tabKey, windowKey } from "@/api/queries";
import type { IpActivityItem, IpActivityReport } from "@/api/types";
import { PageHead } from "@/app/PageHead";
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
import { Panel } from "@/ui/Panel";
import { type Column, Table } from "@/ui/Table";
import { Arrived, Empty, Failure, Loading } from "@/ui/States";
import { Status, Tag } from "@/ui/Tag";

const none = <span className="text-fg-soft">—</span>;

const CELLS: Record<ColumnKey, (row: IpActivityItem) => ReactNode> = {
  ip: (row) => (
    <span className="flex items-center gap-2">
      <span className="font-mono text-sm font-medium">{row.ip_address}</span>
      {row.live && <Status tone="accent">Live</Status>}
      {row.is_new && <Tag>New</Tag>}
      {row.is_loopback && <Tag>Proxy</Tag>}
    </span>
  ),
  location: (row) => locationText(row.location) || none,
  first: (row) => <Time value={row.first_seen_at} />,
  last: (row) => <Time value={row.last_seen_at} />,
  sessions: (row) => formatNumber(row.sessions),
  events: (row) => (
    <>
      <span>{formatNumber(row.events)}</span>
      <span className="ml-1.5 inline-block w-11 text-fg-soft">{formatPercent(row.share)}</span>
    </>
  ),
  signins: (row) => {
    if (!row.sign_ins && !row.last_sign_in_at) return none;
    return (
      <>
        <span>{formatNumber(row.sign_ins)}</span>
        {row.last_sign_in_at && (
          <span className="block text-sm text-fg-soft">
            last <Time value={row.last_sign_in_at} />
          </span>
        )}
      </>
    );
  },
  devices: (row) =>
    row.devices?.length ? (
      <span className="flex gap-3">
        {row.devices.map((device) => (
          <span key={device.device}>{deviceChip(device)}</span>
        ))}
      </span>
    ) : (
      none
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
  const shown = query.isError ? undefined : query.data;

  return (
    <>
      <PageHead title="Visitors" />
      <Arrived
        isBusy={query.isFetching}
        text={query.data && !query.isError ? addressCount(query.data.total_ips) : ""}
      />
      <Panel
        title={shown ? visitorsTitle(q) : "Visitor addresses"}
        meta={shown && visitorsMeta(shown)}
        isFlush
        actions={
          <div className="flex w-full flex-wrap gap-x-4 gap-y-3 lg:w-auto">
            <SearchField
              className="w-full sm:flex-[1_1_16rem] lg:w-80"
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
              className="w-full sm:w-auto"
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
        }
      >
        <div aria-busy={query.isFetching || undefined}>
          {query.isPending ? (
            <div className="px-5 py-4">
              <Loading rows={5} />
            </div>
          ) : query.isError ? (
            <div className="p-4">
              <Failure onRetry={() => void query.refetch()} />
            </div>
          ) : (
            <Results data={query.data} q={q} onPage={(next) => setPage({ at, offset: next })} />
          )}
        </div>
        <details className="group border-t border-line px-4 py-2 sm:px-5">
          <summary className="flex min-h-7 list-none items-center gap-1 font-medium text-accent-fg hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden size={15} className="transition-transform duration-150 group-open:rotate-90" />
            {CAVEATS_TITLE}
          </summary>
          <ul className="mt-1 mb-2 max-w-prose list-disc space-y-1.5 pl-5 text-fg-soft">
            {CAVEATS.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </details>
      </Panel>
    </>
  );
}

function Results({ data, q, onPage }: { data: IpActivityReport; q: string; onPage: (offset: number) => void }) {
  if (!data.items?.length) {
    return (
      <div className="px-4 py-4 sm:px-5">
        <Empty>{visitorsEmpty(q)}</Empty>
      </div>
    );
  }
  return (
    <>
      <Table
        caption={visitorsCaption(data.window_days)}
        columns={TABLE_COLUMNS}
        rows={data.items}
        rowKey={(row) => row.ip_address}
      />
      {data.total_ips > data.limit && (
        <div className="border-t border-line px-4 py-3 sm:px-5">
          <Pager offset={data.offset} limit={data.limit} total={data.total_ips} noun="addresses" onChange={onPage} />
        </div>
      )}
    </>
  );
}
