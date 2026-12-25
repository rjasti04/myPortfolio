import { clsx } from "clsx";
import { ChevronsUpDown, Crown, Ellipsis, House, LogOut, Moon, RefreshCw, ShieldHalf, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useRefreshTab, useUpdatedAt } from "@/api/queries";
import { tabOf, tabPath } from "@/domain/addresses";
import { updatedText } from "@/domain/format";
import { ROLE_BADGES, TAB_LABELS } from "@/domain/labels/shell";
import { allowedTabs, otherPages, type Tab, WINDOWED_TABS } from "@/domain/permissions";
import { Button, control } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { LazyMenu } from "@/ui/LazyMenu";
import { Mark } from "@/ui/Mark";
import { useSession } from "./session";
import { TAB_ICONS } from "./tabs";
import { useTheme } from "./theme";
import { WindowPicker } from "./window";

const DESKTOP = "(min-width: 1024px)";
const ANALYTICS_TABS = new Set<Tab>(["overview", "visitors"]);

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const media = window.matchMedia(DESKTOP);
    const onChange = () => setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    onChange();
    return () => media.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

const frame = "mx-auto w-full max-w-[86rem] px-3 sm:px-5 lg:px-7";

/**
 * Broadcast Control frame: a dark instrument rail from 1024 px with a slim top utility bar,
 * and a compact top bar plus thumb-friendly bottom navigation below.
 */
