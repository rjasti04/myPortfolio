import { clsx } from "clsx";
import { House, LogOut, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { tabPath } from "@/domain/addresses";
import { ROLE_BADGES, TAB_LABELS } from "@/domain/labels/shell";
import { allowedTabs, otherPages, type Tab } from "@/domain/permissions";
import { Brand } from "@/ui/Brand";
import { Button, control } from "@/ui/Button";
import { LazyMenu } from "@/ui/LazyMenu";
import { Tag } from "@/ui/Tag";
import { useIsDesktop } from "./desktop";
import { useSession } from "./session";
import { TAB_ICONS } from "./tabs";
import { useTheme } from "./theme";

const frame = "mx-auto w-full max-w-[82.5rem] px-3 sm:px-5 lg:px-6";

/**
 * The frame round every tab: one bar with the mark, the tabs and the account. Below 1024 px the
 * tabs are in a bar at the foot, where a thumb reaches, every one of them with its icon and word.
 */
export function Shell({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const isDesktop = useIsDesktop();
  const tabs = allowedTabs(user);
  const hasNav = tabs.length > 1;

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#content"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-md border border-line bg-surface px-3 py-2 text-sm font-medium text-fg focus:translate-y-0 focus:shadow-lift"
        onClick={(event) => {
          // Not through the address: its fragment is what an old bookmark uses.
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to main content
      </a>

      {/* It floats on a desktop, so the tabs stay in reach; a phone keeps the room. */}
      <header className={clsx(frame, "z-20 pt-3 lg:sticky lg:top-0 lg:pt-4")}>
        <div className="card flex min-h-13 items-center gap-3 py-1 pr-1.5 pl-4 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:pl-5">
          <Brand />
          {isDesktop && hasNav && <TopTabs tabs={tabs} />}
          <div className="ml-auto flex items-center lg:col-start-3 lg:gap-1">
            <a
              href="/"
              className={control("quiet", { isIcon: true })}
              aria-label="Back to portfolio"
              title="Back to portfolio"
            >
              <House aria-hidden size={17} />
            </a>
            <ThemeButton />
            <span className="ml-1 flex">
              <Tag>{ROLE_BADGES[user.role === "admin" ? "admin" : "superuser"]}</Tag>
            </span>
            <AccountMenu hasName={isDesktop} />
          </div>
        </div>
      </header>

      <main id="content" tabIndex={-1} className={clsx(frame, "flex-1 pt-4 outline-none lg:pt-5")}>
        {children}
      </main>

      <footer className={clsx(frame, "pt-4 text-sm text-fg-soft", !isDesktop && hasNav ? "pb-24" : "pb-7")}>
        {/* Small words have plain ground behind them, not its dots. */}
        <span className="bg-canvas box-decoration-clone">
          What the site records, and who can see it, is set out in the{" "}
          <a href="/privacy" className="font-medium text-accent-fg underline underline-offset-2">
            privacy note
          </a>
          .
        </span>
      </footer>

      {!isDesktop && hasNav && <BottomTabs tabs={tabs} />}
    </div>
  );
}

function TopTabs({ tabs }: { tabs: Tab[] }) {
  return (
    <nav aria-label="Admin sections">
      <ul className="flex gap-1">
        {tabs.map((tab) => (
          <li key={tab}>
            <NavLink
              to={tabPath(tab)}
              end
              className={({ isActive }) =>
                clsx(
                  "flex min-h-10 items-center rounded-md border px-4 transition-colors duration-150",
                  isActive
                    ? "border-accent bg-accent-tint font-semibold text-accent-fg"
                    : "border-transparent font-medium text-fg hover:bg-hover",
                )
              }
            >
              {TAB_LABELS[tab]}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function BottomTabs({ tabs }: { tabs: Tab[] }) {
  return (
    <nav
      aria-label="Admin sections"
      className="fixed inset-x-0 bottom-0 z-20 grid auto-cols-fr grid-flow-col gap-px border-t border-line bg-surface p-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))]"
    >
      {tabs.map((tab) => {
        const Icon = TAB_ICONS[tab];
        return (
          <NavLink
            key={tab}
            to={tabPath(tab)}
            end
            className={({ isActive }) =>
              clsx(
                "flex min-h-13 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border text-xs transition-colors duration-150",
                isActive
                  ? "border-accent bg-accent-tint font-semibold text-accent-fg"
                  : "border-transparent font-medium text-fg-soft",
              )
            }
          >
            <Icon aria-hidden size={19} />
            {TAB_LABELS[tab]}
          </NavLink>
        );
      })}
    </nav>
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
function AccountMenu({ hasName }: { hasName: boolean }) {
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
          className={control("quiet", {}, "px-1.5 pointer-coarse:min-w-11")}
        >
          <span
            aria-hidden
            className="grid size-6.5 shrink-0 place-items-center rounded-md bg-fg text-sm font-semibold text-surface"
          >
            {(name || "?").charAt(0).toUpperCase()}
          </span>
          {hasName && (
            <span aria-hidden className="max-w-40 truncate px-0.5 text-base text-fg">
              {name}
            </span>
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
