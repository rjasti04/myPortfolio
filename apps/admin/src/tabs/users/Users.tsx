import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import {
  Briefcase,
  Bug,
  ChartCandlestick,
  ChartLine,
  Check,
  type LucideIcon,
  Network,
  UserMinus,
  X,
} from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { AdminError, request } from "@/api/client";
import { tabKey } from "@/api/queries";
import { useNotify } from "@/app/notices";
import { PageHead } from "@/app/PageHead";
import { useAsk } from "@/app/questions";
import { formatDate, formatNumber } from "@/domain/format";
import { PERMISSION_INFO } from "@/domain/labels/permissions";
import { PERMISSION_OPTIONS, ROLE_OPTIONS, STATUS_BADGES, STATUS_OPTIONS } from "@/domain/labels/users";
import { type Permission, PERMISSIONS, permissionsOf } from "@/domain/permissions";
import {
  type AdminUser,
  type AdminUserList,
  afterSave,
  canonical,
  COLUMNS,
  type ColumnKey,
  discardQuestion,
  type Filters,
  isFiltered,
  NO_FILTERS,
  PANEL_ID,
  panelMode,
  type PermissionsUpdate,
  ROLE_TAGS,
  SAVE_FAILED,
  sameSet,
  saveLabel,
  saveQuestion,
  savedOf,
  savedText,
  statusNote,
  stepBack,
  USERS_TITLE,
  usersEmpty,
  usersMeta,
  usersPath,
} from "@/domain/users";
import { Button } from "@/ui/Button";
import { SearchField, Select } from "@/ui/Field";
import { Pager, Time } from "@/ui/Figures";
import { Panel } from "@/ui/Panel";
import { Sheet } from "@/ui/Sheet";
import { Arrived, Empty, Failure, Loading, Message } from "@/ui/States";
import { Switch } from "@/ui/Switch";
import { type Column, Table } from "@/ui/Table";
import { Status } from "@/ui/Tag";

/** One mark per permission, the same in its column and beside its switch. */
const PERMISSION_ICONS: Record<Permission, LucideIcon> = {
  owner_analytics: ChartLine,
  client_errors: Bug,
  visitor_ips: Network,
  hunter: Briefcase,
  quant: ChartCandlestick,
};

/** Above 1024 px the panel sits beside the table; at 1024 px and below it is a modal sheet. */
const WIDE = "(min-width: 1025px)";

function useIsWide(): boolean {
  const [isWide, setIsWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const onChange = () => setIsWide(media.matches);
    media.addEventListener("change", onChange);
    onChange();
    return () => media.removeEventListener("change", onChange);
  }, []);
  return isWide;
}

const isPermission = (key: ColumnKey): key is Permission => (PERMISSIONS as readonly string[]).includes(key);

const soft = (text: string) => <span className="text-fg-soft">{text}</span>;

/** The role in words, the site owner's in bold. */
function RoleName({ user }: { user: AdminUser }) {
  const { label, tone } = ROLE_TAGS[user.role] ?? ROLE_TAGS.user;
  return <span className={tone === "accent" ? "font-semibold" : undefined}>{label}</span>;
}

function StatusCell({ user }: { user: AdminUser }) {
  const [label, tone] = STATUS_BADGES[user.status] ?? STATUS_BADGES.active ?? ["Active", "good"];
  const note = statusNote(user);
  return (
    <>
      <Status tone={tone}>{label}</Status>
      {note && <span className="block text-sm text-fg-soft">{note}</span>}
    </>
  );
}

const twoFactor = (user: AdminUser) => (user.is_totp_enabled ? "On" : soft("Off"));

/**
 * Whether a permission is held: its mark, filled, or a dash. Visitor IP activity is the
 * sensitive one, and its mark is in the colour of a warning.
 */
