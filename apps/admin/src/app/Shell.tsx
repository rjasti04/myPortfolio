import { clsx } from "clsx";
import { ChevronDown, Crown, House, LogOut, Moon, RefreshCw, ShieldHalf, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useRefreshTab, useUpdatedAt } from "@/api/queries";
import { tabOf, tabPath } from "@/domain/addresses";
import { updatedText } from "@/domain/format";
import { ROLE_BADGES, TAB_LABELS } from "@/domain/labels/shell";
import { allowedTabs, otherPages, type Tab, WINDOWED_TABS } from "@/domain/permissions";
import { Button, control } from "@/ui/Button";
import { Mark } from "@/ui/Mark";
import { LazyMenu } from "@/ui/LazyMenu";
import { Tag } from "@/ui/Tag";
import { useSession } from "./session";
import { TAB_ICONS } from "./tabs";
import { useTheme } from "./theme";
import { WindowPicker } from "./window";

const frame = "mx-auto w-full max-w-[90rem] px-3 sm:px-4";

/** The admin page's frame: who is here, the tabs they may open, and what acts on the open one. */
export function Shell({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const { pathname } = useLocation();
  const tab = tabOf(pathname);
  const tabs = allowedTabs(user);
  const role = user.role === "admin" ? "admin" : "superuser";

  return (
    <>
      <a
        href="#content"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-md border border-line bg-surface px-3 py-2 text-sm font-medium shadow-lift focus:translate-y-0"
        onClick={(event) => {
          // Not through the address: its fragment is what an old bookmark uses.
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to main content
      </a>
      <header className="border-b border-line bg-surface">
        <div className={clsx(frame, "flex min-h-12 items-center gap-2")}>
          <span className="flex items-center gap-2 font-semibold">
            <Mark /> Admin
          </span>
          <Tag tone={role === "admin" ? "accent" : "neutral"} icon={role === "admin" ? Crown : ShieldHalf}>
            {ROLE_BADGES[role]}
          </Tag>
          <span className="ml-auto" />
          <a href="/" className={control("quiet")}>
            <House aria-hidden size={15} />
            <span className="sr-only sm:not-sr-only">Back to portfolio</span>
          </a>
          <ThemeButton />
          <AccountMenu />
        </div>
        <div className={clsx(frame, "flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line py-1.5")}>
          {tabs.length > 1 && <TabList tabs={tabs} current={tab} />}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
            {tab && WINDOWED_TABS.has(tab) && <WindowPicker />}
            <Updated tab={tab} />
            <RefreshButton tab={tab} />
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1} className={clsx(frame, "py-4 pb-20 outline-none")}>
        {children}
      </main>
      <footer className={clsx(frame, "pb-6 text-xs text-fg-faint")}>
        What the site records, and who can see it, is set out in the{" "}
        <a href="/privacy" className="text-accent-fg underline underline-offset-2">
          privacy note
        </a>
        .
      </footer>
    </>
  );
}

/** A horizontal list from 640 px; below, a menu that names the open tab. */
function TabList({ tabs, current }: { tabs: Tab[]; current: Tab | null }) {
  const navigate = useNavigate();
  const CurrentIcon = current ? TAB_ICONS[current] : null;
  return (
    <>
      <nav aria-label="Admin sections" className="-mb-1.5 hidden self-stretch sm:flex">
        <ul className="flex gap-1">
          {tabs.map((tab) => {
            const Icon = TAB_ICONS[tab];
            return (
              <li key={tab} className="flex">
                <NavLink
                  to={tabPath(tab)}
                  end
                  className={({ isActive }) =>
                    clsx(
                      "flex min-h-10 items-center gap-1.5 border-b-2 px-2 text-sm font-medium",
                      isActive ? "border-accent text-fg" : "border-transparent text-fg-soft hover:text-fg",
                    )
                  }
                >
                  <Icon aria-hidden size={15} />
                  {TAB_LABELS[tab]}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="sm:hidden">
        <LazyMenu
          align="start"
          label="Admin sections"
          trigger={
            <button
              type="button"
              aria-label={`Admin sections: ${current ? TAB_LABELS[current] : ""}`}
              className={control("secondary")}
            >
              {CurrentIcon && <CurrentIcon aria-hidden size={15} />}
              {current ? TAB_LABELS[current] : "Sections"}
              <ChevronDown aria-hidden size={15} className="text-fg-faint" />
            </button>
          }
        >
          {({ MenuItem }) =>
            tabs.map((tab) => {
              const Icon = TAB_ICONS[tab];
              return (
                <MenuItem key={tab} isCurrent={tab === current} onSelect={() => navigate(tabPath(tab))}>
                  <Icon aria-hidden size={15} />
                  {TAB_LABELS[tab]}
                </MenuItem>
              );
            })
          }
        </LazyMenu>
      </div>
    </>
  );
}

/** When what the open tab shows last arrived. */
function Updated({ tab }: { tab: Tab | null }) {
  const at = useUpdatedAt(tab);
  return (
    <span role="status" className="text-xs whitespace-nowrap text-fg-faint">
      {updatedText(at)}
    </span>
  );
}

/** Asks again for the open tab alone, though its window is unchanged. */
function RefreshButton({ tab }: { tab: Tab | null }) {
  const refresh = useRefreshTab(tab);
  const [isBusy, setIsBusy] = useState(false);
  const run = async () => {
    setIsBusy(true);
    try {
      // A panel that fails says so itself, and a refusal goes to the gate: a rejection here
      // (that, or a window change cancelling it) is already shown, so it ends here.
      await refresh();
    } catch {
      // Ends here.
    } finally {
      setIsBusy(false);
    }
  };
  return (
    <Button
      isIcon
      look="quiet"
      icon={RefreshCw}
      aria-label="Refresh this tab"
      isBusy={isBusy}
      onClick={() => void run()}
    />
  );
}

function ThemeButton() {
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  return (
    <Button
      isIcon
      look="quiet"
      icon={isDark ? Sun : Moon}
      aria-label={isDark ? "Use the light theme" : "Use the dark theme"}
      onClick={toggle}
    />
  );
}

/** The old `admin.js`'s account menu: who is signed in, their other staff pages, the way out. */
function AccountMenu() {
  const { user, logOut } = useSession();
  const name = user.username || user.email;
  return (
    <LazyMenu
      label={
        <>
          Signed in as <strong className="font-semibold text-fg">{name}</strong>
        </>
      }
      trigger={
        <button
          type="button"
          aria-label={`Account menu for ${name}`}
          title={`Account menu for ${name}`}
          className={control("quiet", false, "pl-1")}
        >
          <span
            aria-hidden
            className="grid size-6 place-items-center rounded-full bg-accent-tint text-xs font-semibold text-accent-fg"
          >
            {(name || "?").charAt(0).toUpperCase()}
          </span>
          <span aria-hidden className="hidden max-w-40 truncate md:inline">
            {name}
          </span>
        </button>
      }
    >
      {({ MenuItem, MenuLine, MenuLink }) => (
        <>
          {otherPages(user).map(({ href, label }) => (
            <MenuLink key={href} href={href}>
              {label}
            </MenuLink>
          ))}
          <MenuLink href="/">Back to portfolio</MenuLink>
          <MenuLine />
          <MenuItem onSelect={() => void logOut()}>
            <LogOut aria-hidden size={15} /> Logout
          </MenuItem>
        </>
      )}
    </LazyMenu>
  );
}
