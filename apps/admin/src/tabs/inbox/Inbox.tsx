import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  CircleCheck,
  Eye,
  EyeOff,
  type LucideIcon,
  RotateCcw,
  Send,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AdminError, request } from "@/api/client";
import { tabKey } from "@/api/queries";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { formatDate, plural } from "@/domain/format";
import {
  type ContactMessage,
  type ContactMessageList,
  INBOX_WORDS,
  inboxPath,
  lastFullOffset,
  PAGE_SIZE,
  preview,
  replyHref,
  senderName,
  senderOf,
} from "@/domain/inbox";
import { INBOX_STATUSES } from "@/domain/labels/inbox";
import type { Tone } from "@/domain/labels/shell";
import { Button, ButtonAnchor } from "@/ui/Button";
import { Pager, Time } from "@/ui/Figures";
import { PageHead, Panel } from "@/ui/Layout";
import { Arrived, Empty, Failure, Loading } from "@/ui/States";
import { Tag } from "@/ui/Tag";

type Action = "archive" | "delete";

interface Write {
  message: ContactMessage;
  action: Action;
  /** For an archive: true to archive, false to move it back to the inbox. */
  archived?: boolean;
}

const STATUS_ICONS: Record<string, LucideIcon> = { sent: CircleCheck, failed: TriangleAlert };
const UNKNOWN_STATUS = INBOX_STATUSES.pending as readonly [string, Tone];

/** One message's control: found again after a repaint by the message and what it does. */
function controlIn(root: HTMLElement | null, id: string, action: Action): HTMLElement | undefined {
  return [...(root?.querySelectorAll<HTMLElement>(`[data-action="${action}"]`) ?? [])].find(
    (candidate) => candidate.dataset.messageId === id,
  );
}

/**
 * The admin page's Inbox, ported from `frontend/js/admin-inbox.js`: what visitors sent through
 * the contact form, 50 a page, newest first. Admin only; the server asks the same on every
 * route. Every field was typed by an anonymous visitor, so all of it is React text, and the
 * reply link's address is built by `replyHref` alone.
 */
