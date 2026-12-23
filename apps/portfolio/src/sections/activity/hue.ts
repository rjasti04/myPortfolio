/**
 * The colour of the Contact events. The theme has three colours and none for them, so
 * they get a random hue that stays clear of those three, whatever theme is chosen.
 */

/** Hue in degrees of an sRGB colour, in the OKLCH space that the stylesheet uses. */
export function oklchHue(red: number, green: number, blue: number): number {
  const [r = 0, g = 0, b = 0] = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const long = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const medium = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const short = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const greenRed = 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short;
  const blueYellow = 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short;
  return ((Math.atan2(blueYellow, greenRed) * 180) / Math.PI + 360) % 360;
}

/**
 * A random hue at least `gap` degrees from every one that is taken. Each that is free is
 * as likely as the next. Where none is, the middle of the widest arc has to do.
 */
export function pickHue(taken: readonly number[], gap = 45): number {
  const sorted = [...taken].sort((a, b) => a - b);
  const arcs = sorted.map((from, index) => ({ from, width: (sorted[index + 1] ?? (sorted[0] ?? 0) + 360) - from }));
  if (!arcs.length) return Math.random() * 360;
  const free = arcs
    .map(({ from, width }) => ({ from: from + gap, width: width - 2 * gap }))
    .filter(({ width }) => width > 0);
  let rest = Math.random() * free.reduce((sum, { width }) => sum + width, 0);
  for (const { from, width } of free) {
    if (rest < width) return (from + rest) % 360;
    rest -= width;
  }
  const widest = arcs.reduce((best, arc) => (arc.width > best.width ? arc : best));
  return (widest.from + widest.width / 2) % 360;
}

const THEME_COLOURS = ["--accent-text", "--secondary-text", "--data-text"];

/** As the page shows them now: the theme sets them on the body. */
function themeHues(): number[] {
  const probe = document.createElement("span");
  probe.hidden = true;
  document.body.append(probe);
  const hues = THEME_COLOURS.flatMap((name) => {
    probe.style.color = `var(${name})`;
    const [red, green, blue] = getComputedStyle(probe).color.match(/[\d.]+/g) ?? [];
    return blue === undefined ? [] : [oklchHue(Number(red), Number(green), Number(blue))];
  });
  probe.remove();
  return hues;
}

/** Picks the hue now, and again when the theme changes. */
export function followTheme(): () => void {
  let pickedFor: string | undefined;
  const pick = () => {
    const hues = themeHues();
    // The body changes for other reasons too, such as a dialog that locks the scrolling.
    const theme = hues.map(Math.round).join();
    if (theme === pickedFor) return;
    pickedFor = theme;
    document.documentElement.style.setProperty("--fam-reach-hue", String(pickHue(hues)));
  };
  pick();
  const observer = new MutationObserver(pick);
  observer.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
  return () => observer.disconnect();
}
