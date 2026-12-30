/** The drawing surface, and what the games share in drawing on it. */

export interface Box {
  width: number;
  height: number;
}

/**
 * Sizes a canvas's backing store to its box times the display's density, capped
 * at 2, and scales the context so one unit stays one CSS pixel. Without it a
 * 2x or 3x phone stretches a 1x bitmap and every game looks soft. The store is
 * set again only when the box changes, since setting it clears the bitmap.
 */
export function fitCanvas(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): Box {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const storeWidth = Math.round(width * ratio);
  const storeHeight = Math.round(height * ratio);
  if (canvas.width !== storeWidth || canvas.height !== storeHeight) {
    canvas.width = storeWidth;
    canvas.height = storeHeight;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { width, height };
}

/** True when the visitor has asked the system to reduce motion. */
export const prefersReducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Where a fixed world of this size sits in a box, scaled to fit whole and centred. */
export function fitWorld(box: Box, world: Box) {
  const scale = Math.min(box.width / world.width, box.height / world.height);
  return {
    scale,
    x: (box.width - world.width * scale) / 2,
    y: (box.height - world.height * scale) / 2,
  };
}

export function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
): void {
  context.fillStyle = fill;
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fill();
}

/** The page's own face, which the games' figures use too. */
export const FONT = 'Rubik, "Segoe UI", system-ui, sans-serif';
