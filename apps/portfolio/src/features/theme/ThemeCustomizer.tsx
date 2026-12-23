import { useEffect, useRef, useState } from "react";
import { closePanel, togglePanel, useOpenPanel, usePanelDismissal } from "@/app/panels";
import { Icon } from "@/components/Icon";
import { CustomizerForm } from "./CustomizerForm";

export default function ThemeCustomizer() {
  const isOpen = useOpenPanel() === "customizer";
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  usePanelDismissal(isOpen, menu, trigger);

  // Each opening starts afresh, from the colours then on screen. Before the first
  // one the form is as it was prerendered.
  const [openings, setOpenings] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setOpenings(openings + 1);
  }

  useEffect(() => {
    if (!isOpen) return;
    // The panel cannot take focus until its styles make it visible.
    const frame = requestAnimationFrame(() => close.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  return (
    <div
      className={isOpen ? "header-dropdown js-only is-open" : "header-dropdown js-only"}
      id="theme-customizer-dropdown"
    >
      <button
        type="button"
        className="header-icon-btn"
        id="palette-toggle"
        title="Customize theme"
        aria-label="Customize theme"
        aria-controls="theme-customizer-menu"
        aria-expanded={isOpen}
        ref={trigger}
        onClick={() => togglePanel("customizer")}
      >
        <Icon name="palette" />
      </button>
      <div className="header-dropdown-menu" id="theme-customizer-menu" aria-hidden={!isOpen} ref={menu}>
        <CustomizerForm
          key={openings}
          isOpen={isOpen}
          isFirst={openings === 0}
          closeButton={
            <button
              type="button"
              className="dropdown-panel-close"
              id="theme-customizer-close"
              aria-label="Close theme customizer"
              ref={close}
              onClick={() => {
                closePanel();
                trigger.current?.focus();
              }}
            >
              <Icon name="times" />
            </button>
          }
        />
      </div>
    </div>
  );
}
