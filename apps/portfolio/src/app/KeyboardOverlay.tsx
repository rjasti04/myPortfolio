import { useRef } from "react";
import { Icon } from "@/components/Icon";
import { useDialog } from "@/lib/dialog";
import { closeShortcuts, setSingleKeys, useShortcutsOpen, useSingleKeys } from "./shortcuts";

export default function KeyboardOverlay() {
  const dialog = useRef<HTMLDivElement>(null);
  const isOpen = useShortcutsOpen();
  const singleKeys = useSingleKeys();
  useDialog(dialog, isOpen, { onClose: closeShortcuts });
  return (
    <div
      ref={dialog}
      className={isOpen ? "keyboard-overlay active" : "keyboard-overlay"}
      id="keyboard-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keyboard-shortcuts-title"
      aria-hidden={!isOpen}
    >
      <div className="keyboard-overlay-content">
        <button
          type="button"
          className="close-overlay-btn dropdown-panel-close"
          id="close-overlay-btn"
          aria-label="Close shortcuts"
          onClick={closeShortcuts}
        >
          <Icon name="times" />
        </button>
        <h3 id="keyboard-shortcuts-title">Keyboard shortcuts</h3>
        <ul className="shortcut-list">
          <li className="shortcut-item">
            <span>Go to a section</span>
            <span className="shortcut-keys">
              <span className="shortcut-key">1</span>-<span className="shortcut-key">8</span>
            </span>
          </li>
          <li className="shortcut-item">
            <span>Open command palette</span>
            <span className="shortcut-keys">
              <span className="shortcut-key">Ctrl</span>
              <span className="shortcut-key">K</span>
            </span>
          </li>
          <li className="shortcut-item">
            <span>Show these shortcuts</span>
            <span className="shortcut-key">?</span>
          </li>
          <li className="shortcut-item">
            <span>Close dialog or menu</span>
            <span className="shortcut-key">Esc</span>
          </li>
        </ul>
        <button
          type="button"
          role="switch"
          aria-checked={singleKeys}
          id="shortcut-keys-switch"
          className="shortcut-switch"
          onClick={() => setSingleKeys(!singleKeys)}
        >
          Single-key shortcuts
          <span className="shortcut-switch-state" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
