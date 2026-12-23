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
    slug: "ucl",
    category: "football",
    openLabel: "Open the 2026/27 Champions League Bracket Predictor in a new tab",
    eyebrow: "Soccer",
    icon: "futbol",
    title: "Champions League Predictor",
    text: "Rank the 36-club league phase, settle the knockout play-offs, then run the bracket through to the final in Madrid. Picks save in your browser and travel as a share link.",
    traits: ["No sign-in", "Picks saved locally", "Share link"],
  },
  {
    slug: "worldcup",
    category: "football",
    openLabel: "Open the 2026 World Cup Bracket Predictor in a new tab",
    eyebrow: "Soccer",
    icon: "futbol",
    title: "World Cup Predictor",
    text: "Predict the group stages, advance the best third-place wildcards, and simulate the knockout stage all the way to crowning the champion.",
    traits: ["No sign-in", "Picks saved locally", "Share link"],
  },
  {
    slug: "arcade",
    category: "games",
    openLabel: "Open the Arcade in a new tab",
    eyebrow: "Games",
    icon: "cubes",
    title: "Arcade",
    text: "2048, Tetris, Flapper, Stack, Snake and Breaker, written from scratch in vanilla JavaScript — no framework, no game engine, no third-party code. Keyboard or touch, and your best score for each stays in your browser.",
    traits: ["No sign-in", "Scores saved locally", "Six games"],
  },
  {
    slug: "cron",
    category: "dev-tools",
    openLabel: "Open the Cron & Regex Visualizer in a new tab",
    eyebrow: "Dev tools",
    icon: "code",
    title: "Cron & Regex Visualizer",
    text: "Translate 5-part cron schedules into plain English, inspect the next 10 triggers on a live timeline, and match regex patterns in real time with syntax color-coding and capture group breakdowns.",
    traits: ["No sign-in", "Stays in your browser", "Share link"],
  },
  {
    slug: "crypto",
    category: "security",
    openLabel: "Open Crypto & Encoders in a new tab",
    eyebrow: "Security",
    icon: "shield-halved",
    title: "Crypto & Encoders",
    text: "Hash text, encode and decode Base64, hex, URL and binary, generate UUIDs, and read Unix timestamps.",
    traits: ["No sign-in", "Stays in your browser", "Web Crypto API"],
  },
  {
    slug: "json",
    category: "dev-tools",
    openLabel: "Open the JSON Workbench in a new tab",
    eyebrow: "Dev tools",
    icon: "diagram-project",
    title: "JSON Workbench",
    text: "Format, validate and repair malformed JSON with line-accurate errors, query it live with JSONPath or dot-notation filters, explore it as a collapsible tree, and convert between JSON, YAML, CSV and TypeScript interfaces.",
    traits: ["No sign-in", "Stays in your browser", "Nothing stored"],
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
        Compare two files with Myers diff and character-level highlighting, switch between split and unified views,
        paste a <code>git diff</code> and read it back as a side-by-side, and copy the result out as a standard unified
        patch.
      </>
    ),
    traits: ["No sign-in", "Stays in your browser", "Nothing stored"],
  },
];

export const APP_FILTERS: { id: AppCategory; label: string }[] = [
  { id: "dev-tools", label: "Dev tools" },
  { id: "football", label: "Soccer" },
  { id: "games", label: "Games" },
  { id: "security", label: "Security" },
];
