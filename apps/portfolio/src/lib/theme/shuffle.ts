import { hexToHsl, hslToHex } from "./color";
import { type Colors, currentColors, tryColors } from "./palette";

/**
 * Hue offsets from one random base. Three hues related like this read as
 * chosen together, which three independent ones do not.
 */
const HARMONIES = [
  [0, 28, -28], // analogous
  [0, 120, 240], // triad
  [0, 150, 210], // split complementary
  [0, 35, 180], // a close pair and an opposite
] as const;

/** Outside these bands the light and dark variants of a colour stop being readable. */
const SATURATION = [58, 88] as const;
const LIGHTNESS = [42, 58] as const;
/** Far enough from the colour on screen that a press always shows. */
const ROTATION = [40, 320] as const;

const between = ([min, max]: readonly [number, number]) => min + Math.floor(Math.random() * (max - min + 1));

export function randomColors(from: string): Colors {
  const base = hexToHsl(from)[0] + between(ROTATION);
  const harmony = HARMONIES[between([0, HARMONIES.length - 1])] ?? HARMONIES[0];
  const color = (offset: number) => hslToHex((base + offset + 360) % 360, between(SATURATION), between(LIGHTNESS));
  return { primary: color(harmony[0]), secondary: color(harmony[1]), accent: color(harmony[2]) };
}

/** Tries out random colours. They are gone on reload unless the visitor applies them in the panel. */
export function shuffleColors(): Colors {
  const colors = randomColors(currentColors().primary);
  tryColors(colors);
  return colors;
}
