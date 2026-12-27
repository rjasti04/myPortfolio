import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity,
  Bell,
  Briefcase,
  Crown,
  ExternalLink,
  Home,
  LineChart,
  Loader2,
  LogOut,
  Menu,
  Moon,
  OctagonAlert,
  Plus,
  Search,
  Shield,
  Sun,
  X,
} from "lucide-react";
import { ADMIN_PAGE_PERMISSIONS, holdsAnyPermission, holdsPermission } from "@/api/auth";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import { useAuth } from "@/auth/AuthContext";
import { Badge, Button, Drawer, InlineAlert, TooltipProvider } from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtAge, humanize } from "@/lib/format";
import { usePreferences } from "@/lib/theme";
import { isNavItemActive, NAV_GROUPS, NAV_ITEMS } from "./nav";

const CommandPalette = lazy(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));

export const HEARTBEAT_STALE_SECONDS = 180;

function ChartroomBrandMark() {
  return (
    <span
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--q-radius-sm)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
        <path
          d="M4 16L9 11L13.5 14L20 7"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect x="2.5" y="14.5" width="3" height="3" rx="0.6" fill="var(--q-positive)" />
        <polygon points="13.5,11.5 16,14 13.5,16.5 11,14" fill="var(--q-warning)" />
        <circle cx="20" cy="7" r="2" fill="currentColor" />
      </svg>
    </span>
  );
}

