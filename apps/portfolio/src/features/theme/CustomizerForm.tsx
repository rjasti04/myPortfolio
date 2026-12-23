import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { closePanel } from "@/app/panels";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { deleteTheme, readLibrary, type SavedTheme } from "@/lib/theme/library";
import {
  type ColorName,
  type Colors,
  currentColors,
  readSiteDefault,
  resetColors,
  sameColors,
  saveColors,
  SHIPPED_COLORS,
  trialColors,
  tryColors,
} from "@/lib/theme/palette";
import { randomColors } from "@/lib/theme/shuffle";
import { ColorEditor } from "./ColorEditor";
import { SaveThemeForm } from "./SaveThemeForm";

const UNDO_LIMIT = 50;

const PRESETS: { id: string; label: string; colors: Colors }[] = [
  { id: "matrix", label: "Matrix", colors: { primary: "#03A062", secondary: "#10B981", accent: "#14B8A6" } },
  { id: "nord", label: "Nord", colors: { primary: "#88C0D0", secondary: "#81A1C1", accent: "#A3BE8C" } },
  { id: "dracula", label: "Dracula", colors: { primary: "#BD93F9", secondary: "#FF79C6", accent: "#50FA7B" } },
];

const COLORS: { name: ColorName; label: string }[] = [
  { name: "primary", label: "Primary" },
  { name: "secondary", label: "Secondary" },
  { name: "accent", label: "Highlight" },
];

/** A click on one of these leaves the colour editor open, unless what it does closes it. */
const KEEPS_EDITOR_OPEN = [
  ".color-input-wrapper",
  ".custom-color-popover",
  ".customizer-undo",
  ".customizer-shuffle",
  ".theme-save-confirm",
  ".theme-save-cancel",
  ".theme-chip-remove",
].join();

const swatch = (color: string) => ({ "--selected-color": color }) as CSSProperties;
const chipBar = ({ primary, secondary, accent }: Colors) =>
  ({ "--chip-a": primary, "--chip-b": secondary, "--chip-c": accent }) as CSSProperties;
const inWords = ({ primary, secondary, accent }: Colors) =>
  `Primary ${primary}, secondary ${secondary}, highlight ${accent}.`;
const upperCase = ({ primary, secondary, accent }: Colors): Colors => ({
  primary: primary.toUpperCase(),
  secondary: secondary.toUpperCase(),
  accent: accent.toUpperCase(),
});

interface CustomizerFormProps {
  isOpen: boolean;
  /** Not opened yet: everything the visitor's storage decides is left out, as in the prerendered page. */
  isFirst: boolean;
  closeButton: ReactNode;
}

/**
 * One visit to the panel. Every change shows on the page at once and is kept
 * only by Apply. Closing the panel any other way goes back to what it opened with.
 */
