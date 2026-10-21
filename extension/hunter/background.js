/**
 * The extension's service worker (R102): the toolbar button and the link
 * context menu each open Hunter's share target in a new tab.
 *
 * It never fetches, never injects a script and never reads a page. The
 * button's URL and title come with the `activeTab` grant for that one click;
 * the menu's URL is the link the user right-clicked. Listeners are attached
 * synchronously at start-up, as Manifest V3 requires.
 */

import { DEFAULT_ORIGIN, ORIGIN_KEY, buildIntakeUrl, normaliseOrigin } from "./intake.js";

export const MENU_ID = "hunter-send-link";

/** The Hunter origin from the options page, else the default. */
export async function hunterOrigin(api) {
  try {
    const stored = await api.storage.sync.get(ORIGIN_KEY);
    return normaliseOrigin(stored?.[ORIGIN_KEY]) || DEFAULT_ORIGIN;
  } catch {
    return DEFAULT_ORIGIN;
  }
}

/** Opens Hunter for `page` next to `tab`; false when there is nothing to send. */
export async function sendToHunter(api, page, tab = null) {
  const target = buildIntakeUrl(await hunterOrigin(api), page);
  if (!target) return false;
  const options = { url: target, active: true };
  if (tab && Number.isInteger(tab.index)) options.index = tab.index + 1;
  if (tab && Number.isInteger(tab.id)) options.openerTabId = tab.id;
  await api.tabs.create(options);
  return true;
}

export function register(api) {
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.create({ id: MENU_ID, title: "Send link to Hunter", contexts: ["link"] });
  });
  api.action.onClicked.addListener((tab) => sendToHunter(api, { url: tab?.url, title: tab?.title }, tab));
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info?.menuItemId === MENU_ID) return sendToHunter(api, { url: info.linkUrl }, tab);
    return undefined;
  });
}

if (globalThis.chrome?.runtime?.id) register(globalThis.chrome);