function MobileDrawerNav({ openAlerts, onNavigate }: { openAlerts: number; onNavigate: () => void }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-5">
      <Button
        variant="primary"
        className="w-full"
        leftIcon={<Plus className="h-4 w-4" />}
        onClick={() => {
          onNavigate();
          navigate("/new");
        }}
      >
        New strategy
      </Button>

      <nav aria-label="Mobile Quant navigation" className="flex flex-col gap-5">
        {NAV_GROUPS.map((group) => {
          const items = NAV_ITEMS.filter((item) => item.group === group);
          return (
            <div key={group}>
              <p className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--q-text-muted)]">
                {group}
              </p>
              <ul className="space-y-1">
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = isNavItemActive(item, pathname);
                  const badgeCount = item.badgeKey === "alerts" ? openAlerts : 0;
                  return (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        onClick={onNavigate}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-[var(--q-radius-sm)] px-2.5 py-2 text-sm font-medium transition-colors",
                          active
                            ? "border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                            : "text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-subtle)] hover:text-[var(--q-text-primary)]",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {badgeCount > 0 && (
                          <span className="q-num rounded-[var(--q-radius-xs)] bg-[var(--q-negative-fill)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--q-on-negative)]">
                            {badgeCount}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="border-t border-[var(--q-border-subtle)] pt-3 text-[11px] text-[var(--q-text-muted)]">
        Simulated paper trading only · Zero live broker orders
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, isAdmin, isResearchOnly, signOut } = useAuth();
  const { theme, toggleTheme } = usePreferences();
  const { jobs, activeCount, syncRunningJobs, dismissJob, clearSettled } = useJobTracker();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);

  // Global Cmd+K / Ctrl+K shortcut even while CommandPalette chunk is still lazy.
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

  const overviewQuery = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
  });

  const overview = overviewQuery.data;
  const openAlerts = overview?.open_alerts ?? 0;
  const killEngaged = overview?.controls?.kill_switch_engaged ?? false;
  const heartbeat = overview?.heartbeat ?? null;

  // Hydrate running worker jobs into JobTracker so reloads never drop in-flight jobs.
  useEffect(() => {
    syncRunningJobs(heartbeat?.running);
  }, [heartbeat?.running, syncRunningJobs]);

  const displayName = user?.username || user?.email || "Account";
  const canSeeAdmin = Boolean(user && (isAdmin || holdsAnyPermission(user, ADMIN_PAGE_PERMISSIONS)));
  const canSeeHunter = Boolean(user && holdsPermission(user, "hunter"));

  return (
    <TooltipProvider>
      <div className="flex min-h-screen flex-col bg-[var(--q-bg-canvas)] text-[var(--q-text-primary)]">
        <a href="#quant-main-content" className="q-skip-link">
          Skip to main content
        </a>

        {/* Chartroom 2-Tier Full-Width Top Pipeline Masthead */}
        <header className="sticky top-0 z-[var(--q-z-topbar)] w-full shrink-0 border-b border-[var(--q-border-default)] bg-[var(--q-bg-surface)]">
          {/* Tier 1: Brand, Paper-Only Safety Beacon, Live Telemetry, Utilities */}
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 py-2 sm:h-13 sm:flex-nowrap sm:px-6 sm:py-0">
            <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation menu"
              >
                <Menu className="h-4 w-4" />
              </Button>

              <NavLink
                to="/"
                aria-label="Quant Research Desk home"
                className="flex shrink-0 items-center gap-2 rounded-[var(--q-radius-sm)] pr-1"
              >
                <ChartroomBrandMark />
                <div className="flex items-baseline gap-1.5 leading-none">
                  <span className="q-display text-sm font-bold tracking-[0.06em] text-[var(--q-text-primary)]">
                    QUANT
                  </span>
                  <span className="q-num hidden sm:inline text-[11px] font-medium tracking-[0.08em] text-[var(--q-text-muted)]">
                    // CHARTROOM
                  </span>
                </div>
              </NavLink>
            </div>

            <div className="order-last flex w-full flex-wrap items-center gap-2 border-t border-[var(--q-border-subtle)] pt-1.5 sm:order-none sm:mr-auto sm:w-auto sm:min-w-0 sm:border-t-0 sm:pt-0">
              <span aria-hidden="true" className="hidden sm:block h-4 w-px shrink-0 bg-[var(--q-border-default)]" />

              <Badge tone="warning" className="font-semibold uppercase tracking-[0.04em]">
                Paper trading only
              </Badge>

              {overview && (
                <button
                  type="button"
                  onClick={() => navigate("/")}
                  className="hidden md:inline-flex cursor-pointer"
                  aria-label={
                    killEngaged ? "Kill switch engaged — open Overview" : "Kill switch released — open Overview"
                  }
                >
                  <Badge tone={killEngaged ? "negative" : "positive"} icon={<OctagonAlert className="h-3 w-3" />}>
                    {killEngaged ? "Kill switch: Engaged" : "Kill switch: Released"}
                  </Badge>
                </button>
              )}

              {overview && (
                <button
                  type="button"
                  onClick={() => navigate("/data")}
                  className="hidden xl:inline-flex items-center gap-1.5 rounded-[var(--q-radius-xs)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2 py-0.5 text-[11px] text-[var(--q-text-secondary)] transition-colors hover:border-[var(--q-border-strong)] cursor-pointer"
                >
                  <Activity
                    className={cn(
                      "h-3 w-3",
                      heartbeat && heartbeat.age_seconds <= HEARTBEAT_STALE_SECONDS
                        ? "text-[var(--q-positive)]"
                        : "text-[var(--q-warning)]",
                    )}
                    aria-hidden="true"
                  />
                  <span className="q-num">{heartbeat ? `Worker ${fmtAge(heartbeat.age_seconds)}` : "Worker idle"}</span>
                </button>
              )}

              {overview && openAlerts > 0 && (
                <button
                  type="button"
                  onClick={() => navigate("/alerts")}
                  aria-label={`${openAlerts} open alerts — open Alerts`}
                  className="inline-flex cursor-pointer"
                >
                  <Badge
                    tone={overview.open_p1_alerts > 0 ? "negative" : "warning"}
                    icon={<Bell className="h-3 w-3" />}
                  >
                    <span className="q-num">{openAlerts}</span> open
                  </Badge>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPaletteOpen(true)}
                leftIcon={<Search className="h-3.5 w-3.5" />}
                aria-label="Open quick jump command palette"
              >
                <span className="hidden sm:inline">Search</span>
                <kbd className="q-num hidden md:inline rounded border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-1 text-[10px] text-[var(--q-text-muted)]">
                  ⌘K
                </kbd>
              </Button>

              {/* Persistent Job Tracker Popover */}
              <Popover.Root open={jobsOpen} onOpenChange={setJobsOpen}>
                <Popover.Trigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Background jobs (${activeCount} active)`}
                    leftIcon={
                      activeCount > 0 ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--q-accent)]" />
                      ) : (
                        <Activity className="h-3.5 w-3.5" />
                      )
                    }
                  >
                    <span className="q-num hidden sm:inline">
                      {activeCount > 0 ? `${activeCount} running` : "Jobs"}
                    </span>
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-[var(--q-z-popover)] w-80 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] p-3 shadow-[var(--q-shadow-md)]"
                  >
                    <div className="flex items-center justify-between border-b border-[var(--q-border-subtle)] pb-2">
                      <p className="text-xs font-semibold text-[var(--q-text-primary)]">Background jobs</p>
                      {jobs.length > 0 && (
                        <button
                          type="button"
                          onClick={clearSettled}
                          className="text-xs text-[var(--q-accent)] hover:underline cursor-pointer"
                        >
                          Clear finished
                        </button>
                      )}
                    </div>
                    {jobs.length === 0 ? (
                      <p className="py-5 text-center text-xs text-[var(--q-text-muted)]">
                        No queued backtest or holdout jobs in this session.
                      </p>
                    ) : (
                      <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                        {jobs.map((job) => {
                          const navHref =
                            job.targetHref ?? (job.runId ? `/validation/${encodeURIComponent(job.runId)}` : null);
                          const navLabel = job.targetLabel ?? "Open validation report →";

                          return (
                            <li
                              key={job.id}
                              className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-2.5 text-xs"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate font-medium text-[var(--q-text-primary)]">{job.label}</p>
                                  <p className="q-num text-[var(--q-text-secondary)]">
                                    {humanize(job.status)}
                                    {typeof job.progress === "number" ? ` · ${Math.round(job.progress * 100)}%` : ""}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => dismissJob(job.id)}
                                  aria-label={`Dismiss ${job.label}`}
                                  className="rounded p-0.5 text-[var(--q-text-muted)] hover:text-[var(--q-text-primary)] cursor-pointer"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </div>
                              {job.error && <p className="mt-1 text-[var(--q-negative)]">{job.error}</p>}
                              {navHref && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setJobsOpen(false);
                                    navigate(navHref);
                                  }}
                                  className="mt-1.5 text-[var(--q-accent)] hover:underline cursor-pointer"
                                >
                                  {navLabel}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>

              {/* Independent Quant Dark/Light Toggle */}
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleTheme}
                title={`Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`}
                aria-label={`Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`}
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>

              {/* Account Menu */}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label={`Account menu for ${displayName}`}
                    className="inline-flex h-8 items-center gap-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-xs font-medium text-[var(--q-text-primary)] hover:border-[var(--q-border-strong)] cursor-pointer"
                  >
                    <span
                      className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--q-accent-soft)] text-[11px] font-semibold text-[var(--q-accent)]"
                      aria-hidden="true"
                    >
                      {displayName.charAt(0).toUpperCase()}
                    </span>
                    <span className="hidden md:inline max-w-[120px] truncate">{displayName}</span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-[var(--q-z-popover)] w-60 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] p-1.5 shadow-[var(--q-shadow-md)]"
                  >
                    <div className="border-b border-[var(--q-border-subtle)] px-2.5 py-2">
                      <p className="truncate text-xs font-semibold text-[var(--q-text-primary)]">{displayName}</p>
                      <div className="mt-1">
                        <Badge
                          tone={isAdmin ? "accent" : "violet"}
                          icon={isAdmin ? <Crown className="h-3 w-3" /> : <Shield className="h-3 w-3" />}
                        >
                          {isAdmin ? "Admin" : "Superuser · Research"}
                        </Badge>
                      </div>
                    </div>

                    <div className="py-1">
                      {canSeeAdmin && (
                        <DropdownMenu.Item asChild>
                          <a
                            href="/admin"
                            className="flex items-center justify-between rounded-[var(--q-radius-xs)] px-2.5 py-1.5 text-xs text-[var(--q-text-primary)] outline-none data-[highlighted]:bg-[var(--q-bg-subtle)]"
                          >
                            <span className="flex items-center gap-2">
                              <LineChart className="h-3.5 w-3.5 text-[var(--q-text-muted)]" />
                              Admin Panel
                            </span>
                            <ExternalLink className="h-3 w-3 text-[var(--q-text-muted)]" />
                          </a>
                        </DropdownMenu.Item>
                      )}
                      {canSeeHunter && (
                        <DropdownMenu.Item asChild>
                          <a
                            href="/hunter"
                            className="flex items-center justify-between rounded-[var(--q-radius-xs)] px-2.5 py-1.5 text-xs text-[var(--q-text-primary)] outline-none data-[highlighted]:bg-[var(--q-bg-subtle)]"
                          >
                            <span className="flex items-center gap-2">
                              <Briefcase className="h-3.5 w-3.5 text-[var(--q-text-muted)]" />
                              Hunter
                            </span>
                            <ExternalLink className="h-3 w-3 text-[var(--q-text-muted)]" />
                          </a>
                        </DropdownMenu.Item>
                      )}
                      <DropdownMenu.Item asChild>
                        <a
                          href="/"
                          className="flex items-center justify-between rounded-[var(--q-radius-xs)] px-2.5 py-1.5 text-xs text-[var(--q-text-primary)] outline-none data-[highlighted]:bg-[var(--q-bg-subtle)]"
                        >
                          <span className="flex items-center gap-2">
                            <Home className="h-3.5 w-3.5 text-[var(--q-text-muted)]" />
                            Back to portfolio
                          </span>
                          <ExternalLink className="h-3 w-3 text-[var(--q-text-muted)]" />
                        </a>
                      </DropdownMenu.Item>
                    </div>

                    <DropdownMenu.Separator className="my-1 h-px bg-[var(--q-border-subtle)]" />

                    <DropdownMenu.Item
                      onSelect={() => {
                        void signOut();
                      }}
                      className="flex cursor-pointer items-center gap-2 rounded-[var(--q-radius-xs)] px-2.5 py-1.5 text-xs font-medium text-[var(--q-negative)] outline-none data-[highlighted]:bg-[var(--q-negative-soft)]"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      Sign out
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          </div>

          {/* Tier 2: Desktop Horizontal Stage-Ordered Pipeline Navigation + Primary CTA */}
          <div className="hidden border-t border-[var(--q-border-subtle)] bg-[var(--q-bg-canvas)] lg:block">
            <div className="mx-auto flex h-11 max-w-[1440px] items-center justify-between gap-4 px-6">
              <nav aria-label="Quant navigation" className="flex min-w-0 items-center gap-1 overflow-x-auto">
                {NAV_GROUPS.map((group, groupIdx) => {
                  const items = NAV_ITEMS.filter((item) => item.group === group);
                  return (
                    <div key={group} className="flex items-center gap-1">
                      {groupIdx > 0 && (
                        <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-[var(--q-border-default)]" />
                      )}
                      {items.map((item) => {
                        const Icon = item.icon;
                        const active = isNavItemActive(item, pathname);
                        const badgeCount = item.badgeKey === "alerts" ? openAlerts : 0;
                        return (
                          <Link
                            key={item.to}
                            to={item.to}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                              "relative flex h-11 shrink-0 items-center gap-2 border-b-2 px-2.5 text-xs font-medium transition-colors whitespace-nowrap",
                              active
                                ? "border-[var(--q-accent-signal)] font-semibold text-[var(--q-text-primary)]"
                                : "border-transparent text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]",
                            )}
                          >
                            <Icon
                              className={cn(
                                "h-3.5 w-3.5 shrink-0",
                                active ? "text-[var(--q-accent)]" : "text-[var(--q-text-muted)]",
                              )}
                              aria-hidden="true"
                            />
                            <span>{item.label}</span>
                            {badgeCount > 0 && (
                              <span className="q-num rounded-[var(--q-radius-xs)] bg-[var(--q-negative-fill)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--q-on-negative)]">
                                {badgeCount}
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                  );
                })}
              </nav>

              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => navigate("/new")}
              >
                New strategy
              </Button>
            </div>
          </div>
        </header>

        {/* Mobile / Tablet Slide-Over Navigation Drawer */}
        <Drawer
          open={mobileNavOpen}
          onOpenChange={setMobileNavOpen}
          side="left"
          title="Quant"
          description="Research & paper-trading navigation"
        >
          <MobileDrawerNav openAlerts={openAlerts} onNavigate={() => setMobileNavOpen(false)} />
        </Drawer>

        {/* Full-Width Main Workspace */}
        <main id="quant-main-content" tabIndex={-1} className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6">
          <div className="mx-auto max-w-[1440px] space-y-5">
            {isResearchOnly && (
              <InlineAlert tone="info" title="Research access (ADR-037)">
                You can build deployments, run backtests, run one-time holdouts, and start shadow runs. Activating,
                pausing, stopping, the kill switch, limits, risk thresholds, budgets, and alert acknowledgements stay
                with the site owner.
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
