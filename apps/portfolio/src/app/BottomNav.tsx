import { useEffect, useRef } from "react";
import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { SECTIONS, type SectionId } from "@/content/sections";
import { onMediaChange } from "@/lib/media";
import { closePanel, togglePanel, useOpenPanel, usePanelDismissal } from "./panels";
import { useView } from "./route";

/** What the bar has room for. The other sections are behind More. */
const IN_BAR: readonly SectionId[] = ["home", "about", "resume", "apps"];

/**
 * The header's twin at the foot of an upright phone or tablet. The stylesheet shows this
 * there and the header's navigation everywhere else, so there is only ever one.
 */
export function BottomNav() {
  const { section: current } = useView();
  return (
    <nav className="mobile-bottom-nav" aria-label="Sections">
      {SECTIONS.filter(({ id }) => IN_BAR.includes(id)).map(({ id, label, icon }) => (
        <SectionLink
          key={id}
          to={id}
          className={id === current ? "header-icon-btn active" : "header-icon-btn"}
          aria-current={id === current ? "page" : undefined}
          aria-label={label}
          title={label}
          suppressHydrationWarning
        >
          <Icon name={icon} />
        </SectionLink>
      ))}
      <More current={current} />
    </nav>
  );
}

/** One of the header's dropdowns, which the stylesheet opens upward from here. */
function More({ current }: { current: SectionId }) {
  const isOpen = useOpenPanel() === "more";
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  usePanelDismissal(isOpen, menu, trigger);

  useEffect(() => {
    if (!isOpen) return;
    // The panel cannot take focus until its styles make it visible.
    const frame = requestAnimationFrame(() => menu.current?.querySelector("a")?.focus());
    // A phone turned on its side has the header's navigation instead.
    const stopWatching = onMediaChange("bottomNav", closePanel);
    return () => {
      cancelAnimationFrame(frame);
      stopWatching();
    };
  }, [isOpen]);

  return (
    <div className={isOpen ? "header-dropdown js-only is-open" : "header-dropdown js-only"} id="bottom-nav-more">
      <button
        type="button"
        className="header-icon-btn"
        id="bottom-nav-more-toggle"
        title="More sections"
        aria-label="More sections"
        aria-controls="bottom-nav-more-menu"
        aria-expanded={isOpen}
        ref={trigger}
        onClick={() => togglePanel("more")}
      >
        <Icon name="ellipsis-v" />
      </button>
      <div className="header-dropdown-menu" id="bottom-nav-more-menu" aria-hidden={!isOpen} ref={menu}>
        <div className="header-dropdown-container bottom-nav-sheet">
          {SECTIONS.filter(({ id }) => !IN_BAR.includes(id)).map(({ id, label, icon }) => (
            <SectionLink
              key={id}
              to={id}
              className={id === current ? "active" : undefined}
              aria-current={id === current ? "page" : undefined}
              suppressHydrationWarning
            >
              <Icon name={icon} className="nav-icon" />
              <span className="nav-label">{label}</span>
            </SectionLink>
          ))}
        </div>
      </div>
    </div>
  );
}
