import type { ReactNode } from "react";

export type AppCategory = "dev-tools" | "football" | "games" | "security";

export interface AppTile {
  /** The page's path, and the name its tile image starts with. */
  slug: string;
  category: AppCategory;
  /** Says "in a new tab": the only warning a screen reader user gets. */
  openLabel: string;
  eyebrow: string;
  /** Must be in the vendored icon subset (scripts/vendor_fonts.py). */
  icon: string;
  title: string;
  text: ReactNode;
  traits: string[];
}

export const APPS: AppTile[] = [
  {
    slug: "json",
    category: "dev-tools",
    openLabel: "Open the JSON Workbench in a new tab",
    eyebrow: "Dev tools",
    icon: "diagram-project",
    title: "JSON Workbench",
    text: "Paste JSON, YAML or CSV and build a recipe: repair what is broken, query it with JSONPath, sort and compare it, and convert it to YAML, CSV or TypeScript. A link shares the recipe, never the document.",
    traits: ["No sign-in", "Stays in your browser", "Share link"],
  },
  {
    slug: "diff",
    category: "dev-tools",
    openLabel: "Open the Diff Checker in a new tab",
    eyebrow: "Dev tools",
    icon: "code-compare",
    title: "Diff Checker",
    text: (
      <>
        Compare two texts with every change joined across the middle, down to the letter or the word, and step through
        them one by one. Read a <code>git diff</code> side by side, or apply it to the original.
      </>
    ),
    traits: ["No sign-in", "Stays in your browser", "Works offline"],
  },
  {
    slug: "cron",
    category: "dev-tools",
    openLabel: "Open the Cron & Regex Visualizer in a new tab",
    eyebrow: "Dev tools",
    icon: "code",
    title: "Cron & Regex Visualizer",
    text: "Set a cron schedule on a 24-hour dial, read it back in plain English with its next ten runs, and match regex patterns as you type, with every part explained.",
    traits: ["No sign-in", "Stays in your browser", "Share link"],
  },
  {
    slug: "crypto",
    category: "security",
    openLabel: "Open Crypto & Encoders in a new tab",
    eyebrow: "Security",
    icon: "shield-halved",
    title: "Crypto & Encoders",
    text: "Type once and see every encoding and digest, check a digest or a JWT signature, generate UUIDs, and read Unix timestamps.",
    traits: ["No sign-in", "Stays in your browser", "Web Crypto API"],
  },
  {
    slug: "ucl",
    category: "football",
    openLabel: "Open the 2026/27 Champions League Bracket Predictor in a new tab",
    eyebrow: "Soccer",
    icon: "futbol",
    title: "Champions League Predictor",
    text: "Put the 36 clubs in order, settle the play-offs, then tap each winner round the centre circle to the final in Madrid. Your picks travel as a link or a picture.",
    traits: ["No sign-in", "Picks saved locally", "Share link"],
  },
  {
    slug: "worldcup",
    category: "football",
    openLabel: "Open the 2026 World Cup Bracket Predictor in a new tab",
    eyebrow: "Soccer",
    icon: "futbol",
    title: "World Cup Predictor",
    text: "Put the groups in order, choose the eight third places that go through, then send flags up the pyramid to the world champions. Your picks travel as a link or a picture.",
    traits: ["No sign-in", "Picks saved locally", "Share link"],
  },
  {
    slug: "arcade",
    category: "games",
    openLabel: "Open the Arcade in a new tab",
    eyebrow: "Games",
    icon: "cubes",
    title: "Arcade",
    text: "Six cartridges, one console: 2048, Tetris, Flapper, Stack, Snake and Breaker, written from scratch with no game engine. Play by keyboard or touch, and your best score for each stays in your browser.",
    traits: ["No sign-in", "Scores saved locally", "Six games"],
  },
];

export const APP_FILTERS: { id: AppCategory; label: string }[] = [
  { id: "dev-tools", label: "Dev tools" },
  { id: "football", label: "Soccer" },
  { id: "games", label: "Games" },
  { id: "security", label: "Security" },
];
