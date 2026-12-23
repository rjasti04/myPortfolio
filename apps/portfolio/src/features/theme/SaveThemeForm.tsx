import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { findByName, LIBRARY_LIMIT, NAME_MAX, saveTheme, type SavedTheme } from "@/lib/theme/library";
import type { Colors } from "@/lib/theme/palette";

const REFUSALS = {
  empty: "Give the theme a name first.",
  full: `You can save ${LIBRARY_LIMIT} themes. Delete one first.`,
  storage: "This browser would not store the theme.",
};

interface SaveThemeFormProps {
  isOpen: boolean;
  /** The theme being worked on, so that Enter updates it. */
  initialName: string;
  colors: Colors;
  library: SavedTheme[];
  onSaved: (theme: SavedTheme, isUpdate: boolean) => void;
  onRefused: (reason: string) => void;
  onCancel: () => void;
}

export function SaveThemeForm(props: SaveThemeFormProps) {
  const { isOpen, initialName, colors, library, onSaved, onRefused, onCancel } = props;
  const [name, setName] = useState(isOpen ? initialName : "");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    input.current?.focus();
    input.current?.select();
  }, [isOpen]);

  function save() {
    const result = saveTheme(name, colors);
    if ("theme" in result) return onSaved(result.theme, result.isUpdate);
    onRefused(REFUSALS[result.refused]);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    // Enter also ends an input method's composition, which is not an answer.
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      save();
    }
    if (event.key === "Escape") {
      event.stopPropagation(); // It would close the whole panel.
      onCancel();
    }
  }

  return (
    <div className="theme-save-form" id="theme-save-form" hidden={!isOpen}>
      <input
        type="text"
        id="theme-save-name"
        className="theme-save-name"
        maxLength={NAME_MAX}
        placeholder="Name this theme"
        spellCheck={false}
        autoComplete="off"
        aria-label="Theme name"
        ref={input}
        {...(isOpen && { value: name })}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="button" className="theme-save-confirm" id="theme-save-confirm" onClick={save}>
        {name.trim() && findByName(library, name) ? "Update" : "Save"}
      </button>
      <button
        type="button"
        className="theme-save-cancel"
        id="theme-save-cancel"
        aria-label="Cancel saving theme"
        onClick={onCancel}
      >
        <Icon name="times" />
      </button>
    </div>
  );
}
