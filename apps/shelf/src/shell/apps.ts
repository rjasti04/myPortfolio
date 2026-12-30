/** The shelf, in the order the portfolio lists it. */
export const APPS = [
  { id: "json", name: "JSON Workbench" },
  { id: "diff", name: "Diff Checker" },
  { id: "cron", name: "Cron & Regex Visualizer" },
  { id: "crypto", name: "Crypto & Encoders" },
  { id: "ucl", name: "Champions League Predictor" },
  { id: "worldcup", name: "World Cup Predictor" },
  { id: "arcade", name: "Arcade" },
] as const;

export type AppId = (typeof APPS)[number]["id"];