function Held({ permission, isHeld }: { permission: Permission; isHeld: boolean }) {
  const Icon = PERMISSION_ICONS[permission];
  if (!isHeld) {
    return (
      <span aria-hidden className="inline-grid size-6.5 shrink-0 place-items-center text-fg-soft">
        –
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-permission={permission}
      className={clsx(
        "inline-grid size-6.5 shrink-0 place-items-center rounded-md align-middle text-surface",
        PERMISSION_INFO[permission].sensitive ? "bg-warn" : "bg-fg",
      )}
    >
      <Icon size={15} />
    </span>
  );
}

interface Opened {
  user: AdminUser;
  /** What the server last confirmed. */
  saved: Permission[];
  /** The switches as they are now. */
  draft: Permission[];
}

const isDirty = (opened: Opened | null) => Boolean(opened && !sameSet(opened.saved, opened.draft));

/**
 * The admin page's Users, ported from `frontend/js/admin-users.js`: every registered account
 * and what each may see, 50 a page, and a panel where the admin changes it (ADR-037). Save
 * sends the whole set: an empty one revokes superuser, the first permission grants it.
 *
 * Admin only; the server enforces it on both routes (`require_admin`).
 */
export default function Users() {
  const client = useQueryClient();
  const ask = useAsk();
  const notify = useNotify();
  const isWide = useIsWide();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [offset, setOffset] = useState(0);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  // Read after an answer or a question, when the render that made the handler is old.
  const now = useRef({ opened, isSaving });
  useEffect(() => {
    now.current = { opened, isSaving };
  });
  /** The account whose button takes the focus back once the panel has closed. */
  const returnTo = useRef<string | null>(null);

  const query = useQuery({
    queryKey: tabKey("users", filters, offset),
    queryFn: ({ signal }) => request<AdminUserList>(usersPath(filters, offset), { signal }),
    // The rows stay while another page or filter loads, so the control that asked keeps the focus.
    placeholderData: keepPreviousData,
  });

  const back = query.data && !query.isPlaceholderData ? stepBack(query.data, offset) : null;
  useEffect(() => {
    if (back !== null) setOffset(back);
  }, [back]);

  const mutation = useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: Permission[] }) =>
      request<PermissionsUpdate>(`/admin/users/${encodeURIComponent(id)}/permissions`, {
        method: "PUT",
        json: { permissions },
      }),
  });

  const openedId = opened?.user.id ?? null;
  useEffect(() => {
    if (openedId && isWide) title.current?.focus();
  }, [openedId, isWide]);
  useEffect(() => {
    if (openedId || !returnTo.current) return;
    const id = returnTo.current;
    returnTo.current = null;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button[data-user-id]") ?? [];
    [...buttons].find((button) => button.dataset.userId === id)?.focus();
  }, [openedId]);

  const close = useCallback(() => {
    returnTo.current = now.current.opened?.user.id ?? null;
    setOpened(null);
  }, []);

  const requestClose = useCallback(async () => {
    const { opened: current, isSaving: isBusy } = now.current;
    if (!current || isBusy) return;
    if (isDirty(current) && !(await ask(discardQuestion(current.user)))) {
      // Cancelled: the panel and its edits stay, and the focus goes back into it.
      title.current?.focus();
      return;
    }
    close();
  }, [ask, close]);

  const openAccount = async (user: AdminUser) => {
    const current = now.current.opened;
    if (current?.user.id === user.id) return void requestClose();
    if (now.current.isSaving) return;
    if (isDirty(current) && current && !(await ask(discardQuestion(current.user)))) return;
    const saved = savedOf(user);
    setOpened({ user, saved, draft: saved });
  };

  const toggle = (key: Permission, isOn: boolean) =>
    setOpened(
      (current) =>
        current && {
          ...current,
          draft: canonical(isOn ? [...current.draft, key] : current.draft.filter((item) => item !== key)),
        },
    );

  const save = async () => {
    const current = now.current.opened;
    if (!current || now.current.isSaving) return;
    const isRevokeOnly = panelMode(current.user).kind === "revoke-only";
    const next = isRevokeOnly ? [] : current.draft;
    if (sameSet(current.saved, next)) return;
    const label = saveLabel(current.saved, next);
    if (!(await ask(saveQuestion(current.user, current.saved, next)))) return;
    if (now.current.opened?.user.id !== current.user.id) return;
    const permissions = canonical(next);
    setIsSaving(true);
    now.current.isSaving = true;
    let result: PermissionsUpdate;
    try {
      result = await mutation.mutateAsync({ id: current.user.id, permissions });
    } catch (error) {
      setIsSaving(false);
      now.current.isSaving = false;
      // A refusal of the account is the gate's: it asks who this is again.
      if (error instanceof AdminError && error.isDenied) return;
      // The edits stay, so the admin can fix and retry. A 409 says why in the server's words,
      // when `describe` passed them through (a sentence, at most 200 characters).
      const isSaid = error instanceof AdminError && error.code !== null && error.message === error.code;
      notify({ text: isSaid ? error.message : SAVE_FAILED, tone: "error" });
      saveButton.current?.focus();
      return;
    }
    setIsSaving(false);
    now.current.isSaving = false;
    const updated = afterSave(current.user, result, permissions);
    setOpened((open) =>
      open?.user.id === current.user.id
        ? { user: updated, saved: updated.permissions, draft: updated.permissions }
        : open,
    );
    notify({ text: savedText(label, current.user.email), tone: "ok" });
    await client.invalidateQueries({ queryKey: tabKey("users") });
  };

  const change = (patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setOffset(0);
  };

  const filtered = isFiltered(filters);
  const isOpen = (user: AdminUser) => user.id === openedId;
  const columns = tableColumns(isOpen, (user) => void openAccount(user));
  const mode = opened ? panelMode(opened.user) : null;
  const body = opened && <AccountBody opened={opened} onToggle={toggle} />;
  const footer = opened && mode && mode.kind !== "admin" && mode.kind !== "blocked" && (
    <SaveButton opened={opened} isSaving={isSaving} onSave={() => void save()} saveButton={saveButton} />
  );
  const heading = opened ? opened.user.username || opened.user.email : "";

  return (
    <>
      <PageHead title="Users" />
      <Arrived
        isBusy={query.isFetching}
        text={query.data && !query.isError ? usersMeta(query.data.total, filtered) : ""}
      />
      <div className={clsx(opened && isWide && "grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-3.5")}>
        <Panel
          title={USERS_TITLE}
          meta={query.data && !query.isError ? usersMeta(query.data.total, filtered) : undefined}
          isFlush
          actions={
            // On a desktop its parts are the title's neighbours, so what does not fit goes under it.
            <div className="flex w-full flex-wrap gap-x-4 gap-y-3 lg:contents">
              <SearchField
                className="w-full sm:flex-[1_1_16rem] lg:max-w-88"
                label="Search email or username"
                placeholder="Email or username"
                onSearch={(search) => change({ search })}
              />
              <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:gap-4">
                <Select
                  label="Role"
                  value={filters.role}
                  options={ROLE_OPTIONS}
                  onChange={(role) => change({ role })}
                />
                <Select
                  label="Status"
                  value={filters.status}
                  options={STATUS_OPTIONS}
                  onChange={(status) => change({ status })}
                />
                <Select
                  className="max-sm:col-span-2"
                  label="Access"
                  value={filters.permission}
                  options={PERMISSION_OPTIONS}
                  onChange={(permission) => change({ permission })}
                />
              </div>
            </div>
          }
        >
          <div ref={list} aria-busy={query.isFetching || undefined}>
            {query.isPending ? (
              <div className="px-5 py-4">
                <Loading rows={5} />
              </div>
            ) : query.isError ? (
              <div className="p-4">
                <Failure onRetry={() => void query.refetch()} />
              </div>
            ) : query.data.items?.length ? (
              <>
                <Table
                  caption={USERS_TITLE}
                  columns={columns}
                  rows={query.data.items}
                  rowKey={(user) => user.id}
                  isRowCurrent={isOpen}
                />
                {query.data.total > query.data.limit && (
                  <div className="border-t border-line px-4 py-3 sm:px-5">
                    <Pager
                      offset={query.data.offset}
                      limit={query.data.limit}
                      total={query.data.total}
                      noun="accounts"
                      onChange={setOffset}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="px-4 py-4 sm:px-5">
                <Empty>{usersEmpty(filtered)}</Empty>
              </div>
            )}
          </div>
        </Panel>
        {opened && isWide && (
          <SidePanel
            heading={heading}
            email={opened.user.username ? opened.user.email : null}
            title={title}
            onClose={() => void requestClose()}
            footer={footer || undefined}
          >
            {body}
          </SidePanel>
        )}
      </div>
      {opened && !isWide && (
        <Sheet
          key={opened.user.id}
          title={heading}
          closeLabel="Close account panel"
          onClose={() => void requestClose()}
          footer={footer || undefined}
        >
          <div id={PANEL_ID}>
            {opened.user.username && <p className="mb-3.5 break-all text-fg-soft">{opened.user.email}</p>}
            {body}
          </div>
        </Sheet>
      )}
    </>
  );
}

function tableColumns(isOpen: (user: AdminUser) => boolean, onOpen: (user: AdminUser) => void): Column<AdminUser>[] {
  const cells: Record<Exclude<ColumnKey, Permission>, (user: AdminUser) => ReactNode> = {
    // The whole cell opens the panel: a button, so it is one tab stop with a name (the
    // account's own text) and says whether its panel is open.
    account: (user) => (
      <button
        type="button"
        data-user-id={user.id}
        aria-controls={PANEL_ID}
        aria-expanded={isOpen(user)}
        onClick={() => onOpen(user)}
        className="group -mx-1.5 flex w-[calc(100%+0.75rem)] max-w-40 min-w-0 flex-col rounded-md px-1.5 py-0.5 text-left sm:max-w-64 pointer-coarse:min-h-11"
      >
        <span className="max-w-full truncate font-semibold text-fg group-hover:underline">
          {user.username || "No display name"}
        </span>
        {/* One line with an ellipsis; the full address stays on hover. */}
        <span className="max-w-full truncate text-sm text-fg-soft" title={user.email || undefined}>
          {user.email}
        </span>
      </button>
    ),
    role: (user) => <RoleName user={user} />,
    status: (user) => <StatusCell user={user} />,
    security: twoFactor,
    last: (user) => (user.last_login ? <Time value={user.last_login} /> : soft("Never")),
  };
  return COLUMNS.map(({ key, label }) => {
    if (!isPermission(key)) return { key, label, cell: cells[key] };
    return {
      key,
      label,
      title: PERMISSION_INFO[key].label,
      align: "center",
      cell: (user) => {
        const isHeld = permissionsOf(user).includes(key);
        return (
          // Relative: its hidden word would otherwise be placed against the page, and widen it.
          <span className="relative" title={PERMISSION_INFO[key].label}>
            <Held permission={key} isHeld={isHeld} />
            <span className="sr-only">{isHeld ? "Yes" : "No"}</span>
          </span>
        );
      },
    };
  });
}

/** Above 1024 px: a panel beside the table, which stays usable. Not modal. */
function SidePanel({
  heading,
  email,
  title,
  onClose,
  footer,
  children,
}: {
  heading: string;
  email: string | null;
  title: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  const titleId = `${PANEL_ID}-title`;
  return (
    <section
      id={PANEL_ID}
      role="dialog"
      aria-labelledby={titleId}
      className="card sticky top-21 flex max-h-[calc(100dvh-10.25rem)] flex-col overflow-clip"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-line py-3 pr-3 pl-5">
        <div className="min-w-0">
          <h2 id={titleId} ref={title} tabIndex={-1} className="text-xl font-semibold tracking-tight break-all">
            {heading}
          </h2>
          {email && <p className="text-sm break-all text-fg-soft">{email}</p>}
        </div>
        <Button isIcon look="quiet" icon={X} aria-label="Close account panel" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
    </section>
  );
}

const NOTE_ID = `${PANEL_ID}-note`;

/** The account's details and its five switches: the same in the side panel and the sheet. */
function AccountBody({ opened, onToggle }: { opened: Opened; onToggle: (key: Permission, isOn: boolean) => void }) {
  const { user, draft } = opened;
  const mode = panelMode(user);
  return (
    <>
      <dl className="grid grid-cols-[auto_auto_auto] gap-x-4 gap-y-3">
        <Fact term="Role">
          <RoleName user={user} />
        </Fact>
        <Fact term="Status">
          <StatusCell user={user} />
        </Fact>
        {user.role === "superuser" && user.superuser_granted_at && (
          <Fact term="Superuser since">{formatDate(user.superuser_granted_at, { time: false })}</Fact>
        )}
        <Fact term="2FA">{twoFactor(user)}</Fact>
        <Fact term="Signed-in devices">{formatNumber(Number(user.live_sessions) || 0)}</Fact>
        <Fact term="Joined">{formatDate(user.created_at, { time: false })}</Fact>
        <Fact term="Last sign-in">{user.last_login ? <Time value={user.last_login} /> : "Never"}</Fact>
      </dl>
      <fieldset className="mt-5" aria-describedby={mode.reason ? NOTE_ID : undefined}>
        <legend className="float-left mb-1 w-full text-lg font-semibold">Access</legend>
        {mode.reason && (
          <Message id={NOTE_ID} className="clear-both mb-1">
            {mode.reason}
          </Message>
        )}
        <div className="clear-both divide-y divide-line">
          {PERMISSIONS.map((key) => {
            const isOn = mode.kind === "admin" || draft.includes(key);
            return (
              <Switch
                key={key}
                name={key}
                label={PERMISSION_INFO[key].label}
                mark={<Held permission={key} isHeld={isOn} />}
                description={PERMISSION_INFO[key].description}
                isOn={isOn}
                isDisabled={mode.kind !== "editable"}
                onChange={(next) => onToggle(key, next)}
              />
            );
          })}
        </div>
      </fieldset>
    </>
  );
}

/** Save, named by what it does. A blocked superuser's only choice is a full revoke. */
function SaveButton({
  opened,
  isSaving,
  onSave,
  saveButton,
}: {
  opened: Opened;
  isSaving: boolean;
  onSave: () => void;
  saveButton: RefObject<HTMLButtonElement | null>;
}) {
  const { user, saved, draft } = opened;
  const isRevokeOnly = panelMode(user).kind === "revoke-only";
  const label = isRevokeOnly ? "Revoke superuser" : saveLabel(saved, draft);
  const isUnchanged = !isRevokeOnly && sameSet(saved, draft);
  return (
    <Button
      ref={saveButton}
      look={label === "Revoke superuser" ? "danger" : "primary"}
      icon={label === "Revoke superuser" ? UserMinus : Check}
      isBusy={isSaving}
      // Not `disabled`: the focus stays on it after a save, when there is nothing left to save.
      aria-disabled={isSaving || isUnchanged || undefined}
      onClick={() => {
        if (!isSaving && !isUnchanged) onSave();
      }}
    >
      {label}
    </Button>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-soft">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