export function CustomizerForm({ isOpen, isFirst, closeButton }: CustomizerFormProps) {
  const [colors, setColors] = useState(() => (isFirst ? SHIPPED_COLORS : upperCase(currentColors())));
  const [opened] = useState(colors);
  const [history, setHistory] = useState<Colors[]>([]);
  const [library, setLibrary] = useState(() => (isFirst ? [] : readLibrary()));
  const matching = (wanted: Colors) => library.find(({ raw }) => sameColors(raw, wanted))?.id;
  /** The saved theme being worked on. It stays that one while its colours are edited. */
  const [activeId, setActiveId] = useState(() => matching(colors));
  const active = library.find(({ id }) => id === activeId);
  const [editing, setEditing] = useState<ColorName | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState("");
  const content = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);

  const isDecided = useRef(false);
  useEffect(() => {
    if (!isOpen) return;
    const before = trialColors();
    return () => {
      if (!isDecided.current) tryColors(before);
    };
  }, [isOpen]);

  function change(next: Colors) {
    tryColors(next);
    setColors(next);
    if (!sameColors(next, colors)) setHistory([...history, colors].slice(-UNDO_LIMIT));
  }

  function load(next: Colors, id = matching(next)) {
    change(next);
    setEditing(null);
    setActiveId(id);
  }

  function shuffle() {
    const next = randomColors(colors.primary);
    load(next);
    setStatus(`Random colors applied. ${inWords(next)}`);
  }

  function undo() {
    const previous = history.at(-1);
    if (!previous) return;
    tryColors(previous);
    setColors(previous);
    setHistory(history.slice(0, -1));
    if (!active) setActiveId(matching(previous));
    setStatus(`Undid color change. ${inWords(previous)}`);
  }

  function apply() {
    isDecided.current = true;
    saveColors(colors);
    closePanel();
    showToast("Colors applied.", "success");
  }

  function reset() {
    isDecided.current = true;
    resetColors();
    closePanel();
    showToast(readSiteDefault() ? "Colors reset to the site default." : "Colors reset.", "info");
  }

  function remove({ id, name }: SavedTheme) {
    deleteTheme(id);
    setLibrary(readLibrary());
    setStatus(`Deleted saved theme ${name}.`);
    showToast(`Deleted saved theme "${name}".`, "info");
  }

  function openSaveForm() {
    setEditing(null);
    setIsSaving(true);
  }

  function closeSaveForm() {
    setIsSaving(false);
    saveButton.current?.focus();
  }

  function onSaved(theme: SavedTheme, isUpdate: boolean) {
    closeSaveForm();
    setLibrary(readLibrary());
    setActiveId(theme.id);
    const what = isUpdate ? "Updated saved theme" : "Saved theme";
    setStatus(`${what} ${theme.name}.`);
    showToast(`${what} "${theme.name}".`, "success");
  }

  function closeEditorOnOutsideClick({ target }: MouseEvent) {
    if (!(target as Element).closest(KEEPS_EDITOR_OPEN)) setEditing(null);
  }

  return (
    <div className="header-dropdown-container customizer-content" ref={content} onClick={closeEditorOnOutsideClick}>
      <div className="dropdown-panel-header">
        <div className="dropdown-panel-header-text">
          <h3 className="customizer-title dropdown-panel-title">Customize theme</h3>
          <p className="customizer-description dropdown-panel-subtitle">
            Pick three colors. We'll make readable light and dark versions.
          </p>
          <p
            className="customizer-preview-badge"
            id="theme-preview-badge"
            role="status"
            hidden={sameColors(colors, opened)}
          >
            Previewing — click Apply to keep
          </p>
        </div>
        {closeButton}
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
            ref={saveButton}
            onClick={isSaving ? closeSaveForm : openSaveForm}
          >
            <Icon name="plus" />
            <span>Save</span>
          </button>
        </div>
        <SaveThemeForm
          key={isSaving ? "open" : "closed"}
          isOpen={isSaving}
          initialName={active?.name ?? ""}
          colors={colors}
          library={library}
          onSaved={onSaved}
          onRefused={setStatus}
          onCancel={closeSaveForm}
        />
        <div className="preset-buttons" id="theme-chips" role="group" aria-labelledby="customizer-themes-label">
          {PRESETS.map(({ id, label, colors: preset }) => (
            <button
              key={id}
              type="button"
              className="preset-btn"
              data-preset={id}
              style={isFirst ? undefined : chipBar(preset)}
              onClick={() => load(preset)}
            >
              {label}
            </button>
          ))}
          {library.map((theme) => (
            <ThemeChip
              key={theme.id}
              theme={theme}
              isActive={theme === active}
              isEdited={theme === active && !sameColors(theme.raw, colors)}
              onLoad={() => {
                load(upperCase(theme.raw), theme.id);
                setStatus(`${theme.name} loaded. Press Apply to keep it, or Save to update it after an edit.`);
              }}
              onRemove={() => remove(theme)}
            />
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
          onClick={shuffle}
        >
          <Icon name="wand-magic-sparkles" />
          <span>Randomize</span>
        </button>
      </div>
      <p className="sr-only" role="status" id="theme-customizer-status">
        {status}
      </p>
      <div className="customizer-form" role="group" aria-labelledby="customizer-colors-label">
        {COLORS.map(({ name, label }) => (
          <div key={name} className="color-picker-group">
            <span className="color-picker-label">{label}</span>
            <button
              type="button"
              className={editing === name ? "color-input-wrapper is-active" : "color-input-wrapper"}
              id={`color-${name}`}
              aria-label={`${label} color`}
              data-color-value={colors[name]}
              style={swatch(colors[name])}
              aria-haspopup="dialog"
              aria-expanded={editing === name}
              aria-controls="theme-color-popover"
              onClick={() => setEditing(editing === name ? null : name)}
            >
              <span className="color-preview" aria-hidden="true" />
              <span className="color-hex-display" id={`hex-${name}`}>
                {colors[name]}
              </span>
            </button>
          </div>
        ))}
      </div>
      <ColorEditor
        key={editing}
        label={COLORS.find(({ name }) => name === editing)?.label}
        color={editing && colors[editing]}
        hasSwatches={!isFirst}
        content={content}
        onChange={(color) => editing && change({ ...colors, [editing]: color })}
        onClose={() => {
          document.getElementById(`color-${editing}`)?.focus();
          setEditing(null);
        }}
      />
      <div className="customizer-actions">
        <button
          type="button"
          className="btn btn-outline customizer-undo"
          id="theme-customizer-undo"
          disabled={history.length === 0}
          aria-label="Undo last color change"
          title="Undo last change"
          onClick={undo}
        >
          <Icon name="rotate-left" />
          <span>Undo</span>
        </button>
        <button
          type="button"
          className="btn btn-outline"
          id="theme-customizer-reset"
          data-spring-hover=""
          onClick={reset}
        >
          Reset
        </button>
        <button type="button" className="btn" id="theme-customizer-apply" data-spring-hover="" onClick={apply}>
          Apply
        </button>
      </div>
    </div>
  );
}

interface ThemeChipProps {
  theme: SavedTheme;
  isActive: boolean;
  /** The colours in the panel are no longer the ones this theme holds. */
  isEdited: boolean;
  onLoad: () => void;
  onRemove: () => void;
}

function ThemeChip({ theme: { name, raw }, isActive, isEdited, onLoad, onRemove }: ThemeChipProps) {
  const classes = ["preset-btn theme-chip-apply", isActive && "is-active", isEdited && "is-edited"];
  return (
    <span className="theme-chip">
      <button
        type="button"
        className={classes.filter(Boolean).join(" ")}
        title={isEdited ? `Save to update ${name}` : `Apply ${name}`}
        aria-pressed={isActive}
        style={chipBar(raw)}
        onClick={onLoad}
      >
        <span className="theme-chip-name">{name}</span>
      </button>
      <button
        type="button"
        className="theme-chip-remove"
        title={`Delete ${name}`}
        aria-label={`Delete saved theme ${name}`}
        onClick={onRemove}
      >
        <Icon name="times" />
      </button>
    </span>
  );
}
