/** Colour maths for the palette. Colours are six-digit hex. */

type Triple = [number, number, number];

const HEX = /^#[0-9a-fA-F]{6}$/;

export const isHexColor = (value: unknown): value is string => typeof value === "string" && HEX.test(value);

/** `#RRGGBB` from what a visitor may type: with or without `#`, three digits or six. */
export function normalizeHex(text: string): string | null {
  const digits = text.trim().replace(/^#/, "");
  if (!/^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(digits)) return null;
  const all = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  return `#${all.toUpperCase()}`;
}

const toRgb = (hex: string): Triple => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

export function hexToHsl(hex: string): Triple {
  const [r, g, b] = toRgb(hex).map((channel) => channel / 255) as Triple;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const range = max - min;
  const lightness = (max + min) / 2;
  if (range === 0) return [0, 0, Math.round(lightness * 100)];

  const saturation = range / (lightness > 0.5 ? 2 - max - min : max + min);
  let sextant = (r - g) / range + 4;
  if (max === r) sextant = (g - b) / range + (g < b ? 6 : 0);
  else if (max === g) sextant = (b - r) / range + 2;
  // Divided first, as on the live page: `sextant * 60` can round to another degree.
  return [Math.round((sextant / 6) * 360), Math.round(saturation * 100), Math.round(lightness * 100)];
}

export function hslToHex(hue: number, saturation: number, lightness: number): string {
  const l = lightness / 100;
  const amplitude = (saturation / 100) * Math.min(l, 1 - l);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    const value = l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Triple;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio, from 1 to 21. */
export function contrast(one: string, other: string): number {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** What `hex` at this opacity leaves on an opaque `ground`. */
export function mixHex(hex: string, ground: string, opacity: number): string {
  const under = toRgb(ground);
  const mixed = toRgb(hex).map((channel, i) => Math.round(channel * opacity + under[i]! * (1 - opacity)));
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
