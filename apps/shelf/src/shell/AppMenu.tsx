import { useEffect, useRef, useState } from "react";
import { APPS, type AppId } from "./apps.ts";
import { Icon } from "./Icon.tsx";
import styles from "./shell.module.css";

/** The way to the other apps: a button that opens a list of links. */
export function AppMenu({ current }: { current: AppId }) {
  const [isOpen, setIsOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    wrap.current?.querySelector("a")?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [isOpen]);

  return (
    <div
      ref={wrap}
      className={styles.menuWrap}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !isOpen) return;
        setIsOpen(false);
        trigger.current?.focus();
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.action}
        aria-label="Portfolio and other apps"
        aria-expanded={isOpen}
        aria-controls="app-menu"
        onClick={() => setIsOpen(!isOpen)}
      >
        <Icon name="apps" />
        <span className={styles.actionText}>Apps</span>
      </button>
      <nav id="app-menu" className={styles.menu} aria-label="Portfolio and other apps" hidden={!isOpen}>
        <a href="/">Portfolio home</a>
        <a href="/#apps">All apps</a>
        <hr />
        {APPS.map(({ id, name }) => (
          <a key={id} href={`/${id}`} aria-current={id === current ? "page" : undefined}>
            {name}
          </a>
        ))}
      </nav>
    </div>
  );
}
