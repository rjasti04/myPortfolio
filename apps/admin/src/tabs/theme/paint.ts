import { AdminError } from "@/api/client";
import { isHexColor } from "@/domain/theme";

/**
 * Sets custom properties on this one element, each only once its value passed the colour
 * check. Nothing else reaches the page's styles: no `style` attribute, no `<style>`, and no
 * other element (the page's own tokens stay as they are).
 */
export function paint(node: HTMLElement | null, colours: Record<string, string>): void {
  if (!node) return;
  for (const [name, value] of Object.entries(colours)) {
    if (isHexColor(value)) node.style.setProperty(name, value);
  }
}

/** The ink for text on a colour, as a class: black on a pale one, white on a deep one. */
export const INK = { pale: "text-on-pale", deep: "text-on-deep" } as const;

/** A refusal is the gate's to say. */
export const isDenied = (error: unknown): boolean => error instanceof AdminError && error.isDenied;

/**
 * The server's own reason when `describe` passed it through (a sentence, at most 200
 * characters), as the old page showed it; else the old page's sentence.
 */
export const failureText = (error: unknown, fallback: string): string =>
  error instanceof AdminError && error.code !== null && error.message === error.code ? error.message : fallback;

export const isGone = (error: unknown): boolean => error instanceof AdminError && error.status === 404;

/** A text field, drawn as the app's search and select fields are. */
export const FIELD =
  "min-h-9 w-full rounded-lg border border-edge bg-surface px-3 text-sm text-fg shadow-raise pointer-coarse:min-h-11 placeholder:text-fg-faint aria-invalid:border-bad";
