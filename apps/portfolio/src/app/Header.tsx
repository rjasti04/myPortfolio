import { useEffect, useRef, useState } from "react";
import { Deferred } from "@/components/Deferred";
import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { SECTIONS } from "@/content/sections";
import { lockScroll, unlockScroll } from "@/lib/layers";
import { lazyPart } from "@/lib/lazy-part";
import { onMediaChange, useMedia } from "@/lib/media";
import { closePanel, togglePanel, useOpenPanel, usePanelDismissal } from "./panels";
import { useView } from "./route";

const COMPACT_AFTER_PX = 32;

const ThemeCustomizer = lazyPart(() => import("@/features/theme/ThemeCustomizer"));
const ThemeToggle = lazyPart(() => import("@/features/theme/ThemeToggle"));

/** Each is one element for good, so a route change cannot disturb it while its code loads. */
const customizer = (
  <Deferred name="themeCustomizer">
    <ThemeCustomizer />
  </Deferred>
);
const themeToggle = (
  <Deferred name="theme">
    <ThemeToggle />
  </Deferred>
);

export function Header() {
  const { section: current } = useView();
  const isScrolled = useIsScrolled();
  /** The number that goes to each section, for visitors with a keyboard. */
  const showsShortcuts = useMedia("hover");
  const { menu, menuClose, hamburger, isMenuOpen } = useMenu();
  return (
    <header id="header" className={isScrolled ? "scrolled" : undefined}>
      <div className="header-left">
        <SectionLink to="home" className="logo-text" id="logo-home-link" aria-label="RJ - Rajeev Jasti, home">
          RJ
        </SectionLink>
      </div>
      <nav id="nav-menu" ref={menu} className={isMenuOpen ? "show-menu" : undefined} aria-label="Primary">
        <div className="nav-menu-header dropdown-panel-header">
          <div className="nav-menu-header-text dropdown-panel-header-text">
            <h3 className="nav-menu-title dropdown-panel-title">Navigation</h3>
            <p className="nav-menu-subtitle dropdown-panel-subtitle">Explore portfolio sections</p>
          </div>
          <button
            type="button"
            className="nav-menu-close dropdown-panel-close"
            id="nav-menu-close"
            aria-label="Close navigation menu"
            ref={menuClose}
            onClick={closePanel}
          >
            <Icon name="times" />
          </button>
        </div>
        <div className="nav-menu-links">
          {SECTIONS.map(({ id, label, icon }, index) => (
            <SectionLink
              key={id}
              to={id}
              className={id === current ? "active" : undefined}
              aria-current={id === current ? "page" : undefined}
              suppressHydrationWarning
            >
              <Icon name={icon} className="nav-icon" />
              <span className="nav-label">{label}</span>
              <Icon name="chevron-right" className="nav-arrow" />
              {showsShortcuts && (
                <kbd className="nav-shortcut" aria-hidden="true">
                  {index + 1}
                </kbd>
              )}
            </SectionLink>
          ))}
        </div>
      </nav>
      <button
        type="button"
        className="hamburger-btn"
        id="hamburger-toggle"
        aria-label="Menu"
        aria-controls="nav-menu"
        aria-expanded={isMenuOpen}
        ref={hamburger}
        onClick={() => togglePanel("menu")}
      >
        <Icon name={isMenuOpen ? "times" : "bars"} />
      </button>
      <div className="header-actions">
        {customizer}
        <a
          href="/worldcup"
          target="_blank"
          rel="noopener"
          className="header-icon-btn"
          id="worldcup-link"
          title="World Cup Predictor"
          aria-label="Open the 2026 World Cup Bracket Predictor in a new tab"
        >
          <Icon name="futbol" />
        </a>
        <a
          href="/ucl"
          target="_blank"
          rel="noopener"
          className="header-icon-btn"
          id="ucl-link"
          title="Champions League Predictor"
          aria-label="Open the 2026/27 Champions League Bracket Predictor in a new tab"
        >
          <Icon name="trophy" />
        </a>
        {themeToggle}
        <div className="nav-auth-container" id="nav-auth-container">
          <button
            type="button"
            className="header-icon-btn nav-auth-btn"
            id="nav-login-btn"
            title="Sign in"
            aria-label="Sign in"
          >
            <Icon name="right-to-bracket" />
          </button>
        </div>
      </div>
    </header>
  );
}

/** The navigation as a panel, below the width where the header has room for it. */
function useMenu() {
  const isMenuOpen = useOpenPanel() === "menu";
  const menu = useRef<HTMLElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);
  const hamburger = useRef<HTMLButtonElement>(null);
  usePanelDismissal(isMenuOpen, menu, hamburger);

  useEffect(() => {
    if (!isMenuOpen) return;
    const panel = menu.current;
    const trigger = hamburger.current;
    lockScroll();
    menuClose.current?.focus();
    const stopWatching = onMediaChange("compact", closePanel);
    return () => {
      stopWatching();
      unlockScroll();
      if (panel?.contains(document.activeElement)) trigger?.focus();
    };
  }, [isMenuOpen]);

  return { menu, menuClose, hamburger, isMenuOpen };
}

function useIsScrolled(): boolean {
  const [isScrolled, setIsScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setIsScrolled(window.scrollY > COMPACT_AFTER_PX);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return isScrolled;
}
