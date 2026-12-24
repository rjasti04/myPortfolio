import { useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import { ChevronsUpDown, Ellipsis, LogOut, Moon, Plus, RefreshCw, Sun } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { ADMIN_PAGE_PERMISSIONS, holds, holdsAny } from "@shared/auth/permissions.ts";
import { useAddLink } from "@/api/changes";
import { messageOf } from "@/api/client";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Mark } from "@/ui/Mark";
import { Menu, MenuItem, MenuLine, MenuLink } from "@/ui/Menu";
import { AddJobDialog, noticeOf } from "./AddJob";
import type { Inbox, Shared } from "./inbox";
import { useNotify } from "./notices";
import { MAIN_PAGES, type PageInfo, SETUP_PAGES } from "./pages";
import { useSession } from "./session";
import { useTheme } from "./theme";
import { useWaiting } from "./waiting";

export function Shell({ inbox, children }: { inbox: Inbox; children: ReactNode }) {
  const [isAdding, setIsAdding] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const { pathname } = useLocation();
  const waiting = useWaiting();
  useArrivals(inbox);

  // A link in the sheet leads to another page, and the sheet has done its work.
  useEffect(() => setIsMoreOpen(false), [pathname]);

  return (
    <div className="lg:pl-60">
      <a
        href="#content"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-md bg-panel px-4 py-2 font-semibold shadow-float focus:translate-y-0"
        onClick={(event) => {
          // Not through the address: its fragment is what an old bookmark uses.
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to the content
      </a>

      <aside className="on-rail fixed inset-y-0 left-0 z-20 hidden w-60 flex-col bg-rail text-on-rail lg:flex">
        <Link to="/" className="mx-3 mt-4 flex min-h-11 items-center rounded-md px-3 text-xl">
          <Mark />
        </Link>
        <button
          type="button"
          onClick={() => setIsAdding(true)}
          className="mx-3 mt-4 flex min-h-10 items-center justify-center gap-2 rounded-md bg-on-rail text-sm font-bold text-[#1d3b2a] hover:bg-white"
        >
          <Plus aria-hidden size={16} strokeWidth={2.5} /> Add a job
        </button>
        <nav aria-label="Hunter" className="mt-5 flex-1 overflow-y-auto px-3">
          <PageLinks pages={MAIN_PAGES} waiting={waiting} />
          <p className="mt-6 mb-1 px-3 text-xs font-semibold text-rail-soft">Your setup</p>
          <PageLinks pages={SETUP_PAGES} waiting={waiting} />
        </nav>
        <div className="flex items-center gap-1 border-t border-rail-lit p-3">
          <AccountMenu isWide />
          <RefreshButton />
          <ThemeButton />
        </div>
      </aside>

      <header className="on-rail sticky top-0 z-20 flex items-center gap-1 bg-rail py-1.5 pr-1.5 pl-4 text-on-rail lg:hidden">
        <Link to="/" className="mr-auto rounded text-xl">
          <Mark />
        </Link>
        <Button isIcon look="onRail" icon={Plus} aria-label="Add a job" onClick={() => setIsAdding(true)} />
        <RefreshButton />
        <ThemeButton />
        <AccountMenu />
      </header>

      <main
        id="content"
        tabIndex={-1}
        className="mx-auto max-w-[90rem] px-4 pt-6 pb-28 outline-none sm:px-6 lg:px-8 lg:pt-8 lg:pb-16"
      >
        {children}
      </main>

      <nav
        aria-label="Hunter"
        className="on-rail fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 bg-rail pb-[env(safe-area-inset-bottom)] text-on-rail lg:hidden"
      >
        {MAIN_PAGES.map((page) => (
          <NavLink
            key={page.path}
            to={page.path}
            end={page.path === "/"}
            aria-label={nameWith(page, waiting)}
            className={barItem}
          >
            <span className="relative">
              <page.icon aria-hidden size={20} />
              {page.path === "/" && Boolean(waiting) && (
                <Count className="absolute -top-2 left-3.5" waiting={waiting as number} />
              )}
            </span>
            {page.name}
          </NavLink>
        ))}
        <button
          type="button"
          aria-haspopup="dialog"
          className={barItem({ isActive: SETUP_PAGES.some(({ path }) => path === pathname) })}
          onClick={() => setIsMoreOpen(true)}
        >
          <Ellipsis aria-hidden size={20} />
          More
        </button>
      </nav>

      {isMoreOpen && (
        <Dialog title="Your setup" onClose={() => setIsMoreOpen(false)}>
          <ul>
            {SETUP_PAGES.map(({ path, name, icon: Icon }) => (
              <li key={path}>
                <NavLink
                  to={path}
                  className="flex min-h-12 items-center gap-3 border-t border-line font-semibold aria-[current=page]:text-brand-text"
                  onClick={() => setIsMoreOpen(false)}
                >
                  <Icon aria-hidden size={20} className="text-faint" />
                  {name}
                </NavLink>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      {isAdding && <AddJobDialog onClose={() => setIsAdding(false)} />}
    </div>
  );
}

const barItem = ({ isActive }: { isActive: boolean }) =>
  clsx(
    "flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-semibold",
    isActive ? "bg-rail-lit text-on-rail" : "text-rail-soft",
  );

function PageLinks({ pages, waiting }: { pages: PageInfo[]; waiting: number | null }) {
  return (
    <ul>
      {pages.map((page) => (
        <li key={page.path}>
          <NavLink
            to={page.path}
            end={page.path === "/"}
            aria-label={nameWith(page, waiting)}
            className={({ isActive }) =>
              clsx(
                "my-0.5 flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-semibold",
                isActive ? "bg-rail-lit text-on-rail" : "text-rail-soft hover:bg-rail-lit hover:text-on-rail",
              )
            }
          >
            <page.icon aria-hidden size={18} />
            {page.name}
            {page.path === "/" && Boolean(waiting) && <Count className="ml-auto" waiting={waiting as number} />}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

/** The name of a page's link, with what waits there. */
const nameWith = ({ path, name }: PageInfo, waiting: number | null): string | undefined =>
  path === "/" && waiting ? `${name}, ${waiting} waiting for you` : undefined;

const Count = ({ waiting, className }: { waiting: number; className?: string }) => (
  <span
    aria-hidden
    className={clsx(
      "min-w-5 rounded-full bg-blaze px-1.5 text-center text-xs leading-5 font-bold text-[#1a0d03]",
      className,
    )}
  >
    {waiting > 99 ? "99+" : waiting}
  </span>
);

function RefreshButton() {
  const client = useQueryClient();
  const notify = useNotify();
  const [isBusy, setIsBusy] = useState(false);

  const refresh = async () => {
    setIsBusy(true);
    try {
      // What no page shows now is asked for again when one does.
      await client.invalidateQueries({ refetchType: "none" });
      await client.refetchQueries({ type: "active" }, { throwOnError: true });
      notify({ text: "Everything is up to date." });
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    } finally {
      setIsBusy(false);
    }
  };
  return (
    <Button isIcon look="onRail" icon={RefreshCw} aria-label="Refresh" isBusy={isBusy} onClick={() => void refresh()} />
  );
}

function ThemeButton() {
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  return (
    <Button
      isIcon
      look="onRail"
      icon={isDark ? Sun : Moon}
      aria-label={isDark ? "Use light colours" : "Use dark colours"}
      onClick={toggle}
    />
  );
}

function AccountMenu({ isWide = false }: { isWide?: boolean }) {
  const { user, logOut } = useSession();
  const name = user.username || user.email;
  const initial = (
    <span
      aria-hidden
      className="grid size-7 shrink-0 place-items-center rounded-full bg-rail-lit font-sign text-sm font-bold"
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
  return (
    <Menu
      side={isWide ? "top" : "bottom"}
      label={`Logged in as ${name}`}
      trigger={
        <button
          type="button"
          aria-label={`Account: ${name}`}
          className={clsx(
            "flex min-h-9 items-center gap-2 rounded-md text-left hover:bg-rail-lit pointer-coarse:min-h-11",
            isWide ? "min-w-0 flex-1 px-2" : "px-2",
          )}
        >
          {initial}
          {isWide && (
            <>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
              <ChevronsUpDown aria-hidden size={14} className="text-rail-soft" />
            </>
          )}
        </button>
      }
    >
      {(user.role === "admin" || holdsAny(user, ADMIN_PAGE_PERMISSIONS)) && <MenuLink href="/admin/">Admin</MenuLink>}
      {holds(user, "quant") && <MenuLink href="/quant/">Quant</MenuLink>}
      <MenuLink href="/">Main site</MenuLink>
      <MenuLine />
      <MenuItem onSelect={() => void logOut()}>
        <LogOut aria-hidden size={16} /> Log out
      </MenuItem>
    </Menu>
  );
}

/** Adds the links that came from a phone, the extension or the bookmarklet. */
function useArrivals(inbox: Inbox): void {
  const { mutateAsync: add } = useAddLink();
  const notify = useNotify();

  const receive = useCallback(
    async (link: Shared) => {
      if (link === "nothing") {
        notify({ text: "The shared item had no https link to track.", tone: "error" });
        return;
      }
      try {
        notify(noticeOf(link, await add(link)));
      } catch (error) {
        notify({ text: messageOf(error), tone: "error" });
      }
    },
    [add, notify],
  );
  useEffect(() => inbox.open((link) => void receive(link)), [inbox, receive]);
}
