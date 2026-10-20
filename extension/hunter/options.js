/**
 * The options page: which Hunter the extension opens (R102). Stored in
 * `chrome.storage.sync`; every message is written with `textContent`.
 */

import { DEFAULT_ORIGIN, ORIGIN_KEY, normaliseOrigin } from "./intake.js";

export async function initOptions(doc, api) {
  const form = doc.getElementById("hunter-options");
  const input = doc.getElementById("hunter-origin");
  const status = doc.getElementById("hunter-origin-status");
  let stored = null;
  try {
    stored = (await api.storage.sync.get(ORIGIN_KEY))?.[ORIGIN_KEY];
  } catch {
    stored = null;
  }
  input.value = normaliseOrigin(stored) || DEFAULT_ORIGIN;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const origin = normaliseOrigin(input.value);
    if (!origin) {
      input.setAttribute("aria-invalid", "true");
      status.textContent = "Use an https:// address. http:// works only for localhost.";
      return;
    }
    input.removeAttribute("aria-invalid");
    input.value = origin;
    try {
      await api.storage.sync.set({ [ORIGIN_KEY]: origin });
      status.textContent = `Saved. Links will open ${origin}/hunter.html.`;
    } catch {
      status.textContent = "Could not save. Try again.";
    }
  });
}

if (globalThis.chrome?.storage?.sync && globalThis.document) initOptions(globalThis.document, globalThis.chrome);
