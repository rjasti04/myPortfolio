import {
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/Icon";
import { normalizeHex } from "@/lib/theme/color";
import { useThemeMode } from "@/lib/theme/mode";
import { textContrast } from "@/lib/theme/palette";

const SWATCHES = [
  "#C02645",
  "#D4A017",
  "#2ECDA7",
  "#0EA5E9",
  "#A855F7",
  "#6366F1",
  "#14B8A6",
  "#EC4899",
  "#F59E0B",
  "#84CC16",
  "#64748B",
  "#0F172A",
];

const swatch = (color: string) => ({ "--selected-color": color }) as CSSProperties;

/** WCAG AA for text. */
const ENOUGH = 4.5;

interface ColorEditorProps {
  label: string | undefined;
  /** The colour being edited. Null while the editor is closed. */
  color: string | null;
  hasSwatches: boolean;
  /** What the editor is placed in. */
  content: RefObject<HTMLElement | null>;
  onChange: (color: string) => void;
  /** Closes it and puts focus back on the colour's own button. */
  onClose: () => void;
}

export function ColorEditor({ label, color, hasSwatches, content, onChange, onClose }: ColorEditorProps) {
  const mode = useThemeMode();
  const isOpen = color !== null;
  /** What is being typed. Null shows the colour itself. */
  const [draft, setDraft] = useState<string | null>(null);
  const typed = draft === null ? color : normalizeHex(draft);
  const input = useRef<HTMLInputElement>(null);
  const popover = usePlacement(isOpen, content);

  useEffect(() => {
    if (!isOpen) return;
    input.current?.focus();
    input.current?.select();
  }, [isOpen]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation(); // It would close the whole panel.
      onClose();
    }
    // Enter also ends an input method's composition, which is not an answer.
    if (event.key === "Enter" && event.target === input.current && !event.nativeEvent.isComposing && typed) {
      event.preventDefault();
      onClose();
    }
  }

  const ratio = isOpen ? textContrast(color, mode) : null;
  return (
    <div
      className="custom-color-popover"
      id="theme-color-popover"
      role="dialog"
      aria-modal="false"
      aria-labelledby="color-popover-title"
      hidden={!isOpen}
      ref={popover}
      onKeyDown={onKeyDown}
    >
      <div className="color-popover-header">
        <span className="color-popover-title" id="color-popover-title">
          {label ?? "Primary"}
        </span>
        <button
          type="button"
          className="color-popover-close"
          id="color-popover-close"
          aria-label="Close color editor"
          onClick={onClose}
        >
          <Icon name="times" />
        </button>
      </div>
      <div className="color-popover-preview-row">
        <span
          className="color-popover-preview"
          id="color-popover-preview"
          aria-hidden="true"
          style={isOpen ? swatch(color) : undefined}
        />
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
          ref={input}
          aria-invalid={isOpen ? Boolean(draft?.trim()) && !typed : undefined}
          {...(isOpen && { value: draft ?? color })}
          onChange={({ target: { value } }) => {
            setDraft(value);
            const next = normalizeHex(value);
            if (next) onChange(next);
          }}
          onBlur={() => setDraft(null)}
        />
      </div>
      <p
        className="color-contrast-status"
        id="color-contrast-status"
        role="status"
        aria-live="polite"
        data-contrast={ratio === null ? undefined : ratio >= ENOUGH ? "pass" : "warn"}
      >
        {ratio !== null && describeContrast(ratio)}
      </p>
      <div className="color-popover-swatches" id="color-popover-swatches" aria-label="Preset colors">
        {hasSwatches &&
          SWATCHES.map((value) => (
            <button
              key={value}
              type="button"
              className={value === color ? "color-swatch-option is-selected" : "color-swatch-option"}
              aria-label={value}
              onClick={() => {
                setDraft(null);
                onChange(value);
              }}
            >
              <span className="color-swatch-chip" style={swatch(value)} />
            </button>
          ))}
      </div>
    </div>
  );
}

function describeContrast(ratio: number): string {
  if (ratio >= ENOUGH) return `AA text ${ratio.toFixed(1)}:1 · Pass`;
  // 4.46 would round up to the number it falls short of.
  return `Low contrast ${Math.min(ratio, 4.4).toFixed(1)}:1 (< 4.5:1)`;
}

const GAP_PX = 8;
const EDGE_PX = 12;

/** Below the colour's button where there is room for it, else above. */
function usePlacement(isOpen: boolean, content: RefObject<HTMLElement | null>) {
  const popover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const button = content.current?.querySelector(".color-input-wrapper.is-active");
      if (!content.current || !button || !popover.current) return;
      const { top } = content.current.getBoundingClientRect();
      const { top: buttonTop, bottom: buttonBottom } = button.getBoundingClientRect();
      const height = popover.current.offsetHeight;
      const lowest = content.current.offsetHeight - height - EDGE_PX;
      const below = buttonBottom - top + GAP_PX;
      const above = buttonTop - top - height - GAP_PX;
      const next = below <= lowest ? below : Math.max(EDGE_PX, Math.min(above, Math.max(EDGE_PX, lowest)));
      content.current.style.setProperty("--color-popover-top", `${next}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [isOpen, content]);
  return popover;
}
