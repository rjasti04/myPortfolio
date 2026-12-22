import type { CSSProperties } from "react";
import { Icon } from "@/components/Icon";

const PRESETS = [
  { id: "matrix", label: "Matrix" },
  { id: "nord", label: "Nord" },
  { id: "dracula", label: "Dracula" },
];

const COLORS = [
  { id: "primary", label: "Primary", value: "#D88D31" },
  { id: "secondary", label: "Secondary", value: "#36C987" },
  { id: "accent", label: "Highlight", value: "#9442D7" },
];

export default function ThemeCustomizer() {
  return (
    <div className="header-dropdown js-only" id="theme-customizer-dropdown">
      <button
        type="button"
        className="header-icon-btn"
        id="palette-toggle"
        title="Customize theme"
        aria-label="Customize theme"
        aria-controls="theme-customizer-menu"
        aria-expanded="false"
      >
        <Icon name="palette" />
      </button>
      <div className="header-dropdown-menu" id="theme-customizer-menu" aria-hidden="true">
        <div className="header-dropdown-container customizer-content">
          <div className="dropdown-panel-header">
            <div className="dropdown-panel-header-text">
              <h3 className="customizer-title dropdown-panel-title">Customize theme</h3>
              <p className="customizer-description dropdown-panel-subtitle">
                Pick three colors. We'll make readable light and dark versions.
              </p>
              <p className="customizer-preview-badge" id="theme-preview-badge" role="status" hidden>
                Previewing — click Apply to keep
              </p>
            </div>
            <button
              type="button"
              className="dropdown-panel-close"
              id="theme-customizer-close"
              aria-label="Close theme customizer"
            >
              <Icon name="times" />
            </button>
          </div>
          <div className="customizer-presets">
            <div className="customizer-presets-head">
              <span className="customizer-presets-label" id="customizer-themes-label">
                Themes
              </span>
              <button
                type="button"
                className="customizer-shuffle"
                id="theme-customizer-save"
                title="Save the current colors as a named theme"
              >
                <Icon name="plus" />
                <span>Save</span>
              </button>
            </div>
            <div className="theme-save-form" id="theme-save-form" hidden>
              <input
                type="text"
                id="theme-save-name"
                className="theme-save-name"
                maxLength={24}
                placeholder="Name this theme"
                spellCheck={false}
                autoComplete="off"
                aria-label="Theme name"
              />
              <button type="button" className="theme-save-confirm" id="theme-save-confirm">
                Save
              </button>
              <button
                type="button"
                className="theme-save-cancel"
                id="theme-save-cancel"
                aria-label="Cancel saving theme"
              >
                <Icon name="times" />
              </button>
            </div>
            <div className="preset-buttons" id="theme-chips" role="group" aria-labelledby="customizer-themes-label">
              {PRESETS.map(({ id, label }) => (
                <button key={id} type="button" className="preset-btn" data-preset={id}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="customizer-form-header">
            <span className="customizer-presets-label" id="customizer-colors-label">
              Your colors
            </span>
            <button
              type="button"
              className="customizer-shuffle"
              id="theme-customizer-shuffle"
              title="Randomize colors"
              aria-label="Randomize colors"
            >
              <Icon name="wand-magic-sparkles" />
              <span>Randomize</span>
            </button>
          </div>
          <p className="sr-only" role="status" id="theme-customizer-status" />
          <div className="customizer-form" role="group" aria-labelledby="customizer-colors-label">
            {COLORS.map(({ id, label, value }) => (
              <div key={id} className="color-picker-group">
                <span className="color-picker-label">{label}</span>
                <button
                  type="button"
                  className="color-input-wrapper"
                  id={`color-${id}`}
                  aria-label={`${label} color`}
                  data-color-value={value}
                  style={{ "--selected-color": value } as CSSProperties}
                  aria-haspopup="dialog"
                  aria-expanded={false}
                  aria-controls="theme-color-popover"
                >
                  <span className="color-preview" aria-hidden="true" />
                  <span className="color-hex-display" id={`hex-${id}`}>
                    {value}
                  </span>
                </button>
              </div>
            ))}
          </div>
          <div
            className="custom-color-popover"
            id="theme-color-popover"
            role="dialog"
            aria-modal="false"
            aria-labelledby="color-popover-title"
            hidden
          >
            <div className="color-popover-header">
              <span className="color-popover-title" id="color-popover-title">
                Primary
              </span>
              <button
                type="button"
                className="color-popover-close"
                id="color-popover-close"
                aria-label="Close color editor"
              >
                <Icon name="times" />
              </button>
            </div>
            <div className="color-popover-preview-row">
              <span className="color-popover-preview" id="color-popover-preview" aria-hidden="true" />
              <label className="color-popover-field" htmlFor="color-popover-hex">
                Hex
              </label>
              <input
                type="text"
                className="color-popover-hex"
                id="color-popover-hex"
                inputMode="text"
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <p className="color-contrast-status" id="color-contrast-status" role="status" aria-live="polite" />
            <div className="color-popover-swatches" id="color-popover-swatches" aria-label="Preset colors" />
          </div>
          <div className="customizer-actions">
            <button
              type="button"
              className="btn btn-outline customizer-undo"
              id="theme-customizer-undo"
              disabled
              aria-label="Undo last color change"
              title="Undo last change"
            >
              <Icon name="rotate-left" />
              <span>Undo</span>
            </button>
            <button type="button" className="btn btn-outline" id="theme-customizer-reset" data-spring-hover="">
              Reset
            </button>
            <button type="button" className="btn" id="theme-customizer-apply" data-spring-hover="">
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