export function Shell({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const { pathname } = useLocation();
  const isDesktop = useIsDesktop();
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const tab = tabOf(pathname);
  const tabs = allowedTabs(user);
  const role = user.role === "admin" ? "admin" : "superuser";
  const hasWindow = Boolean(tab && WINDOWED_TABS.has(tab));
  const hasBottomNav = !isDesktop && tabs.length > 1;

  // Navigation from the More dialog completes its job.
  useEffect(() => setIsMoreOpen(false), [pathname]);

  const primaryTabs = tabs.length > 4 ? tabs.slice(0, 4) : tabs;
  const overflowTabs = tabs.length > 4 ? tabs.slice(4) : [];
  const isOverflowActive = Boolean(tab && overflowTabs.includes(tab));

  return (
    <div className={clsx("flex min-h-dvh flex-col", isDesktop && "pl-60")}>
      <a
        href="#content"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-md border border-line bg-surface px-3 py-2 text-sm font-medium text-fg shadow-lift focus:translate-y-0"
        onClick={(event) => {
          // Not through the address: its fragment is what an old bookmark uses.
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to main content
      </a>

      {isDesktop ? (
        <>
          <aside className="on-rail fixed inset-y-0 left-0 z-20 flex w-60 flex-col border-r border-rail-line bg-rail text-on-rail">
            <div className="flex min-h-14 items-center gap-2.5 border-b border-rail-line px-4">
              <Mark isOnRail />
              <span className="text-base font-semibold tracking-tight">Admin</span>
              <RolePill role={role} className="ml-auto" />
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-4">{tabs.length > 1 && <RailNav tabs={tabs} />}</div>
            <div className="space-y-1.5 border-t border-rail-line p-3">
              <a
                href="/"
                className="flex min-h-9 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium text-rail-soft transition-colors duration-150 hover:bg-rail-lit hover:text-on-rail"
              >
                <House aria-hidden size={15} />
                Back to portfolio
              </a>
              <div className="flex items-center gap-1">
                <AccountMenu isRail />
                <ThemeButton isOnRail />
              </div>
            </div>
          </aside>

          <header className="sticky top-0 z-10 border-b border-line bg-surface shadow-raise">
            <div className={clsx(frame, "flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-2")}>
              {hasWindow ? (
                <WindowPicker />
              ) : (
                <span className="text-xs font-semibold tracking-wider text-fg-faint uppercase">
                  {tab ? TAB_LABELS[tab] : "Control desk"}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2.5">
                <Updated tab={tab} />
                <RefreshButton tab={tab} />
              </div>
            </div>
          </header>
        </>
      ) : (
        <>
          <header className="on-rail sticky top-0 z-20 border-b border-rail-line bg-rail text-on-rail">
            <div className="flex min-h-12 items-center gap-2 px-3">
              <span className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <Mark isOnRail /> Admin
              </span>
              <RolePill role={role} />
              <span className="ml-auto" />
              <a href="/" className={control("onRail", true)} aria-label="Back to portfolio" title="Back to portfolio">
                <House aria-hidden size={16} />
              </a>
              <ThemeButton isOnRail />
              <AccountMenu isOnRail />
            </div>
          </header>
          <div className="border-b border-line bg-surface">
            <div className="flex flex-col gap-2 px-3 py-2">
              {hasWindow && <WindowPicker />}
              <div className="flex items-center justify-between gap-2">
                <Updated tab={tab} />
                <RefreshButton tab={tab} />
              </div>
            </div>
          </div>
        </>
      )}

      <main
        id="content"
        tabIndex={-1}
        className={clsx(frame, "flex-1 py-5 outline-none lg:py-6", hasBottomNav ? "pb-6" : "pb-14")}
      >
        {children}
      </main>

      <footer className={clsx(frame, "text-xs text-fg-faint", hasBottomNav ? "pb-24" : "pb-8")}>
        What the site records, and who can see it, is set out in the{" "}
        <a href="/privacy" className="font-medium text-accent-fg underline underline-offset-2 hover:text-accent">
          privacy note
        </a>
        .
      </footer>

      {hasBottomNav && (
        <nav
          aria-label="Admin sections"
          className={clsx(
            "on-rail fixed inset-x-0 bottom-0 z-20 grid border-t border-rail-line bg-rail pb-[env(safe-area-inset-bottom)] text-on-rail shadow-lift",
            overflowTabs.length > 0
              ? "grid-cols-5"
              : primaryTabs.length === 4
                ? "grid-cols-4"
                : primaryTabs.length === 3
                  ? "grid-cols-3"
                  : "grid-cols-2",
          )}
        >
          {primaryTabs.map((item) => {
            const Icon = TAB_ICONS[item];
            return (
              <NavLink
                key={item}
                to={tabPath(item)}
                end
                className={({ isActive }) =>
                  clsx(
                    "relative flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors duration-150",
                    isActive ? "bg-rail-lit text-on-rail" : "text-rail-soft hover:text-on-rail",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 rounded-b bg-rail-accent" />
                    )}
                    <Icon aria-hidden size={18} className={isActive ? "text-rail-accent" : undefined} />
                    <span>{TAB_LABELS[item]}</span>
                  </>
                )}
              </NavLink>
            );
          })}
          {overflowTabs.length > 0 && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={isMoreOpen}
              className={clsx(
                "relative flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors duration-150",
                isOverflowActive ? "bg-rail-lit text-on-rail" : "text-rail-soft hover:text-on-rail",
              )}
              onClick={() => setIsMoreOpen(true)}
            >
              {isOverflowActive && (
                <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 rounded-b bg-rail-accent" />
              )}
              <Ellipsis aria-hidden size={18} className={isOverflowActive ? "text-rail-accent" : undefined} />
              <span>More</span>
            </button>
          )}
        </nav>
      )}

      {isMoreOpen && overflowTabs.length > 0 && (
        <Dialog title="More sections" onClose={() => setIsMoreOpen(false)}>
          <ul className="divide-y divide-line">
            {overflowTabs.map((item) => {
              const Icon = TAB_ICONS[item];
              return (
                <li key={item}>
                  <NavLink
                    to={tabPath(item)}
                    end
                    className={({ isActive }) =>
                      clsx(
                        "flex min-h-12 items-center gap-3 rounded-md px-2 text-sm font-medium transition-colors duration-150",
                        isActive ? "bg-accent-tint font-semibold text-accent-fg" : "text-fg hover:bg-hover",
                      )
                    }
                    onClick={() => setIsMoreOpen(false)}
                  >
                    <Icon aria-hidden size={17} />
                    {TAB_LABELS[item]}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </Dialog>
      )}
    </div>
  );
}

/** Role indicator formatted for the dark instrument chassis. */
function RolePill({ role, className }: { role: "admin" | "superuser"; className?: string }) {
  const Icon = role === "admin" ? Crown : ShieldHalf;
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded-full border border-rail-line bg-rail-lit px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        role === "admin" ? "text-rail-accent" : "text-on-rail",
        className,
      )}
    >
      <Icon aria-hidden size={11} />
      {ROLE_BADGES[role]}
    </span>
  );
}

/** Desktop left-rail navigation, grouped into Analytics and Management when both are held. */
function RailNav({ tabs }: { tabs: Tab[] }) {
  const analytics = tabs.filter((item) => ANALYTICS_TABS.has(item));
  const management = tabs.filter((item) => !ANALYTICS_TABS.has(item));
  const showGroups = analytics.length > 0 && management.length > 0;

  const renderGroup = (items: Tab[]) => (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const Icon = TAB_ICONS[item];
        return (
          <li key={item}>
            <NavLink
              to={tabPath(item)}
              end
              className={({ isActive }) =>
                clsx(
                  "relative flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors duration-150",
                  isActive ? "bg-rail-lit text-on-rail" : "text-rail-soft hover:bg-rail-lit hover:text-on-rail",
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-rail-accent" />
                  )}
                  <Icon aria-hidden size={16} className={isActive ? "text-rail-accent" : undefined} />
                  {TAB_LABELS[item]}
                </>
              )}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );

  return (
    <nav aria-label="Admin sections" className="space-y-5">
      {analytics.length > 0 && (
        <div>
          {showGroups && (
            <p className="mb-1.5 px-3 text-[11px] font-semibold tracking-wider text-rail-soft uppercase">Telemetry</p>
          )}
          {renderGroup(analytics)}
        </div>
      )}
      {management.length > 0 && (
        <div>
          {showGroups && (
            <p className="mb-1.5 px-3 text-[11px] font-semibold tracking-wider text-rail-soft uppercase">Control</p>
          )}
          {renderGroup(management)}
        </div>
      )}
    </nav>
  );
}

/** When what the open tab shows last arrived. */
function Updated({ tab }: { tab: Tab | null }) {
  const at = useUpdatedAt(tab);
  const label = updatedText(at);
  return (
    <span role="status" className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap text-fg-faint">
      {label && <span aria-hidden className="size-1.5 rounded-full bg-good" />}
      {label}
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
      look="secondary"
      icon={RefreshCw}
      aria-label="Refresh this tab"
      isBusy={isBusy}
      onClick={() => void run()}
    />
  );
}

function ThemeButton({ isOnRail = false }: { isOnRail?: boolean }) {
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  return (
    <Button
      isIcon
      look={isOnRail ? "onRail" : "quiet"}
      icon={isDark ? Sun : Moon}
      aria-label={isDark ? "Use the light theme" : "Use the dark theme"}
      onClick={toggle}
    />
  );
}

/** The old `admin.js`'s account menu: who is signed in, their other staff pages, the way out. */
function AccountMenu({ isRail = false, isOnRail = false }: { isRail?: boolean; isOnRail?: boolean }) {
  const { user, logOut } = useSession();
  const name = user.username || user.email;
  const dark = isRail || isOnRail;
  return (
    <LazyMenu
      align={isRail ? "start" : "end"}
      side={isRail ? "top" : "bottom"}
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
          className={control(dark ? "onRail" : "quiet", false, isRail ? "min-w-0 flex-1 justify-start px-2" : "px-1.5")}
        >
          <span
            aria-hidden
            className={clsx(
              "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
              dark ? "bg-rail-lit text-rail-accent ring-1 ring-rail-line" : "bg-accent-tint text-accent-fg",
            )}
          >
            {(name || "?").charAt(0).toUpperCase()}
          </span>
          {isRail && (
            <>
              <span aria-hidden className="min-w-0 flex-1 truncate text-left text-on-rail">
                {name}
              </span>
              <ChevronsUpDown aria-hidden size={14} className="shrink-0 text-rail-soft" />
            </>
          )}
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
