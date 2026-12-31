import { StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { ArcadePage } from "./apps/arcade/ArcadePage.tsx";
import { CronPage } from "./apps/cron/CronPage.tsx";
import { CryptoPage } from "./apps/crypto/CryptoPage.tsx";
import { DiffPage } from "./apps/diff/DiffPage.tsx";
import { JsonPage } from "./apps/json/JsonPage.tsx";
import { UclPage } from "./apps/ucl/UclPage.tsx";
import { WorldCupPage } from "./apps/worldcup/WorldCupPage.tsx";

const PAGES: Record<string, ReactNode> = {
  cron: <CronPage />,
  crypto: <CryptoPage />,
  json: <JsonPage />,
  diff: <DiffPage />,
  ucl: <UclPage />,
  worldcup: <WorldCupPage />,
  arcade: <ArcadePage />,
};

/** A page's markup as a first visit sees it, written into its HTML by scripts/finish-build.mjs. */
export function render(page: string): string {
  if (!PAGES[page]) throw new Error(`No page to prerender for ${page}.html`);
  return renderToString(<StrictMode>{PAGES[page]}</StrictMode>);
}
