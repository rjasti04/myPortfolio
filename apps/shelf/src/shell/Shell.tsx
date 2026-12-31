import { Fragment, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { AppMenu } from "./AppMenu.tsx";
import { APPS, type AppId } from "./apps.ts";
import { Icon } from "./Icon.tsx";
import { copyAndSay, Notes, notify } from "./notes.tsx";
import { Sheet } from "./Sheet.tsx";
import styles from "./shell.module.css";
import { areShortcutsOn, setShortcuts, useShortcuts } from "./shortcuts.ts";
import { toggleTheme } from "./theme.ts";

export interface Tab<Id extends string> {
  id: Id;
  label: string;
}

/** A key that does something on this app alone, listed with the others. */
export interface Shortcut {
  keys: readonly string[];
  label: string;
  /** False when there was nothing to do, and the key does what it does anywhere. */
  run: () => boolean | void;
}

interface ShellProps<Id extends string> {
  app: AppId;
  title: string;
  /** The app's views. An app with one has no tabs. */
  tabs?: readonly Tab<Id>[];
  tab?: Id;
  onTab?: (tab: Id) => void;
  /** The link the share button copies. Without it there is no such button. */
  shareLink?: () => string;
  shareNote?: string;
  /** What the link does not carry, said when it is copied. */
  shareGap?: string;
  shortcuts?: readonly Shortcut[];
  /** The app's own buttons, beside "How it works". */
  tools?: ReactNode;
  /** Where the `/` key goes when no main field is on show. */
  onMainField?: () => void;
  /** Whether the “How it works” sheet is open. `#about` in an old link opens it. */
  isAboutOpen: boolean;
  onAbout: (isOpen: boolean) => void;
  about: ReactNode;
  footerNote: string;
  children: ReactNode;
}

const KEY_NAMES: Record<string, string> = { ArrowDown: "↓", ArrowUp: "↑" };

const isTyping = (event: KeyboardEvent) =>
  event.metaKey ||
  event.ctrlKey ||
  event.altKey ||
  (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]") !== null);

/** The part every app shares: the header, the view it holds, the footer and the sheets. */
export function Shell<Id extends string>(props: ShellProps<Id>) {
  const { app, title, tabs = [], tab, onTab, shareLink, shareNote, shareGap, footerNote, children } = props;
  const { shortcuts = [], tools, onMainField } = props;
  const { isAboutOpen, onAbout, about } = props;
  const [areKeysOpen, setAreKeysOpen] = useState(false);
  const areKeysOn = useShortcuts();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!areShortcutsOn() || isTyping(event) || document.querySelector("dialog[open]")) return;
      if (event.key === "?") {
        event.preventDefault();
        setAreKeysOpen(true);
      } else if (event.key === "/") {
        const input = document.querySelector<HTMLInputElement>("[data-main-input]");
        if (!input && !onMainField) return;
        // Or the "/" would be typed into the field it goes to.
        event.preventDefault();
        if (!input) return onMainField?.();
        input.focus();
        input.select();
      } else if (/^[1-9]$/.test(event.key)) {
        const target = tabs[Number(event.key) - 1];
        if (target) onTab?.(target.id);
      } else {
        const shortcut = shortcuts.find(({ keys }) => keys.includes(event.key));
        if (shortcut && shortcut.run() !== false) event.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tabs, onTab, shortcuts, onMainField]);

  const moveTab = (event: ReactKeyboardEvent<HTMLElement>) => {
    const index = tabs.findIndex(({ id }) => id === tab);
    const targets: Record<string, number> = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const target = tabs[targets[event.key] ?? -1];
    if (!target) return;
    event.preventDefault();
    onTab?.(target.id);
    event.currentTarget.querySelector<HTMLElement>(`#tab-${target.id}`)?.focus();
  };

  const siblings = APPS.filter(({ id }) => id !== app).slice(0, 3);
  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          // The part after the # is the open tab, so the link must not change it.
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to main content
      </a>
      <header className={styles.header}>
        <a className={styles.back} href="/" aria-label="Back to the portfolio">
          <Icon name="back" />
          <span className={styles.actionText}>rjasti.com</span>
        </a>
        <h1 className={styles.title}>{title}</h1>
        <div className={styles.views} data-tabs={tabs.length > 0 || undefined} data-tools={tools ? "" : undefined}>
          {tabs.length > 0 && (
            <div role="tablist" aria-label="Views" className={styles.tabs} onKeyDown={moveTab}>
              {tabs.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`tab-${id}`}
                  className={styles.tab}
                  aria-selected={id === tab}
                  aria-controls={id === tab ? `panel-${id}` : undefined}
                  tabIndex={id === tab ? 0 : -1}
                  onClick={() => onTab?.(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <button type="button" className={styles.help} aria-label="How it works" onClick={() => onAbout(true)}>
            <Icon name="help" />
            <span className={styles.actionText}>How it works</span>
          </button>
          {tools}
        </div>
        <div className={styles.actions}>
          {shareLink && (
            <button
              type="button"
              className={styles.action}
              aria-label="Copy link"
              title={shareNote}
              onClick={async () => {
                const isCopied = await copyAndSay(shareLink(), "Link");
                if (isCopied && shareGap) notify(shareGap);
              }}
            >
              <Icon name="link" />
              <span className={styles.actionText}>Copy link</span>
            </button>
          )}
          <AppMenu current={app} />
          <button
            type="button"
            className={styles.action}
            aria-label="Switch between light and dark"
            onClick={toggleTheme}
          >
            <Icon name="moon" className="light-only" />
            <Icon name="sun" className="dark-only" />
          </button>
        </div>
      </header>

      <main id="main" className={styles.main} tabIndex={-1}>
        {tabs.length > 0 ? (
          <section role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className={styles.panel}>
            {children}
          </section>
        ) : (
          <div className={styles.panel}>{children}</div>
        )}
      </main>

      <footer className={styles.footer}>
        <p>{footerNote}</p>
        <nav aria-label="More from this site">
          <a href="/">Rajeev Jasti’s portfolio</a>
          <a href="/#apps">All apps</a>
          {siblings.map(({ id, name }) => (
            <a key={id} href={`/${id}`}>
              {name}
            </a>
          ))}
          <button type="button" onClick={() => setAreKeysOpen(true)}>
            Keyboard shortcuts
          </button>
        </nav>
      </footer>

      <Notes />
      <Sheet title="How it works" isOpen={isAboutOpen} onClose={() => onAbout(false)}>
        <div className={styles.prose}>{about}</div>
      </Sheet>
      <Sheet title="Keyboard shortcuts" isOpen={areKeysOpen} onClose={() => setAreKeysOpen(false)}>
        <dl className={styles.keys}>
          <dt>
            <kbd>/</kbd>
          </dt>
          <dd>Go to the main field</dd>
          {tabs.length > 0 && (
            <>
              <dt>
                <kbd>1</kbd> to <kbd>{tabs.length}</kbd>
              </dt>
              <dd>Switch view</dd>
            </>
          )}
          {shortcuts.map(({ keys, label }) => (
            <Fragment key={label}>
              <dt>
                {keys.map((key, index) => (
                  <Fragment key={key}>
                    {index > 0 && " or "}
                    <kbd>{KEY_NAMES[key] ?? key}</kbd>
                  </Fragment>
                ))}
              </dt>
              <dd>{label}</dd>
            </Fragment>
          ))}
          <dt>
            <kbd>Esc</kbd>
          </dt>
          <dd>Close a sheet or a menu</dd>
          <dt>
            <kbd>?</kbd>
          </dt>
          <dd>Show this list</dd>
        </dl>
        <label className={styles.keysSwitch}>
          <input type="checkbox" checked={areKeysOn} onChange={(event) => setShortcuts(event.target.checked)} />
          <span>Use single-key shortcuts</span>
        </label>
      </Sheet>
    </>
  );
}
