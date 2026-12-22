import { lazy, Suspense } from "react";
import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { SECTIONS } from "@/content/sections";
import { useSection } from "./route";

const ThemeCustomizer = lazy(() => import("./ThemeCustomizer"));

/** One element for good, so a route change cannot disturb the panel while its code loads. */
const customizer = (
  <Suspense fallback={null}>
    <ThemeCustomizer />
  </Suspense>
);

export function Header() {
  const current = useSection();
  return (
    <header id="header">
      <div className="header-left">
        <SectionLink to="home" className="logo-text" id="logo-home-link" aria-label="RJ - Rajeev Jasti, home">
          RJ
        </SectionLink>
      </div>
      <nav id="nav-menu" aria-label="Primary">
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
          >
            <Icon name="times" />
          </button>
        </div>
        <div className="nav-menu-links">
          {SECTIONS.map(({ id, label, icon }) => (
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
        aria-expanded="false"
      >
        <Icon name="bars" />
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
        <button
          type="button"
          className="header-icon-btn js-only"
          id="theme-toggle"
          title="Theme: light. Switch to dark."
          aria-label="Theme: light. Switch to dark."
        >
          <Icon name="sun" id="theme-icon" />
        </button>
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
