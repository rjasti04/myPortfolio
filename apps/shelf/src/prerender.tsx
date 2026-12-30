import { StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { CronPage } from "./apps/cron/CronPage.tsx";
import { CryptoPage } from "./apps/crypto/CryptoPage.tsx";

const PAGES: Record<string, ReactNode> = { cron: <CronPage />, crypto: <CryptoPage /> };

/** A page's markup as a first visit sees it, written into its HTML by scripts/finish-build.mjs. */
export function render(page: string): string {
  if (!PAGES[page]) throw new Error(`No page to prerender for ${page}.html`);
  return renderToString(<StrictMode>{PAGES[page]}</StrictMode>);
}