export default function Inbox() {
  const [isArchivedShown, setIsArchivedShown] = useState(false);
  const [offset, setOffset] = useState(0);
  // Messages left open stay open across the repaint after an archive or a delete.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [focusAfter, setFocusAfter] = useState<{ id: string; action: Action } | null>(null);
  const results = useRef<HTMLDivElement>(null);
  const isMounted = useRef(true);
  const client = useQueryClient();
  const notify = useNotify();
  const ask = useAsk();

  const query = useQuery({
    queryKey: tabKey("inbox", isArchivedShown, offset),
    queryFn: ({ signal }) =>
      request<ContactMessageList>(inboxPath({ includeArchived: isArchivedShown, offset }), { signal }),
    // The messages stay while the next page loads, as on the old page, so the control that
    // asked keeps the focus.
    placeholderData: keepPreviousData,
  });

  const write = useMutation({
    mutationFn: ({ message, action, archived }: Write) =>
      action === "delete"
        ? request(`/admin/contact/${encodeURIComponent(message.id)}`, { method: "DELETE" })
        : request(`/admin/contact/${encodeURIComponent(message.id)}`, { method: "PATCH", json: { archived } }),
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const data = query.isPlaceholderData ? undefined : query.data;
  useEffect(() => {
    const last = data ? lastFullOffset(data, offset) : null;
    if (last !== null) setOffset(last);
  }, [data, offset]);

  // After a repaint the row may be gone: its control has the focus again, or else the panel.
  useEffect(() => {
    if (!focusAfter || query.isFetching) return;
    const target = controlIn(results.current, focusAfter.id, focusAfter.action);
    (target ?? results.current?.querySelector<HTMLElement>("h2"))?.focus();
    setFocusAfter(null);
  }, [focusAfter, query.isFetching, query.data]);

  async function send(job: Write, { success, failure }: { success: string; failure: string }) {
    const id = String(job.message.id);
    setBusy(`${id}:${job.action}`);
    try {
      await write.mutateAsync(job);
      if (isMounted.current) notify({ text: success, tone: "ok" });
    } catch (error) {
      // The gate takes a refusal. A 404 is a message already gone (another tab, the retention
      // purge): the list is stale, so it repaints rather than complains.
      if (error instanceof AdminError && error.isDenied) return;
      if (!(error instanceof AdminError && error.status === 404)) {
        if (!isMounted.current) return;
        setBusy(null);
        controlIn(results.current, id, job.action)?.focus();
        notify({ text: failure, tone: "error" });
        return;
      }
    }
    // The session may have ended while it was on its way: nothing more is asked for then.
    if (!isMounted.current) return;
    if (job.action === "delete") {
      setOpen((before) => {
        const after = new Set(before);
        after.delete(id);
        return after;
      });
    }
    await client.invalidateQueries({ queryKey: tabKey("inbox") });
    if (!isMounted.current) return;
    setBusy(null);
    setFocusAfter({ id, action: job.action });
  }

  const setArchived = (message: ContactMessage, archived: boolean) =>
    send(
      { message, action: "archive", archived },
      archived
        ? { success: INBOX_WORDS.archived, failure: INBOX_WORDS.archiveFailed }
        : { success: INBOX_WORDS.restored, failure: INBOX_WORDS.restoreFailed },
    );

  async function remove(message: ContactMessage) {
    const isSure = await ask({
      title: "Delete this message?",
      body: `The message from ${senderOf(message)} will be deleted for good. This can't be undone.`,
      confirm: "Delete message",
      isDestructive: true,
    });
    // On Cancel the question gives the focus back to Delete itself.
    if (!isSure) return;
    await send({ message, action: "delete" }, { success: INBOX_WORDS.deleted, failure: INBOX_WORDS.deleteFailed });
  }

  const toggle = (id: string, isOpen: boolean) =>
    setOpen((before) => {
      if (before.has(id) === isOpen) return before;
      const after = new Set(before);
      if (isOpen) after.add(id);
      else after.delete(id);
      return after;
    });

  const shown = query.data;
  return (
    <>
      <PageHead
        title="Inbox"
        actions={
          <Button
            look="secondary"
            icon={Eye}
            aria-pressed={isArchivedShown}
            className="aria-pressed:border-accent aria-pressed:bg-accent-tint aria-pressed:text-accent-fg"
            onClick={() => {
              setIsArchivedShown((before) => !before);
              setOffset(0);
            }}
          >
            Show archived
          </Button>
        }
      />
      <Arrived isBusy={query.isFetching} text={shown && !query.isError ? plural(shown.total, "message") : ""} />
      <div ref={results} aria-busy={query.isFetching || undefined}>
        {query.isPending ? (
          <Loading rows={5} />
        ) : query.isError ? (
          <Panel title="Contact messages">
            <Failure onRetry={() => void query.refetch()} />
          </Panel>
        ) : (
          <Panel title={INBOX_WORDS.title(isArchivedShown)} meta={plural(Number(shown?.total) || 0, "message")} isFlush>
            {shown?.items?.length ? (
              <>
                <ul aria-label="Contact messages, newest first">
                  {shown.items.map((message) => (
                    <Row
                      key={message.id}
                      message={message}
                      isOpen={open.has(String(message.id))}
                      busy={busy}
                      onToggle={toggle}
                      onArchive={setArchived}
                      onDelete={remove}
                    />
                  ))}
                </ul>
                {shown.total > PAGE_SIZE && (
                  <div className="border-t border-line bg-sunken/50 px-4 pb-3">
                    <Pager
                      isCompact
                      offset={offset}
                      limit={PAGE_SIZE}
                      total={shown.total}
                      noun="messages"
                      onChange={setOffset}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="px-4">
                <Empty>{INBOX_WORDS.empty(isArchivedShown)}</Empty>
              </div>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}

interface RowProps {
  message: ContactMessage;
  isOpen: boolean;
  /** `id:action` of the write on its way, if any. */
  busy: string | null;
  onToggle: (id: string, isOpen: boolean) => void;
  onArchive: (message: ContactMessage, archived: boolean) => void;
  onDelete: (message: ContactMessage) => void;
}

function Row({ message, isOpen, busy, onToggle, onArchive, onDelete }: RowProps) {
  const id = String(message.id);
  const who = senderName(message);
  const isArchived = Boolean(message.archived_at);
  const [label, tone] = INBOX_STATUSES[message.status] ?? UNKNOWN_STATUS;
  const text = String(message.message ?? "");
  const stripe =
    tone === "bad"
      ? "border-l-bad"
      : tone === "warn"
        ? "border-l-warn"
        : isArchived
          ? "border-l-line"
          : "border-l-accent";
  return (
    <li
      className={`border-b border-line border-l-[3px] px-4 py-3.5 transition-colors duration-150 last:border-b-0 hover:bg-hover ${stripe}`}
      data-archived={isArchived || undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold break-words text-fg">{who}</h3>
          <span className="block font-mono text-xs break-all text-fg-soft" title={message.email || undefined}>
            {message.email}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-soft">
          <Time value={message.created_at} />
          <Tag tone={tone} icon={STATUS_ICONS[message.status]}>
            {label}
          </Tag>
          {isArchived && (
            <span title={`Archived ${formatDate(message.archived_at)}`}>
              <Tag>Archived</Tag>
            </span>
          )}
        </div>
      </div>
      <details className="group mt-2" open={isOpen} onToggle={(event) => onToggle(id, event.currentTarget.open)}>
        <summary className="flex min-h-8 min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-md text-sm pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            size={15}
            className="shrink-0 text-fg-faint transition-transform duration-150 group-open:rotate-90"
          />
          <span className="shrink-0 font-medium text-fg">Message</span>
          <span className="min-w-0 truncate text-fg-soft">{preview(text)}</span>
        </summary>
        <p className="mt-2 mb-1 rounded-lg border border-line bg-sunken/50 px-3.5 py-3 text-sm break-words whitespace-pre-wrap">
          {text}
        </p>
      </details>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {message.email && (
          <ButtonAnchor
            href={replyHref(message.email)}
            look="primary"
            icon={Send}
            aria-label={`Reply to ${who} by email`}
          >
            Reply
          </ButtonAnchor>
        )}
        {isArchived ? (
          <Button
            look="secondary"
            icon={RotateCcw}
            data-action="archive"
            data-message-id={id}
            isBusy={busy === `${id}:archive`}
            aria-label={`Move the message from ${who} back to the inbox`}
            onClick={() => onArchive(message, false)}
          >
            Unarchive
          </Button>
        ) : (
          <Button
            look="secondary"
            icon={EyeOff}
            data-action="archive"
            data-message-id={id}
            isBusy={busy === `${id}:archive`}
            aria-label={`Archive the message from ${who}`}
            onClick={() => onArchive(message, true)}
          >
            Archive
          </Button>
        )}
        <Button
          look="quiet"
          icon={Trash2}
          data-action="delete"
          data-message-id={id}
          isBusy={busy === `${id}:delete`}
          aria-label={`Delete the message from ${who}`}
          onClick={() => onDelete(message)}
        >
          Delete…
        </Button>
      </div>
    </li>
  );
}
