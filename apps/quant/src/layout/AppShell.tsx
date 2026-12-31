import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { Bell, ListTodo, Loader2, Menu, Moon, Plus, Search, Sun, UserRound, X } from "lucide-react";
import { ADMIN_PAGE_PERMISSIONS, holdsAnyPermission, holdsPermission } from "@/api/auth";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import type { HeartbeatOut } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { Button, Drawer, InlineAlert, Logo, Semaphore, Tooltip, TooltipProvider } from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtAge, humanize } from "@/lib/format";
import { usePreferences } from "@/lib/theme";
import { HEARTBEAT_STALE_SECONDS } from "@/lib/worker";
import { isNavItemActive, NAV_ITEMS } from "./nav";

const CommandPalette = lazy(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));

const FLOATING =
  "z-[var(--q-z-popover)] border-2 border-[var(--q-control)] bg-[var(--q-bg-plate)] shadow-[var(--q-shadow-float)]";
const MENU_ITEM = "q-display flex min-h-10 cursor-pointer items-center px-3 text-sm font-medium outline-none";

function MobileNav({ onNavigate, onSearch }: { onNavigate: () => void; onSearch: () => void }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  return (
    <div className="space-y-5">
      <nav aria-label="Mobile Quant navigation">
        <ul className="divide-y divide-[var(--q-rule)]">
          {NAV_ITEMS.map((item) => {
            const active = isNavItemActive(item, pathname);
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-12 items-center text-lg font-medium",
                    active && "font-semibold underline decoration-[3px] underline-offset-[6px]",
                  )}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="grid gap-3">
        <Button
          variant="primary"
          leftIcon={<Plus className="h-4 w-4" />}
          onClick={() => {
            onNavigate();
            navigate("/new");
          }}
        >
          New strategy
        </Button>
        <Button leftIcon={<Search className="h-4 w-4" />} onClick={onSearch}>
          Search
        </Button>
      </div>
      <p className="text-[var(--q-text-secondary)]">Paper trading only. No real money is ever at risk here.</p>
    </div>
  );
}

function JobsMenu({ heartbeat }: { heartbeat: HeartbeatOut | null }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { jobs, activeCount, dismissJob, clearSettled } = useJobTracker();
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size={activeCount > 0 ? "sm" : "icon"}
          className={cn(jobs.length === 0 && "max-sm:hidden")}
          aria-label={`Background jobs (${activeCount} active)`}
        >
          {activeCount > 0 ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              <span className="q-num">{activeCount}</span>
            </>
          ) : (
            <ListTodo className="h-5 w-5" aria-hidden="true" />
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cn(FLOATING, "w-[min(92vw,22rem)] p-4")}>
          <div className="flex items-baseline justify-between gap-3">
            <p className="q-display text-base font-semibold">Background jobs</p>
            {jobs.length > 0 && (
              <button type="button" onClick={clearSettled} className="cursor-pointer text-xs underline">
                Clear finished
              </button>
            )}
          </div>
          {jobs.length === 0 ? (
            <p className="mt-1 text-[var(--q-text-secondary)]">
              Tests you start show up here while the worker runs them.
            </p>
          ) : (
            <ul className="mt-2 max-h-72 divide-y divide-[var(--q-rule)] overflow-y-auto">
              {jobs.map((job) => {
                const href = job.targetHref ?? (job.runId ? `/validation/${encodeURIComponent(job.runId)}` : null);
                return (
                  <li key={job.id} className="flex items-start justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <p className="font-medium break-words">{job.label}</p>
                      <p className="q-num text-xs text-[var(--q-text-secondary)]">
                        {humanize(job.status)}
                        {typeof job.progress === "number" ? `, ${Math.round(job.progress * 100)}%` : ""}
                      </p>
                      {job.error && <p className="text-xs text-[var(--q-negative)]">{job.error}</p>}
                      {href && (
                        <button
                          type="button"
                          onClick={() => go(href)}
                          className="mt-0.5 cursor-pointer text-sm font-semibold text-[var(--q-accent)] underline"
                        >
                          {job.targetLabel ?? "Open the report"}
                        </button>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="-mr-2 -mt-1.5 shrink-0"
                      onClick={() => dismissJob(job.id)}
                      aria-label={`Dismiss ${job.label}`}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <button
            type="button"
            onClick={() => go("/data")}
            className="q-num mt-3 block w-full cursor-pointer border-t border-[var(--q-rule)] pt-3 text-left font-sans text-xs"
          >
            <span
              className={cn(
                !heartbeat || heartbeat.age_seconds > HEARTBEAT_STALE_SECONDS ? "text-[var(--q-warning)]" : "",
              )}
            >
              {heartbeat ? `Worker last seen ${fmtAge(heartbeat.age_seconds)}` : "The worker has not reported yet"}
            </span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AccountMenu() {
  const { user, isAdmin, signOut } = useAuth();
  const displayName = user?.username || user?.email || "Account";
  const links = [
    user && (isAdmin || holdsAnyPermission(user, ADMIN_PAGE_PERMISSIONS)) && { href: "/admin", label: "Admin Panel" },
    user && holdsPermission(user, "hunter") && { href: "/hunter", label: "Hunter" },
    { href: "/", label: "Back to portfolio" },
  ].filter((link) => Boolean(link)) as Array<{ href: string; label: string }>;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Account menu for ${displayName}`}>
          <UserRound className="h-5 w-5" aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={cn(FLOATING, "w-60 py-1.5")}>
          <div className="px-3 pt-1.5 pb-2.5">
            <p className="font-medium break-words">{displayName}</p>
            <p className="text-xs text-[var(--q-text-secondary)]">{isAdmin ? "Admin" : "Superuser, research access"}</p>
          </div>
          {links.map((link) => (
            <DropdownMenu.Item asChild key={link.href}>
              <a href={link.href} className={cn(MENU_ITEM, "data-[highlighted]:bg-[var(--q-bg-hover)]")}>
                {link.label}
              </a>
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-1.5 h-px bg-[var(--q-rule)]" />
          <DropdownMenu.Item
            onSelect={() => void signOut()}
            className={cn(MENU_ITEM, "data-[highlighted]:bg-[var(--q-bg-hover)]")}
          >
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { isResearchOnly } = useAuth();
  const { theme, toggleTheme } = usePreferences();
  const { syncRunningJobs } = useJobTracker();
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Global Cmd+K / Ctrl+K, even while the palette's chunk has not loaded.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const { data: overview } = useQuery({ queryKey: quantKeys.overview(), queryFn: quantQueries.overview });
  const openAlerts = overview?.open_alerts ?? 0;
  const stopped = overview?.controls?.kill_switch_engaged ?? false;
  const heartbeat = overview?.heartbeat ?? null;

  // Pick up jobs the worker is already running, so a reload never loses one.
  useEffect(() => {
    syncRunningJobs(heartbeat?.running);
  }, [heartbeat?.running, syncRunningJobs]);

  const themeLabel = `Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`;

  return (
    <TooltipProvider>
      <div className="flex min-h-screen flex-col">
        <a href="#quant-main-content" className="q-skip-link">
          Skip to main content
        </a>

        <header
          data-quant-theme="dark"
          className="sticky top-0 z-[var(--q-z-topbar)] bg-[var(--q-bg-masthead)] text-[var(--q-text-primary)]"
        >
          <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-1 px-2 sm:gap-2 sm:px-6 lg:gap-1 lg:px-4 xl:gap-2 xl:px-10">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setNavOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </Button>
            <Link
              to="/"
              aria-label="Quant home"
              className="mr-2 flex text-[1.5rem] sm:text-lg lg:text-[1.5rem] xl:mr-4"
            >
              <Logo nameClass="max-sm:hidden lg:max-xl:hidden" />
            </Link>

            <nav aria-label="Quant navigation" className="hidden h-full flex-1 lg:flex">
              {NAV_ITEMS.map((item) => {
                const active = isNavItemActive(item, pathname);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center whitespace-nowrap border-y-[3px] border-transparent px-2 text-sm font-medium xl:px-3",
                      active
                        ? "border-b-[var(--q-signal-wait)]"
                        : "text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]",
                    )}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>

            <p className="q-display whitespace-nowrap bg-[var(--q-plate-paper)] px-2 py-1 text-xs font-semibold text-[var(--q-on-plate-paper)] max-lg:mr-auto">
              Paper trading only
            </p>

            {overview && (
              <Tooltip content={stopped ? "All trading is stopped" : "Trading is allowed"} side="bottom">
                <button
                  type="button"
                  onClick={() => navigate("/")}
                  aria-label={stopped ? "All trading is stopped, open Overview" : "Trading is allowed, open Overview"}
                  className="flex h-10 w-9 cursor-pointer items-center justify-center hover:bg-[var(--q-bg-hover)] max-sm:hidden"
                >
                  <Semaphore state={stopped ? "stop" : "clear"} className="h-8 w-5" />
                </button>
              </Tooltip>
            )}
            {openAlerts > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                onClick={() => navigate("/alerts")}
                aria-label={`${openAlerts} open alerts, open Alerts`}
              >
                <Bell className="h-5 w-5" aria-hidden="true" />
                <span
                  className={cn(
                    "q-num px-1.5 text-xs",
                    overview?.open_p1_alerts
                      ? "bg-[var(--q-negative)] text-[var(--q-on-negative)]"
                      : "bg-[var(--q-bg-hover)]",
                  )}
                >
                  {openAlerts}
                </span>
              </Button>
            )}
            <JobsMenu heartbeat={heartbeat} />
            <Button
              variant="ghost"
              size="icon"
              className="max-sm:hidden"
              onClick={() => setPaletteOpen(true)}
              title="Search (Ctrl or ⌘ + K)"
              aria-label="Open quick jump command palette"
            >
              <Search className="h-5 w-5" aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon" onClick={toggleTheme} title={themeLabel} aria-label={themeLabel}>
              {theme === "dark" ? (
                <Sun className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Moon className="h-5 w-5" aria-hidden="true" />
              )}
            </Button>
            <AccountMenu />
            <Button
              variant="primary"
              size="sm"
              className="ml-1 whitespace-nowrap max-lg:hidden"
              onClick={() => navigate("/new")}
            >
              New strategy
            </Button>
          </div>
        </header>

        <Drawer open={navOpen} onOpenChange={setNavOpen} side="left" title="Quant">
          <MobileNav
            onNavigate={() => setNavOpen(false)}
            onSearch={() => {
              setNavOpen(false);
              setPaletteOpen(true);
            }}
          />
        </Drawer>

        <main id="quant-main-content" tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 sm:px-6 sm:py-8 xl:px-10">
          <div className="mx-auto max-w-[1360px] space-y-6">
            {isResearchOnly && (
              <InlineAlert title="You have research access">
                You can build strategies, test them and run them in shadow. Paper trading, limits and alerts stay with
                the site owner.
              </InlineAlert>
            )}
            {children}
          </div>
        </main>

        {paletteOpen && (
          <Suspense fallback={null}>
            <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
          </Suspense>
        )}
      </div>
    </TooltipProvider>
  );
}
